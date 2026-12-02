// Runs Gemini agents (agy) on a shared pool of Antigravity accounts.
//
// Claude creates agents; Jarmana picks the account. Each account has a number of agent slots (its "agents at once"
// limit). A new agent goes to the signed-in account with the FEWEST running agents, ties broken by the order the
// accounts were added — so agents spread A, B, C, then A, B, C again. When every slot is taken, the agent waits for
// the next free one. Slots are lock files, so several Jarmana windows share the pool without double-booking.
//
// An agent whose account hits a usage limit fails and is reported; it is NOT moved to another account to get
// around that account's limit, and accounts are not chosen by remaining quota.

import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { listProfiles, profileEnv } from './profiles.mjs';
import { newJobId, writeJob } from './jobs.mjs';
import { JARMANA_HOME } from './paths.mjs';

const SLOTS_DIR = join(JARMANA_HOME, 'slots');

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

/** Running agents on an account, across every Jarmana window. Removes slots left by crashed processes. */
export function slotsInUse(account) {
  mkdirSync(SLOTS_DIR, { recursive: true });
  let n = 0;
  for (const f of readdirSync(SLOTS_DIR)) {
    if (!f.startsWith(`${account}--`)) continue;
    try {
      const { pid } = JSON.parse(readFileSync(join(SLOTS_DIR, f), 'utf8'));
      if (alive(pid)) n++;
      else rmSync(join(SLOTS_DIR, f), { force: true });
    } catch {
      n++; // being written right now
    }
  }
  return n;
}

function tryTake(account, max, jobId) {
  mkdirSync(SLOTS_DIR, { recursive: true });
  for (let i = 0; i < max; i++) {
    const f = join(SLOTS_DIR, `${account}--${i}.lock`);
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const fd = openSync(f, 'wx'); // atomic: fails if the slot is taken
        writeSync(fd, JSON.stringify({ pid: process.pid, job: jobId }));
        closeSync(fd);
        return f;
      } catch (e) {
        if (e.code !== 'EEXIST') break;
        try {
          const { pid } = JSON.parse(readFileSync(f, 'utf8'));
          if (!alive(pid)) {
            rmSync(f, { force: true }); // stale slot from a crashed window: reclaim once
            continue;
          }
        } catch {
          /* being written by another window */
        }
        break;
      }
    }
  }
  return null;
}

/** Usable (signed-in) accounts in the order they were added, with their current load. */
export function poolStatus() {
  return listProfiles()
    .filter((p) => p.signedIn)
    .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')))
    .map((p, order) => ({ name: p.name, email: p.email, order, used: slotsInUse(p.name), max: p.maxConcurrent || 1 }));
}

/** Take a slot on the least-busy account (ties: earliest added). Returns {account, lock} or null if all are full. */
export function takeSlot(jobId) {
  const free = poolStatus()
    .filter((a) => a.used < a.max)
    .sort((a, b) => a.used - b.used || a.order - b.order);
  for (const a of free) {
    const lock = tryTake(a.name, a.max, jobId);
    if (lock) return { account: a.name, lock };
  }
  return null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// agy's headless mode auto-denies shell commands, and a denied command makes it return an EMPTY answer.
// So Gemini agents work with their file tools only; Claude runs any commands/checks itself.
const PREAMBLE =
  'You are a Gemini subagent. Do not run shell or terminal commands (they are blocked here and will make your ' +
  'answer empty). Use your file reading, listing and search tools only. Do not commit or push.\n\nTask:\n';

const PARAM_KEYS = ['AbsolutePath', 'Path', 'TargetFile', 'File', 'DirectoryPath', 'SearchPath', 'Query', 'Pattern', 'Url', 'CommandLine'];

function describeStep(s) {
  if (s.step_type === 'tool') {
    const p = s.tool_info?.parameters || {};
    const k = PARAM_KEYS.find((key) => p[key]);
    let v = k ? String(p[k]) : '';
    if (/Path|File/.test(k || '')) v = v.split(/[\\/]/).slice(-2).join('/');
    return `${s.tool_name || 'tool'}${v ? ' ' + v : ''}`;
  }
  if (s.step_type === 'agent_response') return s.state === 'DONE' ? 'responded' : 'thinking';
  return null;
}

/**
 * Start one Gemini agent. Jarmana picks its account from the pool.
 * @param {{name:string, prompt:string, mode?:'plan'|'accept-edits', cwd:string, timeout?:string, effort?:string,
 *          session?:string}} task
 */
export async function runAgyTask(task) {
  const job = {
    id: newJobId(),
    session: task.session || null,
    agent: task.name || 'agent',
    label: task.name || task.prompt.split('\n')[0].slice(0, 60),
    profile: null, // the account, once assigned
    mode: task.mode || 'plan',
    cwd: task.cwd,
    status: 'queued',
    createdAt: new Date().toISOString(),
  };
  if (!poolStatus().length) {
    Object.assign(job, { status: 'failed', error: 'No signed-in Antigravity accounts. Add one in Jarmana with Ctrl+Q N.' });
    writeJob(job);
    return job;
  }
  // Pick synchronously first, so agents started together spread across the accounts in order.
  let slot = takeSlot(job.id);
  writeJob(job);
  while (!slot) {
    await sleep(1000);
    if (!poolStatus().length) {
      Object.assign(job, { status: 'failed', error: 'All Antigravity accounts were signed out or removed while this agent waited.' });
      writeJob(job);
      return job;
    }
    slot = takeSlot(job.id);
  }
  const account = slot.account;
  job.profile = account;
  job.status = 'running';
  job.startedAt = new Date().toISOString();
  writeJob(job);

  const args = ['-p', PREAMBLE + task.prompt, '--mode', job.mode, '--output-format', 'stream-json', '--print-timeout', task.timeout || '20m'];
  // Low effort by default: same answers on routine tasks with ~90% less thinking/output (measured). Claude can raise it.
  args.push('--effort', task.effort || 'low');

  // Live activity for the sub-agents panel: one entry per agy step, newest last.
  const steps = new Map();
  let lastWrite = 0;
  const flush = (force) => {
    const now = Date.now();
    if (!force && now - lastWrite < 300) return;
    lastWrite = now;
    job.activity = [...steps.values()].slice(-6);
    writeJob(job);
  };

  try {
    let result = null;
    const { code, stdout, stderr } = await new Promise((resolve) => {
      const child = spawn('agy', args, { cwd: task.cwd, env: profileEnv(account), stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      let err = '';
      let buf = '';
      child.stdout.on('data', (d) => {
        out += d;
        buf += d;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim();
          buf = buf.slice(i + 1);
          if (!line.startsWith('{')) continue;
          let e;
          try {
            e = JSON.parse(line);
          } catch {
            continue;
          }
          if (e.event === 'result') result = e.result;
          if (e.event === 'step_update') {
            const s = e.step_update;
            const text = describeStep(s);
            if (text) steps.set(s.step_index, { t: text, s: s.state });
            if (s.usage?.total_tokens) job.tokens = (job.tokens || 0) + s.usage.total_tokens;
            flush(false);
          }
        }
      });
      child.stderr.on('data', (d) => (err += d));
      child.on('error', (e) => resolve({ code: -1, stdout: out, stderr: String(e) }));
      child.on('close', (c) => resolve({ code: c, stdout: out, stderr: err }));
    });
    const data = result;
    if (!data) throw new Error(`agy returned no result (exit ${code}). ${(stderr || stdout).slice(-800)}`);
    const notSignedIn = /not logged in|Authentication required/i.test(stdout + stderr);
    Object.assign(job, {
      status: data.status === 'SUCCESS' && !notSignedIn ? 'done' : 'failed',
      response: data.response || '',
      conversationId: data.conversation_id,
      tokens: data.usage?.total_tokens ?? job.tokens,
      // Most of each task's input is agy's own cached instructions and tool list; keep new vs cached apart.
      cachedTokens: data.usage?.cache_read_tokens || 0,
      effort: task.effort || 'low',
      deniedActions: data.denied_actions,
      error: notSignedIn
        ? `Account "${account}" is not signed in (Ctrl+Q S in Jarmana).`
        : data.status !== 'SUCCESS'
          ? `agy status ${data.status}`
          : undefined,
    });
  } catch (e) {
    Object.assign(job, { status: 'failed', error: e.message });
  } finally {
    job.finishedAt = new Date().toISOString();
    job.activity = [...steps.values()].slice(-6);
    writeJob(job);
    rmSync(slot.lock, { force: true }); // free the slot for the next agent
  }
  return job;
}

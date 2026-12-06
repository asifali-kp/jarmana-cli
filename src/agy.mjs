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
import { existsSync, realpathSync, closeSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { listProfiles, profileEnv } from './profiles.mjs';
import { newJobId, writeJob } from './jobs.mjs';
import { JARMANA_HOME } from './paths.mjs';
import { getWorker } from './workers.mjs';
import { capturePatch, createWorktree, expandCheckCommand, isGitRepo, removeWorktree, runCheck } from './worktree.mjs';
import { recordHistory } from './history.mjs';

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
    if (!f.startsWith(`${account}--`) || !/^\d+\.lock$/.test(f.slice(account.length + 2))) continue;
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

const RETRY_PREFIX =
  'IMPORTANT: your previous attempt returned an empty answer, almost certainly because you tried to run a shell or ' +
  'terminal command, which is blocked here. Do not run any commands. Use only your file reading, search and edit ' +
  'tools, then reply with your answer.\n\n';

const BLOCKED_OR_LIMIT_RE = /not logged in|Authentication required|quota|rate.?limit|429|RESOURCE_EXHAUSTED|exhausted/i;

function safeWrite(job) {
  try {
    writeJob(job);
  } catch {
    /* best-effort job persistence */
  }
}

function diagnosticText({ stdout, stderr, result }) {
  const nonJson = stdout
    .split(/\r?\n/)
    .filter((l) => l.trim() && !l.trim().startsWith('{'))
    .join('\n');
  return [stderr, result?.error, result?.message, nonJson].filter(Boolean).join('\n');
}

/**
 * Start one Gemini agent. Jarmana picks its account from the pool.
 * @param {{name:string, prompt:string, mode?:'plan'|'accept-edits', cwd:string, timeout?:string, effort?:string,
 *          session?:string, model?:string, isolate?:boolean, linkDeps?:boolean, linkDepsDirs?:string[],
 *          check?:string|null, checkTimeoutSec?:number, worker?:string}} task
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
    model: task.model || null,
    isolation: 'none',
    status: 'queued',
    tokens: 0,
    cachedTokens: 0,
    createdAt: new Date().toISOString(),
  };

  try {
    const worker = getWorker(task.worker || 'agy');

    if (!poolStatus().length) {
      Object.assign(job, { status: 'failed', error: 'No signed-in Antigravity accounts. Add one in Jarmana with Ctrl+Q N.' });
      safeWrite(job);
      return job;
    }
    if (job.mode === 'accept-edits' && task.isolate !== false && isGitRepo(task.cwd)) {
      try {
        const wt = createWorktree(task.cwd, job.id, {
          linkDeps: task.linkDeps !== false,
          linkDepsDirs: task.linkDepsDirs,
        });
        // Real paths on both sides: on Windows a short (8.3) path and the long path name the same folder.
        const real = (p) => { try { return realpathSync.native(p); } catch { return resolve(p); } };
        const rel = relative(real(wt.root), real(task.cwd));
        job.worktree = { dir: wt.dir, branch: wt.branch, base: wt.base, root: wt.root, sub: rel, links: wt.links, linkDirs: wt.linkDirs };
        job.isolation = 'worktree';
      } catch (e) {
        Object.assign(job, { status: 'failed', error: `Could not create an isolated worktree: ${e.message}` });
        safeWrite(job);
        return job;
      }
    }
    // Pick synchronously first, so agents started together spread across the accounts in order.
    let slot = takeSlot(job.id);
    safeWrite(job);
    while (!slot) {
      await sleep(1000);
      if (!poolStatus().length) {
        if (job.worktree) {
          try {
            removeWorktree(job);
          } catch {
            /* best effort cleanup */
          }
          job.worktree = null;
          job.isolation = 'none';
        }
        Object.assign(job, { status: 'failed', error: 'All Antigravity accounts were signed out or removed while this agent waited.' });
        safeWrite(job);
        return job;
      }
      slot = takeSlot(job.id);
    }

    const account = slot.account;
    // Live activity for the sub-agents panel: one entry per step, newest last.
    const steps = new Map();

    try {
      job.profile = account;
      job.status = 'running';
      job.startedAt = new Date().toISOString();
      safeWrite(job);

      const runCwd = job.worktree
        ? (job.worktree.sub ? join(job.worktree.dir, job.worktree.sub) : job.worktree.dir)
        : task.cwd;

      let lastWrite = 0;
      const flush = (force) => {
        const now = Date.now();
        if (!force && now - lastWrite < 300) return;
        lastWrite = now;
        job.activity = [...steps.values()].slice(-6);
        try {
          writeJob(job);
        } catch {
          /* ignore write errors during streaming */
        }
      };

      let priorTokens = 0;
      let priorCached = 0;

      async function runOnce(prompt) {
        const taskForWorker = { ...task, prompt, mode: job.mode };
        const args = worker.buildArgs(taskForWorker);
        const input = worker.buildStdin ? worker.buildStdin(taskForWorker) : null;
        let result = null;
        const stepTokens = new Map();
        let attemptTokens = 0;
        const sumStepTokens = () => {
          let total = 0;
          for (const t of stepTokens.values()) total += t;
          return total;
        };
        const { code, stdout, stderr } = await new Promise((resolvePromise) => {
          const child = spawn(worker.bin, args, {
            cwd: runCwd,
            env: profileEnv(account),
            stdio: [input != null ? 'pipe' : 'ignore', 'pipe', 'pipe'],
          });
          child.stdout.setEncoding('utf8');
          child.stderr.setEncoding('utf8');
          let out = '';
          let err = '';
          let buf = '';
          const consumeLine = (line) => {
            if (!line) return;
            const parsed = worker.parseLine(line);
            if (!parsed) return;
            if (parsed.result !== undefined) {
              result = parsed.result;
              if (result?.usage?.total_tokens != null) {
                attemptTokens = result.usage.total_tokens;
                job.tokens = priorTokens + attemptTokens;
              }
              if (result?.usage?.cache_read_tokens != null) {
                job.cachedTokens = priorCached + result.usage.cache_read_tokens;
              }
            }
            if (parsed.step) {
              if (parsed.tokens != null) {
                stepTokens.set(parsed.step.index, parsed.tokens);
                attemptTokens = sumStepTokens();
                job.tokens = priorTokens + attemptTokens;
              }
              if (parsed.step.text) steps.set(parsed.step.index, { t: parsed.step.text, s: parsed.step.state });
              flush(false);
            } else if (parsed.tokens != null) {
              stepTokens.set(stepTokens.size, parsed.tokens);
              attemptTokens = sumStepTokens();
              job.tokens = priorTokens + attemptTokens;
            }
          };
          child.stdout.on('data', (d) => {
            out += d;
            buf += d;
            let i;
            while ((i = buf.indexOf('\n')) >= 0) {
              const line = buf.slice(0, i).trim();
              buf = buf.slice(i + 1);
              consumeLine(line);
            }
          });
          child.stderr.on('data', (d) => (err += d));
          child.on('error', (e) => resolvePromise({ code: -1, stdout: out, stderr: String(e) }));
          child.on('close', (c) => {
            const rem = buf.trim();
            buf = '';
            if (rem) consumeLine(rem);
            resolvePromise({ code: c, stdout: out, stderr: err });
          });
          if (input != null && child.stdin) {
            child.stdin.on('error', () => {});
            child.stdin.end(input, 'utf8');
          }
        });
        return { code, stdout, stderr, result, attemptTokens: result?.usage?.total_tokens ?? attemptTokens };
      }

      let run = await runOnce(task.prompt);
      const emptySuccess = run.result && run.result.status === 'SUCCESS' && (run.result.response || '').trim() === '';
      const noResult = !run.result;
      const retryDiag = noResult || run.result.status !== 'SUCCESS' ? diagnosticText(run) : '';
      if ((emptySuccess || noResult) && !BLOCKED_OR_LIMIT_RE.test(retryDiag)) {
        priorTokens = run.attemptTokens;
        priorCached = run.result?.usage?.cache_read_tokens || 0;
        job.tokens = priorTokens;
        job.cachedTokens = priorCached;
        job.retried = true;
        steps.clear();
        flush(true);
        run = await runOnce(RETRY_PREFIX + task.prompt);
      }

      const { code, stdout, stderr, result: data } = run;
      job.tokens = priorTokens + run.attemptTokens;
      // Most of each task's input is agy's own cached instructions and tool list; keep new vs cached apart.
      job.cachedTokens = priorCached + (data?.usage?.cache_read_tokens || 0);
      if (!data) throw new Error(`${worker.bin} returned no result (exit ${code}). ${(stderr || stdout).slice(-800)}`);
      const notSignedIn = data.status !== 'SUCCESS' && /not logged in|Authentication required/i.test(diagnosticText(run));
      Object.assign(job, {
        status: data.status === 'SUCCESS' && !notSignedIn ? 'done' : 'failed',
        response: data.response || '',
        conversationId: data.conversation_id,
        effort: task.effort || 'low',
        deniedActions: data.denied_actions,
        error: notSignedIn
          ? `Account "${account}" is not signed in (Ctrl+Q S in Jarmana).`
          : data.status !== 'SUCCESS'
            ? `${worker.bin} status ${data.status}`
            : undefined,
      });

      if (job.status === 'done' && job.worktree) {
        let p;
        try {
          p = capturePatch(job);
        } catch (e) {
          job.status = 'failed';
          job.error = `Could not capture the change: ${e.message}`;
          removeWorktree(job);
          job.worktree = null;
          job.isolation = 'none';
        }
        if (p) {
          job.patch = p.empty ? null : p.patchFile;
          job.files = p.files;
          if (task.check && !p.empty) {
            try {
              const list = [];
              for (const f of p.files) {
                const abs = join(job.worktree.dir, f.path);
                if (!existsSync(abs)) continue;
                const rel = relative(runCwd, abs);
                if (rel.startsWith('..')) continue;
                list.push(rel);
              }
              const expanded = expandCheckCommand(task.check, list);
              if (expanded.skip) {
                job.check = {
                  ok: true,
                  code: 0,
                  output: 'Skipped: no changed files for {files}.',
                  durationMs: 0,
                  command: task.check,
                  skipped: true,
                };
              } else {
                job.check = await runCheck(expanded.command, runCwd, task.checkTimeoutSec || 600);
                job.check.command = task.check;
              }
            } catch (e) {
              job.check = { ok: false, code: 'error', output: e.message, durationMs: 0, command: task.check };
            }
          }
          if (p.empty) {
            removeWorktree(job);
            job.worktree = null;
            job.isolation = 'none';
          }
        }
      }
    } catch (e) {
      Object.assign(job, { status: 'failed', error: e.message });
    } finally {
      try {
        if (job.status !== 'done' && job.worktree) {
          try {
            removeWorktree(job);
          } catch {
            /* best effort cleanup */
          }
          job.worktree = null;
          job.isolation = 'none';
        }
        job.finishedAt = new Date().toISOString();
        job.activity = [...steps.values()].slice(-6);
        safeWrite(job);
        try {
          recordHistory(job);
        } catch {
          /* history logging is best-effort */
        }
      } finally {
        try {
          rmSync(slot.lock, { force: true }); // free the slot for the next agent
        } catch {
          /* best effort slot release */
        }
      }
    }
  } catch (e) {
    if (job.worktree) {
      try {
        removeWorktree(job);
      } catch {
        /* best effort cleanup */
      }
      job.worktree = null;
      job.isolation = 'none';
    }
    Object.assign(job, { status: 'failed', error: e.message });
    safeWrite(job);
  }
  return job;
}

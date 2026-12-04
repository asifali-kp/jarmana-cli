#!/usr/bin/env node
// Jarmana: the real Claude Code (Opus) with Gemini subagents on named Antigravity accounts.
//
//   jarmana [--cwd <project>] [--plain] [any claude args]   start Claude Code inside Jarmana (--plain: no pinned header)
//                                                 e.g. jarmana --continue, jarmana --model sonnet, jarmana "fix the bug"
//   jarmana setup                                 install Claude Code and Antigravity CLI if missing
//   jarmana init [--cwd <project>] [--mcp] [--force] [--dry-run]   write .jarmana.json for a project (--mcp: add Serena + ast-grep to .mcp.json)
//   jarmana login claude                          sign Claude Code in
//   jarmana accounts                              list Antigravity accounts
//   jarmana accounts add <name> [--max 1]        (an Antigravity account for the agent pool)
//   jarmana accounts login <name>                 sign an account in again
//   jarmana accounts set <name> --max N          (agents at once on that account)
//   jarmana accounts remove <name>
//   jarmana jobs                                  list recent Gemini tasks
//   jarmana jobs show <id>                        show task details, output, check, review and diff
//   jarmana jobs merge <id> [--force]             merge an isolated task's patch into the repo
//   jarmana jobs discard <id>                     discard an isolated task's worktree
//   jarmana jobs undo <id>                        revert a previously merged task
//   jarmana stats [--days N] [--by account|day|model]   show task & token stats (default: 7 days, by account)
//   jarmana version | --version | -v              print Jarmana version

import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { addProfile, listProfiles, loginProfile, removeProfile, updateProfile } from '../src/profiles.mjs';
import { listJobs, readJob, writeJob } from '../src/jobs.mjs';
import { mergeJob, readPatch, removeWorktree, undoJob } from '../src/worktree.mjs';
import { currentVersion } from '../src/update-check.mjs';
import { formatTable, readHistory, summarize } from '../src/history.mjs';
import { ensureTools, extendPath, runSetup } from '../src/setup.mjs';

// Tools installed a moment ago may not be on this shell's PATH yet.
extendPath();

const argv = process.argv.slice(2);
const flag = (name, def) => {
  const prefix = `--${name}=`;
  const eq = argv.findIndex((a) => a.startsWith(prefix));
  if (eq >= 0) {
    const v = argv[eq].slice(prefix.length);
    argv.splice(eq, 1);
    return v;
  }
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return def;
  const v = argv[i + 1];
  if (v === undefined || v.startsWith('--')) fail(`Missing value for --${name}.`);
  argv.splice(i, 2);
  return v;
};
const has = (name) => {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return false;
  argv.splice(i, 1);
  return true;
};

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

function jobFlags(j) {
  const flags = [];
  if (j.merged) flags.push('merged');
  else if (j.discarded) flags.push('discarded');
  else if (j.worktree && j.patch) flags.push('isolated');
  if (j.review) flags.push(`review:${j.review.verdict || j.review.status || '?'}`);
  return flags;
}

function requireJob(id, usage) {
  if (!id) fail(`Usage: ${usage}`);
  const job = readJob(id);
  if (!job) fail(`Job not found: ${id}`);
  return job;
}

function showJob(job) {
  const flags = jobFlags(job);
  const dur =
    job.startedAt && job.finishedAt
      ? `${((Date.parse(job.finishedAt) - Date.parse(job.startedAt)) / 1000).toFixed(1)}s`
      : '-';
  console.log(`id:      ${job.id}`);
  console.log(`agent:   ${job.agent || '-'}${job.label ? ` (${job.label})` : ''}`);
  console.log(`account: ${job.profile || '-'}`);
  console.log(`status:  ${job.status || '-'}${flags.length ? ` [${flags.join(', ')}]` : ''}`);
  console.log(`mode:    ${job.mode || '-'}`);
  console.log(`model:   ${job.model || '-'}`);
  console.log(`times:   created ${job.createdAt || '-'} | started ${job.startedAt || '-'} | finished ${job.finishedAt || '-'} (${dur})`);
  console.log(`tokens:  ${job.tokens || 0} (${job.cachedTokens || 0} cached)`);
  console.log(`branch:  ${job.worktree?.branch || '-'}${job.worktree?.base ? ` (base ${job.worktree.base})` : ''}`);
  if (job.outsideAllowed?.length) console.log(`outside: ${job.outsideAllowed.join(', ')}`);
  if (job.error) console.log(`error:   ${job.error}`);

  if (job.files?.length) {
    console.log('\nfiles:');
    for (const f of job.files) console.log(`  ${f.path} (+${f.added ?? 0}/-${f.deleted ?? 0})`);
  }

  if (job.check) {
    const c = job.check;
    console.log(`\ncheck:   ${c.ok ? 'PASS' : 'FAIL'} (exit ${c.code ?? '-'}, ${c.durationMs ?? 0}ms)${c.command ? `  ${c.command}` : ''}`);
    if (!c.ok && c.output) {
      const tail = c.output.trimEnd().split(/\r?\n/).slice(-30).join('\n');
      console.log(tail);
    }
  }

  if (job.review) {
    console.log(`\nreview:  ${job.review.verdict || job.review.status || '-'}${job.review.jobId ? ` (job ${job.review.jobId})` : ''}`);
    if (job.review.text) console.log(job.review.text);
  }

  if (job.response) {
    console.log('\n--- response ---');
    console.log(job.response.slice(0, 3000));
  }

  const patch = readPatch(job, 200000);
  if (patch) {
    console.log('\n--- diff ---');
    console.log(patch);
  }
}

const cmd = argv[0];

try {
  if (cmd === 'version' || cmd === '--version' || cmd === '-v') {
    console.log(currentVersion());
  } else if (cmd === 'setup') {
    runSetup();
  } else if (cmd === 'login' && argv[1] === 'claude') {
    ensureTools();
    console.log('Starting Claude Code. Type /login, finish sign-in, then /exit to come back.\n');
    spawnSync('claude', [], { stdio: 'inherit' });
  } else if (cmd === 'accounts') {
    if (['add', 'login'].includes(argv[1])) ensureTools();
    const role = flag('role');
    const max = flag('max');
    const [, action, pname] = argv;
    if (!action || action === 'list') {
      const ps = listProfiles();
      if (!ps.length) console.log('No accounts yet. Add one: jarmana accounts add acct1');
      for (const p of ps)
        console.log(`${p.signedIn ? '●' : '○'} ${p.name.padEnd(16)} ${String(p.email || '-').padEnd(32)} ${p.maxConcurrent || 1} agent(s) at once`);
    } else if (action === 'add') {
      if (!pname) fail('Usage: jarmana accounts add <name> [--max N]');
      addProfile(pname, { role: role || '', maxConcurrent: max ? Number(max) : 1 });
    } else if (action === 'login') {
      if (!pname) fail('Usage: jarmana accounts login <name>');
      loginProfile(pname);
    } else if (action === 'set') {
      if (!pname) fail('Usage: jarmana accounts set <name> --max N');
      const patch = {};
      if (role !== undefined) patch.role = role;
      if (max !== undefined) patch.maxConcurrent = Number(max);
      console.log(updateProfile(pname, patch));
    } else if (action === 'remove') {
      if (!pname) fail('Usage: jarmana accounts remove <name>');
      removeProfile(pname);
      console.log(`Removed account "${pname}" and its saved sign-in.`);
    } else fail(`Unknown accounts command "${action}".`);
  } else if (cmd === 'jobs') {
    const force = has('force');
    const [, action, id] = argv;
    if (!action || action === 'list') {
      for (const j of listJobs().slice(-30)) {
        const fl = jobFlags(j).join(',') || '-';
        console.log(`${String(j.status || '-').padEnd(7)} ${j.id}  ${String(j.profile || '-').padEnd(14)} ${fl.padEnd(20)} ${j.label || ''}`);
      }
    } else if (action === 'show') {
      showJob(requireJob(id, 'jarmana jobs show <id>'));
    } else if (action === 'merge') {
      const job = requireJob(id, 'jarmana jobs merge <id> [--force]');
      if (job.merged) fail(`Job ${id} is already merged.`);
      if (job.discarded) fail(`Job ${id} was discarded.`);
      if (!job.worktree || !job.patch) fail(`Job ${id} has no isolated patch to merge.`);
      if (job.outsideAllowed?.length && !force)
        fail(`Job ${id} touched files outside allowed paths (${job.outsideAllowed.join(', ')}). Pass --force to merge anyway.`);
      const res = mergeJob(job, { force });
      if (!res.ok) {
        const extra = res.conflicts?.length ? `\nConflicts: ${res.conflicts.join(', ')}` : '';
        fail(`${res.message || 'Merge failed.'}${extra}`);
      }
      job.merged = true;
      job.mergedAt = new Date().toISOString();
      removeWorktree(job);
      if (job.worktree) job.worktree.dir = null;
      writeJob(job);
      console.log(res.message || `Merged ${id}.`);
    } else if (action === 'discard') {
      const job = requireJob(id, 'jarmana jobs discard <id>');
      if (job.merged) fail(`Job ${id} is already merged; use "jarmana jobs undo ${id}" instead.`);
      if (job.discarded) fail(`Job ${id} is already discarded.`);
      removeWorktree(job);
      if (job.worktree) job.worktree.dir = null;
      job.discarded = true;
      writeJob(job);
      console.log(`Discarded ${id}.`);
    } else if (action === 'undo') {
      const job = requireJob(id, 'jarmana jobs undo <id>');
      if (!job.merged) fail(`Job ${id} is not merged.`);
      const res = undoJob(job);
      if (!res.ok) fail(res.message || 'Undo failed.');
      job.merged = false;
      job.undoneAt = new Date().toISOString();
      writeJob(job);
      console.log(res.message || `Undid ${id}.`);
    } else fail(`Unknown jobs command "${action}".`);
  } else if (cmd === 'stats') {
    const daysRaw = flag('days', '7');
    const by = flag('by', 'account');
    const days = Number(daysRaw);
    if (!Number.isInteger(days) || days <= 0) fail('--days must be a positive integer.');
    if (!['account', 'day', 'model'].includes(by)) fail('--by must be account, day, or model.');
    const entries = readHistory({ sinceMs: Date.now() - days * 86400000 });
    if (!entries.length) {
      console.log(`No Gemini tasks in the last ${days} days.`);
    } else {
      const label = by === 'day' ? 'DAY' : by === 'model' ? 'MODEL' : 'ACCOUNT';
      console.log(formatTable(summarize(entries, by), label));
    }
  } else if (cmd === 'init') {
    const cwd = resolve(flag('cwd', process.cwd()));
    const force = has('force');
    const mcp = has('mcp');
    const dryRun = has('dry-run');
    const { runInit } = await import('../src/init.mjs');
    const res = runInit(cwd, { force, mcp, dryRun });
    if (dryRun) {
      console.log('Dry run: nothing was written.');
    } else {
      for (const p of res.written) console.log(`  wrote ${p}`);
    }
    for (const s of res.skipped) console.log(`  skipped ${s}`);
    console.log('\nConfig:');
    console.log(JSON.stringify(res.config, null, 2));
    if (res.notes.length) {
      console.log('\nNotes:');
      for (const n of res.notes) console.log(`  - ${n}`);
    }
  } else {
    // Everything else goes to Claude Code unchanged.
    const cwd = resolve(flag('cwd', process.cwd()));
    const plain = has('plain');
    // Jarmana does not start without Claude Code and Antigravity CLI: install whichever is missing.
    ensureTools();
    const { launchClaude } = await import('../src/launch.mjs');
    // Exit as soon as Claude Code does (an open stdin handle would otherwise keep Jarmana alive).
    process.exit(await launchClaude({ cwd, claudeArgs: argv, plain }));
  }
} catch (e) {
  fail(e.message);
}

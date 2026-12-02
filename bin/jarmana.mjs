#!/usr/bin/env node
// Jarmana: the real Claude Code (Opus) with Gemini subagents on named Antigravity accounts.
//
//   jarmana [--cwd <project>] [--plain] [any claude args]   start Claude Code inside Jarmana (--plain: no pinned header)
//                                                 e.g. jarmana --continue, jarmana --model sonnet, jarmana "fix the bug"
//   jarmana setup                                 install Claude Code and Antigravity CLI if missing
//   jarmana login claude                          sign Claude Code in
//   jarmana accounts                              list Antigravity accounts
//   jarmana accounts add <name> [--max 1]        (an Antigravity account for the agent pool)
//   jarmana accounts login <name>                 sign an account in again
//   jarmana accounts set <name> --max N          (agents at once on that account)
//   jarmana accounts remove <name>
//   jarmana jobs                                  list recent Gemini tasks

import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { addProfile, listProfiles, loginProfile, removeProfile, updateProfile } from '../src/profiles.mjs';
import { listJobs } from '../src/jobs.mjs';
import { ensureTools, extendPath, runSetup } from '../src/setup.mjs';

// Tools installed a moment ago may not be on this shell's PATH yet.
extendPath();

const argv = process.argv.slice(2);
const flag = (name, def) => {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return def;
  const v = argv[i + 1];
  argv.splice(i, 2);
  return v;
};

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

const cmd = argv[0];

try {
  if (cmd === 'setup') {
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
    for (const j of listJobs().slice(-30))
      console.log(`${j.status.padEnd(7)} ${j.id}  ${j.profile.padEnd(14)} ${j.label}`);
  } else {
    // Everything else goes to Claude Code unchanged.
    const cwd = resolve(flag('cwd', process.cwd()));
    const plainAt = argv.indexOf('--plain');
    if (plainAt >= 0) argv.splice(plainAt, 1);
    // Jarmana does not start without Claude Code and Antigravity CLI: install whichever is missing.
    ensureTools();
    const { launchClaude } = await import('../src/launch.mjs');
    // Exit as soon as Claude Code does (an open stdin handle would otherwise keep Jarmana alive).
    process.exit(await launchClaude({ cwd, claudeArgs: argv, plain: plainAt >= 0 }));
  }
} catch (e) {
  fail(e.message);
}

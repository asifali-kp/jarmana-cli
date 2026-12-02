// Reads an account's real Google quota from agy's interactive /usage screen (no model call, no tokens).
//
// agy shows, per model group: "Five Hour Limit Remaining … NN.NN% / Refreshes in 3h 46m" and the same for the
// weekly limit. agy only reaches that screen after its first-run Terms/data-use screen has been completed for the
// account. Jarmana NEVER answers that screen: it reports status "setup" and the user completes it (Ctrl+Q G).
//
// Reliability:
// - Every check runs in its own short-lived Node process (src/quota-check.mjs) with a fresh pseudo-terminal, and the
//   whole process tree is force-killed on timeout. A long-running Jarmana window therefore cannot degrade the check.
// - A failed check never wipes a good reading: the last numbers are kept and marked stale, with the error beside them.
// - Reset times are stored as absolute timestamps, so a kept reading still counts down correctly.
// - One check per account at a time across all Jarmana windows (a lock file in the account's folder).
// - A failed check saves agy's screen in quota.json ("screen") so the cause can be seen.

import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, openSync, closeSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getProfile, profileDir, profileEnv, resolveBin, updateProfile } from './profiles.mjs';

const require = createRequire(import.meta.url);
const SRC = dirname(fileURLToPath(import.meta.url));

/** Hard limit for one check, worker process included. The worker's own deadline is shorter. */
const CHECK_TIMEOUT_MS = 70_000;
const WORKER_DEADLINE_MS = 55_000;
/** A lock older than this belongs to a check that died; it is taken over. */
const LOCK_STALE_MS = CHECK_TIMEOUT_MS + 15_000;

const quotaPath = (name) => join(profileDir(name), 'quota.json');
const lockPath = (name) => join(profileDir(name), 'quota.lock');

export function readQuota(name) {
  try {
    return existsSync(quotaPath(name)) ? JSON.parse(readFileSync(quotaPath(name), 'utf8')) : null;
  } catch {
    return null;
  }
}

function writeQuota(name, rec) {
  try {
    const f = quotaPath(name);
    const tmp = `${f}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(rec, null, 2));
    renameSync(tmp, f); // atomic: readers never see a half-written file
  } catch {
    /* profile was deleted meanwhile */
  }
}

/** True once the user has completed agy's first-run screens for this account (agy's own record). */
export function onboardingComplete(name) {
  try {
    const f = join(profileDir(name), 'home', '.gemini', 'antigravity-cli', 'cache', 'onboarding.json');
    const o = JSON.parse(readFileSync(f, 'utf8'));
    return !!(o.onboardingComplete || o.consumerOnboardingComplete || o.enterpriseOnboardingComplete);
  } catch {
    return false;
  }
}

/**
 * An empty folder of Jarmana's own where agy is opened to read /usage. agy asks "Do you trust the contents of this
 * project?" for any folder not in its trustedWorkspaces; the project folder usually isn't, so the check would stall
 * on that prompt. This folder holds nothing, so Jarmana lists it as trusted in the account's own agy settings.
 */
function usageWorkspace(name) {
  const dir = join(profileDir(name), 'usage-check');
  mkdirSync(dir, { recursive: true });
  const f = join(profileDir(name), 'home', '.gemini', 'antigravity-cli', 'settings.json');
  try {
    const s = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : {};
    const list = Array.isArray(s.trustedWorkspaces) ? s.trustedWorkspaces : [];
    const same = (p) => (process.platform === 'win32' ? p.toLowerCase() === dir.toLowerCase() : p === dir);
    if (!list.some(same)) {
      s.trustedWorkspaces = [...list, dir];
      mkdirSync(dirname(f), { recursive: true });
      writeFileSync(f, JSON.stringify(s, null, 2));
    }
  } catch {
    /* unreadable settings: leave them alone; the trust prompt is then reported below */
  }
  return dir;
}

/** "6d 1h 29m" / "3h 41m" / "45m" / "30s" → milliseconds, or null. */
export function durationMs(text) {
  if (!text) return null;
  let ms = 0;
  let any = false;
  for (const [, n, u] of text.matchAll(/(\d+)\s*([dhms])/g)) {
    any = true;
    ms += Number(n) * { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1000 }[u];
  }
  return any ? ms : null;
}

function grab(text, label, now) {
  const i = text.indexOf(label);
  if (i < 0) return null;
  const rest = text.slice(i, i + 600);
  const pct = rest.match(/([\d.]+)\s*%/);
  const r = rest.match(/Refreshes in ([^\n]+)/);
  const resets = r ? r[1].trim() : null;
  const ms = durationMs(resets);
  return {
    pct: pct ? Number.parseFloat(pct[1]) : null,
    resets,
    resetsAt: ms != null ? new Date(now + ms).toISOString() : null,
  };
}

export function parseUsage(text, now = Date.now()) {
  const acct = text.match(/(\S+@\S+)\s+\(([^)]+)\)/);
  const group = (text.match(/\n\s*([A-Z][A-Z ]+MODELS)\s*\n/) || [])[1] || null;
  return {
    email: acct ? acct[1] : null,
    tier: acct ? acct[2] : null,
    group,
    fiveHour: grab(text, 'Five Hour Limit Remaining', now),
    weekly: grab(text, 'Weekly Limit Remaining', now),
  };
}

/** Time left until an absolute reset, compact ("3h41m"); falls back to the text agy showed. */
export function resetLeft(limit, now = Date.now()) {
  if (!limit) return '';
  if (!limit.resetsAt) return (limit.resets || '').replace(/\s+/g, '');
  const s = Math.max(0, Math.round((Date.parse(limit.resetsAt) - now) / 1000));
  if (s === 0) return 'now';
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return d ? `${d}d${h}h${m}m` : h ? `${h}h${m}m` : `${m || 1}m`;
}

/**
 * The check itself: open agy in a pseudo-terminal, run /usage, read the numbers, close agy.
 * Runs inside the short-lived worker process (src/quota-check.mjs), never in the Jarmana window's process.
 * Resolves with {status: 'ok'|'setup'|'signed-out'|'error', …}. Never writes quota.json.
 */
export function checkUsageHere(name) {
  const pty = require('@lydell/node-pty');
  const { Terminal } = require('@xterm/headless');
  const cols = 120;
  const rows = 60;
  return new Promise((resolve) => {
    if (!getProfile(name)) return resolve({ status: 'error', error: 'no such account' });
    // agy records whether its first-run screens were completed; if not, don't even open it.
    if (!onboardingComplete(name)) return resolve({ status: 'setup' });
    const term = new Terminal({ cols, rows, scrollback: 500, allowProposedApi: true });
    let child;
    try {
      child = pty.spawn(resolveBin('agy'), [], { name: 'xterm-256color', cols, rows, cwd: usageWorkspace(name), env: profileEnv(name) });
    } catch (e) {
      return resolve({ status: 'error', error: `could not start agy: ${e.message}` });
    }
    let exited = false;
    child.onData((d) => term.write(d));
    child.onExit(() => {
      exited = true;
    });
    // agy may query the terminal (cursor position, colours); the emulator answers like a real terminal would.
    term.onData((d) => {
      if (!exited) child.write(d);
    });

    /** Whole buffer, scrollback included, so nothing is missed if /usage pushes lines off the visible screen. */
    const screen = () => {
      const b = term.buffer.active;
      const out = [];
      for (let y = 0; y < b.length; y++) out.push(b.getLine(y)?.translateToString(true) || '');
      return out.join('\n');
    };
    const tail = (s) => s.split('\n').filter((l) => l.trim()).slice(-40);

    let done = false;
    const finish = (q) => {
      if (done) return;
      done = true;
      clearInterval(iv);
      try {
        child.kill();
      } catch {
        /* already gone */
      }
      term.dispose();
      resolve(q);
    };

    const t0 = Date.now();
    let headerAt = 0; // first time agy's header was on screen
    let last = '';
    let stablePolls = 0;
    let sentAt = 0;
    let sends = 0;
    let seenAt = 0;
    const send = () => {
      sends++;
      sentAt = Date.now();
      seenAt = 0;
      // Esc first clears anything half-typed or an open panel; then type the command and submit it.
      child.write('\x1b');
      setTimeout(() => !done && child.write('/usage'), 250);
      setTimeout(() => !done && child.write('\r'), 900);
    };

    const iv = setInterval(() => {
      const s = screen();
      stablePolls = s === last ? stablePolls + 1 : 0;
      last = s;
      if (exited && !done) {
        const u = parseUsage(s);
        return finish(u.fiveHour || u.weekly ? { status: 'ok', ...u } : { status: 'error', error: 'agy exited early', screen: tail(s) });
      }
      if (!sentAt) {
        // Never type anything into agy's first-run Terms / data-use screen: that is the user's decision.
        if (/Terms of Service|Privacy Policy|I agree|Data Use/i.test(s)) return finish({ status: 'setup' });
        if (/Do you trust the contents of this/i.test(s)) return finish({ status: 'error', error: 'agy asks to trust a folder (Ctrl+Q G)', screen: tail(s) });
        if (/Please visit the URL|Authentication required|not logged in/i.test(s)) return finish({ status: 'signed-out' });
        if (/Antigravity CLI \d+\.\d+/.test(s) && !headerAt) headerAt = Date.now();
        // Ready: header drawn, a prompt line visible, and the screen has stopped changing (~1.2 s).
        const prompt = /^\s*[>❯›]/m.test(s);
        if (headerAt && ((prompt && stablePolls >= 3) || Date.now() - headerAt > 12_000)) return send();
        if (Date.now() - t0 > 35_000)
          return finish({ status: 'error', error: headerAt ? 'agy did not reach its prompt' : 'agy did not start', screen: tail(s) });
        return;
      }
      const complete = (s.match(/Refreshes in/g) || []).length >= 2;
      if (complete && !seenAt) seenAt = Date.now();
      if (seenAt && Date.now() - seenAt > 700) {
        const u = parseUsage(s);
        return finish(u.fiveHour || u.weekly ? { status: 'ok', ...u } : { status: 'error', error: 'could not read /usage', screen: tail(s) });
      }
      // No usage panel yet: the keystrokes may have been swallowed while agy was still busy. Try once more.
      if (!seenAt && Date.now() - sentAt > 10_000) {
        if (sends < 2) return send();
        const u = parseUsage(s);
        return finish(u.fiveHour || u.weekly ? { status: 'ok', ...u } : { status: 'error', error: '/usage did not open', screen: tail(s) });
      }
      if (Date.now() - t0 > WORKER_DEADLINE_MS) finish({ status: 'error', error: 'usage check timed out', screen: tail(s) });
    }, 400);
  });
}

// ---------- cross-window lock ----------

function takeLock(name) {
  const f = lockPath(name);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      closeSync(openSync(f, 'wx'));
      writeFileSync(f, JSON.stringify({ pid: process.pid, at: Date.now() }));
      return true;
    } catch {
      try {
        if (Date.now() - statSync(f).mtimeMs > LOCK_STALE_MS) unlinkSync(f); // a crashed check left it behind
        else return false;
      } catch {
        /* vanished meanwhile: retry */
      }
    }
  }
  return false;
}

function dropLock(name) {
  try {
    unlinkSync(lockPath(name));
  } catch {
    /* already gone */
  }
}

/** Kill a process and everything it started (agy and agy's language server included). */
function killTree(pid) {
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    else process.kill(-pid, 'SIGKILL');
  } catch {
    /* already gone */
  }
}

/** Run checkUsageHere(name) in a separate, short-lived Node process. */
function runWorker(name) {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    const child = spawn(process.execPath, [join(SRC, 'quota-check.mjs'), name], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32', // own process group, so the whole tree can be killed
    });
    let settled = false;
    const settle = (r) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // On Windows a process that has closed a pseudo-terminal can linger instead of exiting. The result is all we
      // need, so the worker and everything it started (agy, agy's language server) are always killed here.
      killTree(child.pid);
      resolve(r);
    };
    const timer = setTimeout(() => settle({ status: 'error', error: 'usage check timed out' }), CHECK_TIMEOUT_MS);
    child.stdout.on('data', (d) => {
      out += d;
      // The worker prints exactly one JSON line: take it the moment it is complete.
      const nl = out.indexOf('\n');
      if (nl < 0) return;
      try {
        settle(JSON.parse(out.slice(0, nl)));
      } catch {
        settle({ status: 'error', error: 'usage check returned unreadable output' });
      }
    });
    child.stderr.on('data', (d) => (err += d));
    child.on('error', (e) => settle({ status: 'error', error: `could not start the usage check: ${e.message}` }));
    child.on('close', () => settle({ status: 'error', error: (err.trim().split('\n').pop() || 'usage check failed').slice(0, 160) }));
  });
}

/**
 * Check this account's usage now and store the result. Resolves with the stored record:
 *   {status: 'ok', fiveHour, weekly, email, tier, group, at, checkedAt, stale?, lastError?, failures}
 *   {status: 'setup' | 'signed-out' | 'error', error?, at, checkedAt, failures}
 * `at` is when the numbers were read; `checkedAt` is the latest attempt. A failure after a good reading keeps the
 * numbers (stale: true) instead of replacing them with an error.
 */
export async function refreshQuota(name) {
  if (!getProfile(name)) return null;
  if (!onboardingComplete(name)) {
    const now = new Date().toISOString();
    const rec = { status: 'setup', at: now, checkedAt: now, failures: 0 };
    writeQuota(name, rec);
    return rec;
  }
  if (!takeLock(name)) {
    // Another Jarmana window is checking this account right now: wait for its result instead of checking twice.
    const until = Date.now() + LOCK_STALE_MS;
    while (existsSync(lockPath(name)) && Date.now() < until) await new Promise((r) => setTimeout(r, 1000));
    return readQuota(name);
  }
  try {
    const q = await runWorker(name);
    const now = new Date().toISOString();
    const prev = readQuota(name);
    let rec;
    if (q.status === 'ok') {
      rec = { status: 'ok', email: q.email, tier: q.tier, group: q.group, fiveHour: q.fiveHour, weekly: q.weekly, at: now, checkedAt: now, failures: 0 };
      if (q.email && !getProfile(name)?.email) updateProfile(name, { email: q.email });
    } else if (q.status === 'setup' || q.status === 'signed-out') {
      rec = { status: q.status, at: now, checkedAt: now, failures: 0 };
    } else {
      const failures = (prev?.failures || 0) + 1;
      const hasNumbers = prev && (prev.fiveHour || prev.weekly) && prev.status === 'ok';
      rec = hasNumbers
        ? { ...prev, stale: true, lastError: q.error, screen: q.screen, checkedAt: now, failures }
        : { status: 'error', error: q.error, screen: q.screen, at: now, checkedAt: now, failures };
    }
    writeQuota(name, rec);
    return rec;
  } finally {
    dropLock(name);
  }
}

// Reads an account's real Google quota from agy's interactive /usage screen (no model call, no tokens).
//
// agy shows, per model group: "Five Hour Limit Remaining … NN.NN% / Refreshes in 3h 46m" and the same for the
// weekly limit. agy only reaches that screen after its first-run Terms/data-use screen has been completed for the
// account. Jarmana NEVER answers that screen: it reports status "setup" and the user completes it (Ctrl+Q G).

import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { getProfile, profileDir, profileEnv, resolveBin, updateProfile } from './profiles.mjs';

const require = createRequire(import.meta.url);

const quotaPath = (name) => join(profileDir(name), 'quota.json');

export function readQuota(name) {
  try {
    return existsSync(quotaPath(name)) ? JSON.parse(readFileSync(quotaPath(name), 'utf8')) : null;
  } catch {
    return null;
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

function grab(text, label) {
  const i = text.indexOf(label);
  if (i < 0) return null;
  const rest = text.slice(i, i + 600);
  const pct = rest.match(/([\d.]+)%/);
  const r = rest.match(/Refreshes in ([^\n]+)/);
  return { pct: pct ? Number.parseFloat(pct[1]) : null, resets: r ? r[1].trim() : null };
}

export function parseUsage(text) {
  const acct = text.match(/(\S+@\S+)\s+\(([^)]+)\)/);
  const group = (text.match(/\n\s*([A-Z][A-Z ]+MODELS)\s*\n/) || [])[1] || null;
  return {
    email: acct ? acct[1] : null,
    tier: acct ? acct[2] : null,
    group,
    fiveHour: grab(text, 'Five Hour Limit Remaining'),
    weekly: grab(text, 'Weekly Limit Remaining'),
  };
}

/**
 * Open agy interactively for this account in a hidden terminal, run /usage, read the numbers, close it.
 * Runs in usageWorkspace(name), never the project folder. Resolves with the stored quota record: {status: 'ok'|'setup'|'signed-out'|'error', …, at}.
 */
export function refreshQuota(name) {
  const pty = require('@lydell/node-pty');
  const { Terminal } = require('@xterm/headless');
  const cols = 120;
  const rows = 60;
  return new Promise((resolve) => {
    if (!getProfile(name)) return resolve(null);
    // agy records whether its first-run screens were completed; if not, don't even open it.
    if (!onboardingComplete(name)) return resolve(save({ status: 'setup' }));
    const term = new Terminal({ cols, rows, allowProposedApi: true });
    let child;
    try {
      child = pty.spawn(resolveBin('agy'), [], { name: 'xterm-256color', cols, rows, cwd: usageWorkspace(name), env: profileEnv(name) });
    } catch (e) {
      return resolve(save({ status: 'error', error: e.message }));
    }
    child.onData((d) => term.write(d));
    term.onData((d) => child.write(d));

    const screen = () => {
      const b = term.buffer.active;
      const out = [];
      for (let y = 0; y < rows; y++) out.push(b.getLine(b.viewportY + y)?.translateToString(true) || '');
      return out.join('\n');
    };
    function save(q) {
      const rec = { ...q, at: new Date().toISOString() };
      try {
        writeFileSync(quotaPath(name), JSON.stringify(rec, null, 2));
      } catch {
        /* profile was deleted meanwhile */
      }
      return rec;
    }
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
      const rec = save(q);
      if (q.email && !getProfile(name)?.email) updateProfile(name, { email: q.email });
      resolve(rec);
    };

    const t0 = Date.now();
    let sentAt = 0;
    let seenAt = 0;
    let readyPolls = 0;
    const iv = setInterval(() => {
      const s = screen();
      if (!sentAt) {
        // Never type anything into agy's first-run Terms / data-use screen: that is the user's decision.
        // Its checkbox line ("> [x] Yes, I agree … Antigravity CLI") must not be mistaken for the prompt.
        if (/Terms of Service|Privacy Policy|I agree|Data Use/i.test(s)) return finish({ status: 'setup' });
        if (/Do you trust the contents of this/i.test(s)) return finish({ status: 'error', error: 'agy asks to trust a folder (Ctrl+Q G)' });
        if (/Please visit the URL|Authentication required|not logged in/i.test(s)) return finish({ status: 'signed-out' });
        // Ready = version header + an EMPTY prompt line, seen on two polls in a row.
        const ready = /Antigravity CLI \d+\.\d+/.test(s) && /^\s*>\s*$/m.test(s);
        readyPolls = ready ? readyPolls + 1 : 0;
        if (readyPolls >= 2) {
          sentAt = Date.now();
          child.write('/usage');
          setTimeout(() => child.write('\r'), 600);
          return;
        }
        if (Date.now() - t0 > 30000) return finish({ status: 'error', error: 'agy did not reach its prompt (try Ctrl+Q G agy setup)' });
        return;
      }
      const complete = (s.match(/Refreshes in/g) || []).length >= 2;
      if (complete && !seenAt) seenAt = Date.now();
      if ((seenAt && Date.now() - seenAt > 700) || Date.now() - sentAt > 15000) {
        const u = parseUsage(s);
        finish(u.fiveHour || u.weekly ? { status: 'ok', ...u } : { status: 'error', error: 'could not read /usage', ...u });
      }
    }, 400);
  });
}

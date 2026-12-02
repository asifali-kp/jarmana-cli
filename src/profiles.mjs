// Antigravity account profiles.
//
// agy normally keeps its login in the OS keyring under one shared entry, so every agy process uses the same
// account. With AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1 it stores the token under ~/.gemini instead, so giving each
// profile its own home folder gives each profile its own, separate login.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PROFILES_DIR, ensureDirs } from './paths.mjs';

const NAME_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

export function profileDir(name) {
  return join(PROFILES_DIR, name);
}

function metaPath(name) {
  return join(profileDir(name), 'profile.json');
}

/** Environment for running agy as this profile's account. */
export function profileEnv(name) {
  const home = join(profileDir(name), 'home');
  return {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1',
  };
}

export function listProfiles() {
  ensureDirs();
  return readdirSync(PROFILES_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(metaPath(d.name)))
    .map((d) => JSON.parse(readFileSync(metaPath(d.name), 'utf8')));
}

export function getProfile(name) {
  if (!existsSync(metaPath(name))) return null;
  return JSON.parse(readFileSync(metaPath(name), 'utf8'));
}

function saveProfile(p) {
  writeFileSync(metaPath(p.name), JSON.stringify(p, null, 2));
}

/**
 * Create a profile and sign it in. agy prints a Google sign-in URL; the user opens it and pastes the code
 * back into this same terminal (stdio is inherited, so the code never passes through Claude).
 */
export function addProfile(name, { role = '', maxConcurrent = 1 } = {}) {
  if (!NAME_RE.test(name)) throw new Error('Profile name: lowercase letters, digits and dashes, max 32 chars.');
  ensureDirs();
  if (getProfile(name)) throw new Error(`Profile "${name}" already exists. Use "jarmana accounts login ${name}" to sign in again.`);
  mkdirSync(join(profileDir(name), 'home'), { recursive: true });
  saveProfile({ name, role, maxConcurrent, email: null, createdAt: new Date().toISOString() });
  return loginProfile(name);
}

export function loginProfile(name) {
  const p = getProfile(name);
  if (!p) throw new Error(`No profile "${name}".`);
  console.log(`\nSigning in profile "${name}". Open the URL agy prints, sign in with the Google account for this`);
  console.log('profile, then paste the code here in this terminal (not into a chat).\n');
  const r = spawnSync(
    'agy',
    ['-p', 'Reply with the single word OK.', '--mode', 'plan', '--output-format', 'json', '--print-timeout', '300s'],
    { env: profileEnv(name), stdio: ['inherit', 'pipe', 'inherit'], encoding: 'utf8' },
  );
  const ok = /"status"\s*:\s*"SUCCESS"/.test(r.stdout || '');
  p.email = readEmail(name) || p.email;
  p.signedIn = ok;
  p.lastLoginAt = new Date().toISOString();
  saveProfile(p);
  console.log(ok ? `\nProfile "${name}" signed in${p.email ? ` as ${p.email}` : ''}.` : '\nSign-in did not complete.');
  return p;
}

/** agy logs the signed-in email; read it from the profile's own log. */
function readEmail(name) {
  const log = join(profileDir(name), 'home', '.gemini', 'antigravity-cli', 'cli.log');
  if (!existsSync(log)) return null;
  const m = [...readFileSync(log, 'utf8').matchAll(/authenticated successfully as (\S+)/g)].pop();
  return m ? m[1] : null;
}

export function updateProfile(name, patch) {
  const p = getProfile(name);
  if (!p) throw new Error(`No profile "${name}".`);
  Object.assign(p, patch);
  saveProfile(p);
  return p;
}

export function removeProfile(name) {
  if (!getProfile(name)) throw new Error(`No profile "${name}".`);
  rmSync(profileDir(name), { recursive: true, force: true });
}

// ---------- used by the in-app agent manager ----------

/** Create an account profile without signing it in. */
export function createProfile(name, { role = '', maxConcurrent = 1 } = {}) {
  if (!NAME_RE.test(name)) throw new Error('Name: lowercase letters, digits and dashes (max 32).');
  ensureDirs();
  if (getProfile(name)) throw new Error(`"${name}" already exists.`);
  mkdirSync(join(profileDir(name), 'home'), { recursive: true });
  const p = { name, role, maxConcurrent, email: null, signedIn: false, createdAt: new Date().toISOString() };
  saveProfile(p);
  return p;
}

/** Full path of a command (ConPTY on Windows needs it). */
export function resolveBin(cmd) {
  const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', [cmd], { encoding: 'utf8' });
  const lines = (r.stdout || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const exe = lines.find((l) => /\.exe$/i.test(l)) || lines[0];
  return exe && existsSync(exe) ? exe : cmd;
}

/**
 * Sign a profile in from inside Jarmana. agy only accepts the pasted code from a terminal, so it runs in a
 * pseudo-terminal: onUrl(url) fires with the Google sign-in link, submitCode(code) types the code into agy,
 * onDone({ok, email, error}) fires at the end.
 */
export async function startLogin(name, { onUrl, onDone }) {
  const p = getProfile(name);
  if (!p) throw new Error(`No profile "${name}".`);
  const { createRequire } = await import('node:module');
  const pty = createRequire(import.meta.url)('@lydell/node-pty');
  const child = pty.spawn(
    resolveBin('agy'),
    ['-p', 'Reply with the single word OK.', '--mode', 'plan', '--output-format', 'json', '--print-timeout', '600s'],
    // Very wide so the long sign-in URL is never wrapped by the terminal.
    { name: 'xterm-256color', cols: 1000, rows: 30, cwd: profileDir(name), env: profileEnv(name) },
  );
  let out = '';
  let urlSent = false;
  let finished = false;
  child.onData((d) => {
    out += d;
    const plain = out.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\x1b\][^\x07]*\x07/g, '');
    const m = plain.match(/https:\/\/accounts\.google\.com\/[^\s"']+/);
    if (m && !urlSent) {
      urlSent = true;
      onUrl?.(m[0]);
    }
  });
  child.onExit(() => {
    if (finished) return;
    finished = true;
    const plain = out.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
    const ok = /"status"\s*:\s*"SUCCESS"/.test(plain) && !/not logged in/i.test(plain);
    const email = readEmail(name);
    updateProfile(name, { signedIn: ok, email: email || p.email, lastLoginAt: new Date().toISOString() });
    onDone?.({ ok, email, error: ok ? null : (plain.match(/error[^\n]*/i) || ['Sign-in did not complete'])[0].trim().slice(0, 120) });
  });
  return {
    submitCode: (code) => child.write(code.trim() + '\r'),
    cancel: () => {
      try {
        child.kill();
      } catch {
        /* already gone */
      }
    },
  };
}

/** Open a URL in the default browser and copy it to the clipboard (best effort). */
export function openUrl(url) {
  try {
    if (process.platform === 'win32') {
      spawnSync('rundll32', ['url.dll,FileProtocolHandler', url], { stdio: 'ignore' });
      spawnSync('clip', [], { input: url, stdio: ['pipe', 'ignore', 'ignore'] });
    } else if (process.platform === 'darwin') {
      spawnSync('open', [url], { stdio: 'ignore' });
      spawnSync('pbcopy', [], { input: url, stdio: ['pipe', 'ignore', 'ignore'] });
    } else {
      spawnSync('xdg-open', [url], { stdio: 'ignore' });
    }
  } catch {
    /* the URL is also shown on screen */
  }
}

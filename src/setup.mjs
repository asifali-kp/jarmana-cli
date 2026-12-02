// Jarmana setup: makes sure Claude Code (`claude`) and Antigravity CLI (`agy`) are installed.
// Jarmana cannot run without both, so a missing one is installed with its official installer.
//
//   Claude Code:     https://claude.ai/install.sh | bash        (macOS, Linux)
//                    irm https://claude.ai/install.ps1 | iex     (Windows)
//   Antigravity CLI: https://antigravity.google/cli/install.sh | bash
//                    irm https://antigravity.google/cli/install.ps1 | iex

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { JARMANA_HOME, ensureDirs } from './paths.mjs';

const WIN = process.platform === 'win32';

export const TOOLS = [
  {
    cmd: 'claude',
    name: 'Claude Code',
    sh: 'https://claude.ai/install.sh',
    ps1: 'https://claude.ai/install.ps1',
  },
  {
    cmd: 'agy',
    name: 'Antigravity CLI',
    sh: 'https://antigravity.google/cli/install.sh',
    ps1: 'https://antigravity.google/cli/install.ps1',
  },
];

/** Folders the official installers put their binaries in. They may not be on PATH until a new shell opens. */
function installDirs() {
  const home = homedir();
  const dirs = [join(home, '.local', 'bin')];
  if (WIN) {
    const local = process.env.LOCALAPPDATA || join(home, 'AppData', 'Local');
    dirs.push(join(local, 'agy', 'bin'), join(local, 'Programs', 'agy'), join(home, '.claude', 'local'));
  } else {
    dirs.push(join(home, '.claude', 'local'), '/opt/homebrew/bin', '/usr/local/bin');
  }
  return dirs;
}

/** Add the installers' folders to this process's PATH, so tools installed a moment ago are found (and children inherit it). */
export function extendPath() {
  const key = WIN ? Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'Path' : 'PATH';
  const parts = (process.env[key] || '').split(delimiter).filter(Boolean);
  const norm = (p) => (WIN ? p.toLowerCase().replace(/[\\/]+$/, '') : p.replace(/\/+$/, ''));
  const have = new Set(parts.map(norm));
  for (const d of installDirs()) if (existsSync(d) && !have.has(norm(d))) parts.push(d);
  process.env[key] = parts.join(delimiter);
}

/** Path and version of a tool, or null if it isn't installed. */
export function findTool(cmd) {
  const r = spawnSync(WIN ? 'where' : 'which', [cmd], { encoding: 'utf8' });
  const lines = (r.stdout || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const path = (WIN && lines.find((l) => /\.(exe|cmd)$/i.test(l))) || lines[0];
  if (!path || !existsSync(path)) return null;
  const v = spawnSync(path, ['--version'], { encoding: 'utf8', timeout: 20000, shell: WIN && /\.cmd$/i.test(path) });
  const version = ((v.stdout || '') + (v.stderr || '')).trim().split(/\r?\n/)[0] || '?';
  return { path, version };
}

export function missingTools() {
  extendPath();
  return TOOLS.filter((t) => !findTool(t.cmd));
}

function hasCmd(cmd) {
  return spawnSync(WIN ? 'where' : 'which', [cmd], { stdio: 'ignore' }).status === 0;
}

/** Run a tool's official installer, showing its output. */
function runInstaller(tool) {
  console.log(`\n→ Installing ${tool.name} (${tool.cmd})…`);
  let r;
  if (WIN) {
    const shell = hasCmd('pwsh') ? 'pwsh' : 'powershell';
    r = spawnSync(
      shell,
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `irm ${tool.ps1} | iex`],
      { stdio: 'inherit' },
    );
  } else {
    const fetcher = hasCmd('curl') ? `curl -fsSL ${tool.sh}` : hasCmd('wget') ? `wget -qO- ${tool.sh}` : null;
    if (!fetcher) throw new Error('Installing needs curl or wget. Install one of them, then run: jarmana setup');
    r = spawnSync('bash', ['-c', `${fetcher} | bash`], { stdio: 'inherit' });
  }
  if (r.error) console.error(`  ${r.error.message}`);
  extendPath();
  return !!findTool(tool.cmd);
}

function manualHelp(tool) {
  return WIN ? `irm ${tool.ps1} | iex      (in PowerShell)` : `curl -fsSL ${tool.sh} | bash`;
}

/**
 * Install whatever is missing. Throws if a tool still can't be found afterwards,
 * because Jarmana does not start without both.
 */
export function ensureTools({ quiet = false } = {}) {
  const missing = missingTools();
  if (!missing.length) return true;
  console.log(
    `Jarmana needs ${missing.map((t) => t.name).join(' and ')}, which ${missing.length > 1 ? 'are' : 'is'} not installed. Installing now.`,
  );
  const failed = missing.filter((t) => !runInstaller(t));
  if (failed.length) {
    throw new Error(
      `Could not install ${failed.map((t) => t.name).join(' and ')}. Install by hand, open a new terminal, then run jarmana setup:\n` +
        failed.map((t) => `  ${t.name}: ${manualHelp(t)}`).join('\n'),
    );
  }
  if (!quiet) console.log('\n✓ Installed. If a new terminal can\'t find them, open a new one (the installers updated PATH).\n');
  return true;
}

const SETUP_FILE = () => join(JARMANA_HOME, 'setup.json');

export function readSetup() {
  try {
    return JSON.parse(readFileSync(SETUP_FILE(), 'utf8'));
  } catch {
    return null;
  }
}

/** `jarmana setup`: check Node, install Claude Code and Antigravity CLI, show what comes next. */
export function runSetup() {
  ensureDirs();
  console.log('Jarmana setup\n');
  const major = Number(process.versions.node.split('.')[0]);
  if (major < 20) throw new Error(`Jarmana needs Node.js 20 or newer (this is ${process.version}).`);
  console.log(`✓ Node.js ${process.version}`);

  ensureTools({ quiet: true });
  const found = {};
  for (const t of TOOLS) {
    const f = findTool(t.cmd);
    found[t.cmd] = f;
    console.log(`✓ ${t.name.padEnd(16)} ${f.version}   ${f.path}`);
  }
  writeFileSync(
    SETUP_FILE(),
    JSON.stringify({ at: new Date().toISOString(), platform: process.platform, node: process.version, tools: found }, null, 2),
  );

  console.log(`
Next:
  1. Open a new terminal (so PATH changes apply), go to a project folder and type:  jarmana
  2. Claude Code asks you to sign in the first time. Claude Code needs a paid Claude plan or an API key.
  3. Inside Jarmana press Ctrl+Q then N to add your Antigravity (Google) accounts.
     Then Ctrl+Q then G once per account to finish agy's first-run screens yourself.`);
}

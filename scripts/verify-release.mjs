// Release gate runner: executes all pre-publish checks in order and prints a summary table.
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..');
const isWin = process.platform === 'win32';

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function formatDuration(ms) {
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

function runCommand(cmd, args, { shell = false, stdio = 'inherit' } = {}) {
  const opts = {
    cwd: repoRoot,
    env: process.env,
    stdio,
    encoding: 'utf8',
  };
  const res = shell
    ? spawnSync([cmd, ...args].join(' '), { ...opts, shell: true })
    : spawnSync(cmd, args, opts);
  if (res.error) {
    throw new Error(`${cmd} ${args.join(' ')} failed to start: ${res.error.message}`);
  }
  if (res.status !== 0) {
    const detail = stdio === 'pipe' ? (res.stderr || res.stdout || '').trim() : '';
    throw new Error(
      `${cmd} ${args.join(' ')} exited with ${res.status}${detail ? `: ${detail}` : ''}`,
    );
  }
  return res;
}

const gates = [
  {
    name: 'git-clean',
    run() {
      if (process.env.VERIFY_ALLOW_DIRTY === '1') {
        return 'SKIP';
      }
      const res = runCommand('git', ['status', '--porcelain'], { stdio: 'pipe' });
      const dirty = (res.stdout || '').trim();
      if (dirty) {
        throw new Error(`working tree is not clean:\n${dirty}`);
      }
      return 'PASS';
    },
  },
  {
    name: 'version-changelog',
    run() {
      const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
      const changelog = readFileSync(join(repoRoot, 'CHANGELOG.md'), 'utf8');
      const headingRe = new RegExp(`^## \\[${escapeRegExp(pkg.version)}\\]`, 'm');
      if (!headingRe.test(changelog)) {
        throw new Error(`CHANGELOG.md is missing heading "## [${pkg.version}]"`);
      }
      return 'PASS';
    },
  },
  {
    name: 'check',
    run() {
      runCommand('npm', ['run', 'check'], { shell: isWin, stdio: 'inherit' });
      return 'PASS';
    },
  },
  {
    name: 'test',
    run() {
      runCommand('npm', ['test'], { shell: isWin, stdio: 'inherit' });
      return 'PASS';
    },
  },
  {
    name: 'smoke-pack',
    run() {
      runCommand(process.execPath, [join(repoRoot, 'scripts', 'smoke-pack.mjs')], {
        stdio: 'inherit',
      });
      return 'PASS';
    },
  },
];

const results = [];
let failed = false;

for (const gate of gates) {
  console.log(`\n==> Gate: ${gate.name}`);
  const start = Date.now();
  try {
    const status = gate.run();
    results.push({ name: gate.name, status, durationMs: Date.now() - start });
  } catch (err) {
    results.push({ name: gate.name, status: 'FAIL', durationMs: Date.now() - start });
    console.error(`Gate "${gate.name}" failed: ${err.message}`);
    failed = true;
    break;
  }
}

console.log('\n=== Release Verification Summary ===');
const nameWidth = Math.max(4, ...results.map((r) => r.name.length));
const statusWidth = 6;
console.log(`${'Gate'.padEnd(nameWidth)}  ${'Status'.padEnd(statusWidth)}  Duration`);
console.log(`${'-'.repeat(nameWidth)}  ${'-'.repeat(statusWidth)}  --------`);
for (const r of results) {
  console.log(`${r.name.padEnd(nameWidth)}  ${r.status.padEnd(statusWidth)}  ${formatDuration(r.durationMs)}`);
}

process.exit(failed ? 1 : 0);

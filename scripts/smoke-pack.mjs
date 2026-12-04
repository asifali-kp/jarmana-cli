// Packs the real npm tarball, installs it into a temp project, and verifies the CLI and src modules.
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..');
const isWin = process.platform === 'win32';
const quote = (value) => (isWin ? `"${value}"` : value);

function runNpm(args, cwd, extraEnv = {}) {
  const opts = {
    cwd,
    env: { ...process.env, ...extraEnv },
    stdio: 'pipe',
    encoding: 'utf8',
  };
  if (isWin) {
    return spawnSync(['npm', ...args].join(' '), { ...opts, shell: true });
  }
  return spawnSync('npm', args, opts);
}

function fail(reason) {
  throw new Error(reason);
}

const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
const expectedSrcFiles = readdirSync(join(repoRoot, 'src'))
  .filter((name) => name.endsWith('.mjs'))
  .sort();

const tmpDir = mkdtempSync(join(tmpdir(), 'jarmana-smoke-'));

try {
  // 1. Pack the tarball into the temp directory.
  const packRes = runNpm(['pack', '--json', '--pack-destination', quote(tmpDir)], repoRoot);
  if (packRes.error) {
    fail(`npm pack error: ${packRes.error.message}`);
  }
  if (packRes.status !== 0) {
    fail(`npm pack exited with ${packRes.status}: ${(packRes.stderr || packRes.stdout || '').trim()}`);
  }

  let packInfo;
  try {
    const parsed = JSON.parse(packRes.stdout);
    packInfo = Array.isArray(parsed) ? parsed[0] : parsed;
  } catch (err) {
    fail(`failed to parse npm pack --json output: ${err.message}\n${packRes.stdout}`);
  }

  if (!packInfo || !packInfo.filename || !Array.isArray(packInfo.files)) {
    fail('npm pack --json output missing filename or files list');
  }

  const tarballPath = join(tmpDir, packInfo.filename);
  const packedPaths = packInfo.files.map((entry) => String(entry.path).replace(/\\/g, '/'));
  const packedSet = new Set(packedPaths);

  console.log(`Packed ${packInfo.filename}: ${packedPaths.length} files, ${packInfo.size} bytes`);

  // 2. Verify whitelist and excluded paths.
  const requiredPaths = [
    'package.json',
    'bin/jarmana.mjs',
    'bin/postinstall.mjs',
    'README.md',
    'LICENSE',
    ...expectedSrcFiles.map((file) => `src/${file}`),
  ];

  for (const reqPath of requiredPaths) {
    if (!packedSet.has(reqPath)) {
      fail(`tarball is missing required file: ${reqPath}`);
    }
  }

  const forbiddenPrefixRe = /^(test|\.github|scripts|docs)\//;
  const envFileRe = /(^|\/)\.env(\.|$)/;
  for (const packedPath of packedPaths) {
    if (forbiddenPrefixRe.test(packedPath)) {
      fail(`tarball contains forbidden path: ${packedPath}`);
    }
    if (envFileRe.test(packedPath)) {
      fail(`tarball contains .env file: ${packedPath}`);
    }
  }

  // 3. Install the tarball into an isolated app directory.
  const appDir = join(tmpDir, 'app');
  mkdirSync(appDir, { recursive: true });
  writeFileSync(
    join(appDir, 'package.json'),
    JSON.stringify({ name: 'smoke', version: '1.0.0', private: true }, null, 2) + '\n',
    'utf8',
  );

  const installRes = runNpm(
    ['install', quote(tarballPath), '--no-audit', '--no-fund'],
    appDir,
    { JARMANA_SKIP_SETUP: '1' },
  );
  if (installRes.error) {
    fail(`npm install error: ${installRes.error.message}`);
  }
  if (installRes.status !== 0) {
    fail(`npm install exited with ${installRes.status}: ${(installRes.stderr || installRes.stdout || '').trim()}`);
  }

  // 4. Execute the installed CLI --version.
  const installedPkgDir = join(appDir, 'node_modules', 'jarmana');
  const installedBin = join(installedPkgDir, 'bin', 'jarmana.mjs');
  const verRes = spawnSync(process.execPath, [installedBin, '--version'], {
    cwd: appDir,
    stdio: 'pipe',
    encoding: 'utf8',
  });
  if (verRes.error) {
    fail(`installed CLI error: ${verRes.error.message}`);
  }
  if (verRes.status !== 0) {
    fail(`installed CLI --version exited with ${verRes.status}: ${(verRes.stderr || verRes.stdout || '').trim()}`);
  }
  const actualVersion = (verRes.stdout || '').trim();
  if (!actualVersion.includes(pkg.version)) {
    fail(`expected --version output to contain "${pkg.version}", got "${actualVersion}"`);
  }

  // 5. Syntax-check every installed src/*.mjs file.
  const installedSrcDir = join(installedPkgDir, 'src');
  const installedSrcFiles = readdirSync(installedSrcDir)
    .filter((name) => name.endsWith('.mjs'))
    .sort();
  if (installedSrcFiles.length === 0) {
    fail('no src/*.mjs files found in installed package');
  }
  for (const file of installedSrcFiles) {
    const checkRes = spawnSync(process.execPath, ['--check', join(installedSrcDir, file)], {
      stdio: 'pipe',
      encoding: 'utf8',
    });
    if (checkRes.error) {
      fail(`node --check error for src/${file}: ${checkRes.error.message}`);
    }
    if (checkRes.status !== 0) {
      fail(`node --check failed for src/${file}: ${(checkRes.stderr || checkRes.stdout || '').trim()}`);
    }
  }

  console.log(`smoke-pack: PASS (${packedPaths.length} files, ${packInfo.size} bytes)`);
} catch (err) {
  console.error(`smoke-pack: FAIL - ${err.message}`);
  process.exitCode = 1;
} finally {
  try {
    rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    // Best-effort cleanup.
  }
}

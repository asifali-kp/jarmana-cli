import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.mjs';
import { MCP_SERVERS, detectProject, runInit } from '../src/init.mjs';

const tempDirs = [];
function makeDir() {
  const dir = mkdtempSync(join(tmpdir(), 'jarmana-init-'));
  tempDirs.push(dir);
  return dir;
}

after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

describe('detectProject', () => {
  it('detects oxlint + vitest monorepo with workspaces', () => {
    const dir = makeDir();
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({
        workspaces: ['packages/*'],
        devDependencies: { oxlint: '^0.15.0', vitest: '^3.0.0' },
      }),
    );

    const { config, notes } = detectProject(dir);
    assert.deepEqual(config, {
      check: 'npx oxlint {files} && npx vitest related --run {files}',
      checkTimeoutSec: 900,
      worktrees: true,
      linkDeps: true,
      review: true,
    });
    assert.ok(notes.some((n) => n.includes('oxlint')));
    assert.ok(notes.some((n) => n.includes('vitest')));
    assert.ok(notes.some((n) => n.includes('900')));
  });

  it('detects monorepo from multiple package.json files in apps/* and packages/*', () => {
    const dir = makeDir();
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ devDependencies: { eslint: '^9.0.0' } }));
    mkdirSync(join(dir, 'apps', 'web'), { recursive: true });
    mkdirSync(join(dir, 'packages', 'core'), { recursive: true });
    writeFileSync(join(dir, 'apps', 'web', 'package.json'), '{}');
    writeFileSync(join(dir, 'packages', 'core', 'package.json'), '{}');

    const { config } = detectProject(dir);
    assert.equal(config.checkTimeoutSec, 900);
  });

  it('detects eslint + jest', () => {
    const dir = makeDir();
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({
        devDependencies: { eslint: '^9.0.0', jest: '^29.0.0' },
      }),
    );

    const { config } = detectProject(dir);
    assert.equal(config.check, 'npx eslint --no-warn-ignored {files} && npx jest --findRelatedTests --passWithNoTests {files}');
    assert.equal(config.checkTimeoutSec, 600);
  });

  it('detects @biomejs/biome', () => {
    const dir = makeDir();
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({
        devDependencies: { '@biomejs/biome': '^1.9.0' },
      }),
    );

    const { config } = detectProject(dir);
    assert.equal(config.check, 'npx biome check {files}');
  });

  it('uses npm test when only a real scripts.test is present', () => {
    const dir = makeDir();
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({
        scripts: { test: 'node --test' },
      }),
    );

    const { config } = detectProject(dir);
    assert.equal(config.check, 'npm test');
  });

  it('ignores the default npm test placeholder script', () => {
    const dir = makeDir();
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({
        scripts: { test: 'echo "Error: no test specified" && exit 1' },
      }),
    );

    const { config } = detectProject(dir);
    assert.equal(config.check, null);
  });

  it('leaves check null and adds a note when package.json is missing', () => {
    const dir = makeDir();
    const { config, notes } = detectProject(dir);
    assert.equal(config.check, null);
    assert.equal(config.checkTimeoutSec, 600);
    assert.equal(config.review, true);
    assert.ok(notes.some((n) => n.includes('No package.json') || n.includes('no Node project')));
  });

  it('tolerates invalid package.json without throwing', () => {
    const dir = makeDir();
    writeFileSync(join(dir, 'package.json'), '{ bad json');
    const { config, notes } = detectProject(dir);
    assert.equal(config.check, null);
    assert.ok(notes.some((n) => n.includes('package.json')));
  });

  it('adds notes for tsconfig.json and check:* scripts', () => {
    const dir = makeDir();
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({
        scripts: { 'check:architecture': 'node scripts/arch.mjs' },
      }),
    );
    writeFileSync(join(dir, 'tsconfig.json'), '{}');

    const { notes } = detectProject(dir);
    assert.ok(notes.some((n) => n.includes('tsc --noEmit')));
    assert.ok(notes.some((n) => n.includes('npm run check:architecture')));
  });
});

describe('runInit', () => {
  it('writes .jarmana.json that loads with zero warnings, skips without force, and overwrites with force', () => {
    const dir = makeDir();
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({
        devDependencies: { oxlint: '^0.15.0', vitest: '^3.0.0' },
      }),
    );

    const jarmanaPath = join(dir, '.jarmana.json');
    const first = runInit(dir);
    assert.deepEqual(first.written, [jarmanaPath]);
    assert.deepEqual(first.skipped, []);

    const loaded = loadConfig(dir);
    assert.deepEqual(loaded.warnings, []);
    assert.equal(loaded.check, 'npx oxlint {files} && npx vitest related --run {files}');
    assert.equal(loaded.review, true);

    const customContent = '{\n  "check": "custom"\n}\n';
    writeFileSync(jarmanaPath, customContent, 'utf8');

    const second = runInit(dir);
    assert.deepEqual(second.written, []);
    assert.equal(second.skipped.length, 1);
    assert.match(second.skipped[0], /\.jarmana\.json/);
    assert.equal(readFileSync(jarmanaPath, 'utf8'), customContent);

    const forced = runInit(dir, { force: true });
    assert.deepEqual(forced.written, [jarmanaPath]);
    assert.deepEqual(forced.skipped, []);
    const reloaded = loadConfig(dir);
    assert.deepEqual(reloaded.warnings, []);
    assert.equal(reloaded.check, 'npx oxlint {files} && npx vitest related --run {files}');
  });

  it('writes nothing in dryRun mode', () => {
    const dir = makeDir();
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));

    const res = runInit(dir, { dryRun: true, mcp: true });
    assert.deepEqual(res.written, []);
    assert.equal(existsSync(join(dir, '.jarmana.json')), false);
    assert.equal(existsSync(join(dir, '.mcp.json')), false);
    assert.equal(res.config.check, 'npm test');
  });

  it('reports "would add" instead of "added" in dryRun mode and does not create .mcp.json', () => {
    const dir = makeDir();
    const res = runInit(dir, { dryRun: true, mcp: true });
    assert.equal(existsSync(join(dir, '.mcp.json')), false);
    assert.ok(res.notes.some((n) => n.includes('would add serena, ast-grep')));
    assert.equal(res.notes.some((n) => n.includes(': added ')), false);
  });

  it('creates .mcp.json with serena and ast-grep when mcp is enabled', () => {
    const dir = makeDir();
    const res = runInit(dir, { mcp: true });
    const jarmanaPath = join(dir, '.jarmana.json');
    const mcpPath = join(dir, '.mcp.json');

    assert.deepEqual(res.written, [jarmanaPath, mcpPath]);
    const mcp = JSON.parse(readFileSync(mcpPath, 'utf8'));
    assert.deepEqual(mcp.mcpServers.serena, MCP_SERVERS.serena);
    assert.deepEqual(mcp.mcpServers['ast-grep'], MCP_SERVERS['ast-grep']);
    assert.ok(res.notes.some((n) => n.includes('uv')));
    assert.ok(res.notes.some((n) => n.includes('@ast-grep/cli')));
    assert.ok(res.notes.some((n) => n.includes('approve')));
    assert.ok(res.notes.some((n) => n.includes('Serena')));
  });

  it('keeps an existing custom serena entry untouched and adds only ast-grep', () => {
    const dir = makeDir();
    const mcpPath = join(dir, '.mcp.json');
    const customSerena = { command: 'custom-serena', args: ['--my-flag'] };
    writeFileSync(
      mcpPath,
      JSON.stringify({ mcpServers: { serena: customSerena } }, null, 2),
      'utf8',
    );

    const res = runInit(dir, { mcp: true });
    assert.ok(res.written.includes(mcpPath));
    const mcp = JSON.parse(readFileSync(mcpPath, 'utf8'));
    assert.deepEqual(mcp.mcpServers.serena, customSerena);
    assert.deepEqual(mcp.mcpServers['ast-grep'], MCP_SERVERS['ast-grep']);
  });

  it('leaves invalid .mcp.json byte-identical and reports it as skipped', () => {
    const dir = makeDir();
    const mcpPath = join(dir, '.mcp.json');
    const broken = '{ not valid json !!!';
    writeFileSync(mcpPath, broken, 'utf8');

    const res = runInit(dir, { mcp: true });
    assert.equal(readFileSync(mcpPath, 'utf8'), broken);
    assert.ok(res.skipped.some((s) => s.includes('.mcp.json')));
    assert.equal(res.written.includes(mcpPath), false);
  });
});

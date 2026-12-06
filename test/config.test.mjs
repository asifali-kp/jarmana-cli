import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tempHome = mkdtempSync(join(tmpdir(), 'jarmana-test-'));
process.env.JARMANA_HOME = tempHome;

const { DEFAULT_CONFIG, loadConfig, pathAllowed } = await import('../src/config.mjs');

const tempDirs = [];
function makeDir() {
  const d = mkdtempSync(join(tmpdir(), 'jarmana-cfg-'));
  tempDirs.push(d);
  return d;
}

after(() => {
  rmSync(tempHome, { recursive: true, force: true });
  for (const d of tempDirs) rmSync(d, { recursive: true, force: true });
});

describe('loadConfig', () => {
  it('returns defaults, path null, and no warnings when .jarmana.json is missing', () => {
    const dir = makeDir();
    const cfg = loadConfig(dir);
    assert.equal(cfg.path, null);
    assert.deepEqual(cfg.warnings, []);
    for (const [k, v] of Object.entries(DEFAULT_CONFIG)) {
      assert.deepEqual(cfg[k], v);
    }
  });

  it('applies valid values from .jarmana.json', () => {
    const dir = makeDir();
    const filePath = join(dir, '.jarmana.json');
    writeFileSync(
      filePath,
      JSON.stringify({
        check: 'npm test',
        effort: 'high',
        maxAgents: 3,
        allowedPaths: ['src/**'],
        review: true,
      }),
    );
    const cfg = loadConfig(dir);
    assert.equal(cfg.path, filePath);
    assert.deepEqual(cfg.warnings, []);
    assert.equal(cfg.check, 'npm test');
    assert.equal(cfg.effort, 'high');
    assert.equal(cfg.maxAgents, 3);
    assert.deepEqual(cfg.allowedPaths, ['src/**']);
    assert.equal(cfg.review, true);
    assert.equal(cfg.worktrees, DEFAULT_CONFIG.worktrees);
  });

  it('keeps defaults and emits one warning per wrong-typed value', () => {
    const dir = makeDir();
    writeFileSync(
      join(dir, '.jarmana.json'),
      JSON.stringify({
        effort: 'turbo',
        maxAgents: -1,
        allowedPaths: 'src',
        review: 'yes',
      }),
    );
    const cfg = loadConfig(dir);
    assert.equal(cfg.effort, DEFAULT_CONFIG.effort);
    assert.equal(cfg.maxAgents, DEFAULT_CONFIG.maxAgents);
    assert.equal(cfg.allowedPaths, DEFAULT_CONFIG.allowedPaths);
    assert.equal(cfg.review, DEFAULT_CONFIG.review);
    assert.equal(cfg.warnings.length, 4);
  });

  it('emits a warning for unknown keys', () => {
    const dir = makeDir();
    writeFileSync(join(dir, '.jarmana.json'), JSON.stringify({ mysteryFlag: true }));
    const cfg = loadConfig(dir);
    assert.equal(cfg.warnings.length, 1);
    assert.match(cfg.warnings[0], /mysteryFlag/);
  });

  it('returns defaults and a warning without throwing on invalid JSON', () => {
    const dir = makeDir();
    writeFileSync(join(dir, '.jarmana.json'), '{ invalid json');
    const cfg = loadConfig(dir);
    assert.equal(cfg.effort, DEFAULT_CONFIG.effort);
    assert.equal(cfg.warnings.length, 1);
  });

  it('strips a leading UTF-8 BOM before parsing .jarmana.json', () => {
    const dir = makeDir();
    writeFileSync(join(dir, '.jarmana.json'), `\uFEFF${JSON.stringify({ check: 'npm test', effort: 'medium' })}`);
    const cfg = loadConfig(dir);
    assert.deepEqual(cfg.warnings, []);
    assert.equal(cfg.check, 'npm test');
    assert.equal(cfg.effort, 'medium');
  });

  it('warns and keeps default when check or model is empty after trim', () => {
    const dir = makeDir();
    writeFileSync(join(dir, '.jarmana.json'), JSON.stringify({ check: '   ', model: '' }));
    const cfg = loadConfig(dir);
    assert.equal(cfg.check, DEFAULT_CONFIG.check);
    assert.equal(cfg.model, DEFAULT_CONFIG.model);
    assert.equal(cfg.warnings.length, 2);
  });

  it('warns and keeps default when checkTimeoutSec exceeds 86400', () => {
    const dir = makeDir();
    writeFileSync(join(dir, '.jarmana.json'), JSON.stringify({ checkTimeoutSec: 1e9 }));
    const cfg = loadConfig(dir);
    assert.equal(cfg.checkTimeoutSec, DEFAULT_CONFIG.checkTimeoutSec);
    assert.equal(cfg.warnings.length, 1);
  });

  it('warns and normalizes allowedPaths: [] to null', () => {
    const dir = makeDir();
    writeFileSync(join(dir, '.jarmana.json'), JSON.stringify({ allowedPaths: [] }));
    const cfg = loadConfig(dir);
    assert.equal(cfg.allowedPaths, null);
    assert.deepEqual(cfg.warnings, [
      'allowedPaths is empty, so every path is allowed; remove it or list folders.',
    ]);
  });

  it('defaults linkDeps to true and warns and falls back to true on invalid values', () => {
    assert.equal(DEFAULT_CONFIG.linkDeps, true);

    const dirDefault = makeDir();
    const cfgDefault = loadConfig(dirDefault);
    assert.equal(cfgDefault.linkDeps, true);
    assert.deepEqual(cfgDefault.warnings, []);

    const dirInvalid = makeDir();
    writeFileSync(join(dirInvalid, '.jarmana.json'), JSON.stringify({ linkDeps: 'yes' }));
    const cfgInvalid = loadConfig(dirInvalid);
    assert.equal(cfgInvalid.linkDeps, true);
    assert.equal(cfgInvalid.warnings.length, 1);
    assert.match(cfgInvalid.warnings[0], /linkDeps/);

    const dirFalse = makeDir();
    writeFileSync(join(dirFalse, '.jarmana.json'), JSON.stringify({ linkDeps: false }));
    const cfgFalse = loadConfig(dirFalse);
    assert.equal(cfgFalse.linkDeps, false);
    assert.deepEqual(cfgFalse.warnings, []);
  });

  it('validates linkDepsDirs, falls back to default on invalid values, and returns a fresh array', () => {
    const expectedDefault = ['node_modules', '.venv', 'venv', 'vendor'];
    assert.deepEqual(DEFAULT_CONFIG.linkDepsDirs, expectedDefault);

    const dirDefault = makeDir();
    const cfgDefault = loadConfig(dirDefault);
    assert.deepEqual(cfgDefault.linkDepsDirs, expectedDefault);
    assert.deepEqual(cfgDefault.warnings, []);
    cfgDefault.linkDepsDirs.push('mutated');
    assert.deepEqual(DEFAULT_CONFIG.linkDepsDirs, expectedDefault);

    const dirCustom = makeDir();
    writeFileSync(join(dirCustom, '.jarmana.json'), JSON.stringify({ linkDepsDirs: ['deps', '.venv'] }));
    const cfgCustom = loadConfig(dirCustom);
    assert.deepEqual(cfgCustom.linkDepsDirs, ['deps', '.venv']);
    assert.deepEqual(cfgCustom.warnings, []);

    const dirEmpty = makeDir();
    writeFileSync(join(dirEmpty, '.jarmana.json'), JSON.stringify({ linkDepsDirs: [] }));
    const cfgEmpty = loadConfig(dirEmpty);
    assert.deepEqual(cfgEmpty.linkDepsDirs, []);
    assert.deepEqual(cfgEmpty.warnings, []);

    for (const bad of ['vendor', ['a/b'], ['..'], ['.git'], [''], [5]]) {
      const dirBad = makeDir();
      writeFileSync(join(dirBad, '.jarmana.json'), JSON.stringify({ linkDepsDirs: bad }));
      const cfgBad = loadConfig(dirBad);
      assert.deepEqual(cfgBad.linkDepsDirs, expectedDefault);
      assert.equal(cfgBad.warnings.length, 1);
      assert.match(cfgBad.warnings[0], /linkDepsDirs/);
    }
  });
});

describe('pathAllowed', () => {
  it('allows any path when allowedPaths is null or empty', () => {
    assert.equal(pathAllowed('src/a.js', null), true);
    assert.equal(pathAllowed('src/a.js', []), true);
  });

  it('matches directory globs like src/**', () => {
    assert.equal(pathAllowed('src/a.js', ['src/**']), true);
    assert.equal(pathAllowed('src/x/y.js', ['src/**']), true);
    assert.equal(pathAllowed('test/a.js', ['src/**']), false);
    assert.equal(pathAllowed('srcx/a.js', ['src/**']), false);
  });

  it('matches recursive extension globs like **/*.md', () => {
    assert.equal(pathAllowed('README.md', ['**/*.md']), true);
    assert.equal(pathAllowed('docs/a/b.md', ['**/*.md']), true);
  });

  it('matches root-only globs like *.json', () => {
    assert.equal(pathAllowed('package.json', ['*.json']), true);
    assert.equal(pathAllowed('a/b.json', ['*.json']), false);
  });

  it('matches trailing-slash directory patterns like docs/', () => {
    assert.equal(pathAllowed('docs/x/y.txt', ['docs/']), true);
  });

  it('normalises backslashes', () => {
    assert.equal(pathAllowed('src\\a.js', ['src/**']), true);
  });

  it('strips leading slashes from both file and pattern', () => {
    assert.equal(pathAllowed('/src/a.js', ['src/**']), true);
    assert.equal(pathAllowed('src/a.js', ['/src/**']), true);
    assert.equal(pathAllowed('/src/a.js', ['/src/**']), true);
    assert.equal(pathAllowed('/test/a.js', ['/src/**']), false);
  });

  it('escapes regex special characters in filenames', () => {
    assert.equal(pathAllowed('a+b(1).js', ['a+b(1).js']), true);
    assert.equal(pathAllowed('axb(1).js', ['a+b(1).js']), false);
  });
});

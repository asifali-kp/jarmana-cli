import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const tempHome = mkdtempSync(join(tmpdir(), 'jarmana-test-'));
process.env.JARMANA_HOME = tempHome;

const { compareVersions, currentVersion } = await import('../src/update-check.mjs');

after(() => {
  rmSync(tempHome, { recursive: true, force: true });
});

describe('compareVersions', () => {
  it('compares semver strings numerically', () => {
    assert.equal(compareVersions('0.4.0', '0.3.9'), 1);
    assert.equal(compareVersions('1.0.0', '1.0.0'), 0);
    assert.equal(compareVersions('0.10.0', '0.9.0'), 1);
    assert.equal(compareVersions('1.0.0-beta', '1.0.0'), -1);
    assert.equal(compareVersions('0.4.0-beta.1', '0.4.0'), -1);
    assert.equal(compareVersions('0.4.0-beta.2', '0.4.0-beta.10'), -1);
    assert.equal(compareVersions('0.4.0-alpha', '0.4.0-beta'), -1);
    assert.equal(compareVersions('1.0.0+build1', '1.0.0'), 0);
  });
});

describe('currentVersion', () => {
  it('matches the version in package.json', () => {
    const pkgPath = fileURLToPath(new URL('../package.json', import.meta.url));
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    assert.equal(currentVersion(), pkg.version);
  });
});

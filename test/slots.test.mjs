import { after, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tempHome = mkdtempSync(join(tmpdir(), 'jarmana-test-'));
process.env.JARMANA_HOME = tempHome;

const { poolStatus, slotsInUse, takeSlot } = await import('../src/agy.mjs');

function writeProfile(name, maxConcurrent, createdAt) {
  const dir = join(tempHome, 'profiles', name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'profile.json'),
    JSON.stringify({ name, signedIn: true, maxConcurrent, createdAt }, null, 2),
  );
}

writeProfile('a', 2, '2026-01-01T00:00:00.000Z');
writeProfile('b', 1, '2026-01-01T00:00:01.000Z');
writeProfile('c', 1, '2026-01-01T00:00:02.000Z');

beforeEach(() => {
  rmSync(join(tempHome, 'slots'), { recursive: true, force: true });
});

after(() => {
  rmSync(tempHome, { recursive: true, force: true });
});

describe('slots and pool assignment', () => {
  it('assigns least-loaded slots in creation order a, b, c, a then null when full', () => {
    const s1 = takeSlot('job-1');
    const s2 = takeSlot('job-2');
    const s3 = takeSlot('job-3');
    const s4 = takeSlot('job-4');
    const s5 = takeSlot('job-5');

    assert.equal(s1?.account, 'a');
    assert.equal(s2?.account, 'b');
    assert.equal(s3?.account, 'c');
    assert.equal(s4?.account, 'a');
    assert.equal(s5, null);

    assert.equal(slotsInUse('a'), 2);
    assert.equal(slotsInUse('b'), 1);
    assert.equal(slotsInUse('c'), 1);

    const status = poolStatus();
    assert.deepEqual(
      status.map((p) => [p.name, p.used, p.max]),
      [['a', 2, 2], ['b', 1, 1], ['c', 1, 1]],
    );
  });

  it('reclaims a slot lock file with a dead pid', () => {
    const slotsDir = join(tempHome, 'slots');
    mkdirSync(slotsDir, { recursive: true });
    writeFileSync(join(slotsDir, 'b--0.lock'), JSON.stringify({ pid: 999999, job: 'dead-job' }));

    assert.equal(slotsInUse('b'), 0);

    // Also verify takeSlot reclaims a stale lock directly when encountered
    writeFileSync(join(slotsDir, 'a--0.lock'), JSON.stringify({ pid: 999999, job: 'dead-job' }));
    const slot = takeSlot('job-reclaim');
    assert.equal(slot?.account, 'a');
    assert.equal(slotsInUse('a'), 1);
  });
});

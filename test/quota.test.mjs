import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tempHome = mkdtempSync(join(tmpdir(), 'jarmana-test-'));
process.env.JARMANA_HOME = tempHome;

const { durationMs, parseUsage, resetLeft } = await import('../src/quota.mjs');

after(() => {
  rmSync(tempHome, { recursive: true, force: true });
});

describe('durationMs', () => {
  it('parses days, hours, minutes and seconds', () => {
    assert.equal(durationMs('6d 1h 29m'), 6 * 86_400_000 + 1 * 3_600_000 + 29 * 60_000);
    assert.equal(durationMs('3h 41m'), 3 * 3_600_000 + 41 * 60_000);
    assert.equal(durationMs('45m'), 45 * 60_000);
    assert.equal(durationMs('30s'), 30_000);
  });

  it('returns null for null or empty string', () => {
    assert.equal(durationMs(null), null);
    assert.equal(durationMs(''), null);
  });
});

describe('parseUsage', () => {
  it('extracts account, tier, group, and fiveHour/weekly limits with resetsAt', () => {
    const now = Date.UTC(2026, 0, 15, 12, 0, 0);
    const screen = [
      'Account: a@b.com',
      'a@b.com (Google AI Pro)',
      '',
      '  GEMINI MODELS',
      '  Five Hour Limit Remaining  [##########] 98.8%',
      '  Refreshes in 3h 23m',
      '',
      '  Weekly Limit Remaining     [#######---] 74.67%',
      '  Refreshes in 6d 1h 11m',
      '',
    ].join('\n');

    const res = parseUsage(screen, now);
    assert.equal(res.email, 'a@b.com');
    assert.equal(res.tier, 'Google AI Pro');
    assert.equal(res.group, 'GEMINI MODELS');

    assert.deepEqual(res.fiveHour, {
      pct: 98.8,
      resets: '3h 23m',
      resetsAt: new Date(now + (3 * 3_600_000 + 23 * 60_000)).toISOString(),
    });

    assert.deepEqual(res.weekly, {
      pct: 74.67,
      resets: '6d 1h 11m',
      resetsAt: new Date(now + (6 * 86_400_000 + 1 * 3_600_000 + 11 * 60_000)).toISOString(),
    });
  });
});

describe('resetLeft', () => {
  it('formats future hours/minutes and days/hours/minutes', () => {
    const now = Date.UTC(2026, 0, 15, 12, 0, 0);
    const in3h41m = new Date(now + 3 * 3_600_000 + 41 * 60_000).toISOString();
    const in6d1h11m = new Date(now + 6 * 86_400_000 + 1 * 3_600_000 + 11 * 60_000).toISOString();

    assert.equal(resetLeft({ resetsAt: in3h41m }, now), '3h41m');
    assert.equal(resetLeft({ resetsAt: in6d1h11m }, now), '6d1h11m');
  });

  it('returns now when resetsAt is in the past', () => {
    const now = Date.UTC(2026, 0, 15, 12, 0, 0);
    const past = new Date(now - 60_000).toISOString();
    assert.equal(resetLeft({ resetsAt: past }, now), 'now');
  });

  it('falls back to resets text without spaces when resetsAt is missing', () => {
    assert.equal(resetLeft({ resets: '3h 41m', resetsAt: null }), '3h41m');
    assert.equal(resetLeft({ resets: '6d 1h 11m' }), '6d1h11m');
  });
});

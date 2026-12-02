import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tempHome = mkdtempSync(join(tmpdir(), 'jarmana-test-'));
process.env.JARMANA_HOME = tempHome;

const { formatTable, readHistory, recordHistory, summarize } = await import('../src/history.mjs');
const historyPath = join(tempHome, 'history.jsonl');

after(() => {
  rmSync(tempHome, { recursive: true, force: true });
});

describe('recordHistory and readHistory', () => {
  it('skips queued and running jobs and writes finished jobs', () => {
    recordHistory({ id: 'j-q', status: 'queued', profile: 'a', agent: 'x', mode: 'plan' });
    recordHistory({ id: 'j-r', status: 'running', profile: 'a', agent: 'x', mode: 'plan' });
    assert.equal(existsSync(historyPath), false);

    recordHistory({
      id: 'j-1',
      status: 'done',
      profile: 'acct1',
      agent: 'rev',
      mode: 'plan',
      model: 'gemini-2.5-pro',
      tokens: 1500,
      cachedTokens: 500,
      startedAt: '2026-01-10T10:00:00.000Z',
      finishedAt: '2026-01-10T10:00:04.000Z',
    });
    recordHistory({
      id: 'j-2',
      status: 'failed',
      profile: 'acct1',
      agent: 'coder',
      mode: 'accept-edits',
      model: null,
      tokens: 200,
      cachedTokens: 0,
      error: '429 RESOURCE_EXHAUSTED',
      retried: true,
      finishedAt: '2026-01-12T10:00:00.000Z',
    });

    const lines = readFileSync(historyPath, 'utf8').trim().split('\n');
    assert.equal(lines.length, 2);
  });

  it('filters by sinceMs and skips corrupted lines', () => {
    appendFileSync(historyPath, 'not valid json {{\n', 'utf8');

    const all = readHistory();
    assert.equal(all.length, 2);
    assert.equal(all[0].id, 'j-1');
    assert.equal(all[1].id, 'j-2');
    assert.equal(all[1].limited, true);
    assert.equal(all[1].retried, true);

    const since = Date.parse('2026-01-11T00:00:00.000Z');
    const filtered = readHistory({ sinceMs: since });
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0].id, 'j-2');
  });
});

describe('summarize', () => {
  const entries = [
    {
      at: '2026-01-10T12:00:00.000Z',
      account: 'acct1',
      model: 'gemini-2.5-pro',
      status: 'done',
      limited: false,
      retried: false,
      tokens: 2000,
      cachedTokens: 500,
      durationMs: 2500,
    },
    {
      at: '2026-01-10T13:00:00.000Z',
      account: 'acct1',
      model: 'gemini-2.5-pro',
      status: 'failed',
      limited: true,
      retried: true,
      tokens: 100,
      cachedTokens: 300,
      durationMs: null,
    },
    {
      at: '2026-01-11T12:00:00.000Z',
      account: 'acct2',
      model: null,
      status: 'done',
      limited: false,
      retried: false,
      tokens: 5000,
      cachedTokens: 1000,
      durationMs: null,
    },
  ];

  it('summarizes by account with newTokens and avgSec', () => {
    const rows = summarize(entries, 'account');
    assert.equal(rows.length, 2);

    assert.deepEqual(rows[0], {
      key: 'acct1',
      tasks: 2,
      done: 1,
      failed: 1,
      limited: 1,
      retried: 1,
      newTokens: 1500,
      cachedTokens: 800,
      durCount: 1,
      avgSec: 2.5,
    });

    assert.deepEqual(rows[1], {
      key: 'acct2',
      tasks: 1,
      done: 1,
      failed: 0,
      limited: 0,
      retried: 0,
      newTokens: 4000,
      cachedTokens: 1000,
      durCount: 0,
      avgSec: null,
    });
  });

  it('summarizes by day and by model', () => {
    const byModel = summarize(entries, 'model');
    assert.deepEqual(
      byModel.map((r) => [r.key, r.tasks]),
      [['-', 1], ['gemini-2.5-pro', 2]],
    );

    const byDay = summarize(entries, 'day');
    assert.equal(byDay.length, 2);
    assert.equal(byDay.reduce((s, r) => s + r.tasks, 0), 3);
  });
});

describe('formatTable', () => {
  it('renders header, TOTAL row, and k/M formatting', () => {
    const table = formatTable([
      {
        key: 'acct1',
        tasks: 3,
        done: 2,
        failed: 1,
        limited: 0,
        retried: 1,
        newTokens: 1234,
        cachedTokens: 2_500_000,
        avgSec: 4.2,
      },
    ]);
    const lines = table.split('\n');
    assert.equal(lines.length, 3);
    assert.match(lines[0], /^ACCOUNT\s+TASKS\s+DONE\s+FAILED\s+LIMITED\s+RETRIED\s+NEW TOK\s+CACHED\s+AVG$/);
    assert.match(lines[1], /acct1/);
    assert.match(lines[1], /\b1\.2k\b/);
    assert.match(lines[1], /\b2\.5M\b/);
    assert.match(lines[2], /^TOTAL\b/);
    assert.match(lines[2], /\b1\.2k\b/);
    assert.match(lines[2], /\b2\.5M\b/);
  });

  it('weights TOTAL average by durCount and shows - when untimed', () => {
    const rows = summarize([
      { at: '2026-01-10T10:00:00.000Z', account: 'acct1', status: 'done', durationMs: null },
      { at: '2026-01-10T10:01:00.000Z', account: 'acct1', status: 'done', durationMs: null },
      { at: '2026-01-10T10:02:00.000Z', account: 'acct1', status: 'done', durationMs: null },
      { at: '2026-01-10T10:03:00.000Z', account: 'acct1', status: 'done', durationMs: 10000 },
      { at: '2026-01-10T10:04:00.000Z', account: 'acct2', status: 'done', durationMs: 1000 },
    ]);
    assert.equal(rows[0].durCount, 1);
    assert.equal(rows[1].durCount, 1);
    const totalLine = formatTable(rows).split('\n').at(-1);
    assert.match(totalLine, /\b5\.5s$/);

    const untimedTotal = formatTable(
      summarize([{ at: '2026-01-10T10:00:00.000Z', account: 'acct1', status: 'done', durationMs: null }]),
    )
      .split('\n')
      .at(-1);
    assert.match(untimedTotal, /-$/);
  });
});

import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const tempHome = mkdtempSync(join(tmpdir(), 'jarmana-e2e-'));
process.env.JARMANA_HOME = tempHome;
process.env.FAKE_AGY_ACTIVE = '1';

const { runAgyTask } = await import('../src/agy.mjs');
const { getWorker, registerWorker } = await import('../src/workers.mjs');
const { mergeJob, removeWorktree, undoJob } = await import('../src/worktree.mjs');

const fixturePath = fileURLToPath(new URL('./fixtures/fake-agy.mjs', import.meta.url));
const agyWorker = getWorker('agy');
registerWorker({
  ...agyWorker,
  kind: 'fake',
  bin: process.execPath,
  buildArgs: (t) => [fixturePath, ...agyWorker.buildArgs(t)],
});

const hasGit = spawnSync('git', ['--version'], { encoding: 'utf8' }).status === 0;
const tempRepos = [];

function addAccount(name, maxConcurrent = 1, createdAt = new Date().toISOString()) {
  const dir = join(tempHome, 'profiles', name);
  mkdirSync(join(dir, 'home'), { recursive: true });
  writeFileSync(
    join(dir, 'profile.json'),
    JSON.stringify({ name, role: '', maxConcurrent, email: null, signedIn: true, createdAt }, null, 2),
  );
}

function clearAccounts() {
  rmSync(join(tempHome, 'profiles'), { recursive: true, force: true });
}

function git(args, cwd) {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (res.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${res.stderr || res.stdout}`);
  }
  return res.stdout;
}

function initRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'jarmana-e2e-repo-'));
  tempRepos.push(dir);
  git(['init'], dir);
  git(['config', 'user.name', 'Test User'], dir);
  git(['config', 'user.email', 'test@example.com'], dir);
  git(['config', 'commit.gpgsign', 'false'], dir);
  git(['config', 'core.autocrlf', 'false'], dir);
  writeFileSync(join(dir, '.gitignore'), 'ignored.txt\n');
  writeFileSync(join(dir, 'tracked.txt'), 'line1\nline2\nline3\n');
  git(['add', '-A'], dir);
  git(['commit', '-m', 'initial'], dir);
  return dir;
}

after(() => {
  try {
    rmSync(tempHome, { recursive: true, force: true });
  } catch {
    /* Windows may hold files briefly */
  }
  for (const dir of tempRepos) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* Windows may hold files briefly */
    }
  }
});

describe('e2e agents', { concurrency: 1 }, () => {
  it('fails cleanly when no signed-in accounts exist', { timeout: 30000 }, async () => {
    clearAccounts();
    process.env.FAKE_AGY_SCENARIO = 'ok';

    const job = await runAgyTask({
      name: 'no-accounts',
      prompt: 'hello',
      mode: 'plan',
      cwd: tempHome,
      worker: 'fake',
    });

    assert.equal(job.status, 'failed');
    assert.match(job.error, /No signed-in/);
  });

  it('runs plan mode on one account without modifying the repo', { timeout: 30000, skip: !hasGit ? 'git not available' : false }, async () => {
    clearAccounts();
    addAccount('acct1', 1);
    const repo = initRepo();
    process.env.FAKE_AGY_SCENARIO = 'ok';

    const job = await runAgyTask({
      name: 'plan-one',
      prompt: 'inspect the repository',
      mode: 'plan',
      cwd: repo,
      worker: 'fake',
    });

    assert.equal(job.status, 'done');
    assert.equal(job.profile, 'acct1');
    assert.ok(job.response.startsWith('fake answer'));
    assert.equal(job.tokens, 150);
    assert.equal(job.cachedTokens, 30);
    assert.equal(job.isolation, 'none');
    assert.equal(git(['status', '--porcelain'], repo).trim(), '');
  });

  it('isolates accept-edits in a worktree, merges, undoes, and removes worktree', { timeout: 30000, skip: !hasGit ? 'git not available' : false }, async () => {
    clearAccounts();
    addAccount('acct1', 1);
    const repo = initRepo();
    process.env.FAKE_AGY_SCENARIO = 'ok';

    const job = await runAgyTask({
      name: 'accept-edits-ok',
      prompt: 'edit files',
      mode: 'accept-edits',
      cwd: repo,
      worker: 'fake',
    });

    assert.equal(job.status, 'done');
    assert.equal(job.isolation, 'worktree');
    const filePaths = job.files.map((f) => f.path.replace(/\\/g, '/'));
    assert.ok(filePaths.includes('hello.txt'));
    assert.ok(filePaths.includes('tracked.txt'));
    assert.equal(git(['status', '--porcelain'], repo).trim(), '');

    const merged = mergeJob(job);
    assert.equal(merged.ok, true);
    assert.equal(readFileSync(join(repo, 'hello.txt'), 'utf8'), 'hello from fake agy\n');
    assert.ok(readFileSync(join(repo, 'tracked.txt'), 'utf8').trimEnd().endsWith('edited'));

    job.merged = true;
    const undone = undoJob(job);
    assert.equal(undone.ok, true);
    assert.equal(git(['status', '--porcelain'], repo).trim(), '');

    const wtDir = job.worktree.dir;
    removeWorktree(job);
    assert.equal(existsSync(wtDir), false);
  });

  it('retries once when the first attempt returns an empty answer', { timeout: 30000 }, async () => {
    clearAccounts();
    addAccount('acct1', 1);
    process.env.FAKE_AGY_SCENARIO = 'empty-then-ok';

    const job = await runAgyTask({
      name: 'empty-retry',
      prompt: 'answer this',
      mode: 'plan',
      cwd: tempHome,
      worker: 'fake',
    });

    assert.equal(job.status, 'done');
    assert.equal(job.retried, true);
    assert.ok(job.response.startsWith('fake answer'));
  });

  it('cleans up worktree when accept-edits fails with error scenario', { timeout: 30000, skip: !hasGit ? 'git not available' : false }, async () => {
    clearAccounts();
    addAccount('acct1', 1);
    const repo = initRepo();
    process.env.FAKE_AGY_SCENARIO = 'error';

    const job = await runAgyTask({
      name: 'error-edit',
      prompt: 'fail in worktree',
      mode: 'accept-edits',
      cwd: repo,
      worker: 'fake',
    });

    assert.equal(job.status, 'failed');
    assert.equal(job.worktree, null);
    assert.equal(existsSync(join(tempHome, 'worktrees', job.id)), false);
  });

  it('fails without retrying when account is not signed in', { timeout: 30000 }, async () => {
    clearAccounts();
    addAccount('acct1', 1);
    process.env.FAKE_AGY_SCENARIO = 'not-signed-in';

    const job = await runAgyTask({
      name: 'not-signed-in',
      prompt: 'hello',
      mode: 'plan',
      cwd: tempHome,
      worker: 'fake',
    });

    assert.equal(job.status, 'failed');
    assert.match(job.error, /not signed in/i);
    assert.notEqual(job.retried, true);
  });

  it('fails when worker exits with no result', { timeout: 30000 }, async () => {
    clearAccounts();
    addAccount('acct1', 1);
    process.env.FAKE_AGY_SCENARIO = 'no-result';

    const job = await runAgyTask({
      name: 'no-result',
      prompt: 'hello',
      mode: 'plan',
      cwd: tempHome,
      worker: 'fake',
    });

    assert.equal(job.status, 'failed');
    assert.match(job.error, /returned no result/);
  });

  it('spreads concurrent tasks across accounts and respects maxConcurrent slot locks', { timeout: 30000 }, async () => {
    clearAccounts();
    addAccount('a1', 1, '2026-01-01T00:00:00.000Z');
    addAccount('a2', 1, '2026-01-02T00:00:00.000Z');
    const logFile = join(tempHome, 'concurrency.jsonl');
    rmSync(logFile, { force: true });
    process.env.FAKE_AGY_SCENARIO = 'slow';
    process.env.FAKE_AGY_LOG = logFile;

    let jobs;
    try {
      jobs = await Promise.all([
        runAgyTask({ name: 'slot-1', prompt: 'p1', mode: 'plan', cwd: tempHome, worker: 'fake' }),
        runAgyTask({ name: 'slot-2', prompt: 'p2', mode: 'plan', cwd: tempHome, worker: 'fake' }),
        runAgyTask({ name: 'slot-3', prompt: 'p3', mode: 'plan', cwd: tempHome, worker: 'fake' }),
        runAgyTask({ name: 'slot-4', prompt: 'p4', mode: 'plan', cwd: tempHome, worker: 'fake' }),
      ]);
    } finally {
      delete process.env.FAKE_AGY_LOG;
    }

    for (const job of jobs) {
      assert.equal(job.status, 'done');
    }

    const usedAccounts = new Set(jobs.map((j) => j.profile));
    assert.equal(usedAccounts.has('a1'), true);
    assert.equal(usedAccounts.has('a2'), true);

    const events = readFileSync(logFile, 'utf8')
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line));

    for (const acct of ['a1', 'a2']) {
      const acctEvents = events.filter((e) => e.account === acct);
      let active = 0;
      const openStarts = new Map();
      const intervals = [];
      for (const ev of acctEvents) {
        if (ev.event === 'start') {
          active++;
          assert.ok(active <= 1, `Expected at most 1 concurrent run on ${acct}, saw ${active}`);
          openStarts.set(ev.pid, ev.t);
        } else if (ev.event === 'end') {
          active--;
          assert.ok(active >= 0);
          const startT = openStarts.get(ev.pid);
          assert.notEqual(startT, undefined);
          openStarts.delete(ev.pid);
          intervals.push([startT, ev.t]);
        }
      }
      assert.equal(active, 0);
      intervals.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
      for (let i = 1; i < intervals.length; i++) {
        assert.ok(intervals[i][0] >= intervals[i - 1][1], `Overlapping intervals on ${acct}`);
      }
    }

    const slotsDir = join(tempHome, 'slots');
    const locks = existsSync(slotsDir) ? readdirSync(slotsDir).filter((f) => f.endsWith('.lock')) : [];
    assert.deepEqual(locks, []);
  });

  it('reclaims a stale slot lock left by a dead pid', { timeout: 30000 }, async () => {
    clearAccounts();
    addAccount('a1', 1);

    let deadPid = 999999;
    while (true) {
      try {
        process.kill(deadPid, 0);
        deadPid++;
      } catch (e) {
        if (e.code === 'EPERM') {
          deadPid++;
        } else {
          break;
        }
      }
    }

    const slotsDir = join(tempHome, 'slots');
    mkdirSync(slotsDir, { recursive: true });
    writeFileSync(join(slotsDir, 'a1--0.lock'), JSON.stringify({ pid: deadPid, job: 'x' }));

    process.env.FAKE_AGY_SCENARIO = 'ok';
    const job = await runAgyTask({
      name: 'reclaim-stale-lock',
      prompt: 'hello',
      mode: 'plan',
      cwd: tempHome,
      worker: 'fake',
    });

    assert.equal(job.status, 'done');
    assert.equal(job.profile, 'a1');
  });
});

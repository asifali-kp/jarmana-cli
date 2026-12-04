import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tempHome = mkdtempSync(join(tmpdir(), 'jarmana-test-'));
process.env.JARMANA_HOME = tempHome;

const {
  capturePatch,
  createWorktree,
  mergeJob,
  removeWorktree,
  runCheck,
  undoJob,
} = await import('../src/worktree.mjs');

const hasGit = spawnSync('git', ['--version'], { encoding: 'utf8' }).status === 0;
const tempRepos = [];

function git(args, cwd) {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (res.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${res.stderr || res.stdout}`);
  }
  return res.stdout;
}

function initRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'jarmana-repo-'));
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
  rmSync(tempHome, { recursive: true, force: true });
  for (const dir of tempRepos) rmSync(dir, { recursive: true, force: true });
});

describe('worktree', { skip: !hasGit ? 'git not available' : false }, () => {
  it('seeds dirty tracked and untracked files, excludes ignored, isolates edits, captures, merges, undoes, and removes', () => {
    const repo = initRepo();

    // Dirty the user repo: modify tracked, add untracked + nested untracked, add ignored
    writeFileSync(join(repo, 'tracked.txt'), 'line1-dirty\nline2\nline3\n');
    writeFileSync(join(repo, 'untracked.txt'), 'hello untracked\n');
    mkdirSync(join(repo, 'nested', 'sub'), { recursive: true });
    writeFileSync(join(repo, 'nested', 'sub', 'deep.txt'), 'deep\n');
    writeFileSync(join(repo, 'ignored.txt'), 'secret ignored\n');

    const wt = createWorktree(repo, 'job-1');

    // Worktree has dirty tracked & untracked files, not ignored
    assert.equal(readFileSync(join(wt.dir, 'tracked.txt'), 'utf8'), 'line1-dirty\nline2\nline3\n');
    assert.equal(readFileSync(join(wt.dir, 'untracked.txt'), 'utf8'), 'hello untracked\n');
    assert.equal(readFileSync(join(wt.dir, 'nested', 'sub', 'deep.txt'), 'utf8'), 'deep\n');
    assert.equal(existsSync(join(wt.dir, 'ignored.txt')), false);

    // Edit in worktree; user tree remains unchanged
    writeFileSync(join(wt.dir, 'tracked.txt'), 'line1-dirty\nline2-edited\nline3\n');
    writeFileSync(join(wt.dir, 'agent-added.txt'), 'from agent\n');
    assert.equal(readFileSync(join(repo, 'tracked.txt'), 'utf8'), 'line1-dirty\nline2\nline3\n');
    assert.equal(existsSync(join(repo, 'agent-added.txt')), false);

    // capturePatch
    const cap = capturePatch({ id: 'job-1', worktree: wt });
    assert.equal(cap.empty, false);
    assert.equal(existsSync(cap.patchFile), true);
    assert.deepEqual(cap.files, [
      { path: 'agent-added.txt', added: 1, deleted: 0 },
      { path: 'tracked.txt', added: 1, deleted: 1 },
    ]);

    // mergeJob applies onto user tree
    const job = { id: 'job-1', worktree: wt, patch: cap.patchFile, files: cap.files, merged: false };
    const merged = mergeJob(job);
    assert.equal(merged.ok, true);
    assert.equal(readFileSync(join(repo, 'tracked.txt'), 'utf8'), 'line1-dirty\nline2-edited\nline3\n');
    assert.equal(readFileSync(join(repo, 'agent-added.txt'), 'utf8'), 'from agent\n');

    // mergeJob refuses when job.merged is true
    job.merged = true;
    const secondMerge = mergeJob(job);
    assert.equal(secondMerge.ok, false);

    // undoJob reverts
    const undone = undoJob(job);
    assert.equal(undone.ok, true);
    assert.equal(readFileSync(join(repo, 'tracked.txt'), 'utf8'), 'line1-dirty\nline2\nline3\n');
    assert.equal(existsSync(join(repo, 'agent-added.txt')), false);

    // removeWorktree deletes folder and branch, and never throws when called twice
    removeWorktree(job);
    assert.equal(existsSync(wt.dir), false);
    assert.equal(git(['branch', '--list', 'jarmana/*'], repo).trim(), '');
    assert.doesNotThrow(() => removeWorktree(job));
  });

  it('capturePatch reports empty true when no changes were made', () => {
    const repo = initRepo();
    const wt = createWorktree(repo, 'job-empty');
    const cap = capturePatch({ id: 'job-empty', worktree: wt });
    assert.equal(cap.empty, true);
    assert.deepEqual(cap.files, []);
    removeWorktree({ worktree: wt });
  });

  it('runCheck returns success and failure codes', async () => {
    const repo = initRepo();
    const okRes = await runCheck('node -e "process.exit(0)"', repo);
    assert.equal(okRes.ok, true);
    assert.equal(okRes.code, 0);

    const failRes = await runCheck('node -e "process.exit(3)"', repo);
    assert.equal(failRes.ok, false);
    assert.equal(failRes.code, 3);
  });

  it('runCheck times out and kills the process tree', async () => {
    const repo = initRepo();
    const start = Date.now();
    const res = await runCheck('node -e "setTimeout(()=>{}, 60000)"', repo, 1);
    const elapsed = Date.now() - start;
    assert.equal(res.ok, false);
    assert.equal(res.code, 'timeout');
    assert.ok(elapsed < 10000, `expected timeout within 10s, got ${elapsed}ms`);
  });

  it('runCheck does not block the event loop while running', async () => {
    const repo = initRepo();
    const events = [];
    const checkPromise = runCheck('node -e "setTimeout(()=>{}, 1500)"', repo, 10).then((res) => {
      events.push('check');
      return res;
    });
    const timerPromise = new Promise((resolve) => {
      setTimeout(() => {
        events.push('timer');
        resolve();
      }, 50);
    });
    const [res] = await Promise.all([checkPromise, timerPromise]);
    assert.equal(res.ok, true);
    assert.equal(events[0], 'timer');
  });

  it('runCheck caps output to the last 4000 characters', async () => {
    const repo = initRepo();
    const res = await runCheck('node -e "process.stdout.write(\'a\'.repeat(9992) + \'END_TAIL\')"', repo);
    assert.equal(res.ok, true);
    assert.ok(res.output.length <= 4000 && res.output.length > 0);
    assert.equal(res.output.length, 4000);
    assert.ok(res.output.endsWith('END_TAIL'));
  });

  it('mergeJob reports failure or conflicts when user changes the same line', () => {
    const repo = initRepo();
    const wt = createWorktree(repo, 'job-conflict');

    // Agent changes line2 in worktree
    writeFileSync(join(wt.dir, 'tracked.txt'), 'line1\nline2-agent\nline3\n');
    const cap = capturePatch({ id: 'job-conflict', worktree: wt });

    // User changes line2 in main repo after worktree was created
    writeFileSync(join(repo, 'tracked.txt'), 'line1\nline2-user\nline3\n');

    const res = mergeJob({ id: 'job-conflict', worktree: wt, patch: cap.patchFile, files: cap.files, merged: false });
    assert.ok(res.ok === false || res.conflicts.length > 0);

    removeWorktree({ worktree: wt });
  });

  it('records non-ASCII filenames unquoted in files and merges them', () => {
    const repo = initRepo();
    const wt = createWorktree(repo, 'job-nonascii');
    writeFileSync(join(wt.dir, 'café.txt'), 'bonjour\n');

    const cap = capturePatch({ id: 'job-nonascii', worktree: wt });
    assert.deepEqual(cap.files, [{ path: 'café.txt', added: 1, deleted: 0 }]);

    const merged = mergeJob({ id: 'job-nonascii', worktree: wt, patch: cap.patchFile, files: cap.files, merged: false });
    assert.equal(merged.ok, true);
    assert.equal(readFileSync(join(repo, 'café.txt'), 'utf8'), 'bonjour\n');

    removeWorktree({ worktree: wt });
  });

  it('reports a renamed file as two entries (delete and add)', () => {
    const repo = initRepo();
    const wt = createWorktree(repo, 'job-rename');
    renameSync(join(wt.dir, 'tracked.txt'), join(wt.dir, 'renamed.txt'));

    const cap = capturePatch({ id: 'job-rename', worktree: wt });
    assert.deepEqual(cap.files, [
      { path: 'renamed.txt', added: 3, deleted: 0 },
      { path: 'tracked.txt', added: 0, deleted: 3 },
    ]);

    removeWorktree({ worktree: wt });
  });

  it('round-trips non-UTF-8 Latin-1 bytes byte-exactly through capturePatch and mergeJob', () => {
    const repo = initRepo();
    const wt = createWorktree(repo, 'job-latin1');
    const latin1 = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]);
    writeFileSync(join(wt.dir, 'latin1.txt'), latin1);

    const cap = capturePatch({ id: 'job-latin1', worktree: wt });
    const merged = mergeJob({ id: 'job-latin1', worktree: wt, patch: cap.patchFile, files: cap.files, merged: false });
    assert.equal(merged.ok, true);
    assert.deepEqual(readFileSync(join(repo, 'latin1.txt')), latin1);

    removeWorktree({ worktree: wt });
  });

  it('mergeJob returns ok: false without throwing when worktree is null', () => {
    const res = mergeJob({ id: 'job-null-wt', worktree: null, patch: 'nonexistent.patch', merged: false });
    assert.equal(res.ok, false);
    assert.deepEqual(res.conflicts, []);
  });

  it('mergeJob refuses outsideAllowed without force and applies with force', () => {
    const repo = initRepo();
    const wt = createWorktree(repo, 'job-outside');
    writeFileSync(join(wt.dir, 'secret.txt'), 'restricted\n');

    const cap = capturePatch({ id: 'job-outside', worktree: wt });
    const job = {
      id: 'job-outside',
      worktree: wt,
      patch: cap.patchFile,
      files: cap.files,
      outsideAllowed: ['secret.txt'],
      merged: false,
    };

    const refused = mergeJob(job);
    assert.equal(refused.ok, false);
    assert.match(refused.message, /secret\.txt/);
    assert.equal(existsSync(join(repo, 'secret.txt')), false);

    const forced = mergeJob(job, { force: true });
    assert.equal(forced.ok, true);
    assert.equal(readFileSync(join(repo, 'secret.txt'), 'utf8'), 'restricted\n');

    removeWorktree({ worktree: wt });
  });

  it('createWorktree from a subfolder cwd returns the repo root as root', () => {
    const repo = initRepo();
    const sub = join(repo, 'sub', 'dir');
    mkdirSync(sub, { recursive: true });

    const wt = createWorktree(sub, 'job-subdir');
    assert.equal(realpathSync.native(wt.root), realpathSync.native(repo));

    removeWorktree({ worktree: wt });
  });

  it('links ignored root and nested node_modules into worktree and preserves sources on removeWorktree', () => {
    const repo = initRepo();
    writeFileSync(join(repo, '.gitignore'), 'ignored.txt\nnode_modules/\n');
    mkdirSync(join(repo, 'apps', 'a'), { recursive: true });
    writeFileSync(join(repo, 'apps', 'a', 'file.txt'), 'app file\n');
    git(['add', '-A'], repo);
    git(['commit', '-m', 'add gitignore and apps/a'], repo);

    mkdirSync(join(repo, 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(join(repo, 'node_modules', 'pkg', 'index.js'), 'module.exports = "root";\n');
    mkdirSync(join(repo, 'apps', 'a', 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(join(repo, 'apps', 'a', 'node_modules', 'pkg', 'index.js'), 'module.exports = "app-a";\n');

    const wt = createWorktree(repo, 'job-deps-link');
    const normLinks = wt.links.map((p) => p.replace(/\\/g, '/'));
    assert.ok(normLinks.includes('node_modules'));
    assert.ok(normLinks.includes('apps/a/node_modules'));
    assert.equal(readFileSync(join(wt.dir, 'node_modules', 'pkg', 'index.js'), 'utf8'), 'module.exports = "root";\n');
    assert.equal(
      readFileSync(join(wt.dir, 'apps', 'a', 'node_modules', 'pkg', 'index.js'), 'utf8'),
      'module.exports = "app-a";\n',
    );

    removeWorktree({ worktree: wt });
    assert.equal(existsSync(wt.dir), false);
    assert.equal(readFileSync(join(repo, 'node_modules', 'pkg', 'index.js'), 'utf8'), 'module.exports = "root";\n');
    assert.equal(
      readFileSync(join(repo, 'apps', 'a', 'node_modules', 'pkg', 'index.js'), 'utf8'),
      'module.exports = "app-a";\n',
    );
  });

  it('does not link node_modules when linkDeps is false', () => {
    const repo = initRepo();
    writeFileSync(join(repo, '.gitignore'), 'ignored.txt\nnode_modules/\n');
    git(['add', '-A'], repo);
    git(['commit', '-m', 'ignore node_modules'], repo);

    mkdirSync(join(repo, 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(join(repo, 'node_modules', 'pkg', 'index.js'), 'module.exports = "root";\n');

    const wt = createWorktree(repo, 'job-deps-disabled', { linkDeps: false });
    assert.deepEqual(wt.links, []);
    assert.equal(existsSync(join(wt.dir, 'node_modules')), false);

    removeWorktree({ worktree: wt });
  });

  it('does not link or alter committed non-ignored node_modules', () => {
    const repo = initRepo();
    mkdirSync(join(repo, 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(join(repo, 'node_modules', 'pkg', 'index.js'), 'committed\n');
    git(['add', '-A'], repo);
    git(['commit', '-m', 'commit node_modules'], repo);

    const wt = createWorktree(repo, 'job-deps-committed');
    assert.deepEqual(wt.links, []);
    assert.equal(lstatSync(join(wt.dir, 'node_modules')).isSymbolicLink(), false);
    assert.equal(readFileSync(join(wt.dir, 'node_modules', 'pkg', 'index.js'), 'utf8'), 'committed\n');

    removeWorktree({ worktree: wt });
    assert.equal(readFileSync(join(repo, 'node_modules', 'pkg', 'index.js'), 'utf8'), 'committed\n');
  });

  it('capturePatch lists no node_modules paths when deps are linked', () => {
    const repo = initRepo();
    writeFileSync(join(repo, '.gitignore'), 'ignored.txt\nnode_modules/\n');
    mkdirSync(join(repo, 'apps', 'a'), { recursive: true });
    writeFileSync(join(repo, 'apps', 'a', 'file.txt'), 'app file\n');
    git(['add', '-A'], repo);
    git(['commit', '-m', 'ignore node_modules'], repo);

    mkdirSync(join(repo, 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(join(repo, 'node_modules', 'pkg', 'index.js'), 'module.exports = "root";\n');
    mkdirSync(join(repo, 'apps', 'a', 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(join(repo, 'apps', 'a', 'node_modules', 'pkg', 'index.js'), 'module.exports = "app-a";\n');

    const wt = createWorktree(repo, 'job-deps-patch');
    writeFileSync(join(wt.dir, 'tracked.txt'), 'line1\nline2-edited\nline3\n');

    const cap = capturePatch({ id: 'job-deps-patch', worktree: wt });
    assert.deepEqual(cap.files, [{ path: 'tracked.txt', added: 1, deleted: 1 }]);
    assert.equal(
      cap.files.some((f) => f.path.startsWith('node_modules/') || f.path.includes('/node_modules/')),
      false,
    );
    const patchText = readFileSync(cap.patchFile, 'utf8');
    assert.equal(patchText.includes('node_modules'), false);

    removeWorktree({ worktree: wt });
  });
});

// Isolated git worktrees for Gemini agents that edit code, plus patch capture, merge, undo and check helpers.

import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { JARMANA_HOME, JOBS_DIR } from './paths.mjs';

const GIT_ARGS = [
  '-c', 'user.name=Jarmana',
  '-c', 'user.email=jarmana@localhost',
  '-c', 'commit.gpgsign=false',
];
const MAX_BUFFER = 64 * 1024 * 1024;

function git(args, { cwd, input, allowFail = false, binary = false } = {}) {
  const res = spawnSync('git', [...GIT_ARGS, ...args], {
    cwd,
    input,
    encoding: binary ? 'buffer' : 'utf8',
    windowsHide: true,
    maxBuffer: MAX_BUFFER,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  if (res.error) {
    if (allowFail) {
      return {
        code: -1,
        stdout: res.stdout || (binary ? Buffer.alloc(0) : ''),
        stderr: res.error.message,
      };
    }
    throw res.error;
  }
  const code = res.status ?? -1;
  const stdout = res.stdout || (binary ? Buffer.alloc(0) : '');
  const stderr = binary
    ? (Buffer.isBuffer(res.stderr) ? res.stderr.toString('utf8') : (res.stderr || ''))
    : (res.stderr || '');
  if (code !== 0 && !allowFail) {
    const msg = stderr.trim() || (binary ? stdout.toString('utf8').trim() : stdout.trim()) || `git ${args[0]} failed with exit code ${code}`;
    throw new Error(msg);
  }
  return { code, stdout, stderr };
}

/**
 * Return true only if `cwd` is inside a git work tree with at least one commit (HEAD exists). Never throws.
 * @param {string} cwd
 * @returns {boolean}
 */
export function isGitRepo(cwd) {
  try {
    const inside = git(['rev-parse', '--is-inside-work-tree'], { cwd, allowFail: true });
    if (inside.code !== 0 || inside.stdout.trim() !== 'true') return false;
    const head = git(['rev-parse', '--verify', 'HEAD'], { cwd, allowFail: true });
    return head.code === 0;
  } catch {
    return false;
  }
}

/**
 * Return the absolute path of the repository's top-level directory.
 * @param {string} cwd
 * @returns {string}
 */
export function repoRoot(cwd) {
  return git(['rev-parse', '--show-toplevel'], { cwd }).stdout.trim();
}

/**
 * Create an isolated git worktree for `jobId` and seed it with the user's uncommitted tracked and untracked changes.
 * @param {string} cwd
 * @param {string} jobId
 * @returns {{ dir: string, branch: string, base: string, root: string }}
 */
export function createWorktree(cwd, jobId) {
  const root = repoRoot(cwd);
  const branch = `jarmana/${jobId}`;
  const dir = join(JARMANA_HOME, 'worktrees', jobId);
  mkdirSync(dirname(dir), { recursive: true });

  try {
    git(['worktree', 'add', '-b', branch, dir, 'HEAD'], { cwd: root });

    const diff = git(['diff', 'HEAD', '--binary'], { cwd: root, binary: true }).stdout;
    if (diff.length > 0) {
      git(['apply', '--binary', '--whitespace=nowarn'], { cwd: dir, input: diff });
    }

    const untracked = git(['ls-files', '--others', '--exclude-standard', '-z'], { cwd: root }).stdout;
    for (const rel of untracked.split('\0')) {
      if (!rel) continue;
      const src = join(root, rel);
      const dst = join(dir, rel);
      try {
        let st;
        try {
          st = lstatSync(src);
        } catch {
          continue;
        }
        if (st.isSymbolicLink()) {
          mkdirSync(dirname(dst), { recursive: true });
          try {
            symlinkSync(readlinkSync(src), dst);
          } catch {
            try {
              if (statSync(src).isFile()) {
                copyFileSync(src, dst);
              }
            } catch {
              /* skip dangling or uncopyable symlink targets */
            }
          }
        } else if (st.isDirectory()) {
          continue;
        } else if (st.isFile()) {
          mkdirSync(dirname(dst), { recursive: true });
          copyFileSync(src, dst);
        }
      } catch {
        /* skip files that vanished or cannot be copied */
      }
    }

    git(['add', '-A'], { cwd: dir });
    git(['commit', '--allow-empty', '--no-verify', '-m', `jarmana: baseline for job ${jobId}`], { cwd: dir });
    const base = git(['rev-parse', 'HEAD'], { cwd: dir }).stdout.trim();
    return { dir, branch, base, root };
  } catch (err) {
    removeWorktree({ dir, branch, root });
    throw err;
  }
}

/**
 * Stage all changes in the job's worktree, capture a binary patch against `base`, and write it to `JOBS_DIR`.
 * @param {{ id: string, worktree: { dir: string, base: string } }} job
 * @returns {{ patchFile: string, files: Array<{ path: string, added: number | null, deleted: number | null }>, empty: boolean }}
 */
export function capturePatch(job) {
  const { dir, base } = job.worktree;
  git(['add', '-A'], { cwd: dir });
  const patch = git(['diff', '--cached', '--binary', base], { cwd: dir, binary: true }).stdout;
  const numstat = git(
    ['-c', 'core.quotepath=false', 'diff', '--cached', '--numstat', '-z', '--no-renames', base],
    { cwd: dir },
  ).stdout;

  const files = [];
  for (const record of numstat.split('\0')) {
    if (!record) continue;
    const [addedRaw, deletedRaw, ...rest] = record.split('\t');
    const path = rest.join('\t');
    files.push({
      path,
      added: addedRaw === '-' ? null : Number(addedRaw),
      deleted: deletedRaw === '-' ? null : Number(deletedRaw),
    });
  }

  mkdirSync(JOBS_DIR, { recursive: true });
  const patchFile = join(JOBS_DIR, `${job.id}.patch`);
  writeFileSync(patchFile, patch);
  const empty = patch.length === 0 || patch.toString('utf8').trim() === '';
  return { patchFile, files, empty };
}

/**
 * Apply a job's captured patch file to the user's working tree at `job.worktree.root`.
 * Falls back to a 3-way apply if a clean apply fails.
 * @param {{ merged?: boolean, patch?: string, files?: Array<unknown>, outsideAllowed?: string[], worktree?: { root?: string } | null }} job
 * @param {{ force?: boolean }} [options]
 * @returns {{ ok: boolean, message: string, conflicts: string[] }}
 */
export function mergeJob(job, { force = false } = {}) {
  if (!job?.worktree?.root || !existsSync(job.worktree.root)) {
    return { ok: false, message: 'This job has no repository root recorded.', conflicts: [] };
  }
  if (job.merged) {
    return { ok: false, message: 'Job has already been merged.', conflicts: [] };
  }
  if (!force && job.outsideAllowed?.length) {
    return {
      ok: false,
      message: `Job modifies files outside allowedPaths: ${job.outsideAllowed.join(', ')}. Pass force to override.`,
      conflicts: [],
    };
  }
  if (!job.patch || !existsSync(job.patch)) {
    return { ok: false, message: 'Patch file is missing.', conflicts: [] };
  }
  const patchText = readFileSync(job.patch, 'utf8');
  if (patchText.trim() === '') {
    return { ok: false, message: 'Patch is empty.', conflicts: [] };
  }

  const root = job.worktree.root;
  const check = git(['apply', '--check', '--binary', '--whitespace=nowarn', job.patch], { cwd: root, allowFail: true });
  if (check.code === 0) {
    git(['apply', '--binary', '--whitespace=nowarn', job.patch], { cwd: root });
    const count = Array.isArray(job.files) ? job.files.length : (patchText.match(/^diff --git /gm) || []).length;
    return { ok: true, message: `Applied ${count} file(s).`, conflicts: [] };
  }

  const threeWay = git(['apply', '--3way', '--binary', '--whitespace=nowarn', job.patch], { cwd: root, allowFail: true });
  if (threeWay.code === 0) {
    return { ok: true, message: 'Applied with a 3-way merge; the changes are staged.', conflicts: [] };
  }

  const unmerged = git(['-c', 'core.quotepath=false', 'diff', '--name-only', '--diff-filter=U'], {
    cwd: root,
    allowFail: true,
  });
  const conflictSet = new Set(unmerged.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean));
  const combined = `${threeWay.stdout}\n${threeWay.stderr}`;
  for (const line of combined.split(/\r?\n/)) {
    const match = line.trim().match(/^Applied patch to '(.+)' with conflicts\.$/);
    if (match) conflictSet.add(match[1]);
  }
  const conflicts = [...conflictSet];
  const message = conflicts.length
    ? `Merge conflicts in ${conflicts.join(', ')}. Please resolve them manually.`
    : `Failed to apply patch: ${(threeWay.stderr || threeWay.stdout).trim()}`;
  return { ok: false, message, conflicts };
}

/**
 * Reverse-apply a previously merged job's patch from `job.worktree.root`.
 * @param {{ merged?: boolean, patch?: string, worktree?: { root?: string } | null }} job
 * @returns {{ ok: boolean, message: string }}
 */
export function undoJob(job) {
  if (!job?.worktree?.root || !existsSync(job.worktree.root)) {
    return { ok: false, message: 'This job has no repository root recorded.' };
  }
  if (!job.merged) {
    return { ok: false, message: 'Job has not been merged.' };
  }
  if (!job.patch || !existsSync(job.patch)) {
    return { ok: false, message: 'Patch file is missing.' };
  }
  const root = job.worktree.root;
  const check = git(['apply', '-R', '--check', '--binary', '--whitespace=nowarn', job.patch], {
    cwd: root,
    allowFail: true,
  });
  if (check.code !== 0) {
    return {
      ok: false,
      message: `Cannot undo merge because files have changed since the merge: ${(check.stderr || check.stdout).trim()}`,
    };
  }
  git(['apply', '-R', '--binary', '--whitespace=nowarn', job.patch], { cwd: root });
  return { ok: true, message: 'Reverted merged changes.' };
}

/**
 * Remove a job's git worktree, delete its branch, and prune stale worktree metadata. Never throws.
 * @param {{ worktree?: { dir: string, branch?: string, root?: string }, dir?: string, branch?: string, root?: string }} job
 */
export function removeWorktree(job) {
  try {
    const wt = job?.worktree || job;
    if (!wt || !wt.dir) return;
    const { dir, branch, root } = wt;
    if (root) {
      git(['worktree', 'remove', '--force', dir], { cwd: root, allowFail: true });
      if (branch) git(['branch', '-D', branch], { cwd: root, allowFail: true });
    }
    rmSync(dir, { recursive: true, force: true });
    if (root) git(['worktree', 'prune'], { cwd: root, allowFail: true });
  } catch {
    /* never throws */
  }
}

/**
 * Run the configured check command in `dir` via the platform shell and return the last 4000 chars of output.
 * @param {string} command
 * @param {string} dir
 * @param {number} [timeoutSec=600]
 * @returns {{ ok: boolean, code: number | 'timeout', output: string, durationMs: number, command: string }}
 */
export function runCheck(command, dir, timeoutSec = 600) {
  const start = Date.now();
  const res = spawnSync(command, {
    cwd: dir,
    shell: true,
    encoding: 'utf8',
    timeout: timeoutSec * 1000,
    windowsHide: true,
    env: { ...process.env, CI: '1' },
    maxBuffer: MAX_BUFFER,
  });
  const durationMs = Date.now() - start;
  const output = ((res.stdout || '') + (res.stderr || '')).slice(-4000);
  const timedOut = res.error?.code === 'ETIMEDOUT';
  const code = timedOut ? 'timeout' : (res.status ?? -1);
  const ok = !timedOut && res.status === 0;
  return { ok, code, output, durationMs, command };
}

/**
 * Read a job's patch file text, truncated to `maxChars`, or return `''` if missing.
 * @param {{ patch?: string }} job
 * @param {number} [maxChars=60000]
 * @returns {string}
 */
export function readPatch(job, maxChars = 60000) {
  if (!job?.patch || !existsSync(job.patch)) return '';
  const text = readFileSync(job.patch, 'utf8');
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n... (patch truncated)`;
}

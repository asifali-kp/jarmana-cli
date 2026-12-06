// Isolated git worktrees for Gemini agents that edit code, plus patch capture, merge, undo and check helpers.

import { spawn, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmdirSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { DEFAULT_LINK_DEPS_DIRS } from './config.mjs';
import { JARMANA_HOME, JOBS_DIR } from './paths.mjs';

const GIT_ARGS = [
  '-c', 'user.name=Jarmana',
  '-c', 'user.email=jarmana@localhost',
  '-c', 'commit.gpgsign=false',
];
const MAX_BUFFER = 64 * 1024 * 1024;
const MAX_CHECK_KEEP = 64 * 1024;
const CHECK_KILL_GRACE_MS = 5000;

function scanDepDirs(baseDir, names, { wantSymlinks }) {
  if (!names || names.size === 0) return [];
  const found = [];
  const walk = (absDir, relPrefix, depth) => {
    let entries;
    try {
      entries = readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === '.git') continue;
      const full = join(absDir, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      let st;
      try {
        st = lstatSync(full);
      } catch {
        continue;
      }
      if (names.has(entry.name)) {
        const match = wantSymlinks ? st.isSymbolicLink() : (!st.isSymbolicLink() && st.isDirectory());
        if (match) found.push(rel);
        continue;
      }
      if (depth < 2 && !st.isSymbolicLink() && st.isDirectory()) {
        walk(full, rel, depth + 1);
      }
    }
  };
  walk(baseDir, '', 0);
  return found;
}

function linkDepFolders(root, dir, names) {
  const links = [];
  for (const rel of scanDepDirs(root, names, { wantSymlinks: false })) {
    try {
      const ignored = git(['check-ignore', '-q', '--', rel], { cwd: root, allowFail: true });
      if (ignored.code !== 0) continue;

      const srcAbs = join(root, rel);
      const dstAbs = join(dir, rel);
      if (!statSync(dirname(dstAbs)).isDirectory()) continue;

      let dstExists = false;
      try {
        lstatSync(dstAbs);
        dstExists = true;
      } catch {
        /* target does not exist */
      }
      if (dstExists) continue;

      symlinkSync(srcAbs, dstAbs, process.platform === 'win32' ? 'junction' : 'dir');
      links.push(rel);
    } catch {
      /* ignore per-entry link errors */
    }
  }
  return links;
}

function unlinkDepLink(linkPath) {
  try {
    const st = lstatSync(linkPath);
    if (!st.isSymbolicLink()) return;
    if (process.platform === 'win32') {
      try {
        rmdirSync(linkPath);
      } catch {
        unlinkSync(linkPath);
      }
    } else {
      unlinkSync(linkPath);
    }
  } catch {
    /* ignore missing or already-removed links */
  }
}

function isNodeModulesPath(p) {
  const norm = String(p).replace(/\\/g, '/');
  return norm === 'node_modules' || norm.startsWith('node_modules/') || norm.includes('/node_modules/');
}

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
 * @param {{ linkDeps?: boolean, linkDepsDirs?: readonly string[] }} [options]
 * @returns {{ dir: string, branch: string, base: string, root: string, links: string[], linkDirs: string[] }}
 */
export function createWorktree(cwd, jobId, { linkDeps = true, linkDepsDirs = DEFAULT_LINK_DEPS_DIRS } = {}) {
  const root = repoRoot(cwd);
  const branch = `jarmana/${jobId}`;
  const dir = join(JARMANA_HOME, 'worktrees', jobId);
  mkdirSync(dirname(dir), { recursive: true });
  let links = [];
  const linkDirs = linkDeps ? [...(linkDepsDirs || DEFAULT_LINK_DEPS_DIRS)] : [];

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
    if (linkDeps && linkDirs.length > 0) {
      links = linkDepFolders(root, dir, new Set(linkDirs));
    }
    return { dir, branch, base, root, links, linkDirs };
  } catch (err) {
    removeWorktree({ dir, branch, root, links, linkDirs });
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
  // Dependency links must never be part of the change. With a directory-only ignore rule such as
  // `node_modules/` or `.venv/`, git on Linux/macOS treats a symlink as a file and stages it, so drop them from the index.
  const links = (job.worktree.links || [])
    .filter(Boolean)
    .map((rel) => String(rel).replace(/\\/g, '/').replace(/^\/+|\/+$/g, ''));
  if (links.length) {
    git(['rm', '-r', '--cached', '-q', '--ignore-unmatch', '--', ...links], { cwd: dir, allowFail: true });
  }
  const patch = git(['diff', '--cached', '--binary', base], { cwd: dir, binary: true }).stdout;
  const numstat = git(
    ['-c', 'core.quotepath=false', 'diff', '--cached', '--numstat', '-z', '--no-renames', base],
    { cwd: dir },
  ).stdout;

  const isLinkedPath = (p) => {
    const norm = String(p).replace(/\\/g, '/');
    return links.some((link) => norm === link || norm.startsWith(`${link}/`));
  };

  const files = [];
  for (const record of numstat.split('\0')) {
    if (!record) continue;
    const [addedRaw, deletedRaw, ...rest] = record.split('\t');
    const path = rest.join('\t');
    if (isLinkedPath(path) || isNodeModulesPath(path)) continue;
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
 * @param {{ worktree?: { dir: string, branch?: string, root?: string, links?: string[], linkDirs?: string[] }, dir?: string, branch?: string, root?: string, links?: string[], linkDirs?: string[] }} job
 */
export function removeWorktree(job) {
  try {
    const wt = job?.worktree || job;
    if (!wt || !wt.dir) return;
    const { dir, branch, root } = wt;

    // Unlink dependency junctions/symlinks before recursive removal so real dependency folders are never deleted.
    const toUnlink = new Set();
    for (const rel of wt.links || []) {
      if (rel) toUnlink.add(join(dir, rel));
    }
    const names = new Set([...DEFAULT_LINK_DEPS_DIRS, ...(wt.linkDirs || [])]);
    for (const rel of scanDepDirs(dir, names, { wantSymlinks: true })) {
      toUnlink.add(join(dir, rel));
    }
    for (const linkPath of toUnlink) {
      unlinkDepLink(linkPath);
    }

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
 * Expand `{files}` placeholders in a project check command with shell-quoted, forward-slash-normalised paths.
 * Returns `{ command, skip: true }` when `{files}` is present but no usable paths remain.
 * @param {string} command
 * @param {string[]} files
 * @param {{ platform?: NodeJS.Platform }} [options]
 * @returns {{ command: string, skip: boolean }}
 */
export function expandCheckCommand(command, files, { platform = process.platform } = {}) {
  if (!command.includes('{files}')) {
    return { command, skip: false };
  }
  if (!files || files.length === 0) {
    return { command, skip: true };
  }
  const quoted = [];
  for (const file of files) {
    const norm = String(file).replace(/\\/g, '/');
    if (platform === 'win32') {
      if (norm.includes('"') || norm.includes('%')) continue;
      quoted.push(`"${norm}"`);
    } else {
      quoted.push(`'${norm.replace(/'/g, "'\\''")}'`);
    }
  }
  if (quoted.length === 0) {
    return { command, skip: true };
  }
  const joined = quoted.join(' ');
  return { command: command.replaceAll('{files}', () => joined), skip: false };
}

/**
 * Run the configured check command asynchronously in `dir` via the platform shell and return the last 4000 chars of output.
 * Kills the entire process tree on timeout. Never rejects or throws.
 * @param {string} command
 * @param {string} dir
 * @param {number} [timeoutSec=600]
 * @returns {Promise<{ ok: boolean, code: number | 'timeout' | 'error', output: string, durationMs: number, command: string }>}
 */
export async function runCheck(command, dir, timeoutSec = 600) {
  const start = Date.now();
  return new Promise((resolve) => {
    let settled = false;
    let timedOut = false;
    let timer = null;
    let graceTimer = null;
    let output = '';

    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (graceTimer) clearTimeout(graceTimer);
      resolve(result);
    };

    const appendOutput = (chunk) => {
      output += chunk;
      if (output.length > MAX_CHECK_KEEP) {
        output = output.slice(-MAX_CHECK_KEEP);
      }
    };

    let child;
    try {
      child = spawn(command, {
        cwd: dir,
        shell: true,
        windowsHide: true,
        env: { ...process.env, CI: '1' },
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      finish({
        ok: false,
        code: 'error',
        output: err?.message || String(err),
        durationMs: Date.now() - start,
        command,
      });
      return;
    }

    const killTree = () => {
      if (!child.pid) return;
      if (process.platform === 'win32') {
        try {
          spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
            windowsHide: true,
            stdio: 'ignore',
          });
        } catch {
          /* ignore taskkill errors */
        }
      } else {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          try {
            child.kill('SIGKILL');
          } catch {
            /* ignore */
          }
        }
      }
    };

    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', appendOutput);
    child.stderr?.on('data', appendOutput);

    child.on('error', (err) => {
      finish({
        ok: false,
        code: 'error',
        output: err?.message || String(err),
        durationMs: Date.now() - start,
        command,
      });
    });

    child.on('close', (c) => {
      const durationMs = Date.now() - start;
      if (timedOut) {
        finish({
          ok: false,
          code: 'timeout',
          output: output.slice(-4000),
          durationMs,
          command,
        });
        return;
      }
      const code = typeof c === 'number' ? c : -1;
      finish({
        ok: code === 0,
        code,
        output: output.slice(-4000),
        durationMs,
        command,
      });
    });

    timer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      killTree();
      graceTimer = setTimeout(() => {
        finish({
          ok: false,
          code: 'timeout',
          output: output.slice(-4000),
          durationMs: Date.now() - start,
          command,
        });
      }, CHECK_KILL_GRACE_MS);
    }, Math.max(0, timeoutSec * 1000));
  });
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

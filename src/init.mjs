// Project detector and `.jarmana.json` / `.mcp.json` initializer for `jarmana init`.

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const NPM_DEFAULT_TEST = 'echo "Error: no test specified" && exit 1';

/**
 * Default code-intelligence MCP server entries written to `.mcp.json` when `--mcp` is used.
 */
export const MCP_SERVERS = {
  serena: {
    command: 'uvx',
    args: [
      '-p',
      '3.13',
      '--from',
      'git+https://github.com/oraios/serena',
      'serena',
      'start-mcp-server',
      '--context',
      'claude-code',
      '--project-from-cwd',
    ],
  },
  'ast-grep': {
    command: 'uvx',
    args: ['--from', 'git+https://github.com/ast-grep/ast-grep-mcp', 'ast-grep-server'],
  },
};

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readJsonSafe(filePath) {
  try {
    const raw = readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    return isPlainObject(parsed) ? { ok: true, data: parsed } : { ok: false, reason: 'expected a JSON object' };
  } catch (err) {
    return { ok: false, reason: err.message };
  }
}

function hasWorkspacesField(pkg) {
  if (Array.isArray(pkg.workspaces)) return pkg.workspaces.length > 0;
  if (isPlainObject(pkg.workspaces) && Array.isArray(pkg.workspaces.packages)) {
    return pkg.workspaces.packages.length > 0;
  }
  return false;
}

function countWorkspacePackageJsons(cwd) {
  let count = 0;
  for (const parent of ['apps', 'packages']) {
    const parentDir = join(cwd, parent);
    if (!existsSync(parentDir)) continue;
    let entries;
    try {
      entries = readdirSync(parentDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (existsSync(join(parentDir, entry.name, 'package.json'))) {
        count += 1;
        if (count > 1) return count;
      }
    }
  }
  return count;
}

/**
 * Inspect `cwd` and build a recommended `.jarmana.json` configuration and human-readable notes.
 * @param {string} cwd
 * @returns {{ config: { check: string | null, checkTimeoutSec: number, worktrees: boolean, linkDeps: boolean, review: boolean }, notes: string[] }}
 */
export function detectProject(cwd) {
  const notes = [];
  const pkgPath = join(cwd, 'package.json');
  const hasPkg = existsSync(pkgPath);

  let pkg = null;
  if (hasPkg) {
    const parsed = readJsonSafe(pkgPath);
    if (parsed.ok) {
      pkg = parsed.data;
    } else {
      notes.push(`Could not parse package.json (${parsed.reason}); check was left empty.`);
    }
  } else {
    notes.push('No package.json found (no Node project detected); check was left empty.');
  }

  const deps = new Set();
  const scripts = {};
  if (pkg) {
    for (const field of ['dependencies', 'devDependencies']) {
      if (isPlainObject(pkg[field])) {
        for (const name of Object.keys(pkg[field])) deps.add(name);
      }
    }
    if (isPlainObject(pkg.scripts)) {
      for (const [k, v] of Object.entries(pkg.scripts)) {
        if (typeof v === 'string') scripts[k] = v;
      }
    }
  }

  const scriptValues = Object.values(scripts);

  let lintCmd = null;
  let testCmd = null;

  if (pkg) {
    if (deps.has('oxlint') || scriptValues.some((s) => s.includes('oxlint'))) {
      lintCmd = 'npx oxlint {files}';
      notes.push('Lint: oxlint found, checking only changed files.');
    } else if (deps.has('eslint')) {
      lintCmd = 'npx eslint --no-warn-ignored {files}';
      notes.push('Lint: eslint found, checking only changed files.');
    } else if (deps.has('@biomejs/biome')) {
      lintCmd = 'npx biome check {files}';
      notes.push('Lint: @biomejs/biome found, checking only changed files.');
    }

    if (deps.has('vitest') || scriptValues.some((s) => s.includes('vitest'))) {
      testCmd = 'npx vitest related --run {files}';
      notes.push('Test: vitest found, running related tests for changed files.');
    } else if (deps.has('jest')) {
      testCmd = 'npx jest --findRelatedTests --passWithNoTests {files}';
      notes.push('Test: jest found, running related tests for changed files.');
    } else if (typeof scripts.test === 'string' && scripts.test.trim() && scripts.test.trim() !== NPM_DEFAULT_TEST) {
      testCmd = 'npm test';
      notes.push('Test: package.json test script found, using npm test.');
    }
  }

  const parts = [lintCmd, testCmd].filter(Boolean);
  const check = parts.length ? parts.join(' && ') : null;

  const isMonorepo = (pkg && hasWorkspacesField(pkg)) || countWorkspacePackageJsons(cwd) > 1;
  const checkTimeoutSec = isMonorepo ? 900 : 600;
  if (isMonorepo) {
    notes.push('Timeout: monorepo detected, set checkTimeoutSec to 900s.');
  }

  if (existsSync(join(cwd, 'tsconfig.json'))) {
    notes.push('TypeScript: tsconfig.json found; consider adding a type check (e.g. "npx tsc --noEmit") to "check" if it is fast enough.');
  }

  for (const key of Object.keys(scripts)) {
    if (key.startsWith('check:')) {
      notes.push(`Script "${key}" found; consider appending "npm run ${key}" to "check".`);
    }
  }

  const config = {
    check,
    checkTimeoutSec,
    worktrees: true,
    linkDeps: true,
    review: true,
  };

  return { config, notes };
}

/**
 * Generate `.jarmana.json` (and optionally register MCP servers in `.mcp.json`) for `cwd`.
 * @param {string} cwd
 * @param {{ force?: boolean, mcp?: boolean, dryRun?: boolean }} [options]
 * @returns {{ written: string[], skipped: string[], config: ReturnType<typeof detectProject>['config'], notes: string[] }}
 */
export function runInit(cwd, { force = false, mcp = false, dryRun = false } = {}) {
  const { config, notes: detectedNotes } = detectProject(cwd);
  const notes = [...detectedNotes];
  const written = [];
  const skipped = [];

  const jarmanaPath = join(cwd, '.jarmana.json');
  if (existsSync(jarmanaPath) && !force) {
    skipped.push(`${jarmanaPath}: already exists (use --force to overwrite)`);
  } else if (!dryRun) {
    writeFileSync(jarmanaPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
    written.push(jarmanaPath);
  }

  if (mcp) {
    const mcpPath = join(cwd, '.mcp.json');
    let mcpData = {};
    let canUpdateMcp = true;

    if (existsSync(mcpPath)) {
      const parsed = readJsonSafe(mcpPath);
      if (!parsed.ok) {
        skipped.push(`${mcpPath}: invalid JSON (${parsed.reason})`);
        canUpdateMcp = false;
      } else {
        mcpData = parsed.data;
      }
    }

    if (canUpdateMcp) {
      if (mcpData.mcpServers === undefined) {
        mcpData.mcpServers = {};
      } else if (!isPlainObject(mcpData.mcpServers)) {
        skipped.push(`${mcpPath}: "mcpServers" is not a JSON object`);
        canUpdateMcp = false;
      }
    }

    if (canUpdateMcp) {
      const added = [];
      const existing = [];
      for (const [name, server] of Object.entries(MCP_SERVERS)) {
        if (Object.hasOwn(mcpData.mcpServers, name)) {
          existing.push(name);
        } else {
          mcpData.mcpServers[name] = { command: server.command, args: [...server.args] };
          added.push(name);
        }
      }

      if (added.length) {
        notes.push(`MCP (.mcp.json): ${dryRun ? 'would add' : 'added'} ${added.join(', ')}.`);
      }
      if (existing.length) {
        notes.push(`MCP (.mcp.json): ${existing.join(', ')} already present (kept existing).`);
      }

      if (!dryRun && added.length) {
        writeFileSync(mcpPath, `${JSON.stringify(mcpData, null, 2)}\n`, 'utf8');
        written.push(mcpPath);
      }
    }

    notes.push('MCP: Serena requires uv (https://docs.astral.sh/uv/).');
    notes.push('MCP: ast-grep MCP requires the ast-grep CLI on PATH (npm i -g @ast-grep/cli, cargo install ast-grep --locked, or brew install ast-grep).');
    notes.push('MCP: Claude Code will ask to approve the project MCP servers on first start.');
    notes.push("MCP: Jarmana blocks Serena's editing and shell tools so all edits still go through Gemini agents.");
  }

  return { written, skipped, config, notes };
}

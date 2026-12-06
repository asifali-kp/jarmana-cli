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

function readTextSafe(filePath) {
  try {
    return readFileSync(filePath, 'utf8').toLowerCase();
  } catch {
    return '';
  }
}

function readDirSafe(dirPath) {
  try {
    return readdirSync(dirPath);
  } catch {
    return [];
  }
}

function firstExisting(cwd, candidates) {
  return candidates.find((name) => existsSync(join(cwd, name))) ?? null;
}

const PYTHON_MARKERS = ['pyproject.toml', 'setup.py', 'setup.cfg', 'requirements.txt', 'requirements-dev.txt', 'Pipfile'];
const PYTHON_TEXT_FILES = ['pyproject.toml', 'setup.cfg', 'requirements.txt', 'requirements-dev.txt', 'Pipfile'];
const GRADLE_MARKERS = ['build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts'];
const DOTNET_EXT_RE = /\.(sln|slnx|csproj|fsproj|vbproj)$/i;

function detectNode(cwd) {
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

  let lint = null;
  let test = null;

  if (pkg) {
    if (deps.has('oxlint') || scriptValues.some((s) => s.includes('oxlint'))) {
      lint = 'npx oxlint {files}';
      notes.push('Lint: oxlint found, checking only changed files.');
    } else if (deps.has('eslint')) {
      lint = 'npx eslint --no-warn-ignored {files}';
      notes.push('Lint: eslint found, checking only changed files.');
    } else if (deps.has('@biomejs/biome')) {
      lint = 'npx biome check {files}';
      notes.push('Lint: @biomejs/biome found, checking only changed files.');
    }

    if (deps.has('vitest') || scriptValues.some((s) => s.includes('vitest'))) {
      test = 'npx vitest related --run {files}';
      notes.push('Test: vitest found, running related tests for changed files.');
    } else if (deps.has('jest')) {
      test = 'npx jest --findRelatedTests --passWithNoTests {files}';
      notes.push('Test: jest found, running related tests for changed files.');
    } else if (typeof scripts.test === 'string' && scripts.test.trim() && scripts.test.trim() !== NPM_DEFAULT_TEST) {
      test = 'npm test';
      notes.push('Test: package.json test script found, using npm test.');
    }
  }

  const isMonorepo = (pkg && hasWorkspacesField(pkg)) || countWorkspacePackageJsons(cwd) > 1;

  if (existsSync(join(cwd, 'tsconfig.json'))) {
    notes.push('TypeScript: tsconfig.json found; consider adding a type check (e.g. "npx tsc --noEmit") to "check" if it is fast enough.');
  }

  for (const key of Object.keys(scripts)) {
    if (key.startsWith('check:')) {
      notes.push(`Script "${key}" found; consider appending "npm run ${key}" to "check".`);
    }
  }

  return {
    id: 'node',
    name: 'Node.js',
    detected: hasPkg,
    marker: hasPkg ? 'package.json' : null,
    lint,
    test,
    notes,
    isMonorepo,
  };
}

function detectPython(cwd) {
  const marker = firstExisting(cwd, PYTHON_MARKERS);
  if (!marker) {
    return { id: 'python', name: 'Python', detected: false, marker: null, lint: null, test: null, notes: [] };
  }

  const texts = PYTHON_TEXT_FILES
    .map((file) => join(cwd, file))
    .filter((filePath) => existsSync(filePath))
    .map((filePath) => readTextSafe(filePath));

  const notes = [];
  let lint = null;
  let test = null;

  if (existsSync(join(cwd, 'ruff.toml')) || existsSync(join(cwd, '.ruff.toml')) || texts.some((t) => t.includes('ruff'))) {
    lint = 'ruff check .';
    notes.push('Lint: ruff found, using ruff check .');
  }

  if (existsSync(join(cwd, 'pytest.ini')) || existsSync(join(cwd, 'conftest.py')) || texts.some((t) => t.includes('pytest'))) {
    test = 'python -m pytest -q';
    notes.push('Test: pytest found, using python -m pytest -q');
  }

  return { id: 'python', name: 'Python', detected: true, marker, lint, test, notes };
}

function detectGo(cwd) {
  if (!existsSync(join(cwd, 'go.mod'))) {
    return { id: 'go', name: 'Go', detected: false, marker: null, lint: null, test: null, notes: [] };
  }
  const lint = 'go vet ./...';
  const test = 'go test ./...';
  return {
    id: 'go',
    name: 'Go',
    detected: true,
    marker: 'go.mod',
    lint,
    test,
    notes: [`Go: go.mod found, using ${lint} && ${test}`],
  };
}

function detectRust(cwd) {
  if (!existsSync(join(cwd, 'Cargo.toml'))) {
    return { id: 'rust', name: 'Rust', detected: false, marker: null, lint: null, test: null, notes: [] };
  }
  const lint = 'cargo check --all-targets';
  const test = 'cargo test';
  return {
    id: 'rust',
    name: 'Rust',
    detected: true,
    marker: 'Cargo.toml',
    lint,
    test,
    notes: [`Rust: Cargo.toml found, using ${lint} && ${test}`],
  };
}

function detectJava(cwd, platform) {
  const gradleMarker = firstExisting(cwd, GRADLE_MARKERS);
  if (gradleMarker) {
    const hasWrapper = existsSync(join(cwd, 'gradlew'));
    const test = hasWrapper ? (platform === 'win32' ? 'gradlew.bat test' : './gradlew test') : 'gradle test';
    return {
      id: 'java',
      name: 'Java/Kotlin',
      detected: true,
      marker: gradleMarker,
      lint: null,
      test,
      notes: [`Java/Kotlin: ${gradleMarker} found, using ${test}`],
    };
  }

  if (existsSync(join(cwd, 'pom.xml'))) {
    const hasWrapper = existsSync(join(cwd, 'mvnw'));
    const test = hasWrapper ? (platform === 'win32' ? 'mvnw.cmd -q test' : './mvnw -q test') : 'mvn -q test';
    return {
      id: 'java',
      name: 'Java/Kotlin',
      detected: true,
      marker: 'pom.xml',
      lint: null,
      test,
      notes: [`Java/Kotlin: pom.xml found, using ${test}`],
    };
  }

  return { id: 'java', name: 'Java/Kotlin', detected: false, marker: null, lint: null, test: null, notes: [] };
}

function detectDotnet(cwd) {
  const marker = readDirSafe(cwd).find((name) => DOTNET_EXT_RE.test(name)) ?? null;
  if (!marker) {
    return { id: 'dotnet', name: '.NET', detected: false, marker: null, lint: null, test: null, notes: [] };
  }
  return {
    id: 'dotnet',
    name: '.NET',
    detected: true,
    marker,
    lint: null,
    test: 'dotnet test',
    notes: [`.NET: ${marker} found, using dotnet test`],
  };
}

function formatCheck(result) {
  const parts = [result.lint, result.test].filter(Boolean);
  return parts.length ? parts.join(' && ') : null;
}

/**
 * Inspect `cwd` and build a recommended `.jarmana.json` configuration, human-readable notes, and detected ecosystem.
 * @param {string} cwd
 * @param {{ platform?: NodeJS.Platform }} [options]
 * @returns {{ config: { check: string | null, checkTimeoutSec: number, worktrees: boolean, linkDeps: boolean, review: boolean }, notes: string[], ecosystem: 'node' | 'python' | 'go' | 'rust' | 'java' | 'dotnet' | null }}
 */
export function detectProject(cwd, { platform = process.platform } = {}) {
  const nodeResult = detectNode(cwd);
  const results = [
    nodeResult,
    detectPython(cwd),
    detectGo(cwd),
    detectRust(cwd),
    detectJava(cwd, platform),
    detectDotnet(cwd),
  ].map((res) => ({ ...res, check: formatCheck(res) }));

  const chosen = results.find((res) => res.check !== null) ?? null;
  const check = chosen ? chosen.check : null;
  const ecosystem = chosen ? chosen.id : null;

  const notes = [...nodeResult.notes];
  if (chosen && chosen.id !== 'node') {
    notes.push(...chosen.notes);
  }

  for (const res of results) {
    if (res !== chosen && res.detected && res.check) {
      notes.push(`Also detected ${res.name} (${res.marker}); consider adding "${res.check}" to "check".`);
    }
  }

  const anyDetected = results.some((res) => res.detected);
  if (!anyDetected) {
    notes.push('No supported project files found (package.json, pyproject.toml, requirements.txt, go.mod, Cargo.toml, build.gradle, pom.xml, *.sln, *.csproj); check was left empty.');
  } else if (check === null) {
    for (const res of results) {
      if (res.detected) {
        notes.push(`Detected ${res.name} but no linter or test runner was found; check was left empty.`);
      }
    }
  }

  const isCompiledEcosystem = ecosystem === 'rust' || ecosystem === 'java' || ecosystem === 'dotnet';
  const checkTimeoutSec = nodeResult.isMonorepo || isCompiledEcosystem ? 900 : 600;
  if (nodeResult.isMonorepo) {
    notes.push('Timeout: monorepo detected, set checkTimeoutSec to 900s.');
  } else if (isCompiledEcosystem) {
    notes.push('Timeout: compiled project, set checkTimeoutSec to 900s.');
  }

  const config = {
    check,
    checkTimeoutSec,
    worktrees: true,
    linkDeps: true,
    review: true,
  };

  return { config, notes, ecosystem };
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

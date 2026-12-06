# Project configuration (`.jarmana.json`)

Jarmana looks for an optional `.jarmana.json` file in the project root (the folder Jarmana was started in, or the `cwd` Claude passes to `run_agents`). All keys are optional; omitted or invalid keys fall back to their defaults.

## Keys

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `check` | `string \| null` | `null` | Shell command run asynchronously in a writer's isolated worktree after it finishes with non-empty changes (for example `"npm test"` or `"npx eslint --no-warn-ignored {files}"`), without blocking Jarmana. If `{files}` is present, Jarmana replaces it with the agent's changed files that still exist, quoted and relative to the project folder (and skips the check if none remain). Runs with `CI=1`, kills the whole process tree on timeout, and returns pass/fail, exit code, duration, and the last 4000 characters of output. |
| `checkTimeoutSec` | `number` | `600` | Timeout in seconds for the `check` command. Must be a finite number greater than `0`. |
| `effort` | `string` | `"low"` | Default reasoning effort passed to `agy` when an agent does not specify `effort`. Valid values: `"low"`, `"medium"`, `"high"`, `"xhigh"`, `"max"`. |
| `model` | `string \| null` | `null` | Default `agy` model ID used when an agent does not specify `model` (for example `"gemini-4-hydrogen-high"`). `null` uses `agy`'s default model. |
| `maxAgents` | `number \| null` | `null` | Maximum number of agents allowed in a single `run_agents` call. Must be a positive integer. `null` uses the tool's built-in limit (32). |
| `allowedPaths` | `string[] \| null` | `null` | Repo-relative glob patterns restricting which files an isolated writer may modify. If a job touches files outside these patterns, `merge_job` and `jarmana jobs merge` refuse unless `force: true` / `--force` is passed. `null` or `[]` allows all paths. |
| `worktrees` | `boolean` | `true` | Whether `accept-edits` agents run in isolated git worktrees by default (in git repositories with at least one commit). Can be overridden per agent via `isolate`. |
| `linkDeps` | `boolean` | `true` | Links the git-ignored dependency folders named in `linkDepsDirs` from the repo root (and up to two folder levels deep) into each agent worktree as junctions on Windows or symlinks elsewhere, so `check` commands can run without reinstalling dependencies. Tracked folders are never linked, and links are never part of the change. Set `false` to disable. |
| `linkDepsDirs` | `string[]` | `["node_modules", ".venv", "venv", "vendor"]` | Folder names (not paths) that `linkDeps` links when they are git-ignored. Add others such as `"target"` or `".gradle"` if your checks need them. Note: a linked Python virtualenv with an editable install of your package may import the code from your main folder rather than the agent's worktree; run tests with `python -m pytest` from the project root to import the worktree's code. |
| `review` | `boolean` | `false` | Whether `accept-edits` agents with non-empty patches automatically trigger a separate Gemini reviewer agent (`mode: "plan"`, `effort: "medium"`). Can be overridden per agent via `review`. |
| `notify` | `boolean` | `true` | Whether to send a desktop notification when a `run_agents` batch takes longer than 60 seconds. Set `JARMANA_NO_NOTIFY=1` to disable globally. |
| `claudeEdits` | `boolean` | `false` | When `true`, turns off edit enforcement: Claude's `Edit`, `Write`, and `NotebookEdit` tools are not denied and the `PreToolUse` shell-write guard hook is omitted. |

## Generating a config: `jarmana init`

Run `jarmana init` in a project directory to generate a starter `.jarmana.json` based on the project's manifest files (`package.json`, `pyproject.toml`, `go.mod`, `Cargo.toml`, `build.gradle`, `pom.xml`, `*.csproj`, ...) and folder layout:

```sh
jarmana init [--cwd <project>] [--mcp] [--force] [--dry-run]
```

- `--cwd <project>`: Target project directory (defaults to the current working directory).
- `--mcp`: Also register `serena` and `ast-grep` in `.mcp.json` (creates `.mcp.json` if missing, never overwrites existing server entries, and leaves invalid `.mcp.json` files untouched).
- `--force`: Overwrite an existing `.jarmana.json`.
- `--dry-run`: Print the detected config and notes without writing any files.

### Detection rules

- **Node.js lint**: `oxlint` -> `npx oxlint {files}`; else `eslint` -> `npx eslint --no-warn-ignored {files}`; else `@biomejs/biome` -> `npx biome check {files}`.
- **Node.js test**: `vitest` -> `npx vitest related --run {files}`; else `jest` -> `npx jest --findRelatedTests --passWithNoTests {files}`; else a non-default `scripts.test` -> `npm test`.
- **Python** (`pyproject.toml`, `setup.py`, `setup.cfg`, `requirements.txt`, `requirements-dev.txt` or `Pipfile`): ruff configured or listed -> `ruff check .`; pytest configured or listed (or `pytest.ini` / `conftest.py`) -> `python -m pytest -q`.
- **Go** (`go.mod`): `go vet ./... && go test ./...`.
- **Rust** (`Cargo.toml`): `cargo check --all-targets && cargo test`.
- **Java/Kotlin**: Gradle (`build.gradle[.kts]` or `settings.gradle[.kts]`) -> `./gradlew test` (`gradlew.bat test` on Windows) when the wrapper exists, else `gradle test`; otherwise Maven (`pom.xml`) -> `./mvnw -q test` (`mvnw.cmd -q test` on Windows) or `mvn -q test`.
- **.NET** (`*.sln`, `*.slnx`, `*.csproj`, `*.fsproj`, `*.vbproj`): `dotnet test`.
- **Several ecosystems**: checked in the order Node.js, Python, Go, Rust, Java/Kotlin, .NET; the first with a usable command becomes `check` and the others are listed in the notes as suggestions.
- **Timeout**: `900` seconds for Node.js monorepos (`workspaces` configured, or multiple `package.json` files under `apps/*/` or `packages/*/`) and for Rust, Java/Kotlin and .NET projects; otherwise `600` seconds.
- **Defaults**: Sets `review: true`, `linkDeps: true`, and `worktrees: true`, leaving all other keys at their defaults.
- **Notes**: Flags `tsconfig.json` (suggesting `npx tsc --noEmit`) and any `check:*` scripts (suggesting `npm run <key>`).

### The `{files}` placeholder

When `check` includes `{files}`, Jarmana replaces `{files}` with the agent's changed files that still exist, quoted and relative to the project folder. When an agent changed no files, the check is skipped.

## `allowedPaths` glob syntax

Paths are matched relative to the repository root. Backslashes (`\`) are normalized to `/`, and leading `./` prefixes are stripped.

| Pattern | Matches | Example |
| --- | --- | --- |
| `*` | Any characters except `/` | `src/*.mjs` matches `src/config.mjs`, not `src/sub/a.mjs` |
| `?` | A single character except `/` | `file-?.txt` matches `file-1.txt` |
| `**/` | Zero or more directory segments | `**/test/*.mjs` matches `test/a.mjs` and `pkg/test/a.mjs` |
| `**` | Any characters across directories | `src/**` matches `src/a.mjs` and `src/sub/b.mjs` |
| Trailing `/` | Shorthand for `/**` | `src/` is treated as `src/**` |

## Validation warnings

If `.jarmana.json` contains invalid JSON, is not a JSON object, has unknown keys, or has a value of the wrong type, Jarmana records a warning and falls back to the default value for that key (or all keys if the file cannot be parsed).

Warnings are surfaced in two places:

- Printed in yellow at startup when running in `--plain` or headless (`-p`) mode.
- Prepended as `Config warnings: ...` to the `run_agents` MCP tool response.

## Examples

### Node.js project with `npm test`

```json
{
  "check": "npm run check && npm test",
  "checkTimeoutSec": 300,
  "review": true,
  "allowedPaths": ["src/", "test/", "bin/"]
}
```

### Python project with `pytest` and `allowedPaths`

```json
{
  "check": "pytest -q",
  "effort": "medium",
  "maxAgents": 4,
  "allowedPaths": ["app/**", "tests/*.py", "pyproject.toml"]
}
```

### Let Claude edit directly

```json
{
  "claudeEdits": true,
  "worktrees": false,
  "notify": false
}
```

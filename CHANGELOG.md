# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.3.0] - 2026-12-04

### Added

- `jarmana init [--mcp] [--force] [--dry-run]`: detects the project's linter (oxlint, ESLint, Biome) and test runner (Vitest, Jest, npm test) and writes a `.jarmana.json` whose check runs only on the files an agent changed; monorepos get a longer check timeout. `--mcp` adds the Serena and ast-grep code-intelligence MCP servers to the project's `.mcp.json` without overwriting existing entries.
- `{files}` placeholder in the `check` command: replaced with the agent's changed files (quoted, relative to the project folder); the check is skipped when there are none.
- Claude is told to prefer code-intelligence MCP tools (Serena, ast-grep) for navigating large repos.
- `jarmana init` now also detects Python (ruff, pytest), Go (`go vet`, `go test`), Rust (`cargo check`, `cargo test`), Java/Kotlin (Gradle or Maven, using the wrapper when present) and .NET (`dotnet test`) projects. When several are present the first one with a usable command is chosen and the others are listed as suggestions; compiled projects get a 900 s check timeout.
- `linkDepsDirs` option in `.jarmana.json` (default `["node_modules", ".venv", "venv", "vendor"]`): the git-ignored dependency folders linked into agent worktrees, so checks also work in Python and PHP/Go-vendor projects. Tracked folders are never linked.
- `run_agents` takes an optional `cwd`, so agents work in the right project after the folder is changed inside Claude Code (for example with `/cd`).

### Changed

- Repository links (npm homepage, repository and issues, README, CONTRIBUTING, SECURITY, issue templates) now point to https://github.com/asifali-kp/jarmana-cli.

### Fixed

- After `/cd` inside a Jarmana session, Gemini agents kept working in the folder Jarmana was started in. Claude is now told to pass `cwd` to `run_agents` when its folder changed.

### Security

- Serena's file-editing and shell tools (e.g. `replace_symbol_body`, `create_text_file`, `execute_shell_command`) are denied to Claude, so adding Serena cannot bypass the rule that all code is written by Gemini agents.

## [1.2.0] - 2026-12-04

### Added

- `npm run verify`: one release gate to run before every launch (clean git tree, CHANGELOG entry for the version, syntax check, tests, and a smoke test that packs the real npm tarball, installs it into a temp project and runs `jarmana --version`). `prepublishOnly` now runs it, and a new `Release` workflow publishes tagged versions to npm with provenance. See docs/releasing.md.
- End-to-end tests of the Gemini agent pipeline (account pool, slot locks, worktree isolation, empty-answer retry, failures, merge and undo) using a fake `agy`, so they run in CI without accounts.
- `linkDeps` option in `.jarmana.json` (default `true`): git-ignored `node_modules` folders (repo root and up to two levels deep) are linked into each agent worktree, so check commands such as `vitest` work in monorepos. Links are removed before the worktree is deleted and are never included in the change.
- CI: smoke-pack on Windows, macOS and Linux, and a coverage job.

### Fixed

- The project `check` command no longer freezes Jarmana while it runs (other agents and progress kept updating), and a timeout now kills the whole process tree, not just the shell.

## [1.1.2] - 2026-12-03

### Fixed

- Gemini agents no longer fail with "Prompt too long for the Windows command line": Jarmana now sends each agent's prompt to `agy` on standard input (`--input-format stream-json`) instead of as a `-p` argument, so prompts have no length limit.

## [1.1.1] - 2026-12-02

### Added

- Set `JARMANA_DEBUG_INPUT=1` to log raw keyboard input, what is forwarded to Claude, and terminal mode changes to `input-debug.log` in Jarmana's home folder, for diagnosing paste and key problems.

### Fixed

- Copy and paste inside Jarmana: dragging in Claude's area selects and copies text, right-click pastes, and clipboard copies made by Claude Code (OSC 52) now reach the terminal.

## [1.1.0] - 2026-12-02

### Added

- The pinned top bar shows the Jarmana version under the logo (inline next to the name on narrow terminals).

### Changed

- The MCP server reports the version from `package.json` instead of a hardcoded string.

## [0.4.0] - 2026-12-02

### Added

- Isolated git worktrees per `accept-edits` Gemini writer (seeded with uncommitted and untracked files), keeping the main working tree untouched until merged.
- Per-task diffs and lifecycle tools: `merge_job`, `discard_job`, `undo_job`, `get_job { diff: true }`, and `jarmana jobs show|merge|discard|undo <id>`.
- Built-in reviewer agent (`review: true` on `run_agents` or in `.jarmana.json`) returning `VERDICT: PASS` or `VERDICT: FAIL`.
- `PreToolUse` shell-write guard hook (`src/guard.mjs`) blocking file-writing `Bash`/`PowerShell` commands when edit enforcement is active.
- Per-project `.jarmana.json` configuration (`check`, `checkTimeoutSec`, `effort`, `model`, `maxAgents`, `allowedPaths`, `worktrees`, `review`, `notify`, `claudeEdits`).
- Per-agent `model` selection on `run_agents` (and default `model` in `.jarmana.json`).
- Automatic single retry when an agent returns an empty answer or no result.
- Desktop notifications for `run_agents` batches taking longer than 60 seconds (`JARMANA_NO_NOTIFY=1` to disable).
- `jarmana stats [--days N] [--by account|day|model]` backed by append-only `history.jsonl`.
- Background npm update check (at most once every 24 hours; `JARMANA_NO_UPDATE_CHECK=1` to disable) and `jarmana --version` / `-v` / `version`.
- Pluggable worker registry (`src/workers.mjs`) for registering additional worker CLIs.
- `npm test` suite using `node:test`, plus automatic file discovery in `npm run check` (`scripts/check.mjs`).

### Fixed

- Usage limits no longer turn into "usage unavailable" after Jarmana has been open for a while. Each check now runs in its own short-lived process that is always killed afterwards, a failed check keeps the last good numbers (shown in yellow as stale) instead of erasing them, failures are retried after 30 s, 2 min and 5 min, reset countdowns are stored as absolute times, and Jarmana windows share a per-account lock. The `/usage` screen reader waits for agy to settle, re-sends the command once if it was swallowed, and reads the full scrollback. Failed checks save agy's screen in `quota.json` for diagnosis.
- `gemini_capacity` now reports when each account's usage was read and whether the reading is stale.

### Changed

- Claude no longer writes code inside Jarmana. The orchestrator prompt now enforces a fixed loop: Claude plans, Gemini agents write the code (`accept-edits`), a separate Gemini reviewer agent checks it, Claude confirms with `git diff` and tests, and fixes go back to Gemini until it passes.
- Jarmana's launch settings deny Claude's `Edit`, `Write` and `NotebookEdit` tools. If no Gemini capacity is available, Claude stops and tells the user instead of coding.

## [0.3.0] - 2026-12-02

Initial public release.

### Added

- `jarmana` command that runs the real, interactive Claude Code inside a pseudo-terminal with a pinned header; `--plain` disables the header, and other arguments pass through to `claude`.
- Local MCP server exposing `run_agents`, `gemini_capacity` and `get_job`, so Claude can dispatch Gemini subagents through the Antigravity CLI (`agy`).
- Pool of the user's own Google accounts (`jarmana accounts add|set`), with per-account "agents at once" limits, even spreading of agents across accounts, queuing when all slots are busy, and slot locks shared across Jarmana windows.
- Status line showing accounts, remaining usage and running Gemini tasks.
- Orchestrator prompt that keeps Claude in charge of decisions while Gemini agents execute.
- `jarmana setup` and installers (`install.sh`, `install.ps1`, `install.cmd`) that install Claude Code and `agy` when missing.
- Windows, macOS and Linux support on Node.js 20 or newer.

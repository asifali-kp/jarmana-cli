# Contributing to Jarmana

Thanks for your interest in Jarmana! Bug reports, ideas, docs fixes and pull requests are all welcome.

## Development setup

You need Node.js 20 or newer. To exercise the full tool you also need Claude Code (`claude`) and the Antigravity CLI (`agy`) installed.

```sh
git clone https://github.com/nudgeacademy/jarmana-cli.git
cd jarmana-cli
npm install
npm link
jarmana            # start Claude Code inside Jarmana
jarmana --plain    # no pinned header; handy for debugging terminal issues
```

`npm install` runs a postinstall step that only does anything for global installs. For local development it is a no-op. You can also set `JARMANA_SKIP_SETUP=1` to skip it explicitly.

## Project layout

- `bin/jarmana.mjs` - CLI entry point and subcommands (`accounts`, `login`, `setup`, `jobs`, `stats`, ...).
- `src/launch.mjs`, `src/pinned.mjs`, `src/guard.mjs` - runs Claude Code in a pseudo-terminal with a pinned header and enforces edit rules via settings and the `PreToolUse` hook.
- `src/mcp-server.mjs`, `src/agy.mjs`, `src/workers.mjs`, `src/worktree.mjs`, `src/jobs.mjs`, `src/history.mjs` - the MCP server, pluggable worker registry, Gemini agent pool, isolated worktrees, job records, and stats history.
- `src/config.mjs`, `src/profiles.mjs`, `src/quota.mjs`, `src/quota-check.mjs`, `src/statusline.mjs`, `src/setup.mjs`, `src/notify.mjs`, `src/update-check.mjs`, `src/paths.mjs`, `src/banner.mjs` - `.jarmana.json` config, accounts, usage, status line, tool installation, notifications, update checks, paths, and branding.
- `scripts/check.mjs` - syntax check script for `bin/` and `src/`.
- `test/` - `node:test` test suite.

## Coding conventions

- Plain JavaScript as ES modules (`.mjs`), two-space indentation, single quotes, semicolons. No build step.
- Prefer Node built-ins (`node:fs`, `node:child_process`, ...) over new dependencies. Keep the dependency footprint small; justify any new package in your PR.
- Jarmana must work on Windows, macOS and Linux. Use `node:path` for paths, avoid shell-specific assumptions, and handle platform differences explicitly. If you touch terminal or PTY code, please test in Windows Terminal as well as a Unix terminal if you can.
- Keep comments short and explain why, not what.

## Checks and tests

Before opening a PR run:

```sh
npm run check
npm test
```

- `npm run check` runs `scripts/check.mjs`, which finds and syntax-checks (`node --check`) every `.mjs` file in `bin/` and `src/` automatically.
- `npm test` runs `node --test test/` using Node's built-in test runner. Because `src/paths.mjs` reads `JARMANA_HOME` when first imported, any test that touches Jarmana's data directory should set `process.env.JARMANA_HOME` to a temporary directory before dynamically importing `src/` modules.

## Adding a worker kind

`src/workers.mjs` provides a pluggable worker registry. Today Jarmana ships with `'agy'`. To add another worker kind, call `registerWorker(worker)` with a descriptor object:

```js
registerWorker({
  kind: 'my-worker',
  bin: 'my-worker-cli',
  preamble: '...',
  buildArgs(task) { /* return CLI args array */ },
  buildStdin(task) { /* optional: return text written to stdin (e.g. the prompt) */ },
  parseLine(line) { /* return { result }, { step, tokens }, or null */ },
  describeStep(step) { /* return short human-readable step string or null */ },
});
```

## Commit messages

Short and conventional-ish, in the imperative: `fix: handle empty account list`, `feat: add accounts set --max`, `docs: clarify install steps`.

## Pull requests

1. Fork the repo and create a branch from `main`.
2. Keep the change focused; unrelated cleanups belong in separate PRs.
3. Update the README and `CHANGELOG.md` (under "Unreleased") when behaviour changes.
4. Fill in the PR template, including which OS and terminal you tested on.
5. CI runs on Windows, macOS and Linux with Node 20 and 22; it must pass.

## Reporting bugs

Open an issue using the bug report form and include your OS, terminal, and the versions of Node, `claude --version`, `agy --version` and Jarmana. Please redact secrets from logs. **Never paste tokens or files from `~/.agent-harness`** (in particular `profiles/*/home/.gemini`). For security problems, see [SECURITY.md](SECURITY.md) instead of opening a public issue.

By contributing you agree that your contributions are licensed under the MIT License.

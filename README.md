<div align="center">

# JARMANA

**The real Claude Code terminal, with a pool of Gemini subagents. Claude thinks and reviews. Gemini writes all the code.**

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![npm version](https://img.shields.io/npm/v/jarmana)](https://www.npmjs.com/package/jarmana)
[![npm downloads](https://img.shields.io/npm/dm/jarmana)](https://www.npmjs.com/package/jarmana)
[![Node >=20](https://img.shields.io/badge/node-%3E%3D20-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![Platforms](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey)](#requirements)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](https://github.com/asifali-kp/jarmana-cli/pulls)

[Features](#features) · [Install](#installation) · [Quick start](#quick-start) · [How it works](#how-it-works) · [Contributing](#contributing)

</div>

---

## What is Jarmana?

Jarmana is a Node.js CLI that launches the **real, unmodified, interactive Claude Code** (`claude`) inside a pseudo-terminal and pins a JARMANA header above it. The header shows your Gemini agents, their live usage limits and a key bar. Jarmana also gives Claude an MCP server (`jarmana`) with tools (`run_agents`, `gemini_capacity`, `get_job`, `merge_job`, `discard_job`, `undo_job`) so Claude can dispatch Gemini subagents through the Antigravity CLI (`agy`), review isolated diffs, and merge or revert changes. The agents run across a pool of **your own signed-in Google accounts**, each with its own concurrency slots.

## Why

- **Claude thinks, Gemini codes.** Opus is the default model and acts as architect and reviewer. It plans the change, hands the implementation to Gemini agents on Antigravity, has a separate Gemini reviewer agent check the result, verifies it with your tests and sends fixes back until it is right. Claude never writes the code itself.
- **You keep 100% of Claude Code.** Slash commands, permission prompts, plan mode, `/resume`, Claude's own subagents, hooks and your settings all work as usual. Jarmana wraps Claude Code and does not patch it.
- **Capacity you can see.** Per-account slots, real Google usage limits and a live sub-agents panel stay on screen while you work.

## Screen layout

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│ JARMANA (logo)      │ acct1  ● running 1/2   5h ████████░░ 82%  wk ███████░░ 71% │
│                     │ acct2  ● idle    0/1   5h ██████████ 100% wk ██████████ 98%│
│                     │ session: 3 tasks · 41.2k new tokens                        │
│ [Ctrl+Q] then  H help  A accounts  N add  S sign in  R refresh  P panel          │
├──────────────────────────────────────────────────────────────┬─────────────────┤
│ Claude Code (fullscreen UI, unchanged)                       │ SUB-AGENTS      │
│                                                              │ acct1  5h 82%   │
│ > review the auth module                                     │ acct2  5h 100%  │
│                                                              │                 │
│ Opus: I'll split this across three Gemini agents...          │ acct1 auth-rev  │
│   run_agents([auth-login, auth-session, auth-tokens])        │  Read login.js  │
│                                                              │  42s  3.1k new  │
└──────────────────────────────────────────────────────────────┴─────────────────┘
```

The mockup is illustrative. Exact contents depend on terminal size and your accounts.

## Features

- 🧠 **Think → Gemini codes → sub-agent review → confirm.** Jarmana appends a fixed workflow to Claude's system prompt and denies Claude's `Edit`, `Write` and `NotebookEdit` tools, so every code change is written by a Gemini agent (see [Coding workflow](#coding-workflow)).
- 🤖 **Gemini agents on an account pool.** Claude calls `run_agents` with a name and a full spec per agent (up to 32 per call). It checks `gemini_capacity` first to size the batch.
- ⚖️ **Least-loaded slot assignment.** Each agent goes to the signed-in account with the fewest running agents. Ties go to the account added first. Agents beyond the free slots wait for the next one.
- 🔒 **Isolated accounts.** Each account has its own home folder and its own token, so accounts never share a login.
- 📊 **Live usage limits.** The pinned header shows each account's 5-hour and weekly limit (% left, time to refresh), read from agy's `/usage` screen, which costs no tokens.
- 🪟 **Pinned header and sub-agents panel.** The logo, agents and key bar never scroll away. The right quarter lists every Gemini task of the session: account, task, latest steps, time, and new vs cached tokens.
- ⌨️ **One leader key.** `Ctrl+Q` plus a letter, or a mouse click. Every other key goes to Claude Code.
- 🛡️ **Read-only by default.** Agents run in `plan` mode (research and reviews) unless Claude sends an implementation spec as `accept-edits`.
- 📦 **One-step installers** for Windows, macOS and Linux. They install Node, Claude Code and Antigravity CLI if missing.
- **Isolated worktrees per Gemini writer.** `accept-edits` agents run in isolated git worktrees seeded with your uncommitted and untracked files, so nothing touches your working tree until merged.
- **Built-in reviewer agent.** Pass `review: true` (or set it in `.jarmana.json`) to run a separate Gemini reviewer on the diff and return `VERDICT: PASS` or `FAIL`.
- **Shell-write guard hook.** A `PreToolUse` hook blocks file-writing `Bash` and `PowerShell` commands in addition to denying Claude's `Edit`, `Write` and `NotebookEdit` tools.
- **Per-project `.jarmana.json`.** Configure a project `check` command, `allowedPaths`, default `model` and `effort`, `maxAgents`, `worktrees`, `review`, `notify` and `claudeEdits`.
- **Per-task diffs with merge, discard and undo.** Inspect diffs with `get_job { diff: true }` or `jarmana jobs show <id>`, then apply, drop or revert them.
- **Model per agent.** Pick a specific `agy` model ID per agent in `run_agents` or set a project default.
- **Automatic retry of empty answers.** Agents that return an empty answer or no result are retried once automatically with a reminder to use file tools only.
- **Desktop notifications for long batches.** `run_agents` batches taking over 60 seconds send a desktop notification when finished.
- **`jarmana stats`.** View task counts, failures, rate limits, retries, tokens and average duration by account, day or model.
- **Update notice.** Checks npm in the background at most once every 24 hours and prints a notice when a newer version is available.
- **Pluggable workers.** Worker CLIs are registered through `src/workers.mjs` (`agy` by default), making it straightforward to add new worker kinds.
- **Dependencies in agent worktrees.** Git-ignored dependency folders (`node_modules`, `.venv`, `venv`, `vendor`; configurable with `linkDepsDirs`) are linked into each writer's worktree (`linkDeps`, on by default), so check commands run there; links are never part of the change.
- **Non-blocking checks.** The project `check` command runs without freezing Jarmana, and a timeout stops the whole process tree.
- **Release gate.** `npm run verify` runs the syntax check, tests and an install test of the packed npm package before every publish (see docs/releasing.md).
- **`jarmana init`.** Detects the project's linter and test runner (Node.js, Python, Go, Rust, Java/Kotlin, .NET) and writes a `.jarmana.json` with a matching check (Node.js checks run only on the files an agent changed, via `{files}`); `--mcp` adds the Serena and ast-grep code-intelligence MCP servers.
- **Safe code intelligence.** Serena's editing and shell tools are blocked for Claude, so all code is still written by Gemini agents.

## Requirements

- **Node.js 20 or newer**
- **Claude Code** (`claude`). It needs a paid Claude plan or an API key.
- **Antigravity CLI** (`agy`) and one or more Google accounts that you are allowed to use with it.
- Windows, macOS or Linux. On Windows, use Windows Terminal (or VS Code's terminal) for mouse support.

Jarmana does not start without `claude` and `agy`. If either is missing, it installs it with the official installer, or tells you how to install it by hand.

## Installation

```sh
npm install -g jarmana
```

The postinstall step installs Claude Code and Antigravity CLI if they are missing. Set `JARMANA_SKIP_SETUP=1` to skip it. Run `jarmana setup` at any time to check or repair your install.

### From source

```sh
git clone https://github.com/asifali-kp/jarmana-cli.git
cd jarmana-cli
npm install
npm link
jarmana setup
```

For a plain local install (`npm install` without `-g`), the postinstall step is a no-op.

### Packaged installer

Build the package once on any machine with Node 20+:

```sh
npm run pack        # writes dist/jarmana-1.3.0.tgz
```

Copy that file together with `install.cmd`, `install.ps1` and `install.sh` (or the whole folder), then run:

| System | Run |
| --- | --- |
| Windows | double-click `install.cmd`, or `powershell -ExecutionPolicy Bypass -File install.ps1 [path\to\jarmana-1.3.0.tgz]` |
| macOS / Linux | `bash install.sh [path/to/jarmana-1.3.0.tgz]` |

<details>
<summary>What the installer does</summary>

1. Installs Node.js 20+ if needed: winget on Windows, Homebrew on macOS, or nvm (no sudo) on Linux and on Macs without Homebrew.
2. Installs the `jarmana` command globally. On Linux, if npm's global folder needs sudo, it uses `~/.npm-global`.
3. Runs `jarmana setup`, which installs whatever is missing:
   - **Claude Code** from `claude.ai/install.sh` or `install.ps1`.
   - **Antigravity CLI** from `antigravity.google/cli/install.sh` or `install.ps1`.
4. Checks both versions.

`npm install -g jarmana-1.3.0.tgz` on its own also works, because its postinstall step installs the two CLIs. To skip that step, set `JARMANA_SKIP_SETUP=1`.

</details>

## Quick start

**1. Sign in to Claude Code.** It asks the first time you run it. You can also do it up front:

```sh
jarmana login claude
```

**2. Add your Antigravity accounts.** agy prints a Google sign-in URL. Open it, sign in, and paste the code into that same terminal. Do not paste it into a chat.

```sh
jarmana accounts add acct1 --max 2    # up to 2 agents at once on this account
jarmana accounts add acct2
jarmana accounts list                 # sign-in state, email, agents at once
```

You can also add accounts inside Jarmana with `Ctrl+Q` then `N`.

**3. Finish agy's first-run screens.** In Jarmana press `Ctrl+Q` then `G` once per account and complete agy's Terms / data-use screens yourself. Jarmana never answers them. Usage limits appear after that.

**4. Launch.**

```sh
jarmana                                  # in the current folder
jarmana --cwd ~/projects/my-app          # in another folder
jarmana "review the auth module"         # with an initial prompt
jarmana --continue                       # any other arguments go straight to claude
jarmana --model sonnet
```

## Usage

### Commands

| Command | Description |
| --- | --- |
| `jarmana [--cwd <dir>] [--plain] [claude args]` | Start Claude Code inside Jarmana. Opus is the default model unless you pass `--model`. |
| `jarmana setup` | Check Node, install Claude Code and Antigravity CLI if missing. |
| `jarmana init [--cwd <project>] [--mcp] [--force] [--dry-run]` | Detect the project's linter and test runner (Node.js, Python, Go, Rust, Java/Kotlin, .NET) and write `.jarmana.json` (and optionally `.mcp.json` with `--mcp`). |
| `jarmana login claude` | Start Claude Code so you can `/login`, then `/exit` to come back. |
| `jarmana accounts` / `accounts list` | List accounts with sign-in state, email and agents at once. |
| `jarmana accounts add <name> [--max N]` | Add an account and sign it in. Name: lowercase letters, digits and dashes, up to 32 characters. |
| `jarmana accounts login <name>` | Sign an existing account in again. |
| `jarmana accounts set <name> --max N` | Change how many agents run at once on that account. |
| `jarmana accounts remove <name>` | Delete the account and its saved sign-in. |
| `jarmana jobs` | List the 30 most recent Gemini tasks. |
| `jarmana jobs show <id>` | Show task details, output, check, review and diff. |
| `jarmana jobs merge <id> [--force]` | Merge an isolated task's patch into the repository. `--force` overrides `allowedPaths` restrictions. |
| `jarmana jobs discard <id>` | Discard an unmerged isolated task's changes and remove its worktree. |
| `jarmana jobs undo <id>` | Revert a previously merged task's patch. |
| `jarmana stats [--days N] [--by account\|day\|model]` | Show task and token stats (default: 7 days, grouped by `account`). |
| `jarmana --version` / `version` / `-v` | Print the Jarmana version. |

### Keys

`Ctrl+Q` is the only key Jarmana takes. Press it, then a letter. `Esc` cancels.

| Ctrl+Q, then | Action |
| --- | --- |
| `H` | Help |
| `A` | Accounts manager. Inside it: Up/Down/Tab select, Enter sign in or add, `N` add, `S` sign in, `G` agy setup, `M` agents at once, `X` or Del remove, Esc close |
| `N` | Add accounts: short name, agents at once, Google sign-in, then "add another?" |
| `S` | Sign in the selected or first signed-out account |
| `R` | Refresh usage limits now |
| `P` | Show or hide the sub-agents panel |
| `G` | agy setup: open agy for an account so you complete its first-run screens |
| `Q` | Leave the agy setup screen and return to Claude |
| `Esc` | Cancel after `Ctrl+Q` |

### Mouse

Every button in the key bar, each account row, "+ add account" and the accounts in the side panel can be clicked. Clicks and the wheel inside Claude's area go to Claude Code. Drag inside Claude's area to select text: it is copied to the clipboard when you let go. Right-click pastes (or, with text selected, copies it). When Claude Code uses the mouse itself, its own selection and copy work as usual. Holding **Shift** while dragging still uses the terminal's own selection.

On Windows, mouse input needs **Windows Terminal** or VS Code's terminal. The classic console window that `powershell.exe` opens on Windows 10 does not deliver mouse input. The keyboard works everywhere.

In pinned mode the terminal's own scrollback is not used. Scroll inside Claude Code (PgUp/PgDn, as in its fullscreen mode).

## How it works

```mermaid
flowchart LR
    U([You]) --> P["Jarmana pinned UI<br/>header, key bar, panel"]
    P --> C["claude<br/>in a node-pty pseudo-terminal"]
    C -->|MCP| M["MCP server 'jarmana'<br/>run_agents, gemini_capacity, get_job,<br/>merge_job, discard_job, undo_job"]
    M --> S{"Slot assignment<br/>least-loaded account"}
    S --> A1["agy as acct1<br/>own home + token"]
    S --> A2["agy as acct2<br/>own home + token"]
    S --> A3["agy as acctN<br/>own home + token"]
    A1 --> G[(Gemini)]
    A2 --> G
    A3 --> G
```

Jarmana runs `claude` in a pseudo-terminal (`@lydell/node-pty`), emulates its screen (`@xterm/headless`) and copies it below the header. Keys go straight to Claude Code. It starts `claude` with `--mcp-config`, `--settings` (permission to call its own tools without a prompt) and `--append-system-prompt` (the orchestrator rules).

### Slot assignment

Each account has "agents at once" slots (`--max`, default 1). A new agent goes to the signed-in account with the **fewest running agents**. Ties go to the account **added first**. Agents therefore spread A, B, C, then A, B, C again, up to each account's limit. When every slot is taken, the agent waits for the next free one.

Slots are lock files in `~/.agent-harness/slots`, so **every Jarmana window shares the same pool** without double-booking. Locks left by crashed processes are reclaimed. Accounts are not chosen by remaining quota.

### Isolated account homes

agy normally keeps one login in the OS keyring, so every agy process would share one account. Jarmana runs agy with `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1` and gives each account its own home folder at `~/.agent-harness/profiles/<name>/home`. The token is stored there and each account keeps a separate login.

### Coding workflow

Inside Jarmana, Claude is the architect and reviewer, never the coder. Every coding task follows the same loop:

| Step | Who | What happens |
| --- | --- | --- |
| 1. Think | Claude | Reads the code, decides scope, approach, files and interfaces. |
| 2. Hand off | Gemini (`accept-edits`) | Writers run in isolated git worktrees (seeded with your uncommitted and untracked files), so parallel writers never collide and nothing touches your files yet. |
| 3. Check & Review | Jarmana + Gemini reviewer | If `.jarmana.json` defines `check`, Jarmana runs it in the worktree and returns the result. With `review: true`, Jarmana starts a separate reviewer agent (`plan`) and returns `VERDICT: PASS` or `VERDICT: FAIL`. |
| 4. Confirm | Claude | Inspects the diff with `get_job { id, diff: true }`, then calls `merge_job` to apply the patch (or `discard_job` to drop it). `undo_job` reverts a merged patch. |
| 5. Update | Gemini (`accept-edits`) | Accepted fixes go back as new `accept-edits` specs on the updated tree; steps 3–4 repeat until checks pass and the review is clean. |

In folders that are not a git repository (or have no commits yet), `accept-edits` agents fall back to editing files in place.

**How it is enforced:** Jarmana's launch settings deny Claude's `Edit`, `Write` and `NotebookEdit` tools, and register a `PreToolUse` guard hook (`src/guard.mjs`) on `Bash` and `PowerShell` that blocks file-writing shell commands. If no Gemini capacity is available, Claude stops and tells you instead of writing the code itself. The same rules apply with `--plain` and `-p`, because they come from the launch settings, not the pinned header. Setting `claudeEdits: true` in `.jarmana.json` turns enforcement off.

| Blocked by `guard.mjs` | Allowed by `guard.mjs` |
| --- | --- |
| `echo "hi" > out.txt` (file redirection) | `npm test` (running tests, builds, linters) |
| `sed -i 's/a/b/' app.js` (`sed -i` in-place edit) | `git diff` (read-only git inspection) |
| `rm old.js` (`rm`, `cp`, `mv`, `tee`, etc.) | `npm run build > /dev/null 2>&1` (null/fd redirection) |
| `git checkout -- app.js` (`git apply`, `restore`, `clean`, `checkout --`) | `grep "a > b" app.js` (quoted `>` is ignored) |

### MCP tools

| Tool | Parameters | Description |
| --- | --- | --- |
| `run_agents` | `agents`: array of `{ name, prompt, mode?, effort?, model?, isolate?, review? }` (1–32) | Run Gemini agents in parallel across the account pool. `mode` is `"plan"` (default) or `"accept-edits"`; `effort` defaults to `"low"` (`low`, `medium`, `high`, `xhigh`, `max`); `model` overrides the `agy` model ID; `isolate` controls git worktree isolation (`true` by default for `accept-edits` in git repos); `review` runs a separate reviewer agent on the patch. |
| `gemini_capacity` | _(none)_ | List signed-in accounts, running agents, free slots, and each account's remaining 5-hour and weekly usage. |
| `get_job` | `id`, `diff?` | Return the full JSON record for a job. Pass `diff: true` to include the captured patch. |
| `merge_job` | `id`, `force?` | Apply an isolated job's patch to the main working tree and remove its worktree. `force: true` overrides `allowedPaths` restrictions. |
| `discard_job` | `id` | Drop an unmerged isolated job's changes and remove its worktree. |
| `undo_job` | `id` | Reverse-apply a previously merged job's patch. |

### Modes

Gemini agents run in one of two modes.

| Mode | Behavior |
| --- | --- |
| `plan` (default) | Read-only. Good for reviews, tracing, summaries and second opinions. |
| `accept-edits` | The agent may edit files in the working directory. Claude uses it only for spec'd edits on separate files. |

Agents are told to use their file tools and not shell commands, because agy's headless mode blocks commands. Claude runs tests and checks itself. Gemini can only read files inside the folder Jarmana was started in.

### Usage limits

Jarmana opens agy for each account in a hidden terminal, runs `/usage` and reads the 5-hour and weekly limits. This costs no tokens. It checks at start if the last good reading is older than 10 minutes, every 15 minutes, 3 seconds after an agent finishes, and on `Ctrl+Q R`. agy reaches that screen only after its first-run Terms screen is done for the account. Until then the header shows "finish agy setup (Ctrl+Q G)".

The check is built to stay reliable in long sessions:

- **Isolated:** every check runs in its own short-lived process (`src/quota-check.mjs`) with a fresh pseudo-terminal, and that process and everything it started are always killed afterwards. A window that has been open for hours checks exactly like a new one.
- **Never loses a good reading:** if a check fails, the last numbers stay on screen in yellow and the session line shows "N stale, retrying". Reset countdowns are stored as absolute times, so they stay correct.
- **Retries quickly:** a failed check is retried after 30 seconds, 2 minutes and 5 minutes, then on the regular 15-minute cycle.
- **One check per account:** Jarmana windows share a lock per account, so two windows never open agy for the same account at once.
- **Diagnosable:** a failed check stores agy's last screen in `~/.agent-harness/profiles/<name>/quota.json` (`screen`, `lastError`).

If an agent's account hits a usage limit, the agent fails and the failure is reported. It is **not** moved to another account to get around the limit.

## Project configuration

Add an optional `.jarmana.json` file in your project root to configure checks, path restrictions, worktrees, reviews and defaults:

```json
{
  "check": "npm test",
  "checkTimeoutSec": 600,
  "effort": "low",
  "model": null,
  "maxAgents": null,
  "allowedPaths": ["src/", "test/"],
  "worktrees": true,
  "review": false,
  "notify": true,
  "claudeEdits": false
}
```

See [docs/configuration.md](docs/configuration.md) for the full reference, glob syntax, validation warnings and examples.

## Project structure

```text
bin/
  jarmana.mjs        CLI entry: launch, setup, login, accounts, jobs, stats, version
  postinstall.mjs    Installs Claude Code and agy after a global npm install
src/
  launch.mjs         Starts claude with --mcp-config, --settings and --append-system-prompt
  pinned.mjs         Pinned header, key bar, accounts manager and sub-agents panel
  mcp-server.mjs     MCP tools: run_agents, gemini_capacity, get_job, merge_job, discard_job, undo_job
  agy.mjs            Runs agy per account; slot locks, worktrees, retries and load-based assignment
  workers.mjs        Pluggable worker CLI registry (ships with 'agy')
  worktree.mjs       Isolated git worktrees, patch capture, merge, undo and project check runner
  guard.mjs          PreToolUse hook blocking file-writing shell commands
  config.mjs         Per-project .jarmana.json loader and allowedPaths glob matcher
  profiles.mjs       Account profiles, isolated homes, sign-in flows
  quota.mjs          Reads usage limits from agy's /usage screen (stale-safe, retried)
  quota-check.mjs    Runs one usage check in its own short-lived process
  jobs.mjs           Job records (one JSON file per task) and per-account stats
  history.mjs        Append-only history.jsonl logger and stats summary formatter
  notify.mjs         Best-effort desktop notifications for long batches
  update-check.mjs   Cached 24-hour npm update check
  setup.mjs          Finds or installs claude and agy; PATH handling
  banner.mjs         JARMANA logo
  statusline.mjs     Claude Code status line (used only with --plain)
  paths.mjs          Data folder locations
scripts/
  check.mjs          Syntax-checks every .mjs file in bin/ and src/
test/                node:test test suite
install.sh / install.ps1 / install.cmd   Packaged installers
```

## Configuration and data

Jarmana keeps all of its data in `~/.agent-harness`. Set `JARMANA_HOME` to use another folder.

```text
~/.agent-harness/
  profiles/<name>/    profile.json, quota.json, quota.lock, home/ (the account's own home; token under home/.gemini)
  jobs/               one JSON file and optional <id>.patch per Gemini task (pruned after 7 days)
  worktrees/          temporary git worktrees for isolated accept-edits jobs
  slots/              lock files for per-account concurrency
  run/                per-session MCP and settings files
  history.jsonl       append-only job history for `jarmana stats`
  update-check.json   cached npm version check (24-hour TTL)
  setup.json          result of the last `jarmana setup`
```

| Option | Effect |
| --- | --- |
| `JARMANA_HOME` | Data folder. Default `~/.agent-harness`. |
| `JARMANA_SKIP_SETUP=1` | Skip the postinstall step that installs Claude Code and agy. |
| `JARMANA_NO_UPDATE_CHECK=1` | Disable the background npm update check. |
| `JARMANA_NO_NOTIFY=1` | Disable desktop notifications for long `run_agents` batches. |
| `MCP_TOOL_TIMEOUT` | MCP tool timeout in ms. Jarmana defaults it to `3600000`, since Gemini jobs can take many minutes. |
| `--plain` | Start Claude Code directly in the terminal: banner printed once, no pinned header. A status line shows Gemini status instead. |
| `-p` / `--print` | Headless runs always start Claude directly, without the pinned header. |

## Security and responsible use

- Sign-in tokens are stored **locally** in `~/.agent-harness/profiles/*/home/.gemini`. Keep that folder private. `jarmana accounts remove <name>` deletes an account and its token.
- The sign-in code goes into your own terminal and never passes through Claude.
- Use only accounts you are allowed to use this way, for example your own or licensed team seats.
- Jarmana does **not** rotate accounts to evade usage limits.
- Follow the terms of Antigravity and Google, and of Anthropic, for your plan.

> **Disclaimer.** Jarmana is an independent community project. It is not affiliated with or endorsed by Anthropic or Google. Claude, Claude Code, Gemini and Antigravity are trademarks of their respective owners.

## Troubleshooting

<details>
<summary>Mouse clicks do nothing on Windows</summary>

The classic console window opened by `powershell.exe` on Windows 10 does not deliver mouse input. Use Windows Terminal or VS Code's terminal. The keyboard (`Ctrl+Q` plus a letter) works everywhere.

</details>

<details>
<summary>The pinned view misbehaves in my terminal</summary>

Run `jarmana --plain`. Claude Code then runs directly in the terminal with no pinned header.

</details>

<details>
<summary>Usage limits show "finish agy setup"</summary>

agy shows first-run Terms and data-use screens for each account. Jarmana never answers them. Press `Ctrl+Q` then `G`, complete the screens yourself, exit agy, then press `Ctrl+Q` `R` to refresh. If agy asks to trust a folder, handle it in the same agy setup screen.

</details>

<details>
<summary>A Gemini agent returned an empty answer</summary>

agy's headless mode blocks shell commands, and a blocked command makes it return an empty answer. Jarmana tells agents to use file tools only. Ask Claude to run commands itself and to give agents read-and-search tasks.

</details>

<details>
<summary>An agent failed with a quota or rate-limit error</summary>

That account hit its usage limit. Jarmana reports it and does not re-route the work to another account. Wait for the refresh time shown in the header, or add an account you are allowed to use.

</details>

## Contributing

Contributions are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md). Before opening a pull request, run:

```sh
npm run check
npm test
```

This syntax-checks every source file and runs the test suite. Please keep changes small and focused, and describe how you tested them.

## License

Released under the [MIT License](LICENSE).

## Acknowledgements

Built on [Claude Code](https://claude.com/claude-code), the [Antigravity CLI](https://antigravity.google), the [Model Context Protocol SDK](https://github.com/modelcontextprotocol/typescript-sdk), [node-pty](https://github.com/lydell/node-pty) (`@lydell/node-pty`), [xterm.js headless](https://github.com/xtermjs/xterm.js) and [zod](https://github.com/colinhacks/zod).

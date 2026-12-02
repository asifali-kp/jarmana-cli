<div align="center">

# JARMANA

**The real Claude Code terminal, with a pool of Gemini subagents. Claude thinks and reviews. Gemini writes all the code.**

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node >=20](https://img.shields.io/badge/node-%3E%3D20-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![Platforms](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey)](#requirements)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](https://github.com/nudgeacademy/jarmana-cli/pulls)

[Features](#features) · [Install](#installation) · [Quick start](#quick-start) · [How it works](#how-it-works) · [Contributing](#contributing)

</div>

---

## What is Jarmana?

Jarmana is a Node.js CLI that launches the **real, unmodified, interactive Claude Code** (`claude`) inside a pseudo-terminal and pins a JARMANA header above it. The header shows your Gemini agents, their live usage limits and a key bar. Jarmana also gives Claude an MCP server (`jarmana`) with three tools, `run_agents`, `gemini_capacity` and `get_job`. With them, Claude can dispatch Gemini subagents through the Antigravity CLI (`agy`). The agents run across a pool of **your own signed-in Google accounts**, each with its own concurrency slots.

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

## Requirements

- **Node.js 20 or newer**
- **Claude Code** (`claude`). It needs a paid Claude plan or an API key.
- **Antigravity CLI** (`agy`) and one or more Google accounts that you are allowed to use with it.
- Windows, macOS or Linux. On Windows, use Windows Terminal (or VS Code's terminal) for mouse support.

Jarmana does not start without `claude` and `agy`. If either is missing, it installs it with the official installer, or tells you how to install it by hand.

## Installation

### From source

```sh
git clone https://github.com/nudgeacademy/jarmana-cli.git
cd jarmana-cli
npm install
npm link
jarmana setup
```

`npm install` also runs a postinstall step. For a global install, that step installs Claude Code and Antigravity CLI if they are missing. For a plain local install, it does nothing. Set `JARMANA_SKIP_SETUP=1` to skip it. Run `jarmana setup` at any time to check or repair your install.

### Packaged installer

Build the package once on any machine with Node 20+:

```sh
npm run pack        # writes dist/jarmana-0.3.0.tgz
```

Copy that file together with `install.cmd`, `install.ps1` and `install.sh` (or the whole folder), then run:

| System | Run |
| --- | --- |
| Windows | double-click `install.cmd`, or `powershell -ExecutionPolicy Bypass -File install.ps1 [path\to\jarmana-0.3.0.tgz]` |
| macOS / Linux | `bash install.sh [path/to/jarmana-0.3.0.tgz]` |

<details>
<summary>What the installer does</summary>

1. Installs Node.js 20+ if needed: winget on Windows, Homebrew on macOS, or nvm (no sudo) on Linux and on Macs without Homebrew.
2. Installs the `jarmana` command globally. On Linux, if npm's global folder needs sudo, it uses `~/.npm-global`.
3. Runs `jarmana setup`, which installs whatever is missing:
   - **Claude Code** from `claude.ai/install.sh` or `install.ps1`.
   - **Antigravity CLI** from `antigravity.google/cli/install.sh` or `install.ps1`.
4. Checks both versions.

`npm install -g jarmana-0.3.0.tgz` on its own also works, because its postinstall step installs the two CLIs. To skip that step, set `JARMANA_SKIP_SETUP=1`.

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
| `jarmana login claude` | Start Claude Code so you can `/login`, then `/exit` to come back. |
| `jarmana accounts` / `accounts list` | List accounts with sign-in state, email and agents at once. |
| `jarmana accounts add <name> [--max N]` | Add an account and sign it in. Name: lowercase letters, digits and dashes, up to 32 characters. |
| `jarmana accounts login <name>` | Sign an existing account in again. |
| `jarmana accounts set <name> --max N` | Change how many agents run at once on that account. |
| `jarmana accounts remove <name>` | Delete the account and its saved sign-in. |
| `jarmana jobs` | List the 30 most recent Gemini tasks. |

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

Every button in the key bar, each account row, "+ add account" and the accounts in the side panel can be clicked. Clicks and the wheel inside Claude's area go to Claude Code. To select text while mouse support is on, hold **Shift** while dragging.

On Windows, mouse input needs **Windows Terminal** or VS Code's terminal. The classic console window that `powershell.exe` opens on Windows 10 does not deliver mouse input. The keyboard works everywhere.

In pinned mode the terminal's own scrollback is not used. Scroll inside Claude Code (PgUp/PgDn, as in its fullscreen mode).

## How it works

```mermaid
flowchart LR
    U([You]) --> P["Jarmana pinned UI<br/>header, key bar, panel"]
    P --> C["claude<br/>in a node-pty pseudo-terminal"]
    C -->|MCP| M["MCP server 'jarmana'<br/>run_agents, gemini_capacity, get_job"]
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
| 2. Hand off | Gemini (`accept-edits`) | Writers get a complete spec and implement it, in parallel on separate files. |
| 3. Review | Gemini reviewer (`plan`) | A separate agent that did not write the code checks it against the spec. |
| 4. Confirm | Claude | Reads `git diff`, runs tests and checks, decides which findings are real. |
| 5. Update | Gemini (`accept-edits`) | Fixes go back as precise specs; steps 3–4 repeat until it passes. |

**How it is enforced:** Jarmana's settings deny Claude's `Edit`, `Write` and `NotebookEdit` tools, and the system prompt forbids writing files through shell commands or through Claude's own subagents. Claude can still run tests, builds and `git`. Shell writes are blocked by instruction, not by a sandbox. If no Gemini capacity is available, Claude stops and tells you instead of writing the code itself. The same rules apply with `--plain` and `-p`, because they come from the launch settings, not the pinned header.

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

## Project structure

```text
bin/
  jarmana.mjs        CLI entry: launch, setup, login, accounts, jobs
  postinstall.mjs    Installs Claude Code and agy after a global npm install
src/
  launch.mjs         Starts claude with --mcp-config, --settings and --append-system-prompt
  pinned.mjs         Pinned header, key bar, accounts manager and sub-agents panel
  mcp-server.mjs     MCP tools: run_agents, gemini_capacity, get_job
  agy.mjs            Runs agy per account; slot locks and load-based assignment
  profiles.mjs       Account profiles, isolated homes, sign-in flows
  quota.mjs          Reads usage limits from agy's /usage screen (stale-safe, retried)
  quota-check.mjs    Runs one usage check in its own short-lived process
  jobs.mjs           Job records (one JSON file per task) and per-account stats
  setup.mjs          Finds or installs claude and agy; PATH handling
  banner.mjs         JARMANA logo
  statusline.mjs     Claude Code status line (used only with --plain)
  paths.mjs          Data folder locations
install.sh / install.ps1 / install.cmd   Packaged installers
```

## Configuration and data

Jarmana keeps all of its data in `~/.agent-harness`. Set `JARMANA_HOME` to use another folder.

```text
~/.agent-harness/
  profiles/<name>/    profile.json, quota.json, home/ (the account's own home; token under home/.gemini)
  jobs/               one JSON file per Gemini task (pruned after 7 days)
  slots/              lock files for per-account concurrency
  run/                per-session MCP and settings files
  setup.json          result of the last `jarmana setup`
```

| Option | Effect |
| --- | --- |
| `JARMANA_HOME` | Data folder. Default `~/.agent-harness`. |
| `JARMANA_SKIP_SETUP=1` | Skip the postinstall step that installs Claude Code and agy. |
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
```

This syntax-checks every source file. Please keep changes small and focused, and describe how you tested them.

## License

Released under the [MIT License](LICENSE).

## Acknowledgements

Built on [Claude Code](https://claude.com/claude-code), the [Antigravity CLI](https://antigravity.google), the [Model Context Protocol SDK](https://github.com/modelcontextprotocol/typescript-sdk), [node-pty](https://github.com/lydell/node-pty) (`@lydell/node-pty`), [xterm.js headless](https://github.com/xtermjs/xterm.js) and [zod](https://github.com/colinhacks/zod).

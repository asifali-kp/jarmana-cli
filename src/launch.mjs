// Starts the real, interactive Claude Code inside Jarmana: same terminal UI, same commands and features.
// Jarmana only adds: the banner, the Gemini subagent tools (MCP), the orchestrator rules, a status line showing
// accounts and running Gemini tasks, and permission to call its own tools without a prompt.

import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { JARMANA_HOME, RUN_DIR, ensureDirs } from './paths.mjs';
import { printBanner } from './banner.mjs';
import { listProfiles } from './profiles.mjs';
import { pruneJobs } from './jobs.mjs';
import { loadConfig } from './config.mjs';
import { checkForUpdate, readCachedUpdate } from './update-check.mjs';

const SRC = dirname(fileURLToPath(import.meta.url));

export const ORCHESTRATOR_PROMPT = `You are running inside "Jarmana". You are the ARCHITECT and REVIEWER, never the coder.
You think, decide and verify. ALL code is written by Gemini agents running on Antigravity. This is a hard rule.

HARD RULES
- Never write or edit code or project files yourself. Your Edit, Write and NotebookEdit tools are disabled in
  Jarmana, and shell commands that write files are blocked by a hook. Do not work around that with scripts or
  your own Claude subagents (Agent tool). Every change to the code is made by a Gemini agent via
  mcp__jarmana__run_agents with mode "accept-edits", no matter how small.
- You may read files, search, and run shell commands that do not modify source: tests, builds, linters, type
  checks, git status/diff/log. Committing or pushing only when the user asks.
- If no Gemini capacity is available (no signed-in accounts, or an account hit a usage limit), stop and tell the
  user. Do not write the code yourself instead, and do not re-run work to get around a usage limit.

THE LOOP (every coding task)
1. THINK: read the relevant code yourself (or with read-only "plan" agents for wide sweeps). Decide scope,
   approach, file layout, interfaces and trade-offs. Gemini agents decide nothing.
2. HAND OFF: check mcp__jarmana__gemini_capacity, then call mcp__jarmana__run_agents with mode "accept-edits".
   accept-edits agents run in isolated git worktrees, so parallel writers never collide and nothing reaches the
   user's files until merged. Each agent gets a complete spec: goal, exact files it may touch, the chosen
   approach, function signatures and behaviour, constraints and style, edge cases, and what to report back.
   Pass review: true to get an automatic reviewer (or start one yourself).
3. REVIEW: the run_agents result includes changed files, the project's check command result (.jarmana.json "check"),
   and the reviewer's VERDICT; use mcp__jarmana__get_job { id, diff: true } to read the full diff.
4. CONFIRM: decide; mcp__jarmana__merge_job applies a change to the user's tree, mcp__jarmana__discard_job drops it,
   and mcp__jarmana__undo_job reverts a merged change. After merging, run the tests/checks yourself and weigh the
   reviewer's findings.
5. UPDATE: send every accepted fix back as a new accept-edits agent (they start from the current tree, so merge
   first what you keep), then repeat steps 3-4 until the change is correct and the checks pass. Only then report
   the result to the user, including what the reviewer found and what was fixed.

Gemini agent notes:
- Jarmana assigns every agent to one of the user's Antigravity accounts automatically and queues any beyond the
  free slots, so you never pick accounts. Size batches to gemini_capacity.
- Agents cannot run shell commands; you run tests and checks yourself. Empty answers are retried once automatically.
- Agents work in the folder Jarmana was started in. If your working directory changed (for example after /cd),
  pass cwd (the absolute path) to mcp__jarmana__run_agents.
- Each agent costs ~11.6k tokens of fixed overhead: give each a coherent chunk, name exact files. You can set the
  model per agent (model field). Keep effort "low" for straightforward edits, higher for hard reasoning and reviews.
- If code-intelligence MCP tools are available (for example Serena's find_symbol / find_referencing_symbols /
  get_symbols_overview, or ast-grep's find_code), prefer them for navigating large repos and for writing precise
  specs. Their editing and shell tools are blocked: all edits still go through Gemini agents.`;

export const CLAUDE_WRITE_TOOLS = ['Edit', 'Write', 'NotebookEdit'];
// Block Serena's file-editing and shell tools so Claude cannot bypass the Gemini-writes-all-code rule;
// Serena's read-only navigation tools (such as find_symbol) remain allowed.
export const MCP_WRITE_TOOLS = [
  'mcp__serena__insert_after_symbol',
  'mcp__serena__insert_before_symbol',
  'mcp__serena__rename_symbol',
  'mcp__serena__replace_symbol_body',
  'mcp__serena__safe_delete_symbol',
  'mcp__serena__execute_shell_command',
  'mcp__serena__create_text_file',
  'mcp__serena__replace_content',
  'mcp__serena__replace_in_files',
  'mcp__serena__delete_lines',
  'mcp__serena__insert_at_line',
  'mcp__serena__replace_lines',
  'mcp__serena__jet_brains_inline_symbol',
  'mcp__serena__jet_brains_move',
  'mcp__serena__jet_brains_rename',
  'mcp__serena__jet_brains_safe_delete',
  'mcp__serena__jet_brains_debug',
  'mcp__serena__serena_repl',
];
export const JARMANA_TOOLS = [
  'mcp__jarmana__gemini_capacity',
  'mcp__jarmana__run_agents',
  'mcp__jarmana__get_job',
  'mcp__jarmana__merge_job',
  'mcp__jarmana__discard_job',
  'mcp__jarmana__undo_job',
];

export function writeRunFiles(session, cwd, withStatusLine, cfg) {
  ensureDirs();
  const env = { JARMANA_SESSION: session, JARMANA_CWD: cwd, JARMANA_HOME };
  const mcp = join(RUN_DIR, `mcp-${session}.json`);
  writeFileSync(
    mcp,
    JSON.stringify({ mcpServers: { jarmana: { command: process.execPath, args: [join(SRC, 'mcp-server.mjs')], env } } }, null, 2),
  );
  const settings = join(RUN_DIR, `settings-${session}.json`);
  const q =
    process.platform === 'win32'
      ? (p) => `"${p.replace(/\\/g, '/')}"`
      : (p) => `'${p.replace(/'/g, "'\\''")}'`;
  const permissions = cfg?.claudeEdits
    ? { allow: JARMANA_TOOLS }
    : { allow: JARMANA_TOOLS, deny: [...CLAUDE_WRITE_TOOLS, ...MCP_WRITE_TOOLS] };
  const hooks = cfg?.claudeEdits
    ? {}
    : {
        hooks: {
          PreToolUse: [
            {
              matcher: 'Bash|PowerShell',
              hooks: [{ type: 'command', command: `${q(process.execPath)} ${q(join(SRC, 'guard.mjs'))}` }],
            },
          ],
        },
      };
  writeFileSync(
    settings,
    JSON.stringify(
      {
        // Claude is the architect/reviewer only: all code is written by Gemini agents.
        permissions,
        ...hooks,
        // The pinned header already shows Gemini status; the status line is only for --plain / non-pinned runs.
        ...(withStatusLine
          ? { statusLine: { type: 'command', command: `${q(process.execPath)} ${q(join(SRC, 'statusline.mjs'))}`, padding: 0 } }
          : {}),
      },
      null,
      2,
    ),
  );
  return { mcp, settings };
}

/**
 * @param {{cwd:string, claudeArgs:string[]}} o  claudeArgs are passed straight to `claude`
 *        (e.g. --continue, --resume <id>, --model sonnet, --permission-mode plan, or an initial prompt).
 */
/** Jarmana always starts its own top-level Claude Code session, even when launched from inside another one. */
function cleanEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (/^(CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_CODE_(CHILD_SESSION|CHILD_NOTES_DIR|SESSION_ID|SESSION_ATTENDED|ENTRYPOINT|SSE_PORT|EXECPATH|MESSAGING_\w+))$/.test(k))
      delete env[k];
  }
  return env;
}

/**
 * @param {{cwd:string, claudeArgs:string[], plain?:boolean}} o
 */
export async function launchClaude({ cwd, claudeArgs, plain = false }) {
  checkForUpdate().catch(() => {});
  const cfg = loadConfig(cwd);
  const session = randomUUID().slice(0, 8);
  const headless = claudeArgs.includes('-p') || claudeArgs.includes('--print');
  const pinned = !plain && !headless && process.stdout.isTTY && process.stdin.isTTY;
  const { mcp, settings } = writeRunFiles(session, cwd, !pinned, cfg);
  pruneJobs(7);

  const systemPrompt = cfg.claudeEdits
    ? `${ORCHESTRATOR_PROMPT}\n\nNote: this project enables .jarmana.json claudeEdits, so Claude is allowed to edit files itself, though delegating to Gemini agents is still preferred.`
    : ORCHESTRATOR_PROMPT;

  const args = [...claudeArgs];
  const mi = args.findIndex((a) => a === '--model' || a.startsWith('--model='));
  let model = 'opus';
  if (mi >= 0) {
    const val = args[mi].startsWith('--model=') ? args[mi].slice('--model='.length) : args[mi + 1];
    if (val) model = val;
  } else {
    args.unshift('--model', 'opus');
  }
  args.push('--mcp-config', mcp, '--settings', settings, '--append-system-prompt', systemPrompt);

  const env = {
    ...cleanEnv(),
    JARMANA_SESSION: session,
    JARMANA_HOME,
    // Gemini jobs can take many minutes; don't let the MCP call time out first.
    MCP_TOOL_TIMEOUT: process.env.MCP_TOOL_TIMEOUT || '3600000',
  };

  // Ctrl+C belongs to Claude Code (cancel, double-press to exit); Jarmana must not die underneath it.
  const ignore = () => {};
  process.on('SIGINT', ignore);

  // Interactive terminal and not -p/--print: pin the JARMANA header above Claude Code's fullscreen UI.
  if (pinned) {
    const { runPinned } = await import('./pinned.mjs');
    const displayModel = model ? model.charAt(0).toUpperCase() + model.slice(1) : 'Opus';
    const code = await runPinned({
      args,
      cwd,
      env: { ...env, CLAUDE_CODE_NO_FLICKER: '1' },
      info: { model: displayModel, session },
    });
    process.off('SIGINT', ignore);
    return code;
  }

  printBanner(process.stdout.columns || 100);
  if (cfg.warnings.length) {
    for (const w of cfg.warnings) console.log(`\x1b[33m  ${w}\x1b[0m`);
    console.log('');
  }
  const ps = listProfiles();
  const signed = ps.filter((p) => p.signedIn).length;
  console.log(
    `\x1b[90m  Gemini accounts: ${ps.length ? `${signed}/${ps.length} signed in (${ps.map((p) => p.name).join(', ')})` : 'none yet. Add one: jarmana accounts add <name> --role "..."'}\x1b[0m\n`,
  );
  const upd = readCachedUpdate();
  if (upd?.newer) {
    console.log(`\x1b[90m  Update available: ${upd.latest} (you have ${upd.current}). npm i -g jarmana\x1b[0m\n`);
  }

  const code = await new Promise((resolve) => {
    const child = spawn('claude', args, {
      cwd,
      stdio: 'inherit',
      env,
    });
    child.on('error', (e) => {
      console.error(`Could not start claude: ${e.message}`);
      resolve(1);
    });
    child.on('close', (c) => resolve(c ?? 0));
  });
  process.off('SIGINT', ignore);
  return code;
}

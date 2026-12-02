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

const SRC = dirname(fileURLToPath(import.meta.url));

export const ORCHESTRATOR_PROMPT = `You are running inside "Jarmana". You are the orchestrator: you make every decision
(scope, approach, file layout, trade-offs, and whether a result is accepted). Agents only execute.

Gemini agents (Jarmana MCP tools):
- Start them yourself whenever they help: mcp__jarmana__run_agents with one entry per agent (a short name + a
  complete spec). You choose how many and what each does. Jarmana assigns every agent to one of the user's
  Antigravity accounts automatically (one per account first, then a second per account, and so on) and queues any
  beyond the free slots, so you never pick accounts.
- Check mcp__jarmana__gemini_capacity before a big batch and size it to the free slots.
- Good uses: parallel read-only work such as reviewing several modules, hunting edge cases, tracing a flow across
  many files, summarising code, second opinions on your plan; and spec'd edits on separate files. Split work so
  agents run in parallel on independent pieces.
- Not worth it: tiny lookups you can do with one Read/Grep (each agent costs ~11.6k tokens of fixed overhead).
  Give each agent a coherent chunk, name exact files, keep effort "low" unless it needs hard reasoning.
- Agents cannot run shell commands; you run tests and checks yourself.
- If an agent fails because its account hit a usage limit, report it to the user; do not re-run that work on
  purpose to get around the limit unless the user tells you to.
- You also have your own Claude subagents (Agent tool), e.g. a Sonnet worker for implementation.

Rules for every hand-off: decide first, then send a complete spec (goal, exact files, chosen approach, constraints,
what to return). Use mode "plan" (read-only) unless the task is a spec'd edit. Never let two agents edit the same
files at once. Review every result (read the diff, re-run checks) before accepting it. Do small edits yourself when
delegating costs more than doing.`;

export const JARMANA_TOOLS = ['mcp__jarmana__gemini_capacity', 'mcp__jarmana__run_agents', 'mcp__jarmana__get_job'];

function writeRunFiles(session, cwd, withStatusLine) {
  ensureDirs();
  const env = { JARMANA_SESSION: session, JARMANA_CWD: cwd, JARMANA_HOME };
  const mcp = join(RUN_DIR, `mcp-${session}.json`);
  writeFileSync(
    mcp,
    JSON.stringify({ mcpServers: { jarmana: { command: process.execPath, args: [join(SRC, 'mcp-server.mjs')], env } } }, null, 2),
  );
  const settings = join(RUN_DIR, `settings-${session}.json`);
  const q = (p) => `"${p.replace(/\\/g, '/')}"`;
  writeFileSync(
    settings,
    JSON.stringify(
      {
        permissions: { allow: JARMANA_TOOLS },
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
  const session = randomUUID().slice(0, 8);
  const headless = claudeArgs.includes('-p') || claudeArgs.includes('--print');
  const pinned = !plain && !headless && process.stdout.isTTY && process.stdin.isTTY;
  const { mcp, settings } = writeRunFiles(session, cwd, !pinned);
  pruneJobs(7);

  const args = [...claudeArgs];
  const mi = args.indexOf('--model');
  const model = mi >= 0 ? args[mi + 1] : 'opus';
  if (mi < 0) args.unshift('--model', 'opus');
  args.push('--mcp-config', mcp, '--settings', settings, '--append-system-prompt', ORCHESTRATOR_PROMPT);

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
    const code = await runPinned({
      args,
      cwd,
      env: { ...env, CLAUDE_CODE_NO_FLICKER: '1' },
      info: { model: model.charAt(0).toUpperCase() + model.slice(1), session },
    });
    process.off('SIGINT', ignore);
    return code;
  }

  printBanner(process.stdout.columns || 100);
  const ps = listProfiles();
  const signed = ps.filter((p) => p.signedIn).length;
  console.log(
    `\x1b[90m  Gemini accounts: ${ps.length ? `${signed}/${ps.length} signed in (${ps.map((p) => p.name).join(', ')})` : 'none yet. Add one: jarmana accounts add <name> --role "..."'}\x1b[0m\n`,
  );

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

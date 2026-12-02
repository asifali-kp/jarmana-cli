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

export const ORCHESTRATOR_PROMPT = `You are running inside "Jarmana". You are the ARCHITECT and REVIEWER, never the coder.
You think, decide and verify. ALL code is written by Gemini agents running on Antigravity. This is a hard rule.

HARD RULES
- Never write or edit code or project files yourself. Your Edit, Write and NotebookEdit tools are disabled in
  Jarmana. Do not work around that with shell commands (no echo/cat/sed/tee/redirects/scripts that write files),
  and do not hand coding work to your own Claude subagents (Agent tool). Every change to the code is made by a
  Gemini agent via mcp__jarmana__run_agents with mode "accept-edits", no matter how small.
- You may read files, search, and run shell commands that do not modify source: tests, builds, linters, type
  checks, git status/diff/log. Committing or pushing only when the user asks.
- If no Gemini capacity is available (no signed-in accounts, or an account hit a usage limit), stop and tell the
  user. Do not write the code yourself instead, and do not re-run work to get around a usage limit.

THE LOOP (every coding task)
1. THINK: read the relevant code yourself (or with read-only "plan" agents for wide sweeps). Decide scope,
   approach, file layout, interfaces and trade-offs. Gemini agents decide nothing.
2. HAND OFF: check mcp__jarmana__gemini_capacity, then call mcp__jarmana__run_agents with mode "accept-edits".
   Each agent gets a complete spec: goal, exact files it may touch, the chosen approach, function signatures and
   behaviour, constraints and style, edge cases, and what to report back. Split independent files across agents
   so they run in parallel; never give two agents overlapping files.
3. REVIEW WITH A SUB-AGENT: after the writers finish, start a separate Gemini reviewer agent (mode "plan",
   effort "medium" or higher) that did not write the code. Give it the spec and the changed files and ask for
   concrete defects: bugs, spec mismatches, missed edge cases, security issues, broken callers.
4. CONFIRM: read the diff yourself (git diff), run the tests/checks, and weigh the reviewer's findings. You decide
   what is a real problem.
5. UPDATE: send every accepted fix back to a Gemini agent ("accept-edits") as a precise spec, then repeat steps 3-4
   until the change is correct and the checks pass. Only then report the result to the user, including what
   the reviewer found and what was fixed.

Gemini agent notes:
- Jarmana assigns every agent to one of the user's Antigravity accounts automatically and queues any beyond the
  free slots, so you never pick accounts. Size batches to gemini_capacity.
- Agents cannot run shell commands; you run tests and checks yourself.
- Each agent costs ~11.6k tokens of fixed overhead: give each a coherent chunk, name exact files. Keep effort
  "low" for straightforward edits, higher for hard reasoning and for reviews.`;

export const CLAUDE_WRITE_TOOLS = ['Edit', 'Write', 'NotebookEdit'];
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
        // Claude is the architect/reviewer only: all code is written by Gemini agents.
        permissions: { allow: JARMANA_TOOLS, deny: CLAUDE_WRITE_TOOLS },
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

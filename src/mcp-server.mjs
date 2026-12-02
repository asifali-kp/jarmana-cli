// MCP server Claude Code (Opus) talks to. Claude creates Gemini agents whenever it wants; Jarmana assigns each one
// to an account from the pool (see agy.mjs). Started by Jarmana through Claude --mcp-config.

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { poolStatus, runAgyTask } from './agy.mjs';
import { readJob } from './jobs.mjs';
import { readQuota } from './quota.mjs';

const SESSION = process.env.JARMANA_SESSION || null;
const CWD = process.env.JARMANA_CWD || process.cwd();

const server = new McpServer({ name: 'jarmana', version: '0.3.0' });
const text = (s) => ({ content: [{ type: 'text', text: s }] });

server.tool(
  'gemini_capacity',
  'How many Gemini agents can run right now: the pool of signed-in Antigravity accounts, agents running on each, ' +
    'free slots, and each account\'s remaining usage. Check it before starting a large batch so you can size it.',
  {},
  async () => {
    const pool = poolStatus().map((a) => {
      const q = readQuota(a.name);
      return {
        account: a.name,
        running: a.used,
        slots: a.max,
        fiveHourLeftPct: q?.status === 'ok' ? q.fiveHour?.pct ?? null : null,
        weeklyLeftPct: q?.status === 'ok' ? q.weekly?.pct ?? null : null,
        usageReadAt: q?.status === 'ok' ? q.at : null,
        usageStale: q?.stale ? true : undefined,
      };
    });
    const total = pool.reduce((s, a) => s + a.slots, 0);
    const free = pool.reduce((s, a) => s + Math.max(0, a.slots - a.running), 0);
    if (!pool.length) return text('No signed-in Antigravity accounts. Ask the user to add one in Jarmana (Ctrl+Q N).');
    return text(JSON.stringify({ accounts: pool.length, totalSlots: total, freeSlots: free, pool }, null, 2));
  },
);

server.tool(
  'run_agents',
  'Start Gemini agents and wait for all of them. You decide how many agents and what each does; Jarmana assigns ' +
    'each agent to an Antigravity account automatically (one per account first, then a second per account, …) and ' +
    'agents beyond the free slots wait for the next free one. They run in parallel. ' +
    'Every prompt must be a complete spec (goal, exact files, what to return): the agent decides nothing. ' +
    'mode "plan" is read-only (default; use it for reviews and research); "accept-edits" lets the agent edit files in the working directory and is how ALL code is written in Jarmana — never give ' +
    'two accept-edits agents overlapping files. Agents cannot run shell commands; you run checks yourself. ' +
    'COST: each agent carries ~11.6k tokens of fixed agy overhead (cached), so give one agent a coherent chunk of work ' +
    'rather than many tiny agents. effort defaults to "low"; use "medium"/"high" only for hard reasoning.',
  {
    agents: z
      .array(
        z.object({
          name: z.string().describe('Short agent name shown to the user, e.g. "auth-review"'),
          prompt: z.string().describe('Full task for the agent'),
          mode: z.enum(['plan', 'accept-edits']).optional(),
          effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional().describe('Default low'),
        }),
      )
      .min(1)
      .max(32),
  },
  async ({ agents }, extra) => {
    const token = extra?._meta?.progressToken;
    let finished = 0;
    const progress = (message) =>
      token !== undefined &&
      extra
        .sendNotification({ method: 'notifications/progress', params: { progressToken: token, progress: finished, total: agents.length, message } })
        .catch(() => {});
    progress(`Started ${agents.length} Gemini agent${agents.length === 1 ? '' : 's'}`);
    const jobs = await Promise.all(
      agents.map((a) =>
        runAgyTask({ ...a, cwd: CWD, session: SESSION }).then((j) => {
          finished += 1;
          progress(`${j.status === 'done' ? '✓' : '✗'} ${j.agent} on ${j.profile || '-'} (${finished}/${agents.length})`);
          return j;
        }),
      ),
    );
    const parts = jobs.map(
      (j) =>
        `### [${j.status}] ${j.agent}  (account: ${j.profile || '-'}, mode: ${j.mode}, effort: ${j.effort || 'low'}, job: ${j.id}, ` +
        `tokens: ${j.tokens ?? '?'}, cached: ${j.cachedTokens ?? 0})\n` +
        (j.error ? `ERROR: ${j.error}\n` : '') +
        (j.deniedActions?.length ? `Denied actions: ${JSON.stringify(j.deniedActions)}\n` : '') +
        (j.response || ''),
    );
    return text(parts.join('\n\n'));
  },
);

server.tool(
  'get_job',
  'Read a finished or running Gemini agent by job id (full response, account, status, tokens).',
  { id: z.string() },
  async ({ id }) => {
    const j = readJob(id);
    return text(j ? JSON.stringify(j, null, 2) : `No job ${id}`);
  },
);

await server.connect(new StdioServerTransport());

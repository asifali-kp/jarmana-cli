// MCP server Claude Code (Opus) talks to. Claude creates Gemini agents whenever it wants; Jarmana assigns each one
// to an account from the pool (see agy.mjs). Started by Jarmana through Claude --mcp-config.

import { existsSync, statSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { poolStatus, runAgyTask } from './agy.mjs';
import { loadConfig, pathAllowed } from './config.mjs';
import { readJob, writeJob } from './jobs.mjs';
import { notify } from './notify.mjs';
import { readQuota } from './quota.mjs';
import { currentVersion } from './update-check.mjs';
import { mergeJob, readPatch, removeWorktree, undoJob } from './worktree.mjs';

const SESSION = process.env.JARMANA_SESSION || null;
const CWD = process.env.JARMANA_CWD || process.cwd();

const server = new McpServer({ name: 'jarmana', version: currentVersion() });
const text = (s) => ({ content: [{ type: 'text', text: s }] });
const safe =
  (fn) =>
  async (...args) => {
    try {
      return await fn(...args);
    } catch (err) {
      return text(`Error: ${err?.message || err}`);
    }
  };

const tailLines = (s, n) => String(s || '').trimEnd().split(/\r?\n/).slice(-n).join('\n');

function buildReviewPrompt(job, spec) {
  const files = (job.files || []).map((f) => `- ${f.path} (+${f.added} -${f.deleted})`).join('\n') || '(none)';
  const patch = readPatch(job, 16000) || '(empty patch)';
  const checkSection = job.check
    ? `\nCheck (${job.check.command}): ${job.check.ok ? 'PASS' : 'FAIL'} (exit ${job.check.code}, ${job.check.durationMs}ms)\n` +
      (job.check.output ? `Check output (tail):\n${tailLines(job.check.output, 30)}\n` : '')
    : '';
  return (
    'You are reviewing a change written by another agent. You did not write it. Find concrete defects only.\n\n' +
    `Original spec:\n${spec}\n\n` +
    `Changed files:\n${files}\n` +
    checkSection +
    `\nPatch:\n\`\`\`diff\n${patch}\n\`\`\`\n\n` +
    'The patch may be truncated; read the changed files in full in this folder. ' +
    'Report: bugs, spec mismatches, missed edge cases, security problems, broken callers. ' +
    'For each: file:line, what is wrong, how to fix. End with exactly one line: VERDICT: PASS or VERDICT: FAIL.'
  );
}

function formatJobSection(j) {
  const lines = [
    `### [${j.status}] ${j.agent}  (account: ${j.profile || '-'}, mode: ${j.mode}, effort: ${j.effort || 'low'}, ` +
      `model: ${j.model || 'default'}, isolation: ${j.isolation || 'none'}, job: ${j.id}, ` +
      `tokens: ${j.tokens ?? '?'}, cached: ${j.cachedTokens ?? 0})`,
  ];
  if (j.error) lines.push(`ERROR: ${j.error}`);
  if (j.deniedActions?.length) lines.push(`Denied actions: ${JSON.stringify(j.deniedActions)}`);
  if (j.files?.length) {
    lines.push('Changed files:');
    for (const f of j.files) lines.push(`  ${f.path} (+${f.added} -${f.deleted})`);
  }
  if (j.outsideAllowed?.length) lines.push(`OUTSIDE ALLOWED PATHS: ${j.outsideAllowed.join(', ')}`);
  if (j.check) {
    const verdict = j.check.ok ? 'PASS' : 'FAIL';
    lines.push(`Check \`${j.check.command}\`: ${verdict} (exit ${j.check.code}, ${j.check.durationMs}ms)`);
    if (!j.check.ok && j.check.output) {
      lines.push('```');
      lines.push(tailLines(j.check.output, 30));
      lines.push('```');
    }
  }
  if (j.review) {
    lines.push(`Review (job ${j.review.jobId}): ${j.review.verdict}`);
    if (j.review.text) lines.push(j.review.text);
  }
  if (j.retried) lines.push('Retried once after an empty answer.');
  if (j.response) lines.push(j.response);
  if (j.worktree && j.patch && !j.merged && !j.discarded) {
    lines.push(
      `Not applied yet. Apply: merge_job { id: "${j.id}" }. Drop: discard_job { id: "${j.id}" }. Branch: ${j.worktree.branch || '-'}.`,
    );
  }
  return lines.join('\n');
}

server.tool(
  'gemini_capacity',
  'How many Gemini agents can run right now: the pool of signed-in Antigravity accounts, agents running on each, ' +
    'free slots, and each account\'s remaining usage. Check it before starting a large batch so you can size it.',
  {},
  safe(async () => {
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
  }),
);

server.tool(
  'run_agents',
  'Start Gemini agents and wait for all of them. You decide how many agents and what each does; Jarmana assigns ' +
    'each agent to an Antigravity account automatically (one per account first, then a second per account, …) and ' +
    'agents beyond the free slots wait for the next free one. They run in parallel. ' +
    'Every prompt must be a complete spec (goal, exact files, what to return): the agent decides nothing. ' +
    'mode "plan" is read-only (default; use it for reviews and research); "accept-edits" lets the agent edit files and is how ALL code is written in Jarmana — never give ' +
    'two accept-edits agents overlapping files. accept-edits agents work in isolated git worktrees (default true in git repos); their change is returned as a diff summary + check result (+ optional review) and must be applied with merge_job or dropped with discard_job. ' +
    'Agents cannot run shell commands; you run checks yourself (or configure .jarmana.json check). ' +
    'COST: each agent carries ~11.6k tokens of fixed agy overhead (cached), so give one agent a coherent chunk of work ' +
    'rather than many tiny agents. effort defaults to "low"; use "medium"/"high" only for hard reasoning. ' +
    'Pass cwd when your working directory is not the folder Jarmana was started in.',
  {
    cwd: z
      .string()
      .optional()
      .describe(
        'Absolute path of the project folder the agents work in. Pass your current working directory when it differs from the folder Jarmana was started in (for example after /cd). Default: the folder Jarmana was started in.',
      ),
    agents: z
      .array(
        z.object({
          name: z.string().describe('Short agent name shown to the user, e.g. "auth-review"'),
          prompt: z.string().describe('Full task for the agent'),
          mode: z.enum(['plan', 'accept-edits']).optional(),
          effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional().describe('Default low'),
          model: z.string().optional().describe('agy model id, e.g. gemini-4-hydrogen-high; default from .jarmana.json or agy default'),
          isolate: z
            .boolean()
            .optional()
            .describe('accept-edits only: run in an isolated git worktree (default true in git repos). The change is NOT applied until you call merge_job.'),
          review: z
            .boolean()
            .optional()
            .describe('accept-edits only: after the writer finishes, Jarmana starts a separate Gemini reviewer agent on the change and returns its verdict'),
        }),
      )
      .min(1)
      .max(32),
  },
  safe(async ({ agents, cwd }, extra) => {
    let folder = CWD;
    if (cwd !== undefined) {
      if (!isAbsolute(cwd)) {
        return text('Error: cwd must be an absolute path.');
      }
      const resolved = resolve(cwd);
      if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
        return text(`Error: cwd ${cwd} is not an existing folder.`);
      }
      folder = resolved;
    }

    const cfg = loadConfig(folder);
    if (cfg.maxAgents && agents.length > cfg.maxAgents) {
      return text(`This project allows at most ${cfg.maxAgents} agents per call (.jarmana.json maxAgents).`);
    }

    const startedAt = Date.now();
    const token = extra?._meta?.progressToken;
    const sendProgress = (progress, total, message) =>
      token !== undefined &&
      extra
        .sendNotification({ method: 'notifications/progress', params: { progressToken: token, progress, total, message } })
        .catch(() => {});

    let finished = 0;
    sendProgress(0, agents.length, `Started ${agents.length} Gemini agent${agents.length === 1 ? '' : 's'}`);
    const jobs = await Promise.all(
      agents.map((a) =>
        runAgyTask({
          ...a,
          effort: a.effort || cfg.effort,
          model: a.model || cfg.model || undefined,
          isolate: a.isolate ?? cfg.worktrees,
          linkDeps: cfg.linkDeps,
          linkDepsDirs: cfg.linkDepsDirs,
          check: cfg.check,
          checkTimeoutSec: cfg.checkTimeoutSec,
          cwd: folder,
          session: SESSION,
        }).then((j) => {
          finished += 1;
          sendProgress(finished, agents.length, `${j.status === 'done' ? '✓' : '✗'} ${j.agent} on ${j.profile || '-'} (${finished}/${agents.length})`);
          return j;
        }),
      ),
    );

    for (const job of jobs) {
      if (job.files?.length && cfg.allowedPaths) {
        const outside = job.files.map((f) => f.path).filter((p) => !pathAllowed(p, cfg.allowedPaths));
        if (outside.length) {
          job.outsideAllowed = outside;
          writeJob(job);
        }
      }
    }

    const toReview = jobs
      .map((job, i) => ({ job, agent: agents[i] }))
      .filter(
        ({ job, agent }) =>
          job.mode === 'accept-edits' &&
          job.status === 'done' &&
          job.isolation === 'worktree' &&
          job.patch &&
          job.worktree?.dir &&
          (agent.review ?? cfg.review),
      );

    if (toReview.length) {
      let reviewsDone = 0;
      sendProgress(0, toReview.length, `Reviewing ${toReview.length} change${toReview.length === 1 ? '' : 's'}`);
      await Promise.all(
        toReview.map(({ job, agent }) =>
          runAgyTask({
            name: `${job.agent}-review`,
            mode: 'plan',
            effort: 'medium',
            cwd: job.worktree.sub ? join(job.worktree.dir, job.worktree.sub) : job.worktree.dir,
            session: SESSION,
            model: agent.model || cfg.model || undefined,
            prompt: buildReviewPrompt(job, agent.prompt),
          }).then((r) => {
            const m = [...(r.response || '').matchAll(/^\s*VERDICT:\s*(PASS|FAIL)\b/gim)];
            const verdict = m.length ? m[m.length - 1][1].toUpperCase() : 'UNKNOWN';
            job.review = {
              jobId: r.id,
              status: r.status,
              verdict,
              text: r.response || r.error || '',
            };
            writeJob(job);
            reviewsDone += 1;
            sendProgress(
              reviewsDone,
              toReview.length,
              `${r.status === 'done' ? '✓' : '✗'} ${job.agent}-review: ${verdict} (${reviewsDone}/${toReview.length})`,
            );
          }),
        ),
      );
    }

    if (cfg.notify && Date.now() - startedAt > 60_000) {
      const done = jobs.filter((j) => j.status === 'done').length;
      const failed = jobs.length - done;
      const names = jobs.map((j) => j.agent).join(', ');
      notify('Jarmana', `${done} done, ${failed} failed: ${names}`.slice(0, 180));
    }

    const header = cfg.warnings?.length ? `Config warnings: ${cfg.warnings.join('; ')}\n\n` : '';
    const folderNote = cwd !== undefined && folder !== resolve(CWD) ? `Working folder: ${folder}\n\n` : '';
    return text(header + folderNote + jobs.map(formatJobSection).join('\n\n'));
  }),
);

server.tool(
  'merge_job',
  'Apply an isolated accept-edits job\'s changes to the main working tree and remove its temporary worktree.',
  {
    id: z.string().describe('Job id to merge'),
    force: z.boolean().optional().describe('Override allowedPaths restrictions if the job touched files outside allowedPaths'),
  },
  safe(async ({ id, force }) => {
    const job = readJob(id);
    if (!job) return text(`No job ${id}`);
    if (job.isolation !== 'worktree' || !job.worktree) return text(`Job ${id} was not run in an isolated worktree.`);
    if (!job.worktree.root || !existsSync(job.worktree.root)) {
      return text(`Cannot merge job ${id}: repository root is missing or no longer exists.`);
    }
    if (job.merged) return text(`Job ${id} is already merged.`);
    if (job.discarded) return text(`Job ${id} was already discarded.`);
    if (job.outsideAllowed?.length && !force) {
      return text(
        `Refusing to merge job ${id}: changes touch files outside allowedPaths: ${job.outsideAllowed.join(', ')}. Pass force: true to override.`,
      );
    }
    const res = mergeJob(job, { force: !!force });
    if (res.ok) {
      job.merged = true;
      job.mergedAt = new Date().toISOString();
      removeWorktree(job);
      if (job.worktree) job.worktree = { ...job.worktree, dir: null };
      writeJob(job);
      return text(res.message || `Merged job ${id}.`);
    }
    const conflicts = res.conflicts?.length ? `\nConflicts:\n${res.conflicts.join('\n')}` : '';
    return text(`${res.message || `Failed to merge job ${id}.`}${conflicts}`);
  }),
);

server.tool(
  'discard_job',
  'Drop an unmerged isolated job\'s changes and remove its temporary worktree.',
  { id: z.string().describe('Job id to discard') },
  safe(async ({ id }) => {
    const job = readJob(id);
    if (!job) return text(`No job ${id}`);
    if (job.isolation !== 'worktree' || !job.worktree) return text(`Job ${id} was not run in an isolated worktree.`);
    if (job.merged) return text(`Job ${id} is already merged; use undo_job to revert it.`);
    if (job.discarded) return text(`Job ${id} was already discarded.`);
    removeWorktree(job);
    if (job.worktree) job.worktree = { ...job.worktree, dir: null };
    job.discarded = true;
    job.discardedAt = new Date().toISOString();
    writeJob(job);
    return text(`Discarded job ${id}.`);
  }),
);

server.tool(
  'undo_job',
  'Revert a previously merged job\'s changes.',
  { id: z.string().describe('Merged job id to undo') },
  safe(async ({ id }) => {
    const job = readJob(id);
    if (!job) return text(`No job ${id}`);
    if (job.isolation !== 'worktree' || !job.worktree) return text(`Job ${id} was not run in an isolated worktree.`);
    if (!job.worktree.root || !existsSync(job.worktree.root)) {
      return text(`Cannot undo job ${id}: repository root is missing or no longer exists.`);
    }
    if (!job.merged) return text(`Job ${id} is not merged.`);
    const res = undoJob(job);
    if (res.ok) {
      job.merged = false;
      job.undoneAt = new Date().toISOString();
      writeJob(job);
    }
    return text(res.message || (res.ok ? `Undid job ${id}.` : `Failed to undo job ${id}.`));
  }),
);

server.tool(
  'get_job',
  'Read a finished or running Gemini agent by job id (full response, account, status, tokens).',
  {
    id: z.string(),
    diff: z.boolean().optional().describe('Include the job patch in a diff code block'),
  },
  safe(async ({ id, diff }) => {
    const j = readJob(id);
    if (!j) return text(`No job ${id}`);
    let out = JSON.stringify(j, null, 2);
    if (diff) {
      const patch = readPatch(j, 60000);
      out += patch ? `\n\n\`\`\`diff\n${patch}\n\`\`\`` : '\n\n(No patch available)';
    }
    return text(out);
  }),
);

await server.connect(new StdioServerTransport());

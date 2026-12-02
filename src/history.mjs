// Append-only history of finished Gemini jobs so stats survive after ~/.agent-harness/jobs is pruned.

import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { HISTORY_FILE, ensureDirs } from './paths.mjs';

const LIMIT_RE = /quota|rate.?limit|429|RESOURCE_EXHAUSTED|exhausted/i;

const kfmt = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n)));

function localDay(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'unknown';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function recordHistory(job) {
  if (!job || job.status === 'queued' || job.status === 'running') return;
  ensureDirs();
  const at = job.finishedAt || new Date().toISOString();
  const rawMs = job.finishedAt && job.startedAt ? Date.parse(job.finishedAt) - Date.parse(job.startedAt) : NaN;
  const durationMs = Number.isFinite(rawMs) && rawMs >= 0 ? rawMs : null;
  const entry = {
    id: job.id,
    at,
    account: job.profile,
    agent: job.agent,
    status: job.status,
    mode: job.mode,
    model: job.model || null,
    tokens: job.tokens || 0,
    cachedTokens: job.cachedTokens || 0,
    limited: LIMIT_RE.test(job.error || ''),
    retried: !!job.retried,
    durationMs,
  };
  appendFileSync(HISTORY_FILE, `${JSON.stringify(entry)}\n`, 'utf8');
}

export function readHistory({ sinceMs = 0 } = {}) {
  if (!existsSync(HISTORY_FILE)) return [];
  const out = [];
  const lines = readFileSync(HISTORY_FILE, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line);
      const t = Date.parse(entry?.at);
      if (Number.isFinite(t) && t >= sinceMs) out.push(entry);
    } catch {
      /* skip malformed line */
    }
  }
  return out;
}

export function summarize(entries, by = 'account') {
  const groups = new Map();
  for (const e of entries) {
    const key = by === 'day' ? localDay(e.at) : by === 'model' ? (e.model || '-') : (e.account || '-');
    let g = groups.get(key);
    if (!g) {
      g = {
        key,
        tasks: 0,
        done: 0,
        failed: 0,
        limited: 0,
        retried: 0,
        newTokens: 0,
        cachedTokens: 0,
        durSum: 0,
        durCount: 0,
      };
      groups.set(key, g);
    }
    g.tasks++;
    if (e.status === 'done') g.done++;
    if (e.status === 'failed') g.failed++;
    if (e.limited) g.limited++;
    if (e.retried) g.retried++;
    g.newTokens += Math.max(0, (e.tokens || 0) - (e.cachedTokens || 0));
    g.cachedTokens += e.cachedTokens || 0;
    if (typeof e.durationMs === 'number' && Number.isFinite(e.durationMs) && e.durationMs >= 0) {
      g.durSum += e.durationMs;
      g.durCount++;
    }
  }
  return [...groups.values()]
    .map(({ durSum, durCount, ...rest }) => ({
      ...rest,
      durCount,
      avgSec: durCount ? Number((durSum / durCount / 1000).toFixed(1)) : null,
    }))
    .sort((a, b) => a.key.localeCompare(b.key));
}

export function formatTable(rows, keyLabel = 'ACCOUNT') {
  const headers = [keyLabel, 'TASKS', 'DONE', 'FAILED', 'LIMITED', 'RETRIED', 'NEW TOK', 'CACHED', 'AVG'];
  const tot = {
    tasks: 0,
    done: 0,
    failed: 0,
    limited: 0,
    retried: 0,
    newTokens: 0,
    cachedTokens: 0,
    weightedSec: 0,
    timedTasks: 0,
  };
  const body = rows.map((r) => {
    tot.tasks += r.tasks;
    tot.done += r.done;
    tot.failed += r.failed;
    tot.limited += r.limited;
    tot.retried += r.retried;
    tot.newTokens += r.newTokens;
    tot.cachedTokens += r.cachedTokens;
    if (r.avgSec != null) {
      const w = r.durCount ?? r.tasks;
      tot.weightedSec += r.avgSec * w;
      tot.timedTasks += w;
    }
    return [
      String(r.key),
      kfmt(r.tasks),
      kfmt(r.done),
      kfmt(r.failed),
      kfmt(r.limited),
      kfmt(r.retried),
      kfmt(r.newTokens),
      kfmt(r.cachedTokens),
      r.avgSec != null ? `${r.avgSec.toFixed(1)}s` : '-',
    ];
  });
  const totalRow = [
    'TOTAL',
    kfmt(tot.tasks),
    kfmt(tot.done),
    kfmt(tot.failed),
    kfmt(tot.limited),
    kfmt(tot.retried),
    kfmt(tot.newTokens),
    kfmt(tot.cachedTokens),
    tot.timedTasks ? `${(tot.weightedSec / tot.timedTasks).toFixed(1)}s` : '-',
  ];
  const all = [headers, ...body, totalRow];
  const widths = headers.map((_, i) => Math.max(...all.map((row) => row[i].length)));
  const fmtRow = (row) => row.map((cell, i) => (i === 0 ? cell.padEnd(widths[i]) : cell.padStart(widths[i]))).join('  ');
  return all.map(fmtRow).join('\n');
}

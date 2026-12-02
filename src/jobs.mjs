// Job records shared between the MCP server (which runs agy) and the status line (which shows progress).
// One JSON file per job in ~/.agent-harness/jobs.

import { existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { JOBS_DIR, ensureDirs } from './paths.mjs';

export function newJobId() {
  return `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
}

export function writeJob(job) {
  ensureDirs();
  const file = join(JOBS_DIR, `${job.id}.json`);
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(job, null, 2));
  renameSync(tmp, file); // atomic swap so the TUI never reads half a file
}

export function readJob(id) {
  const file = join(JOBS_DIR, `${id}.json`);
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
}

export function listJobs({ session } = {}) {
  ensureDirs();
  const jobs = [];
  for (const f of readdirSync(JOBS_DIR)) {
    if (!f.endsWith('.json')) continue;
    try {
      const j = JSON.parse(readFileSync(join(JOBS_DIR, f), 'utf8'));
      if (!session || j.session === session) jobs.push(j);
    } catch {
      /* file mid-write; skip this tick */
    }
  }
  return jobs.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** Delete job files older than `days`, so the folder (and the status line's scan) stays small. */
export function pruneJobs(days) {
  ensureDirs();
  const cutoff = Date.now() - days * 86400000;
  for (const f of readdirSync(JOBS_DIR)) {
    const p = join(JOBS_DIR, f);
    try {
      if (statSync(p).mtimeMs >= cutoff) continue;
      if (f.endsWith('.patch')) {
        const jsonPath = join(JOBS_DIR, `${f.slice(0, -6)}.json`);
        let jsonPruned = false;
        try {
          jsonPruned = statSync(jsonPath).mtimeMs < cutoff;
        } catch {
          jsonPruned = true; // .json no longer exists
        }
        if (!jsonPruned) continue;
      }
      rmSync(p, { force: true });
    } catch {
      /* already gone */
    }
  }
}

/** Per-account totals for jobs created since `sinceMs` (all sessions). */
export function statsByProfile(sinceMs) {
  const out = {};
  for (const j of listJobs()) {
    if (Date.parse(j.createdAt) < sinceMs) continue;
    const s = (out[j.profile] ||= { tasks: 0, newTok: 0, cached: 0, failed: 0, limited: 0, running: 0 });
    s.tasks++;
    s.newTok += Math.max(0, (j.tokens || 0) - (j.cachedTokens || 0));
    s.cached += j.cachedTokens || 0;
    if (j.status === 'failed') s.failed++;
    if (j.status === 'running') s.running++;
    if (/quota|rate.?limit|429|RESOURCE_EXHAUSTED|exhausted/i.test(j.error || '')) s.limited++;
  }
  return out;
}

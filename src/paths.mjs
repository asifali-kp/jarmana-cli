import { homedir } from 'node:os';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';

// Everything Jarmana keeps lives here, outside any project repo.
// Data lives in ~/.agent-harness (override with JARMANA_HOME).
export const JARMANA_HOME = process.env.JARMANA_HOME || join(homedir(), '.agent-harness');
export const PROFILES_DIR = join(JARMANA_HOME, 'profiles');
export const JOBS_DIR = join(JARMANA_HOME, 'jobs');
export const RUN_DIR = join(JARMANA_HOME, 'run');
export const HISTORY_FILE = join(JARMANA_HOME, 'history.jsonl');

export function ensureDirs() {
  for (const d of [JARMANA_HOME, PROFILES_DIR, JOBS_DIR, RUN_DIR]) mkdirSync(d, { recursive: true });
}

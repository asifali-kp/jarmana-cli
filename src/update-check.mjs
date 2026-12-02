import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JARMANA_HOME, ensureDirs } from './paths.mjs';

const SRC = dirname(fileURLToPath(import.meta.url));
const CACHE_FILE = join(JARMANA_HOME, 'update-check.json');
const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

let cachedVersion = null;

/**
 * Return the current Jarmana version from ../package.json, cached after first read.
 * @returns {string}
 */
export function currentVersion() {
  if (cachedVersion !== null) return cachedVersion;
  try {
    const pkg = JSON.parse(readFileSync(join(SRC, '..', 'package.json'), 'utf8'));
    cachedVersion = pkg.version || '0.0.0';
  } catch {
    cachedVersion = '0.0.0';
  }
  return cachedVersion;
}

/**
 * Semver comparison of major.minor.patch and pre-release tags (ignoring +build metadata).
 * @param {string} a
 * @param {string} b
 * @returns {-1|0|1}
 */
export function compareVersions(a, b) {
  const parse = (v) => {
    const [coreAndPre] = String(v || '').trim().replace(/^v/i, '').split('+');
    const dash = coreAndPre.indexOf('-');
    const core = dash >= 0 ? coreAndPre.slice(0, dash) : coreAndPre;
    const pre = dash >= 0 ? coreAndPre.slice(dash + 1) : '';
    const nums = core
      .split('.')
      .slice(0, 3)
      .map((n) => Number.parseInt(n, 10) || 0);
    return { nums, pre };
  };
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < 3; i += 1) {
    const av = pa.nums[i] || 0;
    const bv = pb.nums[i] || 0;
    if (av < bv) return -1;
    if (av > bv) return 1;
  }
  if (!pa.pre && !pb.pre) return 0;
  if (!pa.pre) return 1;
  if (!pb.pre) return -1;
  const ida = pa.pre.split('.');
  const idb = pb.pre.split('.');
  const len = Math.min(ida.length, idb.length);
  for (let i = 0; i < len; i += 1) {
    const xa = ida[i];
    const xb = idb[i];
    if (xa === xb) continue;
    if (/^\d+$/.test(xa) && /^\d+$/.test(xb)) {
      const na = Number(xa);
      const nb = Number(xb);
      if (na !== nb) return na < nb ? -1 : 1;
    } else {
      return xa < xb ? -1 : 1;
    }
  }
  if (ida.length < idb.length) return -1;
  if (ida.length > idb.length) return 1;
  return 0;
}

function readCacheRaw() {
  try {
    return JSON.parse(readFileSync(CACHE_FILE, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Synchronously read the cached update check result.
 * @returns {{ current: string, latest: string, newer: boolean } | null}
 */
export function readCachedUpdate() {
  const data = readCacheRaw();
  if (!data || typeof data.latest !== 'string' || !data.latest) return null;
  const current = currentVersion();
  return {
    current,
    latest: data.latest,
    newer: compareVersions(current, data.latest) < 0,
  };
}

/**
 * Check npm for a newer version at most once every 24 hours. Never throws.
 * @returns {Promise<{ current: string, latest: string, newer: boolean } | null>}
 */
export async function checkForUpdate() {
  try {
    if (process.env.JARMANA_NO_UPDATE_CHECK === '1' || process.env.CI) {
      return null;
    }
    const cached = readCacheRaw();
    if (cached && typeof cached.checkedAt === 'number' && Date.now() - cached.checkedAt < CHECK_INTERVAL_MS) {
      return readCachedUpdate();
    }
    const res = await fetch('https://registry.npmjs.org/jarmana/latest', {
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return readCachedUpdate();
    const json = await res.json();
    const latest = json?.version;
    if (typeof latest !== 'string' || !latest.trim()) return readCachedUpdate();
    ensureDirs();
    writeFileSync(CACHE_FILE, JSON.stringify({ latest, checkedAt: Date.now() }, null, 2));
    return readCachedUpdate();
  } catch {
    return readCachedUpdate();
  }
}

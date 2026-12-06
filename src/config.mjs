// Per-project configuration loader (.jarmana.json) and allowed-paths glob matcher.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const VALID_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);

export const DEFAULT_LINK_DEPS_DIRS = Object.freeze(['node_modules', '.venv', 'venv', 'vendor']);

export const DEFAULT_CONFIG = {
  check: null,
  checkTimeoutSec: 600,
  effort: 'low',
  model: null,
  maxAgents: null,
  allowedPaths: null,
  worktrees: true,
  linkDeps: true,
  linkDepsDirs: [...DEFAULT_LINK_DEPS_DIRS],
  review: false,
  notify: true,
  claudeEdits: false,
};

const VALIDATORS = {
  check: (v) => v === null || (typeof v === 'string' && v.trim().length > 0),
  checkTimeoutSec: (v) => typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 86400,
  effort: (v) => typeof v === 'string' && VALID_EFFORTS.has(v),
  model: (v) => v === null || (typeof v === 'string' && v.trim().length > 0),
  maxAgents: (v) => v === null || (typeof v === 'number' && Number.isInteger(v) && v > 0),
  allowedPaths: (v) => v === null || (Array.isArray(v) && v.every((item) => typeof item === 'string')),
  worktrees: (v) => typeof v === 'boolean',
  linkDeps: (v) => typeof v === 'boolean',
  linkDepsDirs: (v) =>
    Array.isArray(v) &&
    v.every((item) => {
      if (typeof item !== 'string') return false;
      const s = item.trim();
      return s.length > 0 && !s.includes('/') && !s.includes('\\') && s !== '.' && s !== '..' && s !== '.git';
    }),
  review: (v) => typeof v === 'boolean',
  notify: (v) => typeof v === 'boolean',
  claudeEdits: (v) => typeof v === 'boolean',
};

/**
 * Load and validate `.jarmana.json` from `cwd`, falling back to `DEFAULT_CONFIG` on missing or invalid values.
 * @param {string} cwd
 * @returns {typeof DEFAULT_CONFIG & { path: string | null, warnings: string[] }}
 */
export function loadConfig(cwd) {
  const filePath = join(cwd, '.jarmana.json');
  const warnings = [];
  if (!existsSync(filePath)) {
    return { ...DEFAULT_CONFIG, linkDepsDirs: [...DEFAULT_LINK_DEPS_DIRS], path: null, warnings };
  }

  let parsed;
  try {
    const raw = readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    parsed = JSON.parse(raw);
  } catch (err) {
    warnings.push(`Failed to parse ${filePath}: ${err.message}. Using defaults.`);
    return { ...DEFAULT_CONFIG, linkDepsDirs: [...DEFAULT_LINK_DEPS_DIRS], path: filePath, warnings };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    warnings.push(`Invalid config in ${filePath}: expected a JSON object. Using defaults.`);
    return { ...DEFAULT_CONFIG, linkDepsDirs: [...DEFAULT_LINK_DEPS_DIRS], path: filePath, warnings };
  }

  const validKeys = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (!Object.hasOwn(VALIDATORS, key)) {
      warnings.push(`Unknown config key "${key}" in ${filePath}.`);
      continue;
    }
    if (!VALIDATORS[key](value)) {
      warnings.push(`Invalid value for "${key}" in ${filePath}; using default.`);
      continue;
    }
    if (key === 'allowedPaths' && Array.isArray(value) && value.length === 0) {
      warnings.push('allowedPaths is empty, so every path is allowed; remove it or list folders.');
      validKeys[key] = null;
      continue;
    }
    validKeys[key] = value;
  }

  return { ...DEFAULT_CONFIG, linkDepsDirs: [...DEFAULT_LINK_DEPS_DIRS], ...validKeys, path: filePath, warnings };
}

function normalizeRelPath(p) {
  return String(p).replace(/\\/g, '/').replace(/^(\.\/|\/)+/, '');
}

function globToRegExp(pattern) {
  let p = normalizeRelPath(pattern);
  if (p.endsWith('/')) p += '**';

  let regex = '^';
  let i = 0;
  while (i < p.length) {
    if (p[i] === '*' && p[i + 1] === '*') {
      if (p[i + 2] === '/') {
        regex += '(?:.*/)?';
        i += 3;
      } else {
        regex += '.*';
        i += 2;
      }
    } else if (p[i] === '*') {
      regex += '[^/]*';
      i += 1;
    } else if (p[i] === '?') {
      regex += '[^/]';
      i += 1;
    } else {
      regex += p[i].replace(/[.+^${}()|[\]\\]/g, '\\$&');
      i += 1;
    }
  }
  regex += '$';
  return new RegExp(regex);
}

/**
 * Check whether a repo-relative `file` path matches any glob in `allowedPaths`.
 * Returns `true` when `allowedPaths` is null or empty.
 * @param {string} file
 * @param {string[] | null | undefined} allowedPaths
 * @returns {boolean}
 */
export function pathAllowed(file, allowedPaths) {
  if (!allowedPaths || allowedPaths.length === 0) return true;
  const normalized = normalizeRelPath(file);
  return allowedPaths.some((pattern) => globToRegExp(pattern).test(normalized));
}

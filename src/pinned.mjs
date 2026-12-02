// Runs the real Claude Code inside a pseudo-terminal under Jarmana's pinned top section.
//
//   ┌──────────────────────────── real terminal ─────────────────────────────┐
//   │ JARMANA (small logo)      │ accounts: status · 5-hour · weekly · today   │ ← top section, pinned
//   │ [Ctrl+Q] then  H help  A accounts  N add  S sign in  R refresh  P panel  │ ← keys, also clickable
//   │────────────────────────────────────────────────────────────────────────│
//   │ Claude Code (fullscreen UI, unchanged)               │ SUB-AGENTS        │ ← right ¼, always on
//   └────────────────────────────────────────────────────────────────────────┘
//
// Controls: ONE leader key, Ctrl+Q, then a letter — or click with the mouse. Ctrl+Q is bound by no OS / Windows
// Terminal / macOS Terminal shortcut and not by Claude Code (checked against its keybinding table); its old
// XON meaning is off in raw mode. Every other key and click inside Claude's area goes to Claude Code unchanged.

import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { JARMANA_HOME } from './paths.mjs';
import { SMALL_COLORS, SMALL_LINES, SMALL_WIDTH } from './banner.mjs';
import { createProfile, listProfiles, openUrl, profileEnv, removeProfile, resolveBin, startLogin, updateProfile } from './profiles.mjs';
import { listJobs, statsByProfile } from './jobs.mjs';
import { slotsInUse } from './agy.mjs';
import { onboardingComplete, readQuota, refreshQuota, resetLeft } from './quota.mjs';
import { currentVersion, readCachedUpdate } from './update-check.mjs';
import { normalizePaste, osc52, readClipboard, writeClipboard } from './clipboard.mjs';

const require = createRequire(import.meta.url);
const pty = require('@lydell/node-pty');
const { Terminal } = require('@xterm/headless');
const { Unicode11Addon } = require('@xterm/addon-unicode11');
// Windows: use the newer ConPTY bundled with node-pty (as Windows Terminal does) — Windows 10's built-in one drops
// mouse modes and mouse input.
const PTY_EXTRA = process.platform === 'win32' ? { useConptyDll: true } : {};

/** A screen copy that measures emoji and symbols as Claude Code does (Unicode 11 widths, not xterm's default 6). */
function newTerm(opts) {
  const t = new Terminal({ ...opts, allowProposedApi: true });
  t.loadAddon(new Unicode11Addon());
  t.unicode.activeVersion = '11';
  return t;
}

/**
 * Windows: Node's setRawMode leaves the console's ENABLE_VIRTUAL_TERMINAL_INPUT flag off, so the console drops mouse
 * events and Jarmana never receives a click (plain `claude` turns the flag on itself). Node has no API for it, so a
 * short PowerShell call sets the flag on the console input buffer this process shares. Call after setRawMode(true).
 */
function enableVtInput() {
  if (process.platform !== 'win32' || !process.stdin.isTTY) return;
  const cs = `using System;using System.Runtime.InteropServices;public static class JarmanaCon{
[DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern IntPtr CreateFileW(string n,uint a,uint s,IntPtr p,uint c,uint f,IntPtr t);
[DllImport("kernel32.dll")] static extern bool GetConsoleMode(IntPtr h,out uint m);
[DllImport("kernel32.dll")] static extern bool SetConsoleMode(IntPtr h,uint m);
[DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
public static void On(){IntPtr h=CreateFileW("CONIN$",0xC0000000,3,IntPtr.Zero,3,0,IntPtr.Zero);uint m;if(GetConsoleMode(h,out m))SetConsoleMode(h,m|0x200);CloseHandle(h);}}`;
  try {
    const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Add-Type -TypeDefinition @'
${cs}
'@; [JarmanaCon]::On()`], {
      stdio: 'ignore',
      windowsHide: true,
    });
    ps.on('error', () => {}); // no PowerShell: keyboard still works, clicks don't
  } catch {
    /* same */
  }
}

// ---------- text helpers ----------

const ESC = '\x1b[';
const RESET = `${ESC}0m`;
const BOLD = `${ESC}1m`;
const ACCENT = '#FF6461';
const rgb = (hex, t) => {
  const n = parseInt(hex.slice(1), 16);
  return `${ESC}38;2;${n >> 16};${(n >> 8) & 255};${n & 255}m${t}${RESET}`;
};
const col = (code, t) => `${ESC}${code}m${t}${RESET}`;
const gray = (t) => col('90', t);
const keycap = (k, hot = false) => `${ESC}48;5;${hot ? '203' : '238'}m${ESC}97m ${k} ${RESET}`;
const TOKEN = /\x1b\[[0-9;?]*[A-Za-z]|[\s\S]/gu;
const visLen = (s) => [...s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')].length;

/** Truncate (with …) or pad a styled string to exactly w visible columns. */
function fit(s, w) {
  if (w <= 0) return '';
  const total = visLen(s);
  const limit = total > w ? w - 1 : w;
  let out = '';
  let n = 0;
  for (const t of s.match(TOKEN) || []) {
    if (t.length > 1 && t.startsWith('\x1b[')) {
      out += t;
      continue;
    }
    if (n >= limit) break;
    out += t;
    n++;
  }
  if (total > w) {
    out += '…';
    n++;
  }
  return out + RESET + ' '.repeat(Math.max(0, w - n));
}
const kfmt = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n)));
const ago = (iso, end) => {
  if (!iso) return '';
  const s = Math.max(0, Math.round(((end ? Date.parse(end) : Date.now()) - Date.parse(iso)) / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s` : `${Math.floor(s / 3600)}h${Math.floor((s % 3600) / 60)}m`;
};

function bar(pct, width) {
  if (pct == null) return gray('·'.repeat(width));
  const full = Math.round((Math.max(0, Math.min(100, pct)) / 100) * width);
  const c = pct > 50 ? '32' : pct > 20 ? '33' : '31';
  return col(c, '█'.repeat(full)) + gray('░'.repeat(width - full));
}

/**
 * A row of clickable buttons. Returns the styled text and each button's column span, so clicks can be mapped back.
 * items: [{key, label, action, hot}]
 */
function buttonRow(prefix, items, sep = '  ') {
  let s = prefix;
  const spans = [];
  items.forEach((it, i) => {
    if (i) s += sep;
    const x1 = visLen(s) + 1;
    s += `${keycap(it.key, it.hot)}${it.label ? ' ' + gray(it.label) : ''}`;
    spans.push({ x1, x2: visLen(s), action: it.action });
  });
  return { text: s, spans };
}

// ---------- keys ----------

const LEADER = '\x11'; // Ctrl+Q
const KEY = {
  up: ['\x1b[A', '\x1bOA'],
  down: ['\x1b[B', '\x1bOB'],
  tab: ['\t'],
  enter: ['\r', '\n'],
  back: ['\x7f', '\b'],
  del: ['\x1b[3~'],
};
// Ctrl+Q, then one of these letters.
const LEADER_KEYS = { h: 'help', a: 'manager', n: 'add', s: 'signin', r: 'refresh', p: 'panel', g: 'setup', q: 'leave', m: 'max', x: 'delete' };
const KEY_RE = /\x1b\[200~|\x1b\[201~|\x1b\[<[0-9;]+[Mm]|\x1b\[\[[A-E]|\x1b\[[0-9;?]*[A-Za-z~]|\x1bO[A-Z]|[\s\S]/gu;
const MOUSE_RE = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])$/;
const is = (tok, name) => KEY[name].includes(tok);

const HELP = [
  ['Ctrl+Q  H', 'show / hide this help'],
  ['Ctrl+Q  A', 'accounts manager (add, sign in, agents at once, remove)'],
  ['Ctrl+Q  N', 'add Antigravity accounts to the pool (asks to add another after each)'],
  ['Ctrl+Q  S', 'sign the selected / first signed-out account in'],
  ['Ctrl+Q  R', 'refresh usage limits of every account now'],
  ['Ctrl+Q  P', 'show / hide the sub-agents panel'],
  ['Ctrl+Q  G', 'agy setup: open agy for an account to finish its first-run screens yourself'],
  ['Ctrl+Q  Q', 'leave the agy setup screen and return to Claude'],
  ['drag', "select text in Claude's area to copy it · right-click pastes (or copies a selection)"],
  ['mouse', 'click any button, an account row, or an account in the side panel'],
];

// ---------- copy of Claude Code's (or agy setup's) screen ----------

function cellSgr(c) {
  const p = ['0'];
  if (c.isBold()) p.push('1');
  if (c.isDim()) p.push('2');
  if (c.isItalic()) p.push('3');
  if (c.isUnderline()) p.push('4');
  if (c.isBlink()) p.push('5');
  if (c.isInverse()) p.push('7');
  if (c.isInvisible()) p.push('8');
  if (c.isStrikethrough()) p.push('9');
  if (c.isFgRGB()) {
    const v = c.getFgColor();
    p.push(`38;2;${(v >> 16) & 255};${(v >> 8) & 255};${v & 255}`);
  } else if (c.isFgPalette()) p.push(`38;5;${c.getFgColor()}`);
  if (c.isBgRGB()) {
    const v = c.getBgColor();
    p.push(`48;2;${(v >> 16) & 255};${(v >> 8) & 255};${v & 255}`);
  } else if (c.isBgPalette()) p.push(`48;5;${c.getBgColor()}`);
  return p.join(';');
}

function renderRow(line, cols, cell, hl = null) {
  let out = '';
  let last = '';
  let n = 0;
  if (line) {
    for (let x = 0; x < cols; x++) {
      line.getCell(x, cell);
      const w = cell.getWidth();
      if (w === 0) continue;
      const s = cellSgr(cell) + (hl && x >= hl[0] && x < hl[1] ? ';7' : '');
      if (s !== last) {
        out += `${ESC}${s}m`;
        last = s;
      }
      out += cell.getChars() || ' ';
      n += w;
    }
  }
  return out + RESET + ' '.repeat(Math.max(0, cols - n));
}

// ---------- run ----------

/**
 * @param {{args:string[], cwd:string, env:object, info:{model:string, session:string}}} o
 * @returns {Promise<number>} Claude's exit code
 */
export function runPinned(o) {
  const out = process.stdout;
  let cols = out.columns || 100;
  let rows = out.rows || 30;

  // ----- state -----
  const M = { open: false, sel: 0, mode: 'list', prompt: '', buf: '', onSubmit: null, onNo: null, msg: '', login: null, url: '' };
  const UI = { help: false, panel: true, note: '', noteAt: 0, leader: false, leaderAt: 0 };
  const refreshing = new Set();
  const lastRefresh = new Map();
  let setup = null; // { name, child, term } while an agy setup screen is shown
  let hits = []; // clickable regions of the last frame: {row, x1, x2, action}
  let sel = null; // { a:{x,y}, b:{x,y}, dragging } — x = 0-based column in Claude's area, y = absolute buffer line (buf.viewportY + row)
  const debugInputFile = process.env.JARMANA_DEBUG_INPUT ? join(JARMANA_HOME, 'input-debug.log') : null;
  const dbg = (kind, data) => { if (!debugInputFile) return; try { appendFileSync(debugInputFile, `${new Date().toISOString()} ${kind} ${JSON.stringify(data)}\n`, 'utf8'); } catch { /* ignore */ } };

  const cache = new Map();
  const cached = (key, ms, fn) => {
    const c = cache.get(key);
    if (c && Date.now() - c.at < ms) return c.v;
    const v = fn();
    cache.set(key, { at: Date.now(), v });
    return v;
  };
  const profiles = () => cached('profiles', 800, listProfiles);
  const jobs = () => cached('jobs', 400, () => listJobs({ session: o.info.session }));
  const today = () => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return cached('today', 1500, () => statsByProfile(d.getTime()));
  };
  const quota = (name) => cached(`q:${name}`, 1500, () => readQuota(name));
  const inUse = (name) => cached(`s:${name}`, 700, () => slotsInUse(name)); // agents on an account, all windows
  const note = (t) => {
    UI.note = t;
    UI.noteAt = Date.now();
    schedule();
  };

  // ----- usage refresh (agy /usage in a hidden terminal; no tokens) -----
  // A failed check is retried after 30 s, 2 min and 5 min; after that the regular 15-minute cycle takes over.
  const RETRY_MS = [30_000, 120_000, 300_000];
  const retryTimers = new Map();
  async function refresh(name, force = false) {
    if (refreshing.has(name) || closed) return;
    const q = readQuota(name);
    const good = q?.status === 'ok' && !q.stale;
    // A good reading is fresh for 10 minutes; a failed or stale one is retried soon, not after 10 minutes.
    const lastAt = Date.parse((good ? q.at : q?.checkedAt || q?.at) || 0) || 0;
    if (!force && Date.now() - Math.max(lastRefresh.get(name) || 0, lastAt) < (good ? 10 * 60 * 1000 : RETRY_MS[0])) return;
    clearTimeout(retryTimers.get(name));
    retryTimers.delete(name);
    refreshing.add(name);
    schedule();
    let rec = null;
    try {
      rec = await refreshQuota(name);
    } catch {
      /* treated as a failed check below */
    } finally {
      refreshing.delete(name);
      lastRefresh.set(name, Date.now());
      cache.delete(`q:${name}`);
      schedule();
    }
    const failed = !rec || rec.status === 'error' || rec.stale;
    const n = rec?.failures || 1;
    if (failed && !closed && n <= RETRY_MS.length) retryTimers.set(name, setTimeout(() => refresh(name, true), RETRY_MS[n - 1]));
  }
  async function refreshAll(force) {
    for (const p of listProfiles()) if (p.signedIn) await refresh(p.name, force);
  }

  // ----- top section -----
  const LEFT_W = SMALL_WIDTH + 3;

  function accountStatus(p) {
    if (!p.signedIn) return col('31', '○ signed out');
    const running = inUse(p.name);
    if (running) return col('33', `◉ ${running}/${p.maxConcurrent || 1} agents`);
    if (refreshing.has(p.name)) return col('36', '⟳ checking');
    const q = quota(p.name);
    if (q?.status === 'setup' || (!q && !onboardingComplete(p.name))) return col('33', '◌ needs setup');
    return col('32', '● ready');
  }

  /** Right side of the top section. Returns lines and which line belongs to which account (for clicks). */
  function usageLines(w) {
    const ps = profiles();
    const js = jobs();
    const td = today();
    const showWeekly = w >= 92;
    const showToday = w >= 70;
    const BAR = 10;
    const head =
      gray('ACCOUNT'.padEnd(11) + 'STATUS'.padEnd(14) + '5-HOUR LEFT'.padEnd(BAR + 13)) +
      (showWeekly ? gray('WEEKLY LEFT'.padEnd(BAR + 15)) : '') +
      (showToday ? gray('TODAY') : '');
    const lines = [fit(head, w)];
    const owners = [null];
    if (!ps.length) {
      lines.push(fit(gray('No Antigravity accounts yet. Ctrl+Q N (or click "add account") to add one.'), w));
      owners.push('add');
    }
    for (const p of ps) {
      const q = quota(p.name);
      let five;
      let week;
      if (!p.signedIn) five = gray('signed out · Ctrl+Q S');
      else if (q?.status === 'setup' || (!q && !onboardingComplete(p.name))) five = col('33', 'finish agy setup (Ctrl+Q G) to see limits');
      else if (q?.status === 'ok') {
        // A stale reading (last check failed) keeps its numbers, in yellow; the session line says how old they are.
        const pctTxt = (l) => { const t = fit(l?.pct != null ? `${Math.round(l.pct)}%` : '?', 4); return q.stale ? col('33', t) : t; };
        five = `${bar(q.fiveHour?.pct, BAR)} ${pctTxt(q.fiveHour)} ${gray(fit(resetLeft(q.fiveHour), 7))}`;
        week = `${bar(q.weekly?.pct, BAR)} ${pctTxt(q.weekly)} ${gray(fit(resetLeft(q.weekly), 8))}`;
      } else if (q?.status === 'error') five = col('31', fit(`usage unavailable (${q.error || 'error'})`, BAR + 12));
      else five = gray(refreshing.has(p.name) ? 'checking…' : 'not checked yet · Ctrl+Q R');
      const t = td[p.name];
      const todayTxt = t
        ? `${t.tasks} agent${t.tasks === 1 ? '' : 's'} · ${kfmt(t.newTok)} new${t.failed ? col('31', ` · ${t.failed} failed`) : ''}${t.limited ? col('31', ` · ${t.limited} limited`) : ''}`
        : gray('no agents');
      lines.push(
        fit(
          fit(`${BOLD}${p.name}`, 11) +
            fit(accountStatus(p), 14) +
            (week !== undefined || !showWeekly ? fit(five, BAR + 13) : fit(five, BAR + 13 + BAR + 15)) +
            (showWeekly && week !== undefined ? fit(week, BAR + 15) : '') +
            (showToday ? todayTxt : ''),
          w,
        ),
      );
      owners.push(p.name);
    }
    const run = js.filter((j) => j.status === 'running').length;
    const failed = js.filter((j) => j.status === 'failed').length;
    const newTok = js.reduce((a, j) => a + Math.max(0, (j.tokens || 0) - (j.cachedTokens || 0)), 0);
    const cachedTok = js.reduce((a, j) => a + (j.cachedTokens || 0), 0);
    const ages = ps.map((p) => quota(p.name)?.at).filter(Boolean).sort();
    const stale = ps.filter((p) => quota(p.name)?.stale).length;
    const upd = cached('update', 60000, readCachedUpdate);
    lines.push(
      fit(
        `${gray('session')} ${js.length} agent${js.length === 1 ? '' : 's'}` +
          (run ? col('33', ` · ${run} running`) : '') +
          ` ${gray('·')} ${kfmt(newTok)} new ${gray(`/ ${kfmt(cachedTok)} cached`)}` +
          (failed ? col('31', ` · ${failed} failed`) : '') +
          (ages.length ? gray(`   usage checked ${ago(ages[0])} ago`) : '') +
          (stale ? col('33', ` · ${stale} stale, retrying`) : '') +
          (upd?.newer ? col('33', ` · update ${upd.latest} available: npm i -g jarmana`) : ''),
        w,
      ),
    );
    owners.push(null);
    return { lines, owners };
  }

  function helpLines(w) {
    return [fit(`${BOLD}Jarmana controls${RESET} ${gray('(everything else goes to Claude Code)')}`, w), ...HELP.map(([k, d]) => fit(`${rgb(ACCENT, k.padEnd(12))}${d}`, w))];
  }

  /** Bottom line of the top section: the clickable buttons. */
  function keyBar() {
    if (setup) {
      return buttonRow(` ${col('33', `agy setup for "${setup.name}"`)} ${gray('— complete its screens yourself, then exit agy (Ctrl+C twice) ·')} `, [
        { key: 'Ctrl+Q Q', label: 'back to Claude', action: 'leave' },
      ]);
    }
    const lead = UI.leader ? `${keycap('Ctrl+Q', true)} ${col('33', 'now press a letter (Esc cancels):')} ` : `${keycap('Ctrl+Q')} ${gray('then')}  `;
    const row = buttonRow(' ' + lead, [
      { key: 'H', label: UI.help ? 'hide help' : 'help', action: 'help' },
      { key: 'A', label: 'accounts', action: 'manager' },
      { key: 'N', label: 'add account', action: 'add' },
      { key: 'S', label: 'sign in', action: 'signin' },
      { key: 'R', label: 'refresh usage', action: 'refresh' },
      { key: 'P', label: UI.panel ? 'hide panel' : 'show panel', action: 'panel' },
      { key: 'G', label: 'agy setup', action: 'setup' },
    ]);
    if (UI.note && Date.now() - UI.noteAt < 8000) row.text += `   ${UI.note}`;
    return row;
  }

  /** Builds the top section and registers its clickable regions. */
  function logoRows(addHit) {
    const rule = gray('─'.repeat(cols));
    const kb = keyBar();
    if (cols < 90) {
      const ps = profiles();
      const dots = ps.map((p) => `${p.signedIn ? col('32', '●') : col('31', '○')} ${gray(p.name)}`).join(' ');
      kb.spans.forEach((s) => addHit(1, s.x1, s.x2, s.action));
      return [fit(`${rgb(ACCENT, `${BOLD}✻ JARMANA`)} ${gray(`v${currentVersion()}`)}  ${rgb('#FFB25B', o.info.model)}  ${dots}`, cols), fit(kb.text, cols), rule];
    }
    const left = [
      ...SMALL_LINES.map((l, i) => ' ' + rgb(SMALL_COLORS[i], l)),
      ` ${gray(`v${currentVersion()}`)}`,
      ` ${gray('Opus decides · Gemini executes')}`,
      ` ${rgb('#FFB25B', o.info.model)} ${gray('· Claude Code inside')}`,
    ];
    const rw = cols - LEFT_W - 1;
    const right = UI.help ? { lines: helpLines(rw), owners: [] } : usageLines(rw);
    const h = Math.max(left.length, right.lines.length);
    const lines = [];
    for (let i = 0; i < h; i++) {
      lines.push(fit(left[i] || '', LEFT_W) + gray('│') + fit(right.lines[i] || '', rw));
      const owner = right.owners[i];
      if (owner === 'add') addHit(i, LEFT_W + 2, cols, 'add');
      else if (owner) addHit(i, LEFT_W + 2, cols, `select:${owner}`);
    }
    kb.spans.forEach((s) => addHit(lines.length, s.x1, s.x2, s.action));
    return [...lines, fit(kb.text, cols), rule];
  }

  // ----- accounts manager (replaces the top section while open) -----
  function managerRows(addHit) {
    const ps = profiles();
    const rule = gray('─'.repeat(cols));
    const lines = [];
    const close = buttonRow('', [{ key: 'Esc', label: 'close', action: 'close' }]);
    const title = `${rgb(ACCENT, `${BOLD}✻ JARMANA`)} ${gray('· Antigravity accounts (the pool Gemini agents run on)')}`;
    const closeX = cols - visLen(close.text);
    lines.push(fit(title, closeX) + close.text);
    close.spans.forEach((s) => addHit(0, closeX + s.x1, closeX + s.x2, s.action));
    lines.push(rule);
    lines.push(fit(gray(`    ${'ACCOUNT'.padEnd(14)}${'GOOGLE ACCOUNT'.padEnd(32)}${'AGENTS AT ONCE'.padEnd(16)}${'STATUS'.padEnd(18)}ORDER`), cols));
    ps.forEach((p, i) => {
      const sel = M.sel === i;
      addHit(lines.length, 1, cols, `row:${i}`);
      lines.push(
        fit(
          (sel ? rgb(ACCENT, ' ❯ ') : '   ') +
            ' ' +
            fit(sel ? `${BOLD}${p.name}` : p.name, 14) +
            fit(gray(p.email || '-'), 32) +
            fit(String(p.maxConcurrent || 1), 16) +
            fit(accountStatus(p), 18) +
            gray(`#${i + 1}`),
          cols,
        ),
      );
    });
    const addSel = M.sel === ps.length;
    addHit(lines.length, 1, 20, 'add');
    lines.push(fit((addSel ? rgb(ACCENT, ' ❯ ') : '   ') + ' ' + (addSel ? rgb(ACCENT, `${BOLD}+ add account`) : gray('+ add account')), cols));
    lines.push(rule);
    let a = '';
    let b = M.msg || '';
    if (M.mode === 'list') {
      const r = buttonRow(` ${gray('↑↓/Tab · Enter ·')} `, [
        { key: 'N', label: 'add', action: 'add' },
        { key: 'S', label: 'sign in', action: 'signin' },
        { key: 'G', label: 'agy setup', action: 'setup' },
        { key: 'M', label: 'agents at once', action: 'max' },
        { key: 'X', label: 'remove', action: 'delete' },
      ]);
      r.spans.forEach((s) => addHit(lines.length, s.x1, s.x2, s.action));
      a = r.text;
    }
    if (M.mode === 'input') a = ` ${BOLD}${M.prompt}${RESET} ${M.buf}`;
    if (M.mode === 'confirm') {
      const r = buttonRow(` ${col('33', M.prompt)}  `, [
        { key: 'Y', label: 'yes', action: 'yes' },
        { key: 'N', label: 'no', action: 'no' },
      ]);
      r.spans.forEach((s) => addHit(lines.length, s.x1, s.x2, s.action));
      a = r.text;
    }
    if (M.mode === 'login') {
      a = ` ${BOLD}Paste the code:${RESET} ${'•'.repeat(Math.min(M.buf.length, 40))}`;
      if (!M.msg) b = gray(M.url ? ` Link: ${M.url}` : ' Starting sign-in…');
    }
    lines.push(fit(a, cols), fit(b, cols), rule);
    return lines;
  }

  // ----- sub-agents panel (right ¼, always on unless hidden) -----
  function panelRows(w, h, addHit) {
    const ps = profiles();
    const js = jobs();
    const order = { running: 0, queued: 1, failed: 2, done: 3 };
    const tasks = [...js].sort((a, b) =>
      order[a.status] !== order[b.status] ? order[a.status] - order[b.status] : (b.finishedAt || b.createdAt).localeCompare(a.finishedAt || a.createdAt),
    );
    const running = js.filter((j) => j.status === 'running').length;
    const lines = [fit(` ${rgb('#C94BB0', `${BOLD}SUB-AGENTS`)}  ${running ? col('33', `${running} running`) : gray('idle')}`, w), gray('─'.repeat(w))];
    for (const p of ps) {
      const q = quota(p.name);
      const pct = q?.status === 'ok' && q.fiveHour?.pct != null ? gray(` ${Math.round(q.fiveHour.pct)}%`) : '';
      addHit(lines.length, `select:${p.name}`);
      lines.push(fit(` ${fit(accountStatus(p), 15)} ${BOLD}${p.name}${RESET}${pct}`, w));
    }
    if (!ps.length) {
      addHit(lines.length, 'add');
      lines.push(fit(` ${keycap('+')} ${gray('add an account')}`, w));
    }
    lines.push(gray('─'.repeat(w)));
    if (!tasks.length) lines.push(fit(gray(' No Gemini agents yet.'), w), fit(gray(' Claude starts them when work'), w), fit(gray(' can run in parallel.'), w));
    for (const j of tasks) {
      if (lines.length >= h) break;
      const icon = { running: col('33', '◉'), queued: gray('◌'), done: col('32', '✓'), failed: col('31', '✗') }[j.status];
      const right = j.status === 'running' ? ago(j.startedAt) : j.status === 'queued' ? 'waiting' : ago(j.startedAt || j.createdAt, j.finishedAt);
      lines.push(fit(` ${icon} ${BOLD}${j.agent || j.label}${RESET}`, w - right.length - 1) + gray(right) + ' ');
      lines.push(fit(gray(`   on ${j.profile || '…'}`), w));
      for (const a of (j.activity || []).slice(j.status === 'running' ? -3 : -2)) {
        const mark = a.s === 'ERROR' ? col('31', '✗') : a.s === 'DONE' ? gray('✓') : col('33', '›');
        lines.push(fit(`   ${mark} ${a.s === 'ACTIVE' ? a.t : gray(a.t)}`, w));
      }
      if (j.status === 'done') lines.push(fit(gray(j.tokens ? `   ${kfmt(Math.max(0, j.tokens - (j.cachedTokens || 0)))} new · ${kfmt(j.cachedTokens || 0)} cached` : '   finished'), w));
      if (j.status === 'failed') lines.push(fit(col('31', `   ${j.error || 'failed'}`), w));
      if (j.status === 'queued') lines.push(fit(gray('   waiting for a free account slot'), w));
      lines.push(' '.repeat(w));
    }
    while (lines.length < h) lines.push(' '.repeat(w));
    return lines.slice(0, h);
  }

  // ----- layout -----
  function computeLayout() {
    const headerHits = [];
    const addHit = (i, x1, x2, action) => headerHits.push({ row: i + 1, x1, x2, action });
    const headerLines = M.open ? managerRows(addHit) : logoRows(addHit);
    const H = Math.min(headerLines.length, Math.max(3, rows - 8));
    let panelW = UI.panel ? Math.max(30, Math.floor(cols / 4)) : 0;
    if (cols - panelW - 1 < 50) panelW = 0;
    return { headerLines: headerLines.slice(0, H), headerHits: headerHits.filter((h) => h.row <= H), H, panelW, ccols: cols - (panelW ? panelW + 1 : 0), crows: Math.max(5, rows - H) };
  }

  let L = computeLayout();
  const term = newTerm({ cols: L.ccols, rows: L.crows, scrollback: 2000 });
  const child = pty.spawn(resolveBin('claude'), o.args, {
    name: 'xterm-256color',
    cols: L.ccols,
    rows: L.crows,
    cwd: o.cwd,
    env: { ...o.env, COLORTERM: 'truecolor', TERM: 'xterm-256color' },
    ...PTY_EXTRA,
  });
  const cell = term.buffer.active.getNullCell();
  const active = () => setup || { child, term };

  let prev = [];
  let modes = {};
  let scheduled = false;
  let closed = false;
  const write = (s) => out.write(s);
  const forwardClipboard = (t) =>
    t.parser.registerOscHandler(52, (data) => {
      if (!closed) write(`\x1b]52;${data}\x07`);
      return true;
    });
  forwardClipboard(term);

  function selBounds() {
    if (!sel) return null;
    const { a, b } = sel;
    return a.y < b.y || (a.y === b.y && a.x <= b.x) ? { s: a, e: b } : { s: b, e: a };
  }

  function selectionText(t) {
    const b = selBounds();
    if (!b) return '';
    const { s, e } = b;
    const buf = t.buffer.active;
    let out = '';
    for (let y = s.y; y <= e.y; y++) {
      const line = buf.getLine(y);
      if (!line) continue;
      const sc = y === s.y ? s.x : 0;
      const ec = y === e.y ? e.x + 1 : L.ccols;
      const piece = line.translateToString(true, sc, ec);
      if (y > s.y && !line.isWrapped) out += '\n';
      out += piece;
    }
    return out;
  }

  function copySelection(t) {
    const text = selectionText(t);
    if (!text) return false;
    write(osc52(text));
    writeClipboard(text);
    note(gray(`copied ${[...text].length} characters`));
    return true;
  }

  /** Outer terminal modes: Claude's (or agy's) modes, plus mouse reporting always on so Jarmana is clickable. */
  function syncModes(t) {
    const m = t.modes;
    const want = {
      1: m.applicationCursorKeysMode,
      2004: m.bracketedPasteMode,
      1004: m.sendFocusMode,
      1000: true, // clicks + wheel, always (Jarmana's buttons)
      1002: m.mouseTrackingMode !== 'any',
      1003: m.mouseTrackingMode === 'any',
      1006: true, // SGR mouse encoding
    };
    let s = '';
    for (const [k, v] of Object.entries(want)) if (modes[k] !== v) s += `${ESC}?${k}${v ? 'h' : 'l'}`;
    modes = want;
    if (s) dbg('modes', s);
    return s;
  }

  function render(full = false) {
    scheduled = false;
    if (closed) return;
    if (UI.leader && Date.now() - UI.leaderAt > 4000) UI.leader = false; // leader times out
    const next = computeLayout();
    if (next.ccols !== L.ccols || next.crows !== L.crows) {
      child.resize(next.ccols, next.crows);
      term.resize(next.ccols, next.crows);
      if (setup) {
        setup.child.resize(next.ccols, next.crows);
        setup.term.resize(next.ccols, next.crows);
      }
      full = true;
    }
    if (next.H !== L.H || next.panelW !== L.panelW) full = true;
    L = next;
    if (full) prev = [];

    const newHits = [...L.headerHits];
    const { term: t } = active();
    let frame = `${ESC}?2026h${ESC}?25l`;
    if (full) frame += `${ESC}2J`;
    const screen = [...L.headerLines];
    const buf = t.buffer.active;
    const side = L.panelW
      ? panelRows(L.panelW, L.crows, (i, action) => newHits.push({ row: L.H + i + 1, x1: L.ccols + 2, x2: cols, action }))
      : null;
    const sb = selBounds();
    for (let y = 0; y < L.crows; y++) {
      const abs = buf.viewportY + y;
      const hl = sb && abs >= sb.s.y && abs <= sb.e.y ? [abs === sb.s.y ? sb.s.x : 0, abs === sb.e.y ? sb.e.x + 1 : L.ccols] : null;
      let s = renderRow(buf.getLine(abs), L.ccols, cell, hl);
      if (side) s += gray('│') + side[y];
      screen.push(s);
    }
    hits = newHits;
    screen.forEach((s, y) => {
      if (prev[y] !== s) frame += `${ESC}${y + 1};1H${s}`;
    });
    prev = screen;
    frame += syncModes(t);

    if (M.open) {
      if (M.mode === 'input' || M.mode === 'login') {
        const formRow = L.headerLines.length - 3;
        const text = M.mode === 'login' ? ` Paste the code: ${'•'.repeat(Math.min(M.buf.length, 40))}` : ` ${M.prompt} ${M.buf}`;
        frame += `${ESC}${formRow + 1};${Math.min(cols, visLen(text) + 1)}H${ESC}?25h`;
      }
    } else {
      let hidden = false;
      try {
        hidden = !!t._core.coreService.isCursorHidden;
      } catch {
        /* private API changed; keep cursor visible */
      }
      frame += `${ESC}${L.H + buf.cursorY + 1};${buf.cursorX + 1}H${hidden ? '' : `${ESC}?25h`}`;
    }
    write(frame + `${ESC}?2026l`);
  }

  function schedule() {
    if (!scheduled) {
      scheduled = true;
      setTimeout(render, 8);
    }
  }

  // ----- agy setup screen (the user completes agy's first-run screens themselves) -----
  function openSetup(name) {
    if (setup) return;
    sel = null;
    if (M.open) closeManager();
    const t = newTerm({ cols: L.ccols, rows: L.crows });
    forwardClipboard(t);
    const c = pty.spawn(resolveBin('agy'), [], { name: 'xterm-256color', cols: L.ccols, rows: L.crows, cwd: o.cwd, env: profileEnv(name), ...PTY_EXTRA });
    c.onData((d) => t.write(d, schedule));
    t.onData((d) => c.write(d));
    setup = { name, child: c, term: t };
    c.onExit(() => {
      if (setup?.child !== c) return;
      setup = null;
      sel = null;
      t.dispose();
      note(gray(`agy closed for ${name} · checking its usage…`));
      render(true);
      refresh(name, true);
    });
    render(true);
  }
  function closeSetup() {
    if (!setup) return;
    try {
      setup.child.kill();
    } catch {
      /* already gone */
    }
  }

  // ----- accounts manager actions -----
  const say = (msg) => {
    M.msg = msg;
    schedule();
  };
  const ask = (prompt, initial, onSubmit) => Object.assign(M, { mode: 'input', prompt, buf: initial, onSubmit, msg: '' });
  const confirm = (prompt, onSubmit, onNo) => Object.assign(M, { mode: 'confirm', prompt, onSubmit, onNo, msg: '' });

  function beginLogin(name) {
    Object.assign(M, { mode: 'login', buf: '', url: '', msg: '' });
    say(gray(` Starting sign-in for ${name}…`));
    startLogin(name, {
      onUrl: (url) => {
        M.url = url;
        openUrl(url);
        say(gray(` Browser opened for ${name} (link also copied). Sign in with its Google account, copy the code, paste it above.`));
      },
      onDone: (r) => {
        M.login = null;
        M.mode = 'list';
        cache.delete('profiles');
        if (!r.ok) return say(col('31', ` ✗ ${name}: ${r.error}`));
        refresh(name, true);
        const done = col('32', ` ✓ ${name} signed in${r.email ? ` as ${r.email}` : ''} and added to the pool.`);
        confirm(
          'Add another Antigravity account?',
          () => addFlow(),
          () => say(done + gray(onboardingComplete(name) ? '' : ' To see its usage limits: Ctrl+Q G (agy setup).')),
        );
        M.msg = done;
      },
    })
      .then((h) => (M.login = h))
      .catch((e) => {
        M.mode = 'list';
        say(col('31', ` ✗ ${e.message}`));
      });
  }

  function addFlow() {
    const next = `acct${listProfiles().length + 1}`;
    ask(`Short name for this account (e.g. ${next}):`, next, (name) => {
      name = name.trim().toLowerCase();
      if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(name)) throw new Error('Name: lowercase letters, digits and dashes.');
      if (listProfiles().some((p) => p.name === name)) throw new Error(`"${name}" already exists.`);
      ask(`Agents ${name} may run at once (1-8):`, '1', (max) => {
        const n = Number.parseInt(max, 10);
        if (!(n >= 1 && n <= 8)) throw new Error('Enter a number from 1 to 8.');
        createProfile(name, { maxConcurrent: n });
        cache.delete('profiles');
        M.sel = listProfiles().findIndex((p) => p.name === name);
        beginLogin(name);
      });
    });
  }

  /** Account actions (keyboard or mouse). cur = the selected account. */
  function managerAction(key, cur) {
    if (key === 'add') return addFlow();
    if (!cur) return say(gray(' Select an account first (↑↓, Tab or click).'));
    if (key === 'signin') return beginLogin(cur.name);
    if (key === 'setup') {
      if (!cur.signedIn) return say(col('33', ` Sign ${cur.name} in first.`));
      return openSetup(cur.name);
    }
    if (key === 'max')
      return ask(`Agents ${cur.name} may run at once (1-8):`, String(cur.maxConcurrent || 1), (v) => {
        const n = Number.parseInt(v, 10);
        if (!(n >= 1 && n <= 8)) throw new Error('Enter a number from 1 to 8.');
        updateProfile(cur.name, { maxConcurrent: n });
        cache.delete('profiles');
        say(col('32', ` ✓ ${cur.name} runs up to ${n} agents at once`));
      });
    if (key === 'delete')
      return confirm(`Remove account "${cur.name}" from the pool and delete its saved sign-in?`, () => {
        removeProfile(cur.name);
        cache.delete('profiles');
        M.sel = Math.max(0, M.sel - 1);
        say(gray(` Removed ${cur.name}.`));
      });
  }

  function answerConfirm(yes) {
    M.mode = 'list';
    try {
      if (yes) M.onSubmit();
      else if (M.onNo) M.onNo();
      else say(gray(' Cancelled.'));
    } catch (e) {
      say(col('31', ` ✗ ${e.message}`));
    }
  }

  function managerKey(tok) {
    const ps = listProfiles();
    const cur = ps[M.sel];
    if (tok === '\x1b[200~' || tok === '\x1b[201~') return;

    if (M.mode === 'input' || M.mode === 'login') {
      if (tok === '\x1b' || tok === '\x03') {
        const wasLogin = M.mode === 'login';
        if (wasLogin) M.login?.cancel();
        Object.assign(M, { mode: 'list', msg: gray(wasLogin ? ' Sign-in cancelled.' : ' Cancelled.') });
      } else if (is(tok, 'enter')) {
        const v = M.buf;
        M.buf = '';
        if (M.mode === 'login') {
          if (!v.trim()) return;
          if (!M.login) return say(col('33', ' Sign-in is still starting, try again in a moment.'));
          M.login.submitCode(v);
          return say(gray(' Checking the code…'));
        }
        M.mode = 'list';
        try {
          M.onSubmit(v);
        } catch (e) {
          say(col('31', ` ✗ ${e.message}`));
        }
      } else if (is(tok, 'back')) M.buf = [...M.buf].slice(0, -1).join('');
      else if (tok.length === 1 && tok >= ' ') M.buf += tok;
      return;
    }

    if (M.mode === 'confirm') return answerConfirm(tok.toLowerCase() === 'y');

    // list mode: arrows/Tab/Enter, and plain letters (the manager owns the keyboard while open)
    const letter = tok.length === 1 ? LEADER_KEYS[tok.toLowerCase()] : undefined;
    if (tok === '\x1b' || tok === '\x03' || letter === 'manager') return closeManager();
    if (is(tok, 'up')) M.sel = Math.max(0, M.sel - 1);
    else if (is(tok, 'down')) M.sel = Math.min(ps.length, M.sel + 1);
    else if (is(tok, 'tab')) M.sel = (M.sel + 1) % (ps.length + 1);
    else if (is(tok, 'enter')) cur ? beginLogin(cur.name) : addFlow();
    else if (is(tok, 'del')) managerAction('delete', cur);
    else if (letter === 'help') UI.help = !UI.help;
    else if (letter === 'refresh') (refreshAll(true), say(gray(' Refreshing usage for every account…')));
    else if (letter === 'panel') UI.panel = !UI.panel;
    else if (letter) managerAction(letter, cur);
  }

  function openManager(selectWhere) {
    Object.assign(M, { open: true, mode: 'list', msg: '' });
    const ps = listProfiles();
    const i = typeof selectWhere === 'function' ? ps.findIndex(selectWhere) : -1;
    M.sel = i >= 0 ? i : Math.min(M.sel, ps.length);
    render(true);
    return ps[M.sel];
  }
  function closeManager() {
    M.login?.cancel();
    Object.assign(M, { open: false, mode: 'list', login: null });
    render(true);
  }

  /** One action, from Ctrl+Q + letter or a click. */
  function act(action) {
    UI.leader = false;
    if (action === 'leave') return closeSetup();
    if (setup) return; // only "leave" applies on the agy setup screen
    if (action === 'help') UI.help = !UI.help;
    else if (action === 'panel') UI.panel = !UI.panel;
    else if (action === 'refresh') {
      refreshAll(true);
      if (M.open) say(gray(' Refreshing usage for every account…'));
      else note(gray('refreshing usage for every account…'));
    } else if (action === 'manager') M.open ? closeManager() : openManager();
    else if (action === 'close') closeManager();
    else if (action === 'add') {
      if (!M.open) openManager();
      addFlow();
    } else if (action === 'signin') {
      const cur = M.open ? listProfiles()[M.sel] : openManager((p) => !p.signedIn);
      if (cur) beginLogin(cur.name);
      else say(gray(' Select an account first.'));
    } else if (action === 'setup') {
      if (M.open) managerAction('setup', listProfiles()[M.sel]);
      else {
        const ps = listProfiles();
        const target = ps.find((p) => p.signedIn && !onboardingComplete(p.name)) || ps.find((p) => p.signedIn);
        if (target) openSetup(target.name);
        else note(col('33', 'sign an account in first (Ctrl+Q S)'));
      }
    } else if (action === 'max' || action === 'delete') {
      if (!M.open) openManager();
      managerAction(action, listProfiles()[M.sel]);
    } else if (action.startsWith('select:')) {
      const name = action.slice(7);
      if (!M.open) openManager((p) => p.name === name);
      else M.sel = Math.max(0, listProfiles().findIndex((p) => p.name === name));
    } else if (action.startsWith('row:')) {
      const i = Number(action.slice(4));
      if (M.sel === i && M.mode === 'list') managerAction('signin', listProfiles()[i]); // click a selected row again: sign in
      else M.sel = i;
    } else if (action === 'yes' || action === 'no') answerConfirm(action === 'yes');
    schedule();
  }

  // ----- mouse -----
  function onMouse(b, x, y, press) {
    const wheel = b & 64;
    const motion = b & 32;
    // Jarmana's own areas: the top section and the side panel react to left-button presses (unless a selection drag is in progress)
    if ((y <= L.H || x > L.ccols) && !sel?.dragging) {
      if (press && !wheel && !motion && (b & 3) === 0) {
        const h = hits.find((r) => r.row === y && x >= r.x1 && x <= r.x2);
        if (h) act(h.action);
      }
      return;
    }
    // Claude's (or agy setup's) area
    const { child: c, term: t } = active();
    const by = y - L.H;
    if (t.modes.mouseTrackingMode !== 'none') {
      if (y <= L.H || x > L.ccols) return; // only reachable mid-drag
      if (motion && !['drag', 'any'].includes(t.modes.mouseTrackingMode)) return;
      c.write(`\x1b[<${b};${x};${by}${press ? 'M' : 'm'}`);
    } else if (wheel) {
      if (press) c.write((b & 1) === 0 ? '\x1b[5~' : '\x1b[6~'); // app doesn't track the mouse: wheel = Page Up / Page Down
    } else {
      const buf = t.buffer.active;
      const pt = () => ({
        x: Math.max(0, Math.min(L.ccols - 1, x - 1)),
        y: buf.viewportY + Math.max(0, Math.min(L.crows - 1, by - 1)),
      });
      if ((b & 3) === 0 && !motion && press) {
        const p = pt();
        sel = { a: p, b: p, dragging: true };
        schedule();
      } else if (motion && (b & 3) === 0 && sel?.dragging) {
        sel.b = pt();
        schedule();
      } else if (!press && sel?.dragging) {
        sel.dragging = false;
        if (sel.a.x === sel.b.x && sel.a.y === sel.b.y) sel = null;
        else copySelection(t);
        schedule();
      } else if ((b & 3) === 2 && press && !motion) {
        if (sel && copySelection(t)) {
          sel = null;
          schedule();
        } else {
          readClipboard().then((s) => {
            if (!s || closed) return;
            dbg('rclick-paste', s.length);
            const { child: c, term: tt } = active();
            const body = normalizePaste(s);
            c.write(tt.modes.bracketedPasteMode ? `\x1b[200~${body}\x1b[201~` : body);
          });
        }
      }
    }
  }

  // ----- wiring -----
  child.onData((d) => {
    if (!setup) term.write(d, schedule);
    else term.write(d);
  });
  term.onData((d) => child.write(d)); // emulator answers Claude's terminal queries
  term.onTitleChange((title) => !closed && write(`\x1b]0;${title.replace(/[\x00-\x1f\x7f]/g, '')}\x07`)); // tab title, as in plain claude

  const onInput = (d) => {
    dbg('in', d);
    const toks = d.match(KEY_RE) || [];
    let fwd = '';
    const target = () => (setup ? setup.child : child);
    const flush = () => {
      if (fwd && !M.open) { dbg('fwd', fwd); target().write(fwd); }
      else if (fwd) dbg('dropped', fwd);
      fwd = '';
    };
    for (const t of toks) {
      const mouse = t.match(MOUSE_RE);
      if (mouse) {
        flush();
        onMouse(Number(mouse[1]), Number(mouse[2]), Number(mouse[3]), mouse[4] === 'M');
        continue;
      }
      if (UI.leader) {
        // the key after Ctrl+Q belongs to Jarmana
        UI.leader = false;
        const action = t.length === 1 ? LEADER_KEYS[t.toLowerCase()] : undefined;
        if (action) {
          flush();
          act(action);
        }
        schedule();
        continue;
      }
      if (t === LEADER) {
        flush();
        UI.leader = true;
        UI.leaderAt = Date.now();
        schedule();
        continue;
      }
      if (M.open && !setup) {
        managerKey(t);
        schedule();
        continue;
      }
      if (sel && t !== '\x1b[I' && t !== '\x1b[O') {
        sel = null;
        schedule();
      }
      fwd += t;
    }
    flush();
  };

  const onResize = () => {
    sel = null;
    cols = out.columns || cols;
    rows = out.rows || rows;
    render(true);
  };

  // usage refresh: at start (if older than 10 min), every 15 min, and a few seconds after an agent finishes
  const finishedSeen = new Set(jobs().filter((j) => j.finishedAt).map((j) => j.id));
  const tick = setInterval(() => {
    for (const j of jobs()) {
      if (j.finishedAt && !finishedSeen.has(j.id)) {
        finishedSeen.add(j.id);
        if (j.profile) setTimeout(() => refresh(j.profile, true), 3000);
      }
    }
    schedule();
  }, 500);
  const startRefresh = setTimeout(() => refreshAll(false), 2500);
  const periodic = setInterval(() => refreshAll(true), 15 * 60 * 1000);

  write(`${ESC}?1049h${ESC}2J${ESC}H`);
  if (process.stdin.isTTY) process.stdin.setRawMode(true);
  enableVtInput();
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', onInput);
  process.stdin.resume();
  out.on('resize', onResize);
  render(true);

  return new Promise((resolve) => {
    child.onExit(({ exitCode }) => {
      closed = true;
      clearInterval(tick);
      clearInterval(periodic);
      clearTimeout(startRefresh);
      for (const t of retryTimers.values()) clearTimeout(t);
      M.login?.cancel();
      closeSetup();
      out.off('resize', onResize);
      process.stdin.off('data', onInput);
      if (process.stdin.isTTY) process.stdin.setRawMode(false);
      process.stdin.pause();
      write(`${ESC}?2026l${RESET}${ESC}?1000l${ESC}?1002l${ESC}?1003l${ESC}?1006l${ESC}?2004l${ESC}?1004l${ESC}?1l${ESC}?25h${ESC}?1049l`);
      term.dispose();
      resolve(exitCode ?? 0);
    });
  });
}

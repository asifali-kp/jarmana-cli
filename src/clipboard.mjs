// OS clipboard helpers and OSC 52 / paste formatting for the pinned terminal view.

import { spawn } from 'node:child_process';

const TIMEOUT_MS = 5000;

function run(cmd, args, input) {
  return new Promise((resolve) => {
    let settled = false;
    let timer;
    const done = (ok, out = '') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok, out });
    };
    let child;
    try {
      child = spawn(cmd, args, {
        stdio: [input != null ? 'pipe' : 'ignore', 'pipe', 'ignore'],
        windowsHide: true,
      });
    } catch {
      return done(false);
    }
    const chunks = [];
    child.stdout?.on('data', (c) => chunks.push(c));
    child.on('error', () => done(false));
    child.on('close', (code) => done(code === 0, code === 0 ? Buffer.concat(chunks).toString('utf8') : ''));
    timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* already exited */
      }
      done(false);
    }, TIMEOUT_MS);
    if (input != null && child.stdin) {
      child.stdin.on('error', () => {});
      child.stdin.end(input, 'utf8');
    }
  });
}

/** Encode text as an OSC 52 clipboard-set escape sequence. */
export function osc52(text) {
  return `\x1b]52;c;${Buffer.from(String(text ?? ''), 'utf8').toString('base64')}\x07`;
}

/** Convert CRLF and LF line endings to CR, as terminals do on paste. */
export function normalizePaste(text) {
  return String(text ?? '').replace(/\r?\n/g, '\r');
}

/** Write text to the OS clipboard asynchronously; resolves false on error or 5 s timeout. */
export async function writeClipboard(text) {
  const s = String(text ?? '');
  if (process.platform === 'win32') {
    return (
      await run(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', '[Console]::InputEncoding=[Text.Encoding]::UTF8; Set-Clipboard -Value ([Console]::In.ReadToEnd())'],
        s,
      )
    ).ok;
  }
  if (process.platform === 'darwin') return (await run('pbcopy', [], s)).ok;
  if (process.env.WAYLAND_DISPLAY) return (await run('wl-copy', [], s)).ok;
  if ((await run('xclip', ['-selection', 'clipboard', '-i'], s)).ok) return true;
  return (await run('xsel', ['--clipboard', '--input'], s)).ok;
}

/** Read text from the OS clipboard asynchronously; resolves '' on error or 5 s timeout. */
export async function readClipboard() {
  if (process.platform === 'win32') {
    const r = await run('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-Clipboard -Raw',
    ]);
    return r.ok ? r.out.replace(/\r?\n$/, '') : '';
  }
  if (process.platform === 'darwin') {
    const r = await run('pbpaste', []);
    return r.ok ? r.out : '';
  }
  if (process.env.WAYLAND_DISPLAY) {
    const r = await run('wl-paste', ['--no-newline']);
    return r.ok ? r.out : '';
  }
  const r = await run('xclip', ['-selection', 'clipboard', '-o']);
  if (r.ok) return r.out;
  const r2 = await run('xsel', ['--clipboard', '--output']);
  return r2.ok ? r2.out : '';
}

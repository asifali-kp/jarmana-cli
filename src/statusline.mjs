// Claude Code status line for Jarmana. Claude Code runs this after each update and shows the first line it prints.
// stdin: Claude Code's status JSON (model, cwd, …). Env: JARMANA_SESSION from the launcher.

import { listProfiles } from './profiles.mjs';
import { listJobs } from './jobs.mjs';

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', () => {
  let s = {};
  try {
    s = JSON.parse(input || '{}');
  } catch {
    /* render without Claude's data */
  }
  const c = (code, t) => `\x1b[${code}m${t}\x1b[0m`;
  const rgb = (hex, t) => {
    const n = parseInt(hex.slice(1), 16);
    return `\x1b[38;2;${n >> 16};${(n >> 8) & 255};${n & 255}m${t}\x1b[0m`;
  };

  const parts = [rgb('#FF6461', '✻ JARMANA')];
  if (s.model?.display_name) parts.push(rgb('#FFB25B', s.model.display_name));

  const ps = listProfiles();
  const jobs = listJobs({ session: process.env.JARMANA_SESSION });
  const running = jobs.filter((j) => j.status === 'running');
  const queued = jobs.filter((j) => j.status === 'queued');

  if (ps.length) {
    parts.push(
      'gemini ' +
        ps
          .map((p) => {
            const busy = running.some((j) => j.profile === p.name);
            const dot = !p.signedIn ? c('31', '○') : busy ? c('33', '◉') : c('32', '●');
            return `${dot} ${c('90', p.name)}`;
          })
          .join(' '),
    );
  } else {
    parts.push(c('90', 'no gemini accounts — jarmana accounts add <name>'));
  }
  if (running.length || queued.length) {
    parts.push(c('33', `${running.length} running`) + (queued.length ? c('90', ` · ${queued.length} waiting`) : ''));
  }
  const done = jobs.filter((j) => j.status === 'done').length;
  const failed = jobs.filter((j) => j.status === 'failed').length;
  if (done || failed) parts.push(c('90', `${done} done`) + (failed ? c('31', ` · ${failed} failed`) : ''));

  process.stdout.write(parts.join(c('90', '  │  ')));
});

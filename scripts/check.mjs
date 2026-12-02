// Syntax-checks every .mjs file in bin/ and src/ (new files are picked up automatically).
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

let failed = 0;
for (const dir of ['bin', 'src']) {
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.mjs')).sort()) {
    const r = spawnSync(process.execPath, ['--check', join(dir, f)], { stdio: 'inherit' });
    if (r.status !== 0) failed++;
  }
}
if (failed) {
  console.error(`${failed} file(s) failed the syntax check.`);
  process.exit(1);
}
console.log('All files pass the syntax check.');

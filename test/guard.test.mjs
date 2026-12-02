import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const tempHome = mkdtempSync(join(tmpdir(), 'jarmana-test-'));
process.env.JARMANA_HOME = tempHome;

const { checkCommand } = await import('../src/guard.mjs');
const guardPath = fileURLToPath(new URL('../src/guard.mjs', import.meta.url));

after(() => {
  rmSync(tempHome, { recursive: true, force: true });
});

const ALLOW_CASES = [
  'npm test',
  'npm test 2>&1 | tail -5',
  'npm test 2>&1',
  'ls > /dev/null 2>&1',
  'cmd 2>/dev/null',
  'echo err >&2',
  'node x.mjs >&2',
  'Get-ChildItem 2>$null',
  'Select-String -Path a.txt -Pattern x',
  'git status',
  'git diff --stat',
  'git log --oneline | head',
  'git log --format="%h > %s"',
  'git add -A && git commit -m "a > b" && git push',
  'npm install',
  'npm ci',
  'node --check a.mjs',
  'grep -n "=>" a.mjs',
  'node -e "console.log(1 >= 0)"',
  'node -e "const f = (a) => a"',
  "node -e \"require('fs').mkdirSync('dist', { recursive: true })\"",
  'cmd /c dir',
  'bash -c "npm test 2>&1"',
  'find . -name x | xargs grep y',
  'ls &',
  '(cd src && ls)',
  'echo \\"quoted\\"',
];

const BLOCK_CASES = [
  'echo hi > a.txt',
  'echo hi >> a.txt',
  'echo hi >a.txt',
  'echo x >| f',
  'cmd &>out.log',
  'echo 1>f',
  'echo x>>f',
  'cat > f.js <<EOF\nx\nEOF',
  'sed -i s/a/b/ f',
  'echo x | tee f',
  '(cat a | tee b)',
  'cp a b',
  'mv a b',
  'rm -rf src',
  'git apply p.patch',
  'git restore f',
  'git checkout HEAD -- f',
  'git reset --hard',
  'git stash pop',
  'Set-Content a.txt hi',
  '"x" | Out-File a.txt',
  "node -e \"require('fs').writeFileSync('a','b')\"",
  'node -p "require(\'fs\').writeFileSync(\'a\',\'b\')"',
  "node -e \"require('fs').promises.writeFile('a','b')\"",
  "node -e \"import { writeFile } from 'fs/promises'; writeFile('a','b')\"",
  "node -e \"require('fs').rmSync('a')\"",
  "python -c \"open('a','w').write('x')\"",
  'python -c "import shutil; shutil.rmtree(\'src\')"',
  'python -c "import os; os.remove(\'a\')"',
  'bash -c "echo hi > evil.txt"',
  'sh -c "rm -rf src"',
  'cmd /c "echo hi > evil.txt"',
  'pwsh -Command "Set-Content evil.txt hi"',
  'powershell -enc SQBFAFgA',
  'echo a | xargs -I {} cp {} b',
  'echo "`date`" > evil.txt; echo "ok"',
  'echo \\\\"x" && rm -f secret "',
];

describe('checkCommand', () => {
  for (const cmd of ALLOW_CASES) {
    it(`allows: ${cmd}`, () => {
      const res = checkCommand(cmd);
      assert.equal(res.blocked, false);
      assert.equal(res.reason, null);
    });
  }

  for (const cmd of BLOCK_CASES) {
    it(`blocks: ${cmd.replace(/\n/g, '\\n')}`, () => {
      const res = checkCommand(cmd);
      assert.equal(res.blocked, true);
      assert.equal(typeof res.reason, 'string');
      assert.ok(res.reason.length > 0);
    });
  }
});

describe('guard hook CLI protocol', () => {
  it('exits 2 with Blocked by Jarmana on stderr for a blocked command', () => {
    const res = spawnSync(process.execPath, [guardPath], {
      input: JSON.stringify({ tool_input: { command: 'rm -rf src' } }),
      encoding: 'utf8',
    });
    assert.equal(res.status, 2);
    assert.match(res.stderr, /Blocked by Jarmana/);
  });

  it('exits 0 for an allowed command', () => {
    const res = spawnSync(process.execPath, [guardPath], {
      input: JSON.stringify({ tool_input: { command: 'git status' } }),
      encoding: 'utf8',
    });
    assert.equal(res.status, 0);
  });

  it('exits 0 on invalid JSON stdin', () => {
    const res = spawnSync(process.execPath, [guardPath], {
      input: '{not valid json',
      encoding: 'utf8',
    });
    assert.equal(res.status, 0);
  });
});

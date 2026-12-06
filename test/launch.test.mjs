import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tempHome = mkdtempSync(join(tmpdir(), 'jarmana-launch-test-'));
const tmpCwd = mkdtempSync(join(tmpdir(), 'jarmana-launch-cwd-'));
process.env.JARMANA_HOME = tempHome;

const { ORCHESTRATOR_PROMPT, writeRunFiles } = await import('../src/launch.mjs');

after(() => {
  rmSync(tempHome, { recursive: true, force: true });
  rmSync(tmpCwd, { recursive: true, force: true });
});

describe('launch', () => {
  it('denies Claude and Serena write tools and configures PreToolUse hook when claudeEdits is false', () => {
    const { settings } = writeRunFiles('t1', tmpCwd, false, { claudeEdits: false });
    const data = JSON.parse(readFileSync(settings, 'utf8'));

    assert.ok(data.permissions.deny.includes('Edit'));
    assert.ok(data.permissions.deny.includes('Write'));
    assert.ok(data.permissions.deny.includes('NotebookEdit'));
    assert.ok(data.permissions.deny.includes('mcp__serena__replace_symbol_body'));
    assert.ok(data.permissions.deny.includes('mcp__serena__execute_shell_command'));
    assert.ok(data.permissions.deny.includes('mcp__serena__create_text_file'));
    assert.equal(data.permissions.deny.includes('mcp__serena__find_symbol'), false);

    assert.ok(data.permissions.allow.includes('mcp__jarmana__run_agents'));
    assert.ok(Array.isArray(data.hooks?.PreToolUse) && data.hooks.PreToolUse.length > 0);
  });

  it('omits deny and hooks when claudeEdits is true', () => {
    const { settings } = writeRunFiles('t2', tmpCwd, false, { claudeEdits: true });
    const data = JSON.parse(readFileSync(settings, 'utf8'));

    assert.equal('deny' in data.permissions, false);
    assert.equal('hooks' in data, false);
  });

  it('mentions find_referencing_symbols in ORCHESTRATOR_PROMPT', () => {
    assert.ok(ORCHESTRATOR_PROMPT.includes('find_referencing_symbols'));
  });

  it('explains passing cwd to run_agents after /cd in ORCHESTRATOR_PROMPT', () => {
    assert.ok(ORCHESTRATOR_PROMPT.includes('pass cwd (the absolute path) to mcp__jarmana__run_agents'));
    assert.ok(ORCHESTRATOR_PROMPT.includes('/cd'));
  });
});

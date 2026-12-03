import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tempHome = mkdtempSync(join(tmpdir(), 'jarmana-test-'));
process.env.JARMANA_HOME = tempHome;

const { getWorker, listWorkers, registerWorker } = await import('../src/workers.mjs');

after(() => {
  rmSync(tempHome, { recursive: true, force: true });
});

describe('workers registry and agy worker', () => {
  it('defaults getWorker() to agy', () => {
    const w = getWorker();
    assert.equal(w.kind, 'agy');
    assert.equal(w.bin, 'agy');
  });

  it('builds args with --mode, default --effort low, and optional --model', () => {
    const w = getWorker();

    const baseArgs = w.buildArgs({ prompt: 'do work' });
    assert.equal(baseArgs.includes('-p'), false);
    assert.equal(baseArgs[baseArgs.indexOf('--input-format') + 1], 'stream-json');
    assert.equal(baseArgs[baseArgs.indexOf('--output-format') + 1], 'stream-json');
    assert.equal(baseArgs.some((a) => a.includes('do work')), false);
    assert.equal(baseArgs[baseArgs.indexOf('--mode') + 1], 'plan');
    assert.equal(baseArgs[baseArgs.indexOf('--effort') + 1], 'low');
    assert.equal(baseArgs.includes('--model'), false);

    const fullArgs = w.buildArgs({
      prompt: 'edit file',
      mode: 'accept-edits',
      effort: 'high',
      model: 'gemini-2.5-pro',
    });
    assert.equal(fullArgs[fullArgs.indexOf('--mode') + 1], 'accept-edits');
    assert.equal(fullArgs[fullArgs.indexOf('--effort') + 1], 'high');
    assert.equal(fullArgs[fullArgs.indexOf('--model') + 1], 'gemini-2.5-pro');
  });

  it('sends the prompt on stdin as a stream-json user message', () => {
    const w = getWorker();
    const line = w.buildStdin({ prompt: 'do work' });
    assert.ok(line.endsWith('\n'));
    assert.equal(line.indexOf('\n'), line.length - 1);
    const parsed = JSON.parse(line);
    assert.equal(parsed.event, 'user');
    assert.ok(parsed.message.content.startsWith(w.preamble));
    assert.ok(parsed.message.content.endsWith('do work'));
  });

  it('round-trips a 100000-char prompt intact through buildStdin', () => {
    const w = getWorker();
    const bigPrompt = 'x'.repeat(100000);
    const line = w.buildStdin({ prompt: bigPrompt });
    const parsed = JSON.parse(line);
    assert.equal(parsed.message.content, w.preamble + bigPrompt);
  });

  it('parses result, step_update with tokens, and returns null for non-JSON lines', () => {
    const w = getWorker();

    const resLine = JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'done' } });
    assert.deepEqual(w.parseLine(resLine), { result: { status: 'SUCCESS', response: 'done' } });

    const stepLine = JSON.stringify({
      event: 'step_update',
      step_update: {
        step_index: 2,
        step_type: 'tool',
        tool_name: 'read_file',
        tool_info: { parameters: { Path: '/repo/src/app.mjs' } },
        state: 'DONE',
        usage: { total_tokens: 420 },
      },
    });
    assert.deepEqual(w.parseLine(stepLine), {
      step: { index: 2, text: 'read_file src/app.mjs', state: 'DONE' },
      tokens: 420,
    });

    assert.equal(w.parseLine('plain log text'), null);
    assert.equal(w.parseLine(''), null);
    assert.equal(w.parseLine('{invalid json'), null);
  });

  it('throws on unknown worker kind', () => {
    assert.throws(() => getWorker('nope'), /Unknown worker kind "nope"/);
  });

  it('registers a custom worker and returns it in listWorkers()', () => {
    registerWorker({
      kind: 'custom-test',
      bin: 'custom',
      preamble: '',
      buildArgs: () => [],
      parseLine: () => null,
      describeStep: () => null,
    });
    assert.ok(listWorkers().includes('custom-test'));
    assert.equal(getWorker('custom-test').bin, 'custom');
  });
});

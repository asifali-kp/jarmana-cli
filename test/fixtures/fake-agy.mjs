import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

if (process.env.FAKE_AGY_ACTIVE !== '1') {
  process.exit(0);
}

const logPath = process.env.FAKE_AGY_LOG || '';
const homeDir = process.env.HOME || process.env.USERPROFILE || '';
const account = homeDir ? basename(dirname(homeDir)) : '';

function logEvent(event) {
  if (!logPath) return;
  appendFileSync(
    logPath,
    JSON.stringify({ account, event, t: Date.now(), pid: process.pid }) + '\n',
    'utf8',
  );
}

function emit(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

function emitOk(afterPreamble, argv) {
  const isAcceptEdits = (() => {
    const idx = argv.indexOf('--mode');
    return idx >= 0 && argv[idx + 1] === 'accept-edits';
  })();

  emit({
    event: 'step_update',
    step_update: {
      step_index: 0,
      step_type: 'tool',
      tool_name: 'Read',
      tool_info: { parameters: { AbsolutePath: join(process.cwd(), 'tracked.txt') } },
      state: 'DONE',
      usage: { total_tokens: 100 },
    },
  });
  emit({
    event: 'step_update',
    step_update: {
      step_index: 1,
      step_type: 'agent_response',
      state: 'DONE',
      usage: { total_tokens: 50 },
    },
  });

  if (isAcceptEdits) {
    writeFileSync(join(process.cwd(), 'hello.txt'), 'hello from fake agy\n', 'utf8');
    const trackedPath = join(process.cwd(), 'tracked.txt');
    if (existsSync(trackedPath)) {
      appendFileSync(trackedPath, 'edited\n', 'utf8');
    }
  }

  emit({
    event: 'result',
    result: {
      status: 'SUCCESS',
      response: 'fake answer: ' + afterPreamble.slice(0, 40),
      conversation_id: 'conv-1',
      usage: { total_tokens: 150, cache_read_tokens: 30 },
      argv,
    },
  });
}

async function main() {
  logEvent('start');

  let exitCode = 0;
  try {
    let stdinText = '';
    process.stdin.setEncoding('utf8');
    for await (const chunk of process.stdin) {
      stdinText += chunk;
    }

    const parsed = stdinText.trim() ? JSON.parse(stdinText.trim()) : {};
    const content = parsed?.message?.content || '';
    const marker = '\n\nTask:\n';
    const markerIdx = content.indexOf(marker);
    const afterPreamble = markerIdx >= 0 ? content.slice(markerIdx + marker.length) : content;

    const argv = process.argv.slice(2);
    const scenario = process.env.FAKE_AGY_SCENARIO || 'ok';

    if (scenario === 'ok') {
      emitOk(afterPreamble, argv);
    } else if (scenario === 'slow') {
      await new Promise((r) => setTimeout(r, 400));
      emitOk(afterPreamble, argv);
    } else if (scenario === 'empty-then-ok') {
      if (content.includes('your previous attempt returned an empty answer')) {
        emitOk(afterPreamble, argv);
      } else {
        emit({
          event: 'result',
          result: {
            status: 'SUCCESS',
            response: '',
            conversation_id: 'conv-1',
            usage: { total_tokens: 10, cache_read_tokens: 5 },
            argv,
          },
        });
      }
    } else if (scenario === 'error') {
      emit({
        event: 'result',
        result: {
          status: 'ERROR',
          response: '',
          argv,
        },
      });
      exitCode = 1;
    } else if (scenario === 'not-signed-in') {
      process.stderr.write('Error: not logged in\n');
      emit({
        event: 'result',
        result: {
          status: 'ERROR',
          response: '',
          argv,
        },
      });
      exitCode = 1;
    } else if (scenario === 'no-result') {
      process.stderr.write('crash\n');
      exitCode = 3;
    } else {
      emitOk(afterPreamble, argv);
    }
  } finally {
    logEvent('end');
  }

  process.exitCode = exitCode;
}

await main();

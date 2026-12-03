// Pluggable worker CLI registry.
//
// Today Jarmana ships with one worker kind: 'agy' (Antigravity CLI).
// To add another worker kind, implement a descriptor with:
//   { kind, bin, preamble, buildArgs(task), buildStdin?(task), parseLine(line), describeStep(step) }
// `buildStdin` is optional: when present its string is written to the child's stdin and stdin is
// closed; use it to pass the prompt off the command line (Windows caps command lines at ~32K chars).
// and register it with registerWorker(worker). Account profiles can then carry a `kind`
// field to select which worker runs on them.

const workers = new Map();

/** Register (or replace) a worker descriptor by `worker.kind`. */
export function registerWorker(worker) {
  if (!worker || !worker.kind) throw new Error('Worker descriptor must have a "kind" property.');
  workers.set(worker.kind, worker);
  return worker;
}

/** Return the worker descriptor for `kind`, or throw if unknown. */
export function getWorker(kind = 'agy') {
  const w = workers.get(kind);
  if (!w) throw new Error(`Unknown worker kind "${kind}"`);
  return w;
}

/** List all registered worker kinds. */
export function listWorkers() {
  return [...workers.keys()];
}

// agy's headless mode auto-denies shell commands, and a denied command makes it return an EMPTY answer.
// So Gemini agents work with their file tools only; Claude runs any commands/checks itself.
const AGY_PREAMBLE =
  'You are a Gemini subagent. Do not run shell or terminal commands (they are blocked here and will make your ' +
  'answer empty). Use your file reading, listing and search tools only. Do not commit or push.\n\nTask:\n';

const PARAM_KEYS = ['AbsolutePath', 'Path', 'TargetFile', 'File', 'DirectoryPath', 'SearchPath', 'Query', 'Pattern', 'Url', 'CommandLine'];

function describeAgyStep(s) {
  if (s.step_type === 'tool') {
    const p = s.tool_info?.parameters || {};
    const k = PARAM_KEYS.find((key) => p[key]);
    let v = k ? String(p[k]) : '';
    if (/Path|File/.test(k || '')) v = v.split(/[\\/]/).slice(-2).join('/');
    return `${s.tool_name || 'tool'}${v ? ' ' + v : ''}`;
  }
  if (s.step_type === 'agent_response') return s.state === 'DONE' ? 'responded' : 'thinking';
  return null;
}

const agyWorker = {
  kind: 'agy',
  bin: 'agy',
  preamble: AGY_PREAMBLE,
  buildArgs(task) {
    const args = [
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--mode', task.mode || 'plan',
      '--print-timeout', task.timeout || '20m',
      // Low effort by default: same answers on routine tasks with ~90% less thinking/output (measured). Claude can raise it.
      '--effort', task.effort || 'low',
    ];
    if (task.model) args.push('--model', task.model);
    return args;
  },
  buildStdin(task) {
    return JSON.stringify({ event: 'user', message: { content: AGY_PREAMBLE + task.prompt } }) + '\n';
  },
  describeStep: describeAgyStep,
  parseLine(line) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) return null;
    let e;
    try {
      e = JSON.parse(trimmed);
    } catch {
      return null;
    }
    if (e.event === 'result') return { result: e.result };
    if (e.event === 'step_update') {
      const s = e.step_update;
      if (!s) return null;
      return {
        step: { index: s.step_index, text: describeAgyStep(s), state: s.state },
        tokens: s.usage?.total_tokens || 0,
      };
    }
    return null;
  },
};

registerWorker(agyWorker);

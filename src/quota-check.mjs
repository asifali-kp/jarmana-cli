// One usage check in its own short-lived process: `node quota-check.mjs <account>`.
// Prints one JSON line with the result and exits. Jarmana's window process starts this for every check, so a
// long-running window never accumulates pseudo-terminal state from repeated checks (see quota.mjs).

import { checkUsageHere } from './quota.mjs';

const name = process.argv[2];
let result;
try {
  result = name ? await checkUsageHere(name) : { status: 'error', error: 'no account name given' };
} catch (e) {
  result = { status: 'error', error: String(e?.message || e).slice(0, 160) };
}
process.stdout.write(JSON.stringify(result) + '\n', () => process.exit(0));
// A closed pseudo-terminal can keep this process alive on Windows; the parent also kills it, this is a backstop.
setTimeout(() => process.kill(process.pid, 'SIGKILL'), 3000).unref();

#!/usr/bin/env node
// Runs after `npm install -g jarmana…`: installs Claude Code and Antigravity CLI if they are missing.
// It never fails the npm install. `jarmana` itself refuses to start until both are installed,
// and `jarmana setup` retries.
// Skipped for local (non-global) installs, in CI, and when JARMANA_SKIP_SETUP=1.

const global = process.env.npm_config_global === 'true' || process.env.npm_config_location === 'global';
if (!global || process.env.CI || process.env.JARMANA_SKIP_SETUP === '1') process.exit(0);

try {
  const { ensureTools, missingTools } = await import('../src/setup.mjs');
  if (missingTools().length) ensureTools();
  console.log('Jarmana installed. Run "jarmana setup" to check everything, then "jarmana" in any project folder.');
} catch (e) {
  console.log(`Jarmana installed, but setup is not finished: ${e.message}\nRun: jarmana setup`);
}
process.exit(0);

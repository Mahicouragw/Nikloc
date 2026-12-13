// Runs every harness in tests/ and reports a single pass/fail summary.
// These are jsdom smoke tests for the security-critical flows (lock gate,
// credentials, decoy, emergency, fake call). They are NOT a substitute for
// testing on a real device.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const suites = readdirSync(here)
  .filter((f) => f.endsWith('.mjs') && f !== 'run-all.mjs')
  .sort();

let failed = 0;
const rows = [];

for (const file of suites) {
  const run = spawnSync(process.execPath, [join(here, file)], {
    encoding: 'utf8',
    timeout: 120000
  });
  const out = `${run.stdout || ''}${run.stderr || ''}`;
  const ok = run.status === 0 && !/^FAIL/m.test(out);
  if (!ok) failed++;
  const summary = (out.match(/\d+\/\d+ checks passed/) || [])[0] || (ok ? 'ok' : 'FAILED');
  rows.push(`${ok ? 'PASS' : 'FAIL'}  ${file.padEnd(20)} ${summary}`);
  if (!ok) rows.push((out.split('\n').filter((l) => /FAIL|Error/.test(l)).slice(0, 6)).join('\n'));
}

console.log(rows.join('\n'));
console.log(`\n${suites.length - failed}/${suites.length} suites passed`);
process.exit(failed ? 1 : 0);

// CommandRouter: spoken phrase -> action. Guards against a fake-call command
// being mis-read as an app launch, and vice versa.
import { pathToFileURL } from 'node:url';
const ROOT = new URL('../www', import.meta.url).pathname;

globalThis.window = { addEventListener(){}, dispatchEvent(){} };
globalThis.localStorage = { getItem: () => null, setItem(){}, removeItem(){} };
globalThis.document = { querySelector: () => null, querySelectorAll: () => [] };

const { CommandRouter } = await import(pathToFileURL(`${ROOT}/js/services/command-router.js`).href);

const cases = [
  ['fake call', 'fakecall'],
  ['Call me', 'fakecall'],
  ['please make a fake call', 'fakecall'],
  ['incoming call', 'fakecall'],
  ['unlock device', 'unlock'],
  ['unlock', 'unlock'],
  ['what time is it', 'unknown'],
  ['open the pod bay doors', 'unknown']
];

let failed = 0;
for (const [text, want] of cases) {
  const got = CommandRouter.route(text).action;
  const ok = got === want;
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  "${text}" -> ${got} (want ${want})`);
}
console.log(`\n${cases.length - failed}/${cases.length} routed correctly`);
process.exit(failed ? 1 : 0);

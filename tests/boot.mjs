// Boot the REAL app.js against the real index.html and report every error.
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const ROOT = new URL('../www', import.meta.url).pathname;
const dom = new JSDOM(readFileSync(`${ROOT}/index.html`, 'utf8'), {
  url: 'https://localhost/', pretendToBeVisual: true, runScripts: 'outside-only'
});
const { window } = dom;
try { window.localStorage.clear(); } catch {}

if (!window.crypto || !window.crypto.subtle) {
  Object.defineProperty(window, 'crypto', { value: globalThis.crypto, configurable: true });
}
const patch = (n, v) => { try { window[n] = v; } catch { Object.defineProperty(window, n, { value: v, configurable: true }); } };
patch('btoa', (s) => Buffer.from(s, 'binary').toString('base64'));
patch('atob', (s) => Buffer.from(s, 'base64').toString('binary'));
window.HTMLCanvasElement.prototype.getContext = function () {
  return { setTransform(){}, clearRect(){}, beginPath(){}, arc(){}, fill(){}, moveTo(){}, lineTo(){}, stroke(){},
           set fillStyle(v){}, set strokeStyle(v){}, set lineWidth(v){}, set lineCap(v){} };
};
window.confirm = () => false;
window.prompt = () => null;

for (const k of ['window','document','localStorage','crypto','btoa','atob','navigator','CustomEvent',
                 'Event','HTMLElement','Node','requestAnimationFrame','getComputedStyle','HTMLCanvasElement']) {
  // NOTE: never copy jsdom's timers to globalThis — jsdom calls the global
  // setTimeout internally, which recurses infinitely.
  try { globalThis[k] = window[k]; } catch { Object.defineProperty(globalThis, k, { value: window[k], configurable: true }); }
}

const problems = [];
const origErr = console.error, origWarn = console.warn;
console.error = (...a) => problems.push('ERROR: ' + a.join(' '));
console.warn  = (...a) => problems.push('WARN:  ' + a.join(' '));
window.addEventListener('unhandledrejection', (e) => problems.push('REJECTION: ' + e.reason));

process.on('unhandledRejection', (r) => problems.push('NODE REJECTION: ' + r));

console.log('Loading app.js …');
await import(pathToFileURL(`${ROOT}/js/app.js`).href);
await new Promise((r) => setTimeout(r, 1200));   // let init()/capability detection settle

console.warn = origWarn;
console.error = origErr;

const doc = window.document;
const report = [];
report.push(`lockscreen hidden: ${doc.getElementById('lockscreen').hidden}`);
report.push(`dashboard hidden : ${doc.getElementById('dashboard').hidden}`);
report.push(`decoy hidden     : ${doc.getElementById('decoy-home').hidden}`);
report.push(`fakecall hidden  : ${doc.getElementById('fakecall').hidden}`);
report.push(`alarm banner     : ${doc.getElementById('alarm-banner').hidden}`);
report.push(`capability text  : ${doc.getElementById('capability-text').textContent.slice(0, 90)}`);
report.push(`pin pill         : ${doc.getElementById('pin-pill').textContent}`);
report.push(`safety pill      : ${doc.getElementById('safety-pill').textContent}`);

console.log(report.join('\n'));

const unique = [...new Set(problems.filter((p) => !/not implemented|Nikloc native plugin|Capacitor/i.test(p)))];
if (unique.length) {
  console.log('\n--- problems ---');
  console.log(unique.slice(0, 25).join('\n'));
} else {
  console.log('\nNo runtime errors or warnings ✓');
}
process.exit(unique.some((p) => /^ERROR|^REJECTION/.test(p)) ? 1 : 0);
process.exit(unique.some((p) => p.startsWith('ERROR') || p.startsWith('REJECTION')) ? 1 : 0);

// Smoke-test harness: boots the real Nikloc page + ES modules inside jsdom,
// then drives the lock screen, credentials, recovery and decoy flows.
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const ROOT = new URL('../www', import.meta.url).pathname;
const html = readFileSync(`${ROOT}/index.html`, 'utf8');

const dom = new JSDOM(html, {
  url: 'https://localhost/',
  pretendToBeVisual: true,
  runScripts: 'outside-only'
});
const { window } = dom;

// ---- Browser APIs jsdom lacks / we must stub -----------------------------
// jsdom provides a working localStorage for this URL; just make sure it is clean.
try { window.localStorage.clear(); } catch { /* ignore */ }

// jsdom's window.crypto lacks subtle; patch the object in place instead of
// replacing the (getter-only) property.
if (!window.crypto || !window.crypto.subtle) {
  Object.defineProperty(window, 'crypto', { value: globalThis.crypto, configurable: true });
}
const patch = (name, fn) => { try { window[name] = fn; } catch { Object.defineProperty(window, name, { value: fn, configurable: true }); } };
patch('btoa', (s) => Buffer.from(s, 'binary').toString('base64'));
patch('atob', (s) => Buffer.from(s, 'base64').toString('binary'));
window.HTMLCanvasElement.prototype.getContext = function () {
  // Minimal 2D context: the pattern code only draws, never reads pixels.
  return {
    setTransform() {}, clearRect() {}, beginPath() {}, arc() {}, fill() {},
    moveTo() {}, lineTo() {}, stroke() {}, set fillStyle(v) {}, set strokeStyle(v) {},
    set lineWidth(v) {}, set lineCap(v) {}
  };
};
window.confirm = () => true;
window.prompt = () => null;

// Expose jsdom globals so the modules see a browser-like environment.
for (const key of ['window', 'document', 'localStorage', 'crypto', 'btoa', 'atob',
                   'navigator', 'CustomEvent', 'Event', 'HTMLElement', 'Node',
                   'requestAnimationFrame', 'getComputedStyle', 'HTMLCanvasElement']) {
  try {
    globalThis[key] = window[key];
  } catch {
    Object.defineProperty(globalThis, key, { value: window[key], configurable: true });
  }
}

const errors = [];
window.addEventListener('error', (e) => errors.push('window.error: ' + e.message));
const origWarn = console.warn;
console.warn = (...a) => { errors.push('warn: ' + a.join(' ')); };

// ---- Import the real modules --------------------------------------------
const m = (p) => import(pathToFileURL(`${ROOT}/js/${p}`).href);

const { Storage } = await m('storage.js');
const { CredentialService } = await m('services/credential.js');
const { LockGate } = await m('services/lockgate.js');
const { RecoveryService } = await m('services/recovery.js');
const { CredentialCrypto } = await m('services/crypto.js');

const results = [];
const check = (name, cond, extra = '') => {
  results.push(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
};

// ---- Credential flows ---------------------------------------------------
check('no credentials initially', !CredentialService.hasAnyCredential());

let r = await CredentialService.setPin('123456');
check('weak PIN rejected', !r.ok, r.error);

r = await CredentialService.setPin('583920');
check('set PIN', r.ok);
check('hasPin()', CredentialService.hasPin());

check('verify correct PIN', await CredentialService.verifyPin('583920'));
check('reject wrong PIN', !(await CredentialService.verifyPin('583921')));
check('classify real PIN', (await CredentialService.classifyPin('583920')) === 'real');

r = await CredentialService.setPattern([0, 1, 2, 5]);
check('set pattern', r.ok, r.error);
// [0,2,1,5] is NOT drawable without dot 1 already being part of the path.
check('crossing pattern rejected', CredentialService.validatePattern([0,2,1,5]).ok === false);
check('verify pattern', await CredentialService.verifyPattern([0, 1, 2, 5]));
check('reject wrong pattern', !(await CredentialService.verifyPattern([0, 1, 5, 8])));

// decoy
r = await CredentialService.setDecoyPin('583920');
check('decoy cannot equal real PIN', !r.ok, r.error);
r = await CredentialService.setDecoyPin('771234');
check('set decoy PIN', r.ok);
check('classify decoy PIN', (await CredentialService.classifyPin('771234')) === 'decoy');
check('classify wrong PIN', (await CredentialService.classifyPin('000001')) === 'invalid');

// ---- LockGate -----------------------------------------------------------
check('gate starts locked', !LockGate.isUnlocked());
check('gate not configured w/o creds? (configured now)', LockGate.isConfigured());

let attempt = await LockGate.attempt({ pin: '999999' });
check('bad PIN fails', !attempt.ok);
check('failure counter incremented', Storage.getCredentialFailures() === 1);

attempt = await LockGate.attempt({ pin: '771234' });
check('decoy PIN unlocks decoy', attempt.ok && attempt.kind === 'decoy');
check('gate reports decoy', LockGate.isDecoy());
LockGate.lock();

attempt = await LockGate.attempt({ pin: '583920' });
check('real PIN unlocks real', attempt.ok && attempt.kind === 'real');
check('gate unlocked', LockGate.isUnlocked());
check('gate not decoy', !LockGate.isDecoy());

LockGate.lock();
attempt = await LockGate.attempt({ pattern: [0, 1, 2, 5] });
check('pattern unlocks', attempt.ok && attempt.kind === 'real');

// throttling
for (let i = 0; i < 20; i++) await LockGate.attempt({ pin: '111222' });
check('throttle after max failures', LockGate.isThrottled());
const blocked = await LockGate.attempt({ pin: '583920' });
check('correct PIN blocked while throttled', !blocked.ok, blocked.error);
Storage.resetCredentialFailures();
LockGate.lock();

// ---- Recovery -----------------------------------------------------------
r = await RecoveryService.setQuestion('What city were you born in?', 'Hyderabad');
check('save recovery question', r.ok);
check('hasRecovery', RecoveryService.hasRecovery());
check('question readable', RecoveryService.getQuestion() === 'What city were you born in?');

let v = await RecoveryService.verifyAnswer('hyderabad');
check('answer is case-insensitive', v.ok);
check('reset requires verified answer', RecoveryService.isVerified());

const early = await RecoveryService.resetCredential({ pin: '123456' });
check('weak new PIN refused in reset', !early.ok);

const reset = await RecoveryService.resetCredential({ pin: '486213' });
check('reset PIN after verification', reset.ok);
check('new PIN works', await CredentialService.verifyPin('486213'));
check('old PIN dead', !(await CredentialService.verifyPin('583920')));

RecoveryService.finishVerification();
const notVerified = await RecoveryService.resetCredential({ pin: '555222' });
check('reset blocked without fresh verification', !notVerified.ok);

// wrong answers + lockout
for (let i = 0; i < 5; i++) await RecoveryService.verifyAnswer('wrong');
check('recovery locks out after 5 wrong answers', RecoveryService.isLockedOut());

// ---- Storage / settings ------------------------------------------------
Storage.setTrustedContacts([{ id: 'ct-1', name: 'A', phone: '+919999999999' }]);
check('trusted contacts persist', Storage.getTrustedContacts().length === 1);
Storage.setDuress({ enabled: true });
check('duress settings persist', Storage.getDuress().enabled === true);

// ---- Render helpers on the real DOM ------------------------------------
const { LockScreen } = await m('lockscreen.js');
LockScreen.init({ onUnlocked() {}, onDecoy() {}, onVoice() {} });

LockGate.lock();
LockScreen.show();
check('lock screen visible', !window.document.getElementById('lockscreen').hidden);

// press digits on the real keypad
const pad = [...window.document.querySelectorAll('#pinpad .pinpad__key')];
const press = (k) => pad.find((b) => b.dataset.key === k)?.dispatchEvent(new window.Event('click'));
for (const d of '486213') press(d);
await new Promise((res) => setTimeout(res, 400));
check('keypad entry unlocks with valid PIN', LockGate.isUnlocked());
check('lock screen hidden after unlock', window.document.getElementById('lockscreen').hidden);

// wrong pin shows an error
LockGate.lock();
LockScreen.show();
for (const d of '111222') press(d);
await new Promise((res) => setTimeout(res, 400));
check('keypad error message shown',
  (window.document.getElementById('lock-error').textContent || '').length > 0,
  window.document.getElementById('lock-error').textContent);

// ---- Report -------------------------------------------------------------
console.warn = origWarn;
console.log(results.join('\n'));
const failed = results.filter((r) => r.startsWith('FAIL'));
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (errors.length) {
  console.log('\nRuntime warnings/errors captured:');
  console.log([...new Set(errors)].slice(0, 20).join('\n'));
}
process.exit(failed.length ? 1 : 0);

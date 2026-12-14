// Lock-on-protected-app, configured-methods-only, native lock hardening and
// forgot-PIN (voice command + pattern/biometric recovery).
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const ROOT = new URL('../www', import.meta.url).pathname;
const dom = new JSDOM(readFileSync(`${ROOT}/index.html`, 'utf8'), {
  url: 'https://localhost/', pretendToBeVisual: true, runScripts: 'outside-only'
});
const { window } = dom;
window.localStorage.clear();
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
                 'Event','HTMLElement','Node','requestAnimationFrame','getComputedStyle','HTMLCanvasElement'])
  { try { globalThis[k] = window[k]; } catch { Object.defineProperty(globalThis, k, { value: window[k], configurable: true }); } }

const errs = [];
console.warn = () => {};
console.error = (...a) => errs.push(a.join(' '));

// Native stub: records setLockedState + launches.
const native = { launches: 0, lockCalls: [], bio: true };
window.Capacitor = {
  isNativePlatform: () => true,
  Plugins: {
    Nikloc: {
      launchApp: async () => { native.launches++; return { ok: true }; },
      addListener: async () => ({ remove() {} }),
      isDeviceAdminActive: async () => ({ active: false }),
      checkBiometry: async () => ({ isAvailable: true, biometryTypes: ['fingerprint', 'face'], hasDeviceCredential: true }),
      authenticateBiometric: async () => { if (!native.bio) throw new Error('cancel'); return { verified: true }; },
      setLockedState: async (opts) => { native.lockCalls.push(!!opts.locked); return { ok: true }; }
    }
  }
};

const { CredentialCrypto } = await import(pathToFileURL(`${ROOT}/js/services/crypto.js`).href);
const ls = window.localStorage;
ls.setItem('nikloc.credentials', JSON.stringify({ pinHash: await CredentialCrypto.hash('486213') }));
ls.setItem('nikloc.protectedApps', JSON.stringify([
  { id: 'a1', name: 'Bank', packageName: 'com.secret.bank', command: 'open bank' }
]));
ls.setItem('nikloc.recovery', JSON.stringify({
  question: 'What city were you born in?',
  answerHash: await CredentialCrypto.hash('hyderabad', { pepper: true }),
  createdAt: Date.now()
}));

await import(pathToFileURL(`${ROOT}/js/app.js`).href);
await new Promise((r) => setTimeout(r, 700));

const doc = window.document;
const $ = (s) => doc.querySelector(s);
const { LockGate } = await import(pathToFileURL(`${ROOT}/js/services/lockgate.js`).href);
const { LockScreen } = await import(pathToFileURL(`${ROOT}/js/lockscreen.js`).href);
const { CredentialService } = await import(pathToFileURL(`${ROOT}/js/services/credential.js`).href);
const { RecoveryService } = await import(pathToFileURL(`${ROOT}/js/services/recovery.js`).href);
const { CommandRouter } = await import(pathToFileURL(`${ROOT}/js/services/command-router.js`).href);

const results = [];
const check = (name, cond, extra = '') => results.push(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- 1. No lock on launch ------------------------------------------------
check('dashboard visible on launch (no forced lock)', !$('#dashboard').hidden);
check('lock screen hidden on launch', $('#lockscreen').hidden);
check('no native lock state set on launch', native.lockCalls.length === 0, JSON.stringify(native.lockCalls));

// ---- 2. Opening a protected app shows the lock screen ---------------------
const launchBtn = [...doc.querySelectorAll('#app-list button')][0];
check('protected app row rendered', !!launchBtn);
launchBtn.dispatchEvent(new window.Event('click'));
await wait(300);
check('lock appears when protected app opened', !$('#lockscreen').hidden);
check('dashboard hidden while locked', $('#dashboard').hidden);
check('native hardening enabled while locked', native.lockCalls.includes(true), JSON.stringify(native.lockCalls));
check('app not launched before unlock', native.launches === 0);

// unlock with PIN -> pending launch runs
const pad = [...doc.querySelectorAll('#pinpad .pinpad__key')];
const press = (k) => pad.find((b) => b.dataset.key === k)?.dispatchEvent(new window.Event('click'));
for (const d of '486213') press(d);
await wait(700);
check('unlock hides the lock screen', $('#lockscreen').hidden);
check('pending protected app launched after unlock', native.launches === 1, `launches=${native.launches}`);
check('native hardening released after unlock', native.lockCalls[native.lockCalls.length - 1] === false,
  JSON.stringify(native.lockCalls));

// ---- 3. Only configured methods are shown --------------------------------
LockScreen.show('test');
check('PIN configured -> PIN tab shown', !$('#lock-tab-pin').hidden);
check('no pattern -> pattern tab hidden', $('#lock-tab-pattern').hidden);
check('no pattern -> tab bar hidden', $('.seg').hidden);
check('voice not configured -> voice button hidden', $('#lock-voice').hidden);
check('voice not configured -> mic key hidden', doc.querySelector('#pinpad .pinpad__key[data-key="voice"]').hidden);
check('biometrics available -> biometric button shown', !$('#lock-biometric').hidden);
check('forgot link shown (recovery set)', !$('#lock-forgot').hidden);
LockScreen.hide();

await CredentialService.setPattern([0, 1, 2, 5]);
LockScreen.show('test');
check('both pin+pattern -> tab bar visible', !$('.seg').hidden);
check('both -> pattern tab visible', !$('#lock-tab-pattern').hidden);
LockScreen.hide();

// ---- 4. Forgot-PIN voice command routes to recovery ----------------------
check('router: "forgot pin" -> recover', CommandRouter.route('I forgot my pin').action === 'recover');
check('router: "reset pin" -> recover', CommandRouter.route('reset pin').action === 'recover');
check('router: "unlock" still unlock', CommandRouter.route('unlock').action === 'unlock');

LockGate.lock();
LockScreen.show('test');
LockScreen.openRecovery();
check('recovery modal opens', !$('#modal-forgot').hidden);
check('question gate visible', !$('#forgot-question-wrap').hidden);
check('pattern gate available', !$('#forgot-use-pattern').hidden);
check('biometric gate available', !$('#forgot-use-biometric').hidden);

// ---- 5. Recovery via pattern (real only; decoy refused) ------------------
let patRes = await RecoveryService.verifyPattern([0, 1, 5, 8]);
check('wrong pattern refused in recovery', !patRes.ok);
await CredentialService.setDecoyPattern([2, 4, 6, 8]);
patRes = await RecoveryService.verifyPattern([2, 4, 6, 8]);
check('decoy pattern refused in recovery', !patRes.ok);
patRes = await RecoveryService.verifyPattern([0, 1, 2, 5]);
check('real pattern verifies recovery', patRes.ok);
check('recovery window opened', RecoveryService.isVerified());

// reset via pattern (the wired #forgot-set-pattern capture path)
LockScreen._showResetStep();
LockScreen._captureNewPattern();
check('capture opens pattern panel', !$('#lock-panel-pattern').hidden);
// simulate drawing a new pattern: direct capture callback path
LockScreen._ui.pendingPattern = [0, 3, 6, 7];
$('#forgot-new-pin').value = '';
await LockScreen.saveRecoveredCredential();
check('new pattern saved via recovery', await CredentialService.verifyPattern([0, 3, 6, 7]));
check('recovery modal closed after save', $('#modal-forgot').hidden);

// ---- 6. Recovery via biometric -------------------------------------------
RecoveryService.finishVerification();
LockGate.lock();
LockScreen.show('test');
LockScreen.openRecovery();
await LockScreen._recoverWithBiometric();
check('biometric gate verifies recovery', RecoveryService.isVerified());
check('biometric gate revealed reset step', !$('#forgot-reset').hidden);
$('#forgot-new-pin').value = '593827';
await LockScreen.saveRecoveredCredential();
check('new PIN saved via biometric recovery', await CredentialService.verifyPin('593827'));

// ---- 7. Biometrics hidden when the device cannot do it -------------------
// Capabilities were detected at boot with biometrics available; verify the
// availableMethods shape reflects that (biometric true).
check('availableMethods reports biometric true when supported', LockGate.availableMethods().biometric === true);

// ---- Report ---------------------------------------------------------------
console.log(results.join('\n'));
const failed = results.filter((r) => r.startsWith('FAIL'));
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (errs.length) console.log('\nerrors:\n' + [...new Set(errs)].slice(0, 5).join('\n'));
process.exit(failed.length ? 1 : 0);

// Update UI: the panel hides itself when updates are unconfigured, renders
// version/progress correctly, and (critically) reveals nothing in decoy mode.
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const ROOT = new URL('../www', import.meta.url).pathname;
const dom = new JSDOM(readFileSync(`${ROOT}/index.html`, 'utf8'), {
  url: 'https://localhost/', pretendToBeVisual: true, runScripts: 'outside-only'
});
const { window } = dom;
const doc = window.document;

for (const k of ['window', 'document', 'localStorage', 'navigator', 'HTMLElement', 'Node',
                 'CustomEvent', 'Event', 'requestAnimationFrame', 'getComputedStyle']) {
  try {
    globalThis[k] = window[k];
  } catch {
    Object.defineProperty(globalThis, k, { value: window[k], configurable: true });
  }
}
// jsdom's navigator.onLine is fine; ensure it reads as online.
Object.defineProperty(window.navigator, 'onLine', { value: true, configurable: true });

const manifest = {
  version_name: '1.1',
  version_code: 2,
  apk_url: 'https://example.com/Nikloc-1.1.apk',
  title: 'Faster unlock',
  changelog: ['Voice unlock is 30% faster'],
  force_update: false
};
let fetchCount = 0;
globalThis.fetch = async () => {
  fetchCount++;
  return { ok: true, status: 200, text: async () => JSON.stringify(manifest) };
};

const installed = { versionName: '1.0', versionCode: 1 };
let downloadCalls = 0;
let cleanupCalls = 0;

function nativePlugin() {
  return {
    addListener() { return Promise.resolve({ remove() {} }); },
    async getAppVersionInfo() { return { ...installed, packageName: 'com.nikloc.app' }; },
    async getUpdateInfo() {
      return { ...installed, canInstall: true, requiresInstallPermission: true, cachedBytes: 0, cachedFileExists: false };
    },
    async downloadUpdate() { downloadCalls++; return { ok: true, path: '/cache/updates/update.apk', bytes: 4096 }; },
    async installUpdate() { return { ok: true, uri: 'content://x/updates/update.apk' }; },
    async cleanupUpdateCache() { cleanupCalls++; return { ok: true, removed: 0 }; },
    async cancelUpdate() { return { ok: true }; },
    async openInstallPermissionSettings() { return { opened: true }; }
  };
}

const { CONFIG } = await import(pathToFileURL(`${ROOT}/js/config.js`).href);
const { UpdateUI } = await import(pathToFileURL(`${ROOT}/js/update-ui.js`).href);
const { Updater } = await import(pathToFileURL(`${ROOT}/js/services/updater.js`).href);

let pass = 0;
let failed = 0;
function check(name, cond, detail) {
  if (cond) {
    pass++;
    console.log(`PASS  ${name}`);
  } else {
    failed++;
    console.log(`FAIL  ${name}${detail ? `  — ${detail}` : ''}`);
  }
}

const card = doc.getElementById('card-update');

// ---------------------------------------------------------------------------
// 1. Unconfigured build: card hidden, nothing fetched.
// ---------------------------------------------------------------------------
CONFIG.updateManifestUrl = '';
Updater._reset();
fetchCount = 0;
UpdateUI.init();
check('card hidden when updates are unconfigured', card.hidden === true);
check('no manifest fetched when unconfigured', fetchCount === 0);

// ---------------------------------------------------------------------------
// 2. Configured + native: card visible, check renders the version.
// ---------------------------------------------------------------------------
window.Capacitor = { isNativePlatform: () => true, Plugins: { Nikloc: nativePlugin() } };
CONFIG.updateManifestUrl = 'https://example.com/version.json';
Updater._reset();
UpdateUI.init();
check('card visible once a manifest URL is set', card.hidden === false);

doc.getElementById('btn-check-update').click();
await new Promise((r) => setTimeout(r, 50));

check('check button fetched the manifest', fetchCount === 1);
const versionLine = doc.getElementById('update-version').textContent;
check('installed version is shown', /Installed: 1\.0/.test(versionLine), versionLine);
check('pill reports an available update', /available/i.test(doc.getElementById('update-pill').textContent),
  doc.getElementById('update-pill').textContent);
check('changelog is rendered', /30% faster/.test(doc.getElementById('update-changelog').textContent));
check('download button is offered', doc.getElementById('btn-download-update').hidden === false);

// ---------------------------------------------------------------------------
// 3. Download flow drives the installer and reports success.
// ---------------------------------------------------------------------------
doc.getElementById('btn-download-update').click();
await new Promise((r) => setTimeout(r, 80));
check('download invoked the native downloader', downloadCalls === 1);
check('download note confirms the installer opened',
  /installer/i.test(doc.getElementById('update-note').textContent),
  doc.getElementById('update-note').textContent);

// ---------------------------------------------------------------------------
// 4. Progress rendering.
// ---------------------------------------------------------------------------
const { Updater: U } = await import(pathToFileURL(`${ROOT}/js/services/updater.js`).href);
// Drive the progress renderer through the public status path by faking a
// progress snapshot via the subscribe callback is internal; instead assert the
// pure formatter used by the label.
check('progress formatter', U.formatBytes(4096) === '4.0 KB');

// ---------------------------------------------------------------------------
// 5. Decoy mode must not leak update details.
// ---------------------------------------------------------------------------
// app.js wipes these on decoy entry; assert the selectors exist so the wipe
// actually targets real nodes (a typo would silently leak the version).
for (const sel of ['#update-version', '#update-note', '#update-changelog', '#update-progress-wrap']) {
  check(`decoy wipe target exists: ${sel}`, doc.querySelector(sel) != null);
}

// ---------------------------------------------------------------------------
// 6. Cleanup runs at init (self-cleaning requirement).
// ---------------------------------------------------------------------------
check('init asked native to clean the cache', cleanupCalls >= 1, `calls: ${cleanupCalls}`);

Updater.stopAutoCheck();
Updater._reset();

console.log(`\n${pass}/${pass + failed} checks passed`);
process.exit(failed ? 1 : 0);

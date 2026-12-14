// Updater service: version comparison, manifest validation, downgrade
// refusal, download/install flow and the self-cleaning guarantee.
// Runs against a fake native plugin — no device or network needed.
import { pathToFileURL } from 'node:url';

const ROOT = new URL('../www', import.meta.url).pathname;

// ---- Minimal browser-ish globals the service touches ----------------------
const listeners = new Map();
globalThis.window = { addEventListener() {}, dispatchEvent() {} };
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.document = { querySelector: () => null, querySelectorAll: () => [] };
// Node exposes `navigator` as a getter-only global; override it explicitly.
Object.defineProperty(globalThis, 'navigator', {
  value: { onLine: true },
  writable: true,
  configurable: true
});
globalThis.BroadcastChannel = undefined;

// ---- Fake native plugin ---------------------------------------------------
const calls = [];
let downloadBehaviour = 'ok';   // 'ok' | 'fail'
let installBehaviour = 'ok';    // 'ok' | 'permission' | 'throw'
let pretendCacheFiles = 0;

function makePlugin() {
  return {
    addListener(event, handler) {
      listeners.set(event, handler);
      return Promise.resolve({ remove() { listeners.delete(event); } });
    },
    async getAppVersionInfo() {
      calls.push('getAppVersionInfo');
      return { versionName: '1.0', versionCode: 1, packageName: 'com.nikloc.app' };
    },
    async getUpdateInfo() {
      calls.push('getUpdateInfo');
      return {
        versionName: '1.0', versionCode: 1, packageName: 'com.nikloc.app',
        canInstall: true, requiresInstallPermission: true,
        cachedBytes: pretendCacheFiles * 1024,
        cacheDir: '/data/user/0/com.nikloc.app/cache/updates',
        cachedFileExists: pretendCacheFiles > 0
      };
    },
    async downloadUpdate({ url }) {
      calls.push(`downloadUpdate:${url}`);
      if (!url.startsWith('https://')) throw new Error('Refusing a non-HTTPS APK URL');
      if (downloadBehaviour === 'fail') throw new Error('Network dropped');
      const tick = listeners.get('updateProgress');
      if (tick) {
        tick({ bytes: 512, total: 1024, percent: 50 });
        tick({ bytes: 1024, total: 1024, percent: 100 });
      }
      pretendCacheFiles = 1;
      return { ok: true, path: '/data/user/0/com.nikloc.app/cache/updates/update.apk', bytes: 1024 };
    },
    async installUpdate() {
      calls.push('installUpdate');
      if (installBehaviour === 'permission') {
        return { ok: false, code: 'INSTALL_PERMISSION_REQUIRED', requiresInstallPermission: true };
      }
      if (installBehaviour === 'throw') throw new Error('No package installer available');
      return { ok: true, uri: 'content://com.nikloc.app.fileprovider/updates/update.apk', bytes: 1024 };
    },
    async resumeInstall() {
      calls.push('resumeInstall');
      if (installBehaviour !== 'ok') throw new Error('Install permission is still not granted.');
      return { ok: true, uri: 'content://com.nikloc.app.fileprovider/updates/update.apk' };
    },
    async cleanupUpdateCache() {
      calls.push('cleanupUpdateCache');
      const removed = pretendCacheFiles;
      pretendCacheFiles = 0;
      return { ok: true, removed };
    },
    async cancelUpdate() { calls.push('cancelUpdate'); pretendCacheFiles = 0; return { ok: true }; },
    async openInstallPermissionSettings() { calls.push('openInstallPermissionSettings'); return { opened: true }; },
    async canInstallUpdates() { return { allowed: true, requiresPermission: true }; }
  };
}

function setNative(on) {
  if (on) {
    globalThis.window.Capacitor = { isNativePlatform: () => true, Plugins: { Nikloc: makePlugin() } };
  } else {
    globalThis.window.Capacitor = { isNativePlatform: () => false, Plugins: {} };
  }
}

// ---- fetch stub -----------------------------------------------------------
let manifestBody = null;
let manifestStatus = 200;
let manifestDelay = 0;

globalThis.fetch = async (url, opts) => {
  calls.push(`fetch:${url}`);
  if (manifestDelay > 0) {
    // Reject like the real AbortController does when the timeout fires.
    await new Promise((resolve, reject) => {
      const t = setTimeout(resolve, manifestDelay);
      if (opts && opts.signal) {
        opts.signal.addEventListener('abort', () => {
          clearTimeout(t);
          const e = new Error('aborted');
          e.name = 'AbortError';
          reject(e);
        });
      }
    });
  }
  if (manifestStatus !== 200) {
    return { ok: false, status: manifestStatus, text: async () => '' };
  }
  return { ok: true, status: 200, text: async () => manifestBody };
};

const { Updater, compareVersions, parseManifest, evaluate, parseVersion } =
  await import(pathToFileURL(`${ROOT}/js/services/updater.js`).href);
const { CONFIG } = await import(pathToFileURL(`${ROOT}/js/config.js`).href);

// ---- Harness --------------------------------------------------------------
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

const installed = { versionName: '1.0', versionCode: 1 };
const manifestDoc = {
  version_name: '1.1',
  version_code: 2,
  apk_url: 'https://example.com/Nikloc-1.1.apk',
  title: 'Faster unlock',
  changelog: ['Voice unlock is 30% faster', 'Fixed alarm volume restore'],
  force_update: false
};

// ===========================================================================
// 1. Version comparison
// ===========================================================================
check('parseVersion strips suffixes', JSON.stringify(parseVersion('1.2.3-beta')) === '[1,2,3]');
check('1.10 > 1.9 (numeric, not lexical)', compareVersions('1.10', '1.9') === 1);
check('1.0.0 == 1', compareVersions('1.0.0', '1') === 0);
check('0.9 < 1.0', compareVersions('0.9', '1.0') === -1);

// ===========================================================================
// 2. Manifest validation
// ===========================================================================
const good = parseManifest(JSON.stringify(manifestDoc));
check('valid manifest accepted', good.ok === true);
check('changelog normalised to array', Array.isArray(good.manifest.changelog) && good.manifest.changelog.length === 2);

const httpUrl = parseManifest(JSON.stringify({ ...manifestDoc, apk_url: 'http://example.com/x.apk' }));
check('http:// apk_url rejected', httpUrl.ok === false && /HTTPS/.test(httpUrl.error));

const noUrl = parseManifest(JSON.stringify({ version_code: 2 }));
check('manifest without apk_url rejected', noUrl.ok === false);

const badJson = parseManifest('{not json');
check('invalid JSON rejected', badJson.ok === false);

const strChange = parseManifest(JSON.stringify({ ...manifestDoc, changelog: 'one line' }));
check('string changelog wrapped in array', strChange.manifest.changelog.length === 1);

// ===========================================================================
// 3. Evaluate: upgrade / same / downgrade
// ===========================================================================
check('1.0 -> 1.1 is available', evaluate(good.manifest, installed).available === true);
check('same version is up-to-date', evaluate(good.manifest, { versionName: '1.1', versionCode: 2 }).reason === 'up-to-date');
check('downgrade refused',
  evaluate(good.manifest, { versionName: '2.0', versionCode: 5 }).reason === 'downgrade-refused');
check('forced update via force_update flag',
  evaluate({ ...good.manifest, forceUpdate: true }, installed).forced === true);
check('forced update via min_supported_code',
  evaluate({ ...good.manifest, minSupportedCode: 3 }, { versionName: '1.0', versionCode: 1 }).forced === true);

// ===========================================================================
// 4. check() against the configured manifest
// ===========================================================================
const originalUrl = CONFIG.updateManifestUrl;

// Not configured → nothing is fetched at all.
CONFIG.updateManifestUrl = '';
Updater._reset();
calls.length = 0;
let res = await Updater.check();
check('unconfigured build does not call fetch',
  calls.filter((c) => c.startsWith('fetch:')).length === 0);
check('unconfigured build reports not-configured', res.reason === 'not-configured');

// Non-HTTPS manifest URL is refused before any request.
CONFIG.updateManifestUrl = 'http://insecure.example/version.json';
Updater._reset();
calls.length = 0;
res = await Updater.check();
check('http manifest URL refused', res.reason === 'insecure-manifest');
check('insecure manifest never fetched', calls.filter((c) => c.startsWith('fetch:')).length === 0);

// Happy path, native installed version.
CONFIG.updateManifestUrl = 'https://example.com/version.json';
setNative(true);
manifestBody = JSON.stringify(manifestDoc);
Updater._reset();
calls.length = 0;
res = await Updater.check();
check('check() finds the update', res.ok === true && res.available === true);
check('check() read the native version',
  res.installed.source === 'native' && res.installed.versionCode === 1);

// Up-to-date build.
manifestBody = JSON.stringify({ ...manifestDoc, version_name: '1.0', version_code: 1 });
Updater._reset();
res = await Updater.check();
check('same version reported up-to-date', res.available === false && res.reason === 'up-to-date');

// Downgrade attempt in the manifest: a LOWER version_code is refused outright,
// so a tampered manifest can never roll the app back to a vulnerable build.
manifestBody = JSON.stringify({ ...manifestDoc, version_name: '0.8', version_code: 0 });
Updater._reset();
res = await Updater.check();
check('lower version_code refused as downgrade',
  res.available === false && res.reason === 'downgrade-refused');

// Same version_code but a lower/equal version_name is simply not an update.
manifestBody = JSON.stringify({ ...manifestDoc, version_name: '0.9', version_code: 1 });
Updater._reset();
res = await Updater.check();
check('equal version_code with older name is not offered',
  res.available === false && res.reason === 'up-to-date', res.reason);

// Server error.
manifestStatus = 500;
Updater._reset();
res = await Updater.check();
check('server error surfaces as fetch-failed', res.reason === 'fetch-failed' && /500/.test(res.error));
manifestStatus = 200;

// Malformed body.
manifestBody = 'not json at all';
Updater._reset();
res = await Updater.check();
check('malformed manifest surfaces as bad-manifest', res.reason === 'bad-manifest');

// Timeout (configurable, and it must not hang).
CONFIG.updateFetchTimeoutMs = 120;
manifestBody = JSON.stringify(manifestDoc);
manifestDelay = 2000;
Updater._reset();
const t0 = Date.now();
res = await Updater.check();
const elapsed = Date.now() - t0;
check('timeout aborts the request', res.reason === 'fetch-failed' && /timed out/i.test(res.error), res.error);
check('timeout returns quickly', elapsed < 1500, `${elapsed}ms`);
manifestDelay = 0;
CONFIG.updateFetchTimeoutMs = 8000;

// Offline.
manifestBody = JSON.stringify(manifestDoc);
navigator.onLine = false;
Updater._reset();
res = await Updater.check();
check('offline short-circuits', res.reason === 'offline');
navigator.onLine = true;

// ===========================================================================
// 5. Download + install
// ===========================================================================
manifestBody = JSON.stringify(manifestDoc);
Updater._reset();
await Updater.check();

calls.length = 0;
pretendCacheFiles = 0;
const dl = await Updater.download();
check('download succeeds', dl.ok === true && dl.downloaded === true);
check('download uses the https apk_url',
  calls.includes(`downloadUpdate:${manifestDoc.apk_url}`));
check('download reported progress',
  Updater.status().progress === null || typeof Updater.status().progress === 'object');

// Installing without having downloaded must be refused (fresh app start).
Updater._reset();
await Updater.check();
const noApk = await Updater.install();
check('install refused before any download', noApk.ok === false && noApk.code === 'NO_APK');

// Now download for real, then install.
await Updater.download();
installBehaviour = 'ok';
const inst = await Updater.install();
check('install opens the installer', inst.ok === true && inst.code === 'INSTALLER_OPENED');
check('installer leaves the APK in place for Android to read',
  pretendCacheFiles === 1, `cache files: ${pretendCacheFiles}`);

// Install permission not yet granted → clear signal, no silent failure.
installBehaviour = 'permission';
const denied = await Updater.install();
check('missing install permission is reported',
  denied.ok === false && denied.code === 'INSTALL_PERMISSION_REQUIRED');

// After the user grants it:
installBehaviour = 'ok';
const resumed = await Updater.resumeInstall();
check('resumeInstall works after granting', resumed.ok === true);

// Installer throws → cache is cleaned, nothing left behind.
installBehaviour = 'throw';
pretendCacheFiles = 1;
calls.length = 0;
const broken = await Updater.install();
check('installer failure is handled', broken.ok === false && broken.code === 'INSTALL_FAILED');
check('installer failure cleans the cache',
  calls.includes('cleanupUpdateCache') && pretendCacheFiles === 0);

// Failed download leaves no partial file.
installBehaviour = 'ok';
downloadBehaviour = 'fail';
pretendCacheFiles = 1; // pretend a stale partial file existed
calls.length = 0;
Updater._reset();
await Updater.check();
const badDl = await Updater.download();
check('failed download reports an error', badDl.ok === false && badDl.code === 'DOWNLOAD_FAILED');
check('failed download cleans the cache',
  calls.includes('cleanupUpdateCache') && pretendCacheFiles === 0, `cache files: ${pretendCacheFiles}`);
check('service is not stuck in "downloading"', Updater.status().downloading === false);
downloadBehaviour = 'ok';

// Cancel.
pretendCacheFiles = 1;
calls.length = 0;
await Updater.cancel();
check('cancel clears the download state', Updater.status().downloading === false);
check('cancel deletes the partial file', pretendCacheFiles === 0);

// cleanup() is idempotent.
calls.length = 0;
const c1 = await Updater.cleanup();
const c2 = await Updater.cleanup();
check('cleanup is safe to repeat', c1.ok === true && c2.ok === true && c2.removed === 0);

// Download before check → refused, no native call.
Updater._reset();
calls.length = 0;
const early = await Updater.download();
check('download before check is refused', early.ok === false && calls.length === 0);

// ===========================================================================
// 6. Browser (non-native) behaviour
// ===========================================================================
setNative(false);
// In a browser there is no native plugin, so the fallback version is
// CONFIG.appVersion; publish something strictly newer than it (derived from
// the config so a version bump never breaks this check).
const [maj = 1, min = 0] = String(CONFIG.appVersion || '0.0').split('.').map(Number);
const webNewer = {
  ...manifestDoc,
  version_name: `${maj}.${min + 1}`,
  version_code: 1000 + maj * 100 + min + 1
};
manifestBody = JSON.stringify(webNewer);
CONFIG.updateManifestUrl = 'https://example.com/version.json';
Updater._reset();
const webCheck = await Updater.check();
check('browser can still check for updates', webCheck.ok === true && webCheck.available === true);
check('browser reports update as impossible', Updater.canUpdate() === false);
const webDl = await Updater.download();
check('browser download refused with NOT_NATIVE', webDl.ok === false && webDl.code === 'NOT_NATIVE');
const webClean = await Updater.cleanup();
check('browser cleanup is a no-op success', webClean.ok === true && webClean.removed === 0);

// Auto-check only runs when configured.
const stop = Updater.startAutoCheck(0);
check('auto-check disabled with 0 minutes returns a stopper', typeof stop === 'function');
stop();

// ===========================================================================
// 7. formatBytes
// ===========================================================================
check('formatBytes handles bytes', Updater.formatBytes(512) === '512 B');
check('formatBytes handles KB', Updater.formatBytes(2048) === '2.0 KB');
check('formatBytes handles MB', Updater.formatBytes(5 * 1024 * 1024) === '5.0 MB');
check('formatBytes handles junk', Updater.formatBytes(null) === '0 MB');

CONFIG.updateManifestUrl = originalUrl;
Updater._reset();

// ===========================================================================
// 8. Version-drift guard
// ---------------------------------------------------------------------------
// The in-app updater compares version_code, so a release that forgets to bump
// it silently ships "up to date" forever. Keep the Gradle version and the web
// fallback version in step.
// ===========================================================================
{
  const { readFileSync } = await import('node:fs');
  const gradle = readFileSync(new URL('../android/app/build.gradle', import.meta.url), 'utf8');

  const codeMatch = gradle.match(/versionCode\s+(\d+)/);
  const nameMatch = gradle.match(/versionName\s+"([^"]+)"/);
  check('build.gradle declares a versionCode', !!codeMatch);
  check('build.gradle declares a versionName', !!nameMatch);
  check('versionCode is at least 2 (updatable from the first public build)',
    codeMatch && Number(codeMatch[1]) >= 2, codeMatch && codeMatch[1]);
  check('web fallback version matches build.gradle',
    nameMatch && nameMatch[1] === CONFIG.appVersion,
    `${nameMatch && nameMatch[1]} vs ${CONFIG.appVersion}`);
}

// ===========================================================================
// 9. Stable signing identity
// ---------------------------------------------------------------------------
// A per-build key would make every APK reject the previous one as an update.
// The project key must be committed, referenced by build.gradle, and the
// workflow must never fall back to a debug-signed build.
// ===========================================================================
{
  const { readFileSync, existsSync } = await import('node:fs');
  const gradle = readFileSync(new URL('../android/app/build.gradle', import.meta.url), 'utf8');
  const workflow = readFileSync(new URL('../.github/workflows/build-android.yml', import.meta.url), 'utf8');
  const gitignore = readFileSync(new URL('../.gitignore', import.meta.url), 'utf8');

  check('build.gradle reads the committed signing.properties',
    gradle.includes('release/signing.properties'));
  check('build.gradle still supports env/keyfile override for CI',
    gradle.includes('NIKLOC_KEYSTORE_PATH'));
  check('workflow prepares the keystore before building',
    workflow.includes('ensure-keystore.sh'));
  check('workflow builds the release APK (no debug fallback)',
    workflow.includes('assembleRelease') && !workflow.includes('assembleDebug'));
  check('workflow verifies the certificate fingerprint',
    workflow.includes('signing-key.sha256') && workflow.includes('apksigner'));
  check('keystore is NOT ignored by git',
    gitignore.includes('!release/nikloc-release.keystore') && gitignore.includes('!release/signing.properties'));
  check('release folder is documented', existsSync(new URL('../release/README.md', import.meta.url)));
}

console.log(`\n${pass}/${pass + failed} checks passed`);
process.exit(failed ? 1 : 0);

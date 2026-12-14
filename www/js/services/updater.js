// ============================================================================
// updater.js — Self-cleaning in-app APK updates
// ----------------------------------------------------------------------------
// Flow (every step fails safe and leaves no rubbish behind):
//
//   1. check()      fetch <config.updateManifestUrl> (version.json) over HTTPS
//                   with a hard timeout, then compare version_code against the
//                   INSTALLED version_code read from native code (not from JS).
//   2. download()   Nikloc.downloadUpdate({url}) → cacheDir/updates/update.apk,
//                   always the same path, always overwritten.
//   3. install()    Nikloc.installUpdate() → FileProvider URI → package
//                   installer. If the user has not granted "Install unknown
//                   apps", we return INSTALL_PERMISSION_REQUIRED and the UI
//                   offers a button that opens the system settings screen.
//   4. cleanup      Nikloc.cleanupUpdateCache() runs on app start (native
//                   load()), after a failed/cancelled download, after the
//                   installer is launched, and whenever the user taps "Clean".
//
// Why native does the download: a WebView fetch of a large APK has no progress
// events and no way to stream to disk. Native streams to the private cache and
// reports progress through the `updateProgress` listener.
//
// SECURITY NOTES
//   * Only https:// APK URLs are accepted (enforced in JS *and* in Java).
//   * We never trust the manifest's version_code to be lower than installed:
//     downgrades are refused, so a tampered manifest cannot roll the app back.
//   * Android itself refuses to install an APK signed with a different key
//     than the installed app, so a hostile manifest cannot replace Nikloc
//     unless it also has your signing key.
//   * Nothing is downloaded until the user taps "Download update".
// ============================================================================

import { CONFIG } from '../config.js';
import { getPlugin, isNativePlatform } from '../capacitor.js';

const state = {
  checking: false,
  downloading: false,
  lastCheck: 0,
  latest: null,
  progress: null,
  error: null,
  lastResult: null,
  // True only after a download completed in THIS session. The cached APK is
  // deleted on every app start, so an "Install" button shown before a download
  // would just fail with NO_APK.
  downloaded: false,
  apkPath: null,
  timer: null,
  listeners: new Set()
};

const channel = (() => {
  if (typeof window === 'undefined' || !window) return null;
  if (typeof BroadcastChannel === 'function') {
    try {
      return new BroadcastChannel('nikloc-updates');
    } catch (e) {
      return null;
    }
  }
  return null;
})();

function emit() {
  const snapshot = Updater.status();
  for (const fn of state.listeners) {
    try {
      fn(snapshot);
    } catch (e) {
      console.warn('[updater] listener failed', e);
    }
  }
  if (channel) {
    try {
      channel.postMessage(snapshot);
    } catch (e) {
      /* ignore */
    }
  }
}

function plugin() {
  const p = getPlugin('Nikloc');
  return p && typeof p.downloadUpdate === 'function' ? p : null;
}

/** Native is the only place an update can actually be installed. */
function canUpdate() {
  return isNativePlatform() && plugin() != null;
}

// ---------------------------------------------------------------------------
// Version comparison
// ---------------------------------------------------------------------------

/**
 * Parse "1.2.3" / "1.2" / "1" into numeric parts. Non-numeric suffixes
 * ("1.2.3-beta") are ignored so a pre-release never outranks its release.
 */
export function parseVersion(name) {
  if (!name) return [0];
  const core = String(name).trim().split(/[-+]/)[0];
  const parts = core.split('.').map((p) => {
    const n = parseInt(p, 10);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  });
  return parts.length ? parts : [0];
}

/** -1 if a<b, 0 if equal, 1 if a>b. Compares numerically, not lexically. */
export function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

/**
 * Validate + normalise a version.json document.
 * Returns { ok:true, manifest } or { ok:false, error }.
 */
export function parseManifest(raw) {
  let doc = raw;
  if (typeof raw === 'string') {
    try {
      doc = JSON.parse(raw);
    } catch (e) {
      return { ok: false, error: 'Update manifest is not valid JSON.' };
    }
  }
  if (!doc || typeof doc !== 'object') {
    return { ok: false, error: 'Update manifest is empty.' };
  }

  const versionName = typeof doc.version_name === 'string' ? doc.version_name.trim() : '';
  const versionCode = Number(doc.version_code);
  const apkUrl = typeof doc.apk_url === 'string' ? doc.apk_url.trim() : '';

  if (!versionName && !Number.isFinite(versionCode)) {
    return { ok: false, error: 'Update manifest has no version_name or version_code.' };
  }
  if (!apkUrl) {
    return { ok: false, error: 'Update manifest has no apk_url.' };
  }
  // HTTPS only — an APK fetched over http could be swapped in transit.
  if (!/^https:\/\//i.test(apkUrl)) {
    return { ok: false, error: 'apk_url must use HTTPS.' };
  }

  return {
    ok: true,
    manifest: {
      versionName: versionName || `code-${versionCode}`,
      versionCode: Number.isFinite(versionCode) ? versionCode : 0,
      apkUrl,
      title: typeof doc.title === 'string' ? doc.title : '',
      changelog: Array.isArray(doc.changelog)
        ? doc.changelog.filter((l) => typeof l === 'string').slice(0, 20)
        : typeof doc.changelog === 'string' && doc.changelog
          ? [doc.changelog]
          : [],
      forceUpdate: doc.force_update === true || doc.force_update === 'true',
      minSupportedCode: Number.isFinite(Number(doc.min_supported_code))
        ? Number(doc.min_supported_code)
        : null,
      sizeBytes: Number.isFinite(Number(doc.size_bytes)) ? Number(doc.size_bytes) : null,
      sha256: typeof doc.sha256 === 'string' ? doc.sha256.trim().toLowerCase() : ''
    }
  };
}

/**
 * Decide what to do with a validated manifest given the installed version.
 * Pure function so it is easy to test.
 *
 * @returns {{available:boolean, reason:string, forced:boolean, manifest:object}}
 */
export function evaluate(manifest, installed) {
  const installedCode = Number(installed && installed.versionCode);
  const installedName = installed && installed.versionName;

  if (!manifest) return { available: false, reason: 'no-manifest', forced: false, manifest: null };

  if (Number.isFinite(installedCode) && installedCode > 0) {
    if (manifest.versionCode < installedCode) {
      return { available: false, reason: 'downgrade-refused', forced: false, manifest };
    }
    if (manifest.versionCode === installedCode) {
      const cmp = compareVersions(manifest.versionName, installedName);
      if (cmp <= 0) {
        return { available: false, reason: 'up-to-date', forced: false, manifest };
      }
    }
  } else {
    // No native version info (browser): fall back to the name only.
    if (compareVersions(manifest.versionName, installedName) <= 0) {
      return { available: false, reason: 'up-to-date', forced: false, manifest };
    }
  }

  const forced =
    manifest.forceUpdate === true ||
    (manifest.minSupportedCode != null && installedCode > 0 && installedCode < manifest.minSupportedCode);

  return { available: true, reason: 'update-available', forced, manifest };
}

/** Compare the running app's config/docs version string against a manifest. */
export function needsUpdate(manifestVersionName, installedVersionName) {
  return compareVersions(manifestVersionName, installedVersionName) > 0;
}

// ---------------------------------------------------------------------------
// Installed version
// ---------------------------------------------------------------------------

/** Ask native for the real installed version; fall back to the web asset. */
export async function getInstalledVersion() {
  const p = plugin();
  if (p && typeof p.getAppVersionInfo === 'function') {
    try {
      const info = await p.getAppVersionInfo();
      if (info && (info.versionName || info.versionCode)) {
        return {
          versionName: info.versionName || '0',
          versionCode: Number(info.versionCode) || 0,
          packageName: info.packageName || null,
          source: 'native'
        };
      }
    } catch (e) {
      /* fall through */
    }
  }
  return {
    versionName: CONFIG.appVersion || '0.0.0',
    versionCode: 0,
    packageName: null,
    source: 'web'
  };
}

// ---------------------------------------------------------------------------
// Network
// ---------------------------------------------------------------------------

/** fetch with a hard timeout (AbortController), plus JSON validation. */
async function fetchJson(url, timeoutMs) {
  if (typeof fetch !== 'function') {
    return { ok: false, error: 'Network access is unavailable.' };
  }
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = setTimeout(() => {
    if (controller) controller.abort();
  }, timeoutMs);

  try {
    const res = await fetch(url, {
      method: 'GET',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
      signal: controller ? controller.signal : undefined
    });
    if (!res.ok) {
      return { ok: false, error: `Update server returned HTTP ${res.status}.` };
    }
    const text = await res.text();
    return { ok: true, body: text };
  } catch (e) {
    const msg = (e && e.name === 'AbortError')
      ? `Update check timed out after ${Math.round(timeoutMs / 1000)}s.`
      : `Could not reach the update server: ${(e && e.message) || e}`;
    return { ok: false, error: msg };
  } finally {
    clearTimeout(timer);
  }
}

function isOnline() {
  if (typeof navigator === 'undefined') return true;
  if (typeof navigator.onLine !== 'boolean') return true;
  return navigator.onLine;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export const Updater = {
  /**
   * Fetch the manifest and compare with the installed version.
   * @param {{force?:boolean, silent?:boolean}} [options]
   */
  async check(options = {}) {
    if (state.checking) return { ...state.lastResult, alreadyRunning: true };

    const url = (CONFIG.updateManifestUrl || '').trim();
    if (!url) {
      state.lastResult = {
        ok: false,
        available: false,
        reason: 'not-configured',
        error: 'Updates are not configured for this build.'
      };
      emit();
      return state.lastResult;
    }
    if (!/^https:\/\//i.test(url)) {
      state.lastResult = {
        ok: false,
        available: false,
        reason: 'insecure-manifest',
        error: 'The update manifest URL must use HTTPS.'
      };
      emit();
      return state.lastResult;
    }
    if (!isOnline()) {
      state.lastResult = {
        ok: false,
        available: false,
        reason: 'offline',
        error: 'No internet connection.'
      };
      emit();
      return state.lastResult;
    }

    state.checking = true;
    state.error = null;
    if (!options.silent) emit();

    try {
      const timeout = Number(CONFIG.updateFetchTimeoutMs) || 8000;
      const fetched = await fetchJson(url, timeout);
      if (!fetched.ok) {
        state.error = fetched.error;
        state.lastResult = { ok: false, available: false, reason: 'fetch-failed', error: fetched.error };
        return state.lastResult;
      }

      const parsed = parseManifest(fetched.body);
      if (!parsed.ok) {
        state.error = parsed.error;
        state.lastResult = { ok: false, available: false, reason: 'bad-manifest', error: parsed.error };
        return state.lastResult;
      }

      const installed = await getInstalledVersion();
      const verdict = evaluate(parsed.manifest, installed);

      state.lastCheck = Date.now();
      state.latest = parsed.manifest;
      state.error = null;
      state.lastResult = {
        ok: true,
        ...verdict,
        installed,
        checkedAt: state.lastCheck
      };
      return state.lastResult;
    } finally {
      state.checking = false;
      emit();
    }
  },

  /** Download the APK for the latest manifest. Reports progress via events. */
  async download() {
    if (state.downloading) return { ok: false, error: 'A download is already running.' };
    if (!state.latest) return { ok: false, error: 'Check for updates first.' };

    const p = plugin();
    if (!p) {
      return {
        ok: false,
        code: 'NOT_NATIVE',
        error: 'Installing updates needs the Android app.'
      };
    }

    // Wi-Fi-only guard. The WebView cannot read the connection type, so we use
    // navigator.connection when the platform exposes it and otherwise let the
    // user through rather than blocking every update on a false negative.
    if (CONFIG.updateWifiOnly) {
      const conn = typeof navigator !== 'undefined' ? navigator.connection || navigator.mozConnection : null;
      const type = conn && (conn.type || conn.effectiveType);
      const metered = conn && typeof conn.downlinkMax === 'number' ? false : null;
      if (type && /cellular|^(slow-)?2g$|^3g$|^4g$/.test(String(type)) && metered !== false) {
        return { ok: false, code: 'WIFI_REQUIRED', error: 'Connect to Wi-Fi to download this update.' };
      }
    }

    state.downloading = true;
    state.error = null;
    state.progress = { bytes: 0, total: -1, percent: -1 };
    emit();

    // Live progress from native.
    const progressListener = (data) => {
      state.progress = {
        bytes: Number(data && data.bytes) || 0,
        total: Number(data && data.total) || -1,
        percent: Number(data && data.percent)
      };
      if (Number.isNaN(state.progress.percent)) state.progress.percent = -1;
      emit();
    };
    const failListener = (data) => {
      state.error = (data && data.message) || 'Download failed.';
    };

    const removeProgress = addNativeListener(p, 'updateProgress', progressListener);
    const removeFail = addNativeListener(p, 'updateFailed', failListener);

    try {
      const res = await p.downloadUpdate({ url: state.latest.apkUrl });
      state.downloaded = true;
      state.apkPath = (res && res.path) || null;
      state.lastResult = {
        ok: true,
        downloaded: true,
        path: state.apkPath,
        bytes: Number(res && res.bytes) || 0,
        manifest: state.latest
      };
      return state.lastResult;
    } catch (e) {
      const message = state.error || (e && e.message) || 'Download failed.';
      state.error = message;
      state.downloaded = false;
      state.apkPath = null;
      // A failed download must not leave a partial APK on disk.
      await Updater.cleanup();
      return { ok: false, code: 'DOWNLOAD_FAILED', error: message };
    } finally {
      removeProgress();
      removeFail();
      state.downloading = false;
      emit();
    }
  },

  /** Launch the package installer. Returns INSTALL_PERMISSION_REQUIRED if needed. */
  async install() {
    const p = plugin();
    if (!p) return { ok: false, code: 'NOT_NATIVE', error: 'Installing updates needs the Android app.' };

    // Guard: a fresh app start wipes the cache, so never launch an installer
    // for a file that cannot exist any more.
    if (!state.downloaded) {
      return { ok: false, code: 'NO_APK', error: 'Download the update first.' };
    }

    try {
      const res = await p.installUpdate();
      if (!res || res.ok !== true) {
        if (res && res.code === 'INSTALL_PERMISSION_REQUIRED') {
          return {
            ok: false,
            code: 'INSTALL_PERMISSION_REQUIRED',
            error: 'Allow Nikloc to install unknown apps, then tap Install again.'
          };
        }
        return { ok: false, code: 'INSTALL_FAILED', error: 'The installer did not start.' };
      }
      // The installer now has the file open; our copy is dead weight.
      // (Android reads the URI, so we only clean up on the next start or when
      // the user cancels — deleting immediately can break the installer.)
      return { ok: true, code: 'INSTALLER_OPENED', uri: res.uri, bytes: res.bytes };
    } catch (e) {
      const message = (e && e.message) || 'Could not start the installer.';
      await Updater.cleanup();
      return { ok: false, code: 'INSTALL_FAILED', error: message };
    }
  },

  /** Retry the install after the user granted "Install unknown apps". */
  async resumeInstall() {
    const p = plugin();
    if (!p) return { ok: false, code: 'NOT_NATIVE', error: 'Installing updates needs the Android app.' };
    try {
      const res = await p.resumeInstall();
      if (res && res.ok) return { ok: true, code: 'INSTALLER_OPENED', uri: res.uri };
      return {
        ok: false,
        code: 'INSTALL_PERMISSION_REQUIRED',
        error: 'Install permission is still not granted.'
      };
    } catch (e) {
      return { ok: false, code: 'INSTALL_PERMISSION_REQUIRED', error: (e && e.message) || 'Permission still missing.' };
    }
  },

  /** Open the system "Install unknown apps" screen (Android 8+). */
  async openInstallPermission() {
    const p = plugin();
    if (!p) return { ok: false, error: 'Not available in a browser.' };
    try {
      const res = await p.openInstallPermissionSettings();
      return { ok: true, opened: !!(res && res.opened), alreadyAllowed: !!(res && res.alreadyAllowed) };
    } catch (e) {
      return { ok: false, error: (e && e.message) || 'Could not open settings.' };
    }
  },

  /** Abort a download and delete the partial file. */
  async cancel() {
    const p = plugin();
    if (p) {
      try {
        await p.cancelUpdate();
      } catch (e) {
        /* ignore */
      }
    }
    state.downloading = false;
    state.progress = null;
    state.downloaded = false;
    state.apkPath = null;
    emit();
    return { ok: true };
  },

  /** Delete every cached update payload. Safe to call any time. */
  async cleanup() {
    const p = plugin();
    if (!p) return { ok: true, removed: 0 };
    try {
      const res = await p.cleanupUpdateCache();
      state.progress = null;
      state.downloaded = false;
      state.apkPath = null;
      return { ok: true, removed: Number(res && res.removed) || 0 };
    } catch (e) {
      return { ok: false, removed: 0, error: (e && e.message) || 'Cleanup failed.' };
    }
  },

  /** Install-permission + cache state, for the update panel. */
  async info() {
    const p = plugin();
    const installed = await getInstalledVersion();
    if (!p || typeof p.getUpdateInfo !== 'function') {
      return {
        ...installed,
        canInstall: false,
        requiresInstallPermission: false,
        cachedBytes: 0,
        cachedFileExists: false,
        cacheDir: '',
        native: false
      };
    }
    try {
      const res = await p.getUpdateInfo();
      return {
        ...installed,
        ...res,
        versionName: res.versionName || installed.versionName,
        versionCode: Number(res.versionCode) || installed.versionCode,
        native: true
      };
    } catch (e) {
      return { ...installed, canInstall: false, cachedBytes: 0, cachedFileExists: false, native: false };
    }
  },

  /** True when this build can actually install updates (native + plugin). */
  canUpdate,

  /** True when a manifest URL is configured. */
  isConfigured() {
    return !!(CONFIG.updateManifestUrl || '').trim();
  },

  /** Snapshot for the UI. */
  status() {
    return {
      configured: Updater.isConfigured(),
      canUpdate: canUpdate(),
      checking: state.checking,
      downloading: state.downloading,
      downloaded: state.downloaded,
      apkPath: state.apkPath,
      latest: state.latest,
      progress: state.progress ? { ...state.progress } : null,
      error: state.error,
      lastCheck: state.lastCheck,
      lastResult: state.lastResult
    };
  },

  /** Subscribe to status changes. Returns an unsubscribe function. */
  subscribe(fn) {
    if (typeof fn !== 'function') return () => {};
    state.listeners.add(fn);
    return () => state.listeners.delete(fn);
  },

  /** Human-readable bytes for the UI. */
  formatBytes(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return '0 MB';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  },

  /**
   * Start periodic background checks (no-op when unconfigured).
   * Pass 0 to disable. Returns a stop function.
   */
  startAutoCheck(minutes) {
    Updater.stopAutoCheck();
    const mins = minutes === undefined ? Number(CONFIG.updateCheckMinutes) || 0 : Number(minutes) || 0;
    if (!Updater.isConfigured() || mins <= 0) return () => {};
    const ms = Math.max(5, mins) * 60 * 1000;
    state.timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      // Silent: background failures must not nag the user.
      Updater.check({ silent: true }).catch(() => {});
    }, ms);
    if (state.timer && typeof state.timer.unref === 'function') state.timer.unref();
    return () => Updater.stopAutoCheck();
  },

  stopAutoCheck() {
    if (state.timer) {
      clearInterval(state.timer);
      state.timer = null;
    }
  },

  /** For tests: reset in-memory state. */
  _reset() {
    Updater.stopAutoCheck();
    state.checking = false;
    state.downloading = false;
    state.lastCheck = 0;
    state.latest = null;
    state.progress = null;
    state.error = null;
    state.lastResult = null;
    state.downloaded = false;
    state.apkPath = null;
    state.listeners.clear();
  }
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Register a native event listener defensively. Capacitor's
 * plugin.addListener returns a Promise<removeHandle>; plain objects/undefined
 * must not crash us (this runs in jsdom tests with fake plugins).
 */
function addNativeListener(p, event, handler) {
  try {
    if (!p || typeof p.addListener !== 'function') return () => {};
    const handle = p.addListener(event, handler);
    return () => {
      try {
        if (handle && typeof handle.then === 'function') {
          handle.then((h) => h && typeof h.remove === 'function' && h.remove()).catch(() => {});
        } else if (handle && typeof handle.remove === 'function') {
          handle.remove();
        }
      } catch (e) {
        /* ignore */
      }
    };
  } catch (e) {
    return () => {};
  }
}

export default Updater;

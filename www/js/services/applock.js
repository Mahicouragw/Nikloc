// ============================================================================
// applock.js — Protected-app registry & launcher
// ----------------------------------------------------------------------------
// Maintains the list of apps the user has chosen to protect, each with:
//   { id, name, packageName, command }
//     command : the spoken phrase that unlocks/launches this app
//     packageName : Android package id used by the native launcher
//
// Launching uses the Nikloc plugin `launchApp({ packageName })`. On a desktop
// browser (no native plugin) we fall back to opening a web URL when one is
// known, otherwise we simply report success so flows can be tested.
// ============================================================================

import { getPlugin, callPlugin } from '../capacitor.js';
import { CONFIG } from '../config.js';
import { Storage } from '../storage.js';
import { LockGate } from './lockgate.js';
import { normalizeText, uid } from '../utils.js';

function resolvePackage(name) {
  const known = CONFIG.knownPackages || {};
  return known[name] || known[name.replace(/\s+/g, '')] || null;
}

export const AppLockService = {
  list() {
    return Storage.getProtectedApps();
  },

  async add({ name, command, packageName }) {
    const apps = this.list();
    const pkg = packageName || resolvePackage(name);
    if (!pkg) {
      return { ok: false, error: `Unknown package for "${name}". Provide a packageName.` };
    }
    const entry = {
      id: uid(),
      name,
      command: normalizeText(command || `open ${name}`),
      packageName: pkg
    };
    apps.push(entry);
    Storage.setProtectedApps(apps);
    return { ok: true, app: entry };
  },

  remove(id) {
    const apps = this.list().filter((a) => a.id !== id);
    Storage.setProtectedApps(apps);
    return { ok: true };
  },

  // Attempt to launch the target app. Returns { ok, method }.
  //
  // SECURITY: this is the last line of defence. Even though the UI checks the
  // lock gate first, the service that actually starts another app refuses to do
  // so unless the session is unlocked and is NOT a decoy session. Keeping the
  // check here means a future screen cannot accidentally skip it.
  async launch(app) {
    const gate = LockGate.isUnlocked()
      ? (LockGate.isDecoy() ? 'decoy' : 'real')
      : null;
    if (!gate) {
      return { ok: false, error: 'Nikloc is locked.', code: 'LOCKED' };
    }
    if (gate === 'decoy') {
      return { ok: false, error: 'App not available.', code: 'DECOY' };
    }

    const plugin = getPlugin('Nikloc');
    if (plugin && plugin.launchApp) {
      const res = await callPlugin('Nikloc', 'launchApp', { packageName: app.packageName });
      // The native method resolves { ok, error } for "app not installed", so
      // check BOTH the transport result and the payload.
      const payload = res.result || {};
      if (res.ok && payload.ok !== false) return { ok: true, method: 'native' };
      const why = payload.error || res.error || '';
      // Not installed? Report so UI can inform the user.
      if (/not installed|not found|activity/i.test(why)) {
        return { ok: false, method: 'native', error: 'App not installed on this device.' };
      }
      if (res.ok && payload.ok === false) {
        return { ok: false, method: 'native', error: why || 'Could not launch app.' };
      }
    }
    // Web fallback: open a sensible URL if we know the package's web form.
    const fallbackUrl = webFallbackFor(app.packageName);
    if (fallbackUrl && typeof window !== 'undefined') {
      window.open(fallbackUrl, '_blank', 'noopener');
      return { ok: true, method: 'web-fallback', url: fallbackUrl };
    }
    return { ok: true, method: 'simulated' };
  }
};

// Best-effort web URLs so the demo "launches" something on desktop.
function webFallbackFor(packageName) {
  const map = {
    'com.android.chrome': 'https://www.google.com',
    'com.whatsapp': 'https://web.whatsapp.com',
    'com.google.android.gm': 'https://mail.google.com',
    'com.google.android.apps.maps': 'https://maps.google.com',
    'com.google.android.youtube': 'https://youtube.com',
    'com.android.settings': null,
    'com.android.camera2': null,
    'com.android.documentsui': null
  };
  return map[packageName] ?? null;
}

export default AppLockService;

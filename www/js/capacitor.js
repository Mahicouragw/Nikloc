// ============================================================================
// capacitor.js — Safe access to Capacitor runtime & plugins
// ----------------------------------------------------------------------------
// The app runs inside the Capacitor WebView on Android (native platform) and
// also directly in a desktop browser (for development / testing). This module
// abstracts that so feature services can detect the platform and gracefully
// fall back when a plugin or native capability is unavailable.
// ============================================================================

export function isNativePlatform() {
  return (
    typeof window !== 'undefined' &&
    window.Capacitor &&
    typeof window.Capacitor.isNativePlatform === 'function' &&
    window.Capacitor.isNativePlatform()
  );
}

// Returns the live plugin instance registered on window.Capacitor.Plugins,
// or null when not available (e.g. running in a plain browser).
export function getPlugin(name) {
  if (!window.Capacitor || !window.Capacitor.Plugins) return null;
  return window.Capacitor.Plugins[name] || null;
}

// True when the named plugin is present on the native bridge.
export function hasPlugin(name) {
  return getPlugin(name) != null;
}

// Convenience: run a plugin method, returning { ok, error } instead of throwing,
// so UI code can branch on availability without try/catch everywhere.
export async function callPlugin(name, method, args = {}) {
  const plugin = getPlugin(name);
  if (!plugin) {
    return { ok: false, error: `Plugin "${name}" not available` };
  }
  try {
    const result = await plugin[method](args);
    return { ok: true, result };
  } catch (e) {
    // Capacitor rejects with an Exception carrying `.code` (from call.reject's
    // error code) plus `.message`. Keep both so callers can branch on the code
    // (e.g. biometric user-cancel).
    return { ok: false, error: (e && e.message) || String(e), code: e && e.code };
  }
}

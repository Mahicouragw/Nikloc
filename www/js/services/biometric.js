// ============================================================================
// biometric.js — Fingerprint, Face & Device-credential authentication
// ----------------------------------------------------------------------------
// Thin, promise-based wrapper over a biometric provider. It prefers the
// official @capacitor/biometric plugin when installed, and otherwise falls back
// to the Nikloc native plugin's AndroidX BiometricPrompt integration
// (fingerprint / face / device-credential). On a plain browser (no native
// plugin) it resolves to a clear "unsupported" so the UI can disable the button.
//
//   authenticate({ reason, mode })
//       mode: 'biometric'        -> prefer fingerprint/face
//             'deviceCredential' -> PIN / pattern / password only
//             'any'              -> biometric OR device credential
// ============================================================================

import { getPlugin, callPlugin, isNativePlatform } from '../capacitor.js';

// Resolve which native provider to use and the method name to call.
function resolveProvider() {
  const bio = getPlugin('Biometric');           // @capacitor/biometric (official)
  if (bio && typeof bio.authenticate === 'function') {
    return { name: 'Biometric', method: 'authenticate', kind: 'capacitor-biometric' };
  }
  const nik = getPlugin('Nikloc');              // our plugin (AndroidX Biometric)
  if (nik && typeof nik.authenticateBiometric === 'function') {
    return { name: 'Nikloc', method: 'authenticateBiometric', kind: 'nikloc' };
  }
  return null;
}

// Map our intent to a provider-specific option bag.
function toOptions({ reason = 'Authenticate to continue', mode = 'any' } = {}) {
  // 'biometric' means biometric ONLY — never fall back to the device PIN, or a
  // fingerprint/face requirement would silently degrade to a weaker check.
  const allowDeviceCredential = mode === 'deviceCredential' || mode === 'any';
  const useBiometric = mode === 'biometric' || mode === 'any';
  return {
    reason,
    title: 'Nikloc',
    subtitle: reason,
    // @capacitor/biometric shape:
    allowDeviceCredential,
    // Nikloc plugin shape:
    useBiometric
  };
}

async function authenticate({ reason, mode } = {}) {
  const provider = resolveProvider();
  if (!provider) {
    return {
      ok: false,
      code: 'NOT_AVAILABLE',
      error: 'Biometric authentication is not available on this device/browser.'
    };
  }

  const res = await callPlugin(provider.name, provider.method, toOptions({ reason, mode }));
  if (!res.ok) {
    const err = res.error || '';
    // BiometricPrompt error codes: 10 = canceled by user (API 28+),
    // 13 = negative/cancel button. Our plugin also rejects with the code.
    const rawCode = res.code == null ? '' : String(res.code);
    const code = rawCode === '10' || rawCode === '13' || /cancel|negative/i.test(err)
      ? 'USER_CANCEL'
      : rawCode === 'IN_PROGRESS' || rawCode === 'NOT_READY'
        ? 'BUSY'
        : /no biometric|not available|none enrolled|no_hardware|unsupported|no usable/i.test(err)
          ? 'NOT_ENROLLED'
          : 'ERROR';
    return { ok: false, code, error: err };
  }
  return { ok: true, verified: true };
}

export const BiometricService = {
  // Generic biometric (fingerprint or face) prompt.
  async authenticateWithBiometric(reason) {
    return authenticate({ reason, mode: 'biometric' });
  },

  // Face unlock — same OS prompt, labelled for UX clarity.
  async authenticateWithFace(reason = 'Unlock with Face Lock') {
    const r = await authenticate({ reason, mode: 'biometric' });
    return { ...r, method: 'face' };
  },

  // Fingerprint unlock.
  async authenticateWithFingerprint(reason = 'Unlock with Fingerprint Lock') {
    const r = await authenticate({ reason, mode: 'biometric' });
    return { ...r, method: 'fingerprint' };
  },

  // Device credential (PIN/pattern/password) — used by Screen Lock + fallback.
  async authenticateWithDeviceCredential(reason = 'Unlock your device') {
    return authenticate({ reason, mode: 'deviceCredential' });
  },

  // Any available method — most permissive, used for unlock flows.
  async authenticateAny(reason) {
    return authenticate({ reason, mode: 'any' });
  },

  // Which provider backs biometrics (for diagnostics / UI hints).
  providerKind() {
    const p = resolveProvider();
    return p ? p.kind : 'none';
  },

  isNative: isNativePlatform
};

export default BiometricService;

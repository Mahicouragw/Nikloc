// ============================================================================
// screenlock.js — Device screen lock / authentication flow
// ----------------------------------------------------------------------------
// "Screen Lock" secures the device. Two layers:
//   1. Native: the Nikloc plugin calls DevicePolicyManager.lockNow() (requires
//      the app to be an active Device Admin — see android plugin README).
//   2. Fallback: a biometric / device-credential prompt so the user still gets
//      a real authentication step even without admin rights.
// ============================================================================

import { getPlugin, hasPlugin, callPlugin } from '../capacitor.js';
import { BiometricService } from './biometric.js';

export const ScreenLockService = {
  // Whether Nikloc is an active Device Admin (needed for lockNow()).
  async isDeviceAdminActive() {
    if (!hasPlugin('Nikloc')) return false;
    const res = await callPlugin('Nikloc', 'isDeviceAdminActive');
    return !!(res.ok && res.result && res.result.active);
  },

  // Open system settings so the user can grant Device Admin.
  async openDeviceAdminSettings() {
    if (!hasPlugin('Nikloc')) {
      return { ok: false, error: 'Device Admin settings require the Android build.' };
    }
    return callPlugin('Nikloc', 'openDeviceAdminSettings');
  },

  // Trigger an immediate screen lock on device (best effort).
  async lockNow() {
    const plugin = getPlugin('Nikloc');
    if (plugin && plugin.lockScreen) {
      const res = await callPlugin('Nikloc', 'lockScreen', {});
      if (res.ok) return { ok: true, method: 'device-admin' };
      // If admin not active, fall through to a credential prompt.
      console.warn('[screenlock] native lock failed, using credential prompt:', res.error);
    }
    // Fallback: make the user authenticate (fresh challenge) before "locking".
    return BiometricService.authenticateWithDeviceCredential('Verify it is you before locking');
  },

  // "Unlock screen" flow = authenticate with whatever the device offers.
  async unlock(reason = 'Unlock your screen') {
    return BiometricService.authenticateAny(reason);
  },

  hasNativeLock() {
    const p = getPlugin('Nikloc');
    return !!(p && typeof p.lockScreen === 'function');
  }
};

export default ScreenLockService;

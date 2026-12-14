// ============================================================================
// lockgate.js — Session lock state ("is Nikloc unlocked right now?")
// ----------------------------------------------------------------------------
// One place decides whether the dashboard is currently unlocked, and one place
// performs an unlock attempt. Everything that touches secrets asks this module:
//
//     await LockGate.requireUnlocked('open WhatsApp')   // -> 'real' | null
//
// Why a single gate matters: with five unlock methods (voice, fingerprint,
// face, PIN, pattern) it is far too easy to protect one path and forget another.
// All of them funnel through `attempt()`, so the failure counter, the decoy
// branch and the lock screen itself can never be bypassed by using a
// different button.
//
// The session auto-relocks after CONFIG.sessionLockSeconds of inactivity
// (touch/keyboard events are recorded by app.js via LockGate.touch()).
// ============================================================================

import { CONFIG } from '../config.js';
import { Storage } from '../storage.js';
import { CredentialService } from './credential.js';
import { Capabilities } from './capability.js';

const state = {
  unlocked: false,
  decoy: false,          // currently showing the decoy surface
  lastActivity: 0,
  listeners: new Set()
};

function notify() {
  state.listeners.forEach((fn) => {
    try {
      fn({ unlocked: state.unlocked, decoy: state.decoy });
    } catch (e) {
      console.warn('[lockgate] listener error', e);
    }
  });
}

export const LockGate = {
  // ---- Queries ---------------------------------------------------------
  isUnlocked() {
    if (!state.unlocked) return false;
    const ttl = (CONFIG.sessionLockSeconds || 0) * 1000;
    if (ttl > 0 && Date.now() - state.lastActivity > ttl) {
      // Inactivity timeout: relock lazily so a backgrounded tab cannot stay open.
      this.lock();
      return false;
    }
    return true;
  },

  isDecoy() {
    return state.decoy;
  },

  /** True when any credential or voice profile exists, i.e. a lock screen applies. */
  isConfigured() {
    return CredentialService.hasAnyCredential() || Storage.getVoiceProfiles().length > 0;
  },

  availableMethods() {
    const bio = Capabilities.biometric || {};
    const hasBiometric = !!(bio.available && (bio.fingerprint || bio.face));
    const hasCredential = !!bio.deviceCredential;
    return {
      pin: CredentialService.hasPin(),
      pattern: CredentialService.hasPattern(),
      voice: Storage.getVoiceProfiles().length > 0,
      // Only offer the biometric button when the device can actually do a
      // biometric or device-credential prompt.
      biometric: hasBiometric || hasCredential
    };
  },

  // ---- Mutations -------------------------------------------------------
  touch() {
    state.lastActivity = Date.now();
  },

  lock() {
    state.unlocked = false;
    state.decoy = false;
    notify();
  },

  /**
   * Record a successful unlock.
   * @param {'real'|'decoy'} kind
   */
  grant(kind = 'real') {
    state.unlocked = true;
    state.decoy = kind === 'decoy';
    state.lastActivity = Date.now();
    Storage.resetVoiceFailures();
    notify();
  },

  onLockStateChange(fn) {
    state.listeners.add(fn);
    return () => state.listeners.delete(fn);
  },

  // ---- Attempt throttling ---------------------------------------------
  isThrottled() {
    return Storage.getCredentialFailures() >= CONFIG.credentialMaxFailures;
  },

  remainingAttempts() {
    return Math.max(0, CONFIG.credentialMaxFailures - Storage.getCredentialFailures());
  },

  recordFailure() {
    const n = Storage.getCredentialFailures() + 1;
    Storage.setCredentialFailures(n);
    return n;
  },

  /**
   * Verify a PIN or pattern and apply the real/decoy branch.
   * @param {{pin?: string, pattern?: number[]}} input
   * @returns {Promise<{ok: boolean, kind?: 'real'|'decoy', error?: string}>}
   */
  async attempt(input) {
    if (this.isThrottled()) {
      return {
        ok: false,
        error: `Too many attempts. Try again later or use biometrics/recovery.`
      };
    }

    let kind = 'invalid';
    if (input && typeof input.pin === 'string') {
      kind = await CredentialService.classifyPin(input.pin);
    } else if (input && Array.isArray(input.pattern)) {
      kind = await CredentialService.classifyPattern(input.pattern);
    }

    if (kind === 'invalid') {
      this.recordFailure();
      return { ok: false, error: 'Incorrect PIN or pattern.' };
    }

    this.grant(kind);
    return { ok: true, kind };
  },

  /** Record a successful biometric/voice unlock that already verified elsewhere. */
  grantExternal() {
    this.grant('real');
  },

  recordExternalFailure() {
    this.recordFailure();
  },

  /**
   * Guard for sensitive actions. Returns 'real'/'decoy' when unlocked, else null.
   * Callers must treat null as "abort" — never as "proceed without a lock".
   */
  async requireUnlocked() {
    if (this.isUnlocked()) {
      return state.decoy ? 'decoy' : 'real';
    }
    return null;
  }
};

export default LockGate;

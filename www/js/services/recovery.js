// ============================================================================
// recovery.js — "Forgot PIN / pattern?" flow
// ----------------------------------------------------------------------------
// Setup:   the user picks a security question and saves an answer. The answer is
//          stored only as a salted PBKDF2 hash (peppered — see crypto.js).
// Unlock:  if the PIN/pattern is forgotten, the lock screen offers
//          "Forgot credentials?" → verify it is you, then choose a new
//          credential. Identity can be proven with any of:
//            * the security question answer,
//            * the other configured pattern (draw the current pattern), or
//            * a device biometric / device credential (fingerprint / face).
//          "Forgot pin" spoken as a voice command opens the same flow.
//
// Safeguards (a security question alone is weak, so it is not enough on its own):
//   * 5 wrong answers locks recovery for 15 minutes.
//   * After 3 wrong answers biometrics are required first (if the device has
//     them) — an attacker with the phone cannot sit and guess names.
//   * A reset clears the voice profile lockout and the failure counters, and it
//     is logged so the user can see that a reset happened.
//   * The decoy credential is NOT cleared by a recovery reset unless the user
//     asks for it, so a coercion scenario does not silently lose the decoy.
// ============================================================================

import { Storage } from '../storage.js';
import { CredentialService } from './credential.js';
import { BiometricService } from './biometric.js';
import { Capabilities } from './capability.js';

const MAX_ANSWER_ATTEMPTS = 5;
const BIOMETRIC_AFTER = 3;
const LOCKOUT_MS = 15 * 60 * 1000;

function getState() {
  return Storage.getSettings().recovery || {
    attempts: 0,
    lockedUntil: 0,
    resets: []
  };
}

function setState(patch) {
  const next = { ...getState(), ...patch };
  Storage.setSettings({ recovery: next });
  return next;
}

export const RecoveryService = {
  // ---- Setup -----------------------------------------------------------
  /** Questions offered in the setup wizard (the user may type their own). */
  suggestedQuestions() {
    return [
      'What was the name of your first pet?',
      'What city were you born in?',
      'What was your childhood nickname?',
      'What is the name of your first school?',
      'What is your favourite book?'
    ];
  },

  hasRecovery() {
    return CredentialService.hasRecovery();
  },

  getQuestion() {
    return CredentialService.getRecoveryQuestion();
  },

  async setQuestion(question, answer) {
    return CredentialService.setRecovery(question, answer);
  },

  // ---- Lockout state ---------------------------------------------------
  isLockedOut() {
    const s = getState();
    return s.lockedUntil > Date.now();
  },

  lockoutRemainingMs() {
    const s = getState();
    return Math.max(0, (s.lockedUntil || 0) - Date.now());
  },

  attemptCount() {
    return getState().attempts || 0;
  },

  requiresBiometricFirst() {
    // Only if the device actually has biometrics; otherwise we would deadlock
    // the user out of their own reset.
    const hasBio = Capabilities.biometric.available &&
      (Capabilities.biometric.fingerprint || Capabilities.biometric.face);
    return hasBio && this.attemptCount() >= BIOMETRIC_AFTER;
  },

  /**
   * Step 1 of the forgot flow: verify the security answer.
   * @returns {Promise<{ok:boolean, error?:string, needsBiometric?:boolean}>}
   */
  async verifyAnswer(answer) {
    if (this.isLockedOut()) {
      const mins = Math.ceil(this.lockoutRemainingMs() / 60000);
      return { ok: false, error: `Too many attempts. Try again in ${mins} minute(s).` };
    }

    if (!this.hasRecovery()) {
      return {
        ok: false,
        error: 'No security question was set up. Reset the app from Settings.'
      };
    }

    // Extra gate after repeated guesses.
    if (this.requiresBiometricFirst()) {
      const bio = await BiometricService.authenticateAny('Confirm it is you to reset your PIN');
      if (!bio.ok) {
        return {
          ok: false,
          needsBiometric: true,
          error: 'Biometric confirmation is required after several wrong answers.'
        };
      }
    }

    const ok = await CredentialService.verifyRecoveryAnswer(answer);
    if (!ok) {
      const attempts = this.attemptCount() + 1;
      const patch = { attempts };
      if (attempts >= MAX_ANSWER_ATTEMPTS) {
        patch.lockedUntil = Date.now() + LOCKOUT_MS;
        patch.attempts = 0;
      }
      setState(patch);
      const left = Math.max(0, MAX_ANSWER_ATTEMPTS - attempts);
      return {
        ok: false,
        error: left > 0
          ? `That answer does not match. ${left} attempt(s) left.`
          : 'Too many attempts. Recovery is locked for 15 minutes.'
      };
    }

    // Success clears the counter and opens a short reset window.
    setState({ attempts: 0, lockedUntil: 0, verifiedUntil: Date.now() + 10 * 60 * 1000 });
    return { ok: true };
  },

  /**
   * Step 1 (alternative): prove identity by drawing the CURRENT configured
   * pattern. Only the real pattern counts — the decoy pattern must never grant
   * a credential reset. Same lockout rules as the security answer.
   * @returns {Promise<{ok:boolean, error?:string}>}
   */
  async verifyPattern(seq) {
    if (this.isLockedOut()) {
      const mins = Math.ceil(this.lockoutRemainingMs() / 60000);
      return { ok: false, error: `Too many attempts. Try again in ${mins} minute(s).` };
    }
    if (!CredentialService.hasPattern()) {
      return { ok: false, error: 'No pattern is configured. Use another recovery method.' };
    }

    // Calling the real classification: decoy pattern returns 'decoy' -> refused.
    const kind = await CredentialService.classifyPattern(seq);
    if (kind !== 'real') {
      const attempts = this.attemptCount() + 1;
      const patch = { attempts };
      if (attempts >= MAX_ANSWER_ATTEMPTS) {
        patch.lockedUntil = Date.now() + LOCKOUT_MS;
        patch.attempts = 0;
      }
      setState(patch);
      const left = Math.max(0, MAX_ANSWER_ATTEMPTS - attempts);
      return {
        ok: false,
        error: left > 0
          ? `That pattern does not match. ${left} attempt(s) left.`
          : 'Too many attempts. Recovery is locked for 15 minutes.'
      };
    }

    setState({ attempts: 0, lockedUntil: 0, verifiedUntil: Date.now() + 10 * 60 * 1000 });
    return { ok: true };
  },

  /**
   * Step 1 (alternative): prove identity with a device biometric / device
   * credential prompt (fingerprint, face or the device PIN).
   * @returns {Promise<{ok:boolean, error?:string, code?:string}>}
   */
  async verifyBiometric(reason = 'Confirm it is you to reset your PIN') {
    if (this.isLockedOut()) {
      const mins = Math.ceil(this.lockoutRemainingMs() / 60000);
      return { ok: false, error: `Too many attempts. Try again in ${mins} minute(s).` };
    }
    const bio = await BiometricService.authenticateAny(reason);
    if (!bio.ok) {
      return {
        ok: false,
        code: bio.code,
        error: bio.code === 'USER_CANCEL'
          ? 'Cancelled.'
          : 'Biometric confirmation failed.'
      };
    }
    setState({ attempts: 0, lockedUntil: 0, verifiedUntil: Date.now() + 10 * 60 * 1000 });
    return { ok: true };
  },

  /** Which recovery gates are usable right now (for the modal UI). */
  availableGates() {
    const bio = Capabilities.biometric || {};
    return {
      question: this.hasRecovery(),
      pattern: CredentialService.hasPattern(),
      biometric: !!(bio.available && (bio.fingerprint || bio.face)) ||
        !!bio.deviceCredential
    };
  },

  /** True when an answer was verified recently enough to allow a reset. */
  isVerified() {
    return (getState().verifiedUntil || 0) > Date.now();
  },

  finishVerification() {
    setState({ verifiedUntil: 0, verifiedAt: Date.now() });
  },

  // ---- Reset -----------------------------------------------------------
  /**
   * Replace the PIN and/or pattern after a verified recovery.
   * @param {{pin?: string, pattern?: number[]}} next
   */
  async resetCredential(next = {}) {
    if (!this.isVerified()) {
      return { ok: false, error: 'Verify your security answer first.' };
    }

    if (next.pin) {
      const check = await CredentialService.setPin(next.pin);
      if (!check.ok) return check;
    }

    if (Array.isArray(next.pattern)) {
      const check = await CredentialService.setPattern(next.pattern);
      if (!check.ok) return check;
    }

    if (!next.pin && !Array.isArray(next.pattern)) {
      return { ok: false, error: 'Choose a new PIN or pattern.' };
    }

    // A recovery is a good moment to clear accumulated lockouts.
    Storage.resetCredentialFailures();
    Storage.resetVoiceFailures();

    const s = getState();
    const resets = [...(s.resets || []), { at: Date.now() }].slice(-10);
    setState({ verifiedUntil: 0, resets });

    return { ok: true };
  },

  /** Last few resets, shown in Settings so a silent reset cannot go unnoticed. */
  history() {
    return (getState().resets || []).slice().reverse();
  }
};

export default RecoveryService;

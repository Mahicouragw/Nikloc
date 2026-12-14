// ============================================================================
// credential.js — Local PIN / Pattern / Decoy / Recovery credentials
// ----------------------------------------------------------------------------
// The app can secure itself with a 6-digit PIN and/or a 3x3 pattern, and the
// same credential unlocks BOTH the app screen and protected apps (see
// services/lockgate.js and services/applock.js).
//
// Stored shape (localStorage, hashes only):
//   nikloc.credentials = {
//     pinHash, patternHash,
//     decoyPinHash, decoyPatternHash,
//     updatedAt
//   }
//   nikloc.recovery    = { question, answerHash, createdAt }
//
// IMPORTANT — what this is and is not:
//   * This is an IN-APP lock. It gates Nikloc's own dashboard, its protected-app
//     launching and its voice flows.
//   * It cannot replace Android's lockscreen PIN/pattern (a normal app cannot
//     do that). For device-level lock, Android's Device Admin + BiometricPrompt
//     are used — see plugins/nikloc-plugin.
// ============================================================================

import { CredentialCrypto } from './crypto.js';

const NS = 'nikloc';
const KEY = {
  credentials: `${NS}.credentials`,
  recovery: `${NS}.recovery`,
  decoy: `${NS}.decoy`
};

function read(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw == null ? fallback : JSON.parse(raw);
  } catch (e) {
    console.warn(`[credential] read failed for ${key}`, e);
    return fallback;
  }
}

function write(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (e) {
    console.warn(`[credential] write failed for ${key}`, e);
    return false;
  }
}

// ---- PIN ---------------------------------------------------------------
function isValidPin(pin) {
  return typeof pin === 'string' && /^\d{6}$/.test(pin);
}

// Reject trivially guessable PINs (000000, 123456, repeated pairs, ascending).
function isWeakPin(pin) {
  if (/^(\d)\1{5}$/.test(pin)) return true;                    // 111111
  if (/^(012345|123456|234567|345678|456789|987654|654321)$/.test(pin)) return true;
  const pairs = [pin.slice(0, 2), pin.slice(2, 4), pin.slice(4, 6)];
  if (pairs[0] === pairs[1] && pairs[1] === pairs[2]) return true; // 121212
  return false;
}

// ---- Pattern -----------------------------------------------------------
// A pattern is stored as the sequence of dot indices it visits, e.g. [0,4,8].
// Android's pattern grid rules are enforced here so the drawn pattern can never
// "jump" a dot unnoticed (which would make two different drawings identical).
export function intermediates(from, to) {
  // Returns the dot index that must already be visited between `from` and `to`,
  // or -1 when the two dots are adjacent (no crossing).
  const [r1, c1] = [Math.floor(from / 3), from % 3];
  const [r2, c2] = [Math.floor(to / 3), to % 3];
  const dr = r1 - r2;
  const dc = c1 - c2;
  if (Math.abs(dr) === 2 && dc === 0) return ((r1 + r2) / 2) * 3 + c1; // vertical
  if (Math.abs(dc) === 2 && dr === 0) return r1 * 3 + (c1 + c2) / 2;   // horizontal
  if (Math.abs(dr) === 2 && Math.abs(dc) === 2) {
    return ((r1 + r2) / 2) * 3 + (c1 + c2) / 2;                        // diagonal
  }
  return -1;
}

export function isValidPattern(seq) {
  if (!Array.isArray(seq) || seq.length < 4) return false;
  if (seq.some((i) => !Number.isInteger(i) || i < 0 || i > 8)) return false;
  if (new Set(seq).size !== seq.length) return false; // no dot twice

  const visited = new Set();
  for (let i = 0; i < seq.length; i++) {
    const dot = seq[i];
    if (i > 0) {
      const mid = intermediates(seq[i - 1], dot);
      if (mid !== -1 && !visited.has(mid)) return false; // would cross an unvisited dot
    }
    visited.add(dot);
  }
  return true;
}

// Patterns like 0-1-2-5-8 are guessable; require at least one non-straight move.
function isWeakPattern(seq) {
  let turns = 0;
  for (let i = 2; i < seq.length; i++) {
    const [r1, c1] = [Math.floor(seq[i - 2] / 3), seq[i - 2] % 3];
    const [r2, c2] = [Math.floor(seq[i - 1] / 3), seq[i - 1] % 3];
    const [r3, c3] = [Math.floor(seq[i] / 3), seq[i] % 3];
    if ((r2 - r1) !== (r3 - r2) || (c2 - c1) !== (c3 - c2)) turns++;
  }
  return turns === 0;
}

const patternSecret = (seq) => seq.join('-');

// Named exports so UI code can validate a drawing without building a service
// call (the lock screen needs this while the user is still drawing).
export { isValidPin, isWeakPin, isWeakPattern };

export const CredentialService = {
  // ---- State -----------------------------------------------------------
  getCredentials() {
    return read(KEY.credentials, {});
  },

  hasPin() {
    return !!this.getCredentials().pinHash;
  },

  hasPattern() {
    return !!this.getCredentials().patternHash;
  },

  /** True when at least one primary unlock credential exists. */
  hasAnyCredential() {
    const c = this.getCredentials();
    return !!(c.pinHash || c.patternHash);
  },

  hasDecoy() {
    const c = this.getCredentials();
    return !!(c.decoyPinHash || c.decoyPatternHash);
  },

  /** Enrolment step 1 is done when a recovery question is saved. */
  hasRecovery() {
    const r = read(KEY.recovery, null);
    return !!(r && r.question && r.answerHash);
  },

  // ---- PIN -------------------------------------------------------------
  validatePin(pin) {
    if (!isValidPin(pin)) return { ok: false, error: 'PIN must be exactly 6 digits.' };
    if (isWeakPin(pin)) {
      return { ok: false, error: 'That PIN is too easy to guess. Avoid 123456 / 111111.' };
    }
    return { ok: true };
  },

  async setPin(pin) {
    const check = this.validatePin(pin);
    if (!check.ok) return check;

    const creds = this.getCredentials();
    creds.pinHash = await CredentialCrypto.hash(pin);
    creds.updatedAt = Date.now();
    write(KEY.credentials, creds);
    return { ok: true };
  },

  async verifyPin(pin) {
    const { pinHash } = this.getCredentials();
    if (!pinHash || !isValidPin(pin || '')) return false;
    return CredentialCrypto.verify(pin, pinHash);
  },

  async clearPin() {
    const creds = this.getCredentials();
    delete creds.pinHash;
    creds.updatedAt = Date.now();
    write(KEY.credentials, creds);
  },

  // ---- Pattern ---------------------------------------------------------
  validatePattern(seq) {
    if (!isValidPattern(seq)) {
      return {
        ok: false,
        error: 'Connect at least 4 dots without lifting your finger or reusing one.'
      };
    }
    if (isWeakPattern(seq)) {
      return { ok: false, error: 'That pattern is a straight line — add a turn.' };
    }
    return { ok: true };
  },

  async setPattern(seq) {
    const check = this.validatePattern(seq);
    if (!check.ok) return check;

    const creds = this.getCredentials();
    creds.patternHash = await CredentialCrypto.hash(patternSecret(seq));
    creds.updatedAt = Date.now();
    write(KEY.credentials, creds);
    return { ok: true };
  },

  async verifyPattern(seq) {
    const { patternHash } = this.getCredentials();
    if (!patternHash || !Array.isArray(seq) || seq.length < 4) return false;
    return CredentialCrypto.verify(patternSecret(seq), patternHash);
  },

  async clearPattern() {
    const creds = this.getCredentials();
    delete creds.patternHash;
    creds.updatedAt = Date.now();
    write(KEY.credentials, creds);
  },

  // ---- Decoy credentials ----------------------------------------------
  // A decoy PIN/pattern is checked alongside the real one. It unlocks a FAKE
  // home screen with dummy apps and hides real data (see app.js decoy mode).
  async setDecoyPin(pin) {
    const check = this.validatePin(pin);
    if (!check.ok) return check;

    const ok = await this.verifyPin(pin);
    const creds = this.getCredentials();
    if (ok) {
      // Using the real PIN as the decoy defeats the purpose.
      return { ok: false, error: 'The decoy PIN must differ from your real PIN.' };
    }
    creds.decoyPinHash = await CredentialCrypto.hash(pin);
    creds.updatedAt = Date.now();
    write(KEY.credentials, creds);
    return { ok: true };
  },

  async setDecoyPattern(seq) {
    const check = this.validatePattern(seq);
    if (!check.ok) return check;

    const same = await this.verifyPattern(seq);
    if (same) return { ok: false, error: 'The decoy pattern must differ from your real one.' };

    const creds = this.getCredentials();
    creds.decoyPatternHash = await CredentialCrypto.hash(patternSecret(seq));
    creds.updatedAt = Date.now();
    write(KEY.credentials, creds);
    return { ok: true };
  },

  async clearDecoy() {
    const creds = this.getCredentials();
    delete creds.decoyPinHash;
    delete creds.decoyPatternHash;
    creds.updatedAt = Date.now();
    write(KEY.credentials, creds);
    write(KEY.decoy, { enabled: false });
  },

  /**
   * Decide whether a PIN unlocks normally, opens the decoy, or fails.
   * @returns {'real'|'decoy'|'invalid'}
   */
  async classifyPin(pin) {
    const c = this.getCredentials();
    if (!isValidPin(pin || '')) return 'invalid';
    // Check real first so a decoy equal to the real PIN can never win.
    if (c.pinHash && (await CredentialCrypto.verify(pin, c.pinHash))) return 'real';
    if (c.decoyPinHash && (await CredentialCrypto.verify(pin, c.decoyPinHash))) return 'decoy';
    return 'invalid';
  },

  /** @returns {'real'|'decoy'|'invalid'} */
  async classifyPattern(seq) {
    const c = this.getCredentials();
    if (!isValidPattern(seq)) return 'invalid';
    const secret = patternSecret(seq);
    if (c.patternHash && (await CredentialCrypto.verify(secret, c.patternHash))) return 'real';
    if (c.decoyPatternHash && (await CredentialCrypto.verify(secret, c.decoyPatternHash))) return 'decoy';
    return 'invalid';
  },

  // ---- Recovery question ----------------------------------------------
  async setRecovery(question, answer) {
    const q = (question || '').trim();
    const a = (answer || '').trim();
    if (q.length < 4) return { ok: false, error: 'Choose a security question.' };
    if (a.length < 3) return { ok: false, error: 'The answer must be at least 3 characters.' };

    const answerHash = await CredentialCrypto.hash(a.toLowerCase(), { pepper: true });
    write(KEY.recovery, { question: q, answerHash, createdAt: Date.now() });
    return { ok: true };
  },

  getRecoveryQuestion() {
    return read(KEY.recovery, null)?.question || null;
  },

  async verifyRecoveryAnswer(answer) {
    const rec = read(KEY.recovery, null);
    if (!rec || !rec.answerHash) return false;
    if (!answer || !answer.trim()) return false;
    return CredentialCrypto.verify(answer.trim().toLowerCase(), rec.answerHash, { pepper: true });
  },

  clearRecovery() {
    write(KEY.recovery, null);
  },

  // ---- Reset -----------------------------------------------------------
  async resetAll() {
    write(KEY.credentials, {});
    write(KEY.recovery, null);
    write(KEY.decoy, { enabled: false });
    return { ok: true };
  },

  // Exposed for tests
  _internals: { isValidPin, isWeakPin, isValidPattern, isWeakPattern, intermediates }
};

export default CredentialService;

// ============================================================================
// crypto.js — Credential hashing (Web Crypto, no dependencies)
// ----------------------------------------------------------------------------
// Every local credential (PIN, pattern, decoy PIN/pattern, recovery answer) is
// stored ONLY as a salted PBKDF2-SHA256 hash. Plaintext never touches storage.
//
// Format stored:  pbkdf2$<iterations>$<saltB64>$<hashB64>
//
// Security notes / limits (be honest about them):
//   * A 6-digit PIN has only 10^6 possibilities, so a hash stored on the device
//     can always be brute-forced offline by someone with filesystem access.
//     PBKDF2 raises the cost; it does not make a 6-digit PIN strong. The real
//     protection for the *device* is Android's own keystore-backed lock screen.
//   * The recovery answer is additionally peppered with an app constant so a
//     dumped localStorage file alone is not immediately dictionary-attackable
//     against common pet/maiden names.
//   * Comparison is constant-time to avoid trivial timing oracles.
// ============================================================================

const TE = new TextEncoder();

// 210k iterations: the OWASP 2023 recommendation for PBKDF2-SHA256. On a phone
// this costs ~100-200 ms per check, which is fine for an unlock and painful for
// a brute-force loop.
const ITERATIONS = 210000;
const KEY_BITS = 256;

// App-wide pepper for recovery answers (NOT a secret from the user's device —
// it just defeats plain rainbow tables). Change it before shipping your build.
const RECOVERY_PEPPER = 'nikloc::recovery::v1';

function toB64(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function fromB64(str) {
  const bin = atob(str);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function pbkdf2(secret, salt, iterations = ITERATIONS) {
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    TE.encode(secret),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );
  return crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    keyMaterial,
    KEY_BITS
  );
}

// Constant-time string comparison (length leak is acceptable here: hash lengths
// are fixed).
function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function randomBytes(n) {
  const bytes = new Uint8Array(n);
  crypto.getRandomValues(bytes);
  return bytes;
}

export const CredentialCrypto = {
  /**
   * Hash a secret into a self-describing string safe to persist.
   * @param {string} secret      plaintext (PIN, pattern signature, answer…)
   * @param {object} [opts]
   * @param {boolean} [opts.pepper] add the recovery pepper (answers only)
   */
  async hash(secret, { pepper = false } = {}) {
    if (!secret || typeof secret !== 'string') throw new Error('Secret must be a non-empty string');
    const salt = randomBytes(16);
    const material = pepper ? `${RECOVERY_PEPPER}|${secret}` : secret;
    const bits = await pbkdf2(material, salt);
    return `pbkdf2$${ITERATIONS}$${toB64(salt)}$${toB64(bits)}`;
  },

  /** Verify a secret against a stored hash. Never throws on a wrong secret. */
  async verify(secret, stored, { pepper = false } = {}) {
    if (!stored || typeof stored !== 'string') return false;
    const parts = stored.split('$');
    if (parts.length !== 4 || parts[0] !== 'pbkdf2') return false;

    const iterations = parseInt(parts[1], 10);
    if (!Number.isFinite(iterations) || iterations < 1000) return false;

    try {
      const salt = fromB64(parts[2]);
      const material = pepper ? `${RECOVERY_PEPPER}|${secret}` : secret;
      const bits = await pbkdf2(material, salt, iterations);
      return timingSafeEqual(toB64(bits), parts[3]);
    } catch (e) {
      console.warn('[crypto] verify failed', e);
      return false;
    }
  },

  /** Random identifier for credential records. */
  randomId(prefix = 'cred') {
    return `${prefix}-${toB64(randomBytes(9)).replace(/[^a-zA-Z0-9]/g, '').slice(0, 10)}`;
  }
};

export default CredentialCrypto;

// ============================================================================
// command-router.js — Map a spoken phrase to an action
// ----------------------------------------------------------------------------
// Given a transcript, decide what the user wants:
//   - "fake call" / "call me"             -> { action: 'fakecall' }
//   - "forgot pin" / "reset pin"          -> { action: 'recover' }
//   - "unlock" / "open device"            -> { action: 'unlock' }
//   - "open <protected app>" / its command -> { action: 'launch', app }
//   - fallback                             -> { action: 'unknown' }
//
// Matching is fuzzy (normalized similarity) so casual speech still routes.
//
// SECURITY NOTE: routing is NOT authorization. Anything that unlocks the device
// or opens a protected app must still pass speaker verification
// (VoiceService.verify) — app.js does that before acting on a route.
// ============================================================================

import { similarity, normalizeText } from '../utils.js';
import { AppLockService } from './applock.js';

const UNLOCK_KEYWORDS = ['unlock', 'open device', 'unlock device', 'lock off'];

// Phrases that start a fake call. Matched by plain inclusion because these are
// short, distinctive commands where fuzzy matching would cause false positives
// ("call mom" must NOT trigger a fake call).
const FAKE_CALL_PHRASES = [
  'fake call',
  'test call',
  'call me',
  'incoming call',
  'pretend call'
];

// Phrases that start the forgot-credentials recovery flow. Matched by plain
// inclusion for the same reason as fake-call phrases: "remember my pin" must
// not trigger a reset, and the phrase is short and distinctive.
const RECOVERY_PHRASES = [
  'forgot pin',
  'forgot my pin',
  'forgot the pin',
  'forgot pattern',
  'forgot my pattern',
  'forgot password',
  'forgot my password',
  'reset pin',
  'reset my pin',
  'reset the pin',
  'reset pattern',
  'reset my pattern',
  'reset password',
  'recover access',
  'password recovery',
  'pin recovery'
];

function matchesRecovery(transcript) {
  const t = normalizeText(transcript);
  return RECOVERY_PHRASES.some((p) => t === p || t.includes(p));
}

function matchesUnlock(transcript) {
  const t = normalizeText(transcript);
  return UNLOCK_KEYWORDS.some((k) => similarity(k, t) >= 0.7 || t.includes(k));
}

export const CommandRouter = {
  route(transcript) {
    const t = normalizeText(transcript);

    // Checked before app commands: "call me" must not be read as "open Gmail".
    if (FAKE_CALL_PHRASES.some((p) => t === p || t.includes(p))) {
      return { action: 'fakecall' };
    }

    // Checked before "unlock": "forgot pin" contains neither, but a longer
    // utterance could contain both.
    if (matchesRecovery(t)) {
      return { action: 'recover' };
    }

    if (matchesUnlock(t)) {
      return { action: 'unlock' };
    }

    // Protected-app commands take priority over generic "open X".
    const apps = AppLockService.list();
    let best = null;
    let bestScore = 0;
    for (const app of apps) {
      const score = similarity(app.command, t);
      if (score > bestScore) {
        bestScore = score;
        best = app;
      }
    }

    if (best && bestScore >= 0.6) {
      return { action: 'launch', app: best, score: bestScore };
    }

    // Generic "open <name>" handling.
    const openMatch = t.match(/^open\s+(.+)$/);
    if (openMatch) {
      const wanted = normalizeText(openMatch[1]);
      const byName = apps.find((a) => similarity(a.name, wanted) >= 0.7);
      if (byName) return { action: 'launch', app: byName, score: 1 };
    }

    return { action: 'unknown', transcript: t };
  }
};

export default CommandRouter;

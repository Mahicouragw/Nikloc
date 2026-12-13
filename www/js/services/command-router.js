// ============================================================================
// command-router.js — Map a spoken phrase to an action
// ----------------------------------------------------------------------------
// Given a transcript, decide what the user wants:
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

function matchesUnlock(transcript) {
  const t = normalizeText(transcript);
  return UNLOCK_KEYWORDS.some((k) => similarity(k, t) >= 0.7 || t.includes(k));
}

export const CommandRouter = {
  route(transcript) {
    const t = normalizeText(transcript);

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

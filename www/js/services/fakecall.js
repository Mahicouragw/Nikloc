// ============================================================================
// fakecall.js — Realistic incoming-call screen on demand
// ----------------------------------------------------------------------------
// Social-safety feature: a convincing way to excuse yourself from an
// uncomfortable situation without explaining anything.
//
// What makes it believable: the screen takes over the whole app (and, natively,
// is shown over the lockscreen), uses the platform ringtone through the same
// native player the alarm uses, vibrates with the ring pattern, and runs a real
// call timer after you "answer".
//
// Deliberate limits:
//   * It cannot be a true OS-level call. The OS owns the call UI; we render an
//     in-app full-screen surface. Natively we set showWhenLocked so it appears
//     above the lockscreen, which is what a bystander actually sees.
//   * It is NOT silent about being fake in the code: the UI is clearly badged
//     as a demo call in the app's own settings, and the ring stops by itself.
// ============================================================================

import { CONFIG } from '../config.js';
import { Storage } from '../storage.js';
import { getPlugin, callPlugin, isNativePlatform } from '../capacitor.js';

const state = {
  active: false,
  connected: false,
  startedAt: 0,
  timer: null,
  ringTimer: null,
  callTimer: null
};

const RINGERS = [
  'Mom',
  'Dad',
  'Alex',
  'Priya',
  'Sam',
  'Work — Manager',
  'Dr. Rao Clinic',
  'Cab driver'
];

function fmtDuration(ms) {
  const total = Math.floor(ms / 1000);
  const mm = String(Math.floor(total / 60)).padStart(2, '0');
  const ss = String(total % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

function emit(type, detail) {
  try {
    window.dispatchEvent(new CustomEvent(type, { detail }));
  } catch (e) {
    console.warn('[fakecall] emit failed', e);
  }
}

async function ring(kind = 'ring', vibrate = true) {
  if (isNativePlatform() && getPlugin('Nikloc')) {
    const res = await callPlugin('Nikloc', 'startAlarm', {
      kind,
      forceMaxVolume: false, // a fake call should not blast at full volume
      vibrate
    });
    return res.ok;
  }
  // Browser fallback: short audible cue so the flow is demonstrable.
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return false;
    state._ctx = state._ctx || new Ctx();
    const ctx = state._ctx;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = 440;
    gain.gain.value = 0.05;
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    state._osc = osc;
    return true;
  } catch {
    return false;
  }
}

async function stopRing() {
  if (state._osc) {
    try { state._osc.stop(); } catch {}
    state._osc = null;
  }
  if (isNativePlatform() && getPlugin('Nikloc')) {
    await callPlugin('Nikloc', 'stopAlarm');
  }
}

export const FakeCallService = {
  // ---- Settings --------------------------------------------------------
  getSettings() {
    return Storage.getFakeCall();
  },

  setSettings(patch) {
    return Storage.setFakeCall(patch);
  },

  randomCaller() {
    const configured = this.getSettings().callerName;
    if (configured && configured.trim()) return configured.trim();
    return RINGERS[Math.floor(Math.random() * RINGERS.length)];
  },

  // ---- Lifecycle -------------------------------------------------------
  /**
   * Screen an incoming fake call.
   * @param {object} [opts]
   * @param {string} [opts.callerName]
   * @param {number} [opts.delaySeconds] 0 = immediately
   * @param {boolean} [opts.overLockscreen] native: show above the lockscreen
   */
  async start({ callerName, delaySeconds, overLockscreen = true } = {}) {
    if (state.active) return { ok: false, error: 'A fake call is already in progress.' };

    const settings = this.getSettings();
    const delay = delaySeconds != null
      ? Math.max(0, delaySeconds)
      : (settings.delaySeconds != null ? settings.delaySeconds : CONFIG.fakeCallDefaultDelay);
    const caller = callerName || this.randomCaller();

    emit('nikloc:fakecall-pending', { caller, delay });

    if (delay > 0) {
      await new Promise((r) => setTimeout(r, delay * 1000));
    }

    state.active = true;
    state.connected = false;
    state.startedAt = Date.now();

    if (overLockscreen && isNativePlatform() && getPlugin('Nikloc')) {
      // Bring the app to the front over the keyguard so a bystander sees the
      // call screen rather than the lockscreen.
      await callPlugin('Nikloc', 'showFakeCallOverlay');
    }

    await ring('ring', !!settings.vibrate);

    emit('nikloc:fakecall-incoming', { caller, at: state.startedAt });

    // Ring for a limited time, then "miss" automatically (so the phone never
    // rings forever if the user walks away).
    const ringMs = Math.max(10, CONFIG.fakeCallRingSeconds) * 1000;
    state.ringTimer = setTimeout(() => {
      if (state.active && !state.connected) {
        this.end('missed');
      }
    }, ringMs);

    return { ok: true, caller, delay };
  },

  /** Answer the call and start a live duration counter. */
  async answer() {
    if (!state.active) return { ok: false, error: 'No incoming call.' };

    await stopRing();
    if (state.ringTimer) clearTimeout(state.ringTimer);

    state.connected = true;
    state.connectedAt = Date.now();

    state.timer = setInterval(() => {
      emit('nikloc:fakecall-tick', {
        duration: fmtDuration(Date.now() - state.connectedAt),
        seconds: Math.floor((Date.now() - state.connectedAt) / 1000)
      });
    }, 1000);

    emit('nikloc:fakecall-answered', { at: state.connectedAt });
    return { ok: true };
  },

  /** Decline (or a "mute" that keeps the screen but silences the ringer). */
  async decline() {
    if (!state.active) return { ok: false };
    return this.end('declined');
  },

  async end(reason = 'ended') {
    await stopRing();

    if (state.ringTimer) clearTimeout(state.ringTimer);
    if (state.timer) clearInterval(state.timer);
    state.ringTimer = null;
    state.timer = null;

    const duration = state.connected && state.connectedAt
      ? Math.floor((Date.now() - state.connectedAt) / 1000)
      : 0;

    state.active = false;
    state.connected = false;
    state.startedAt = 0;
    state.connectedAt = 0;

    emit('nikloc:fakecall-end', { reason, duration });
    return { ok: true, reason, duration };
  },

  isActive() {
    return state.active;
  },

  isConnected() {
    return state.connected;
  },

  formatDuration(ms) {
    return fmtDuration(ms);
  }
};

export default FakeCallService;

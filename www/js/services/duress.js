// ============================================================================
// duress.js — Panic gesture → silent alarm → emergency alert
// ----------------------------------------------------------------------------
// One orchestrator so the "alarm" path is identical no matter what started it
// (shake sensor, dashboard button, or a decoy credential used under coercion).
//
// Flow when a panic fires:
//   1. Raise the alarm at maximum volume (native, works over silent/vibrate).
//   2. Silently send the emergency alert with a live-location link.
//   3. Keep repeating the location update until stopped.
//   4. ONLY the owner can silence it: fingerprint/face, the app PIN, or a
//      long-press on the on-screen Silence button (so a thief who grabbed the
//      phone cannot simply swipe the notification away).
//
// The reverse (silence) is deliberately stricter than the trigger.
// ============================================================================

import { CONFIG } from '../config.js';
import { Storage } from '../storage.js';
import { EmergencyService } from './emergency.js';
import { BiometricService } from './biometric.js';
import { CredentialService } from './credential.js';
import { getPlugin, callPlugin, isNativePlatform } from '../capacitor.js';

const state = {
  active: false,
  since: 0,
  source: null,
  sensorListening: false
};

function eventData(patch) {
  return { active: state.active, since: state.since, source: state.source, ...patch };
}

function dispatch(type, detail) {
  try {
    window.dispatchEvent(new CustomEvent(type, { detail }));
  } catch (e) {
    console.warn('[duress] dispatch failed', e);
  }
}

export const DuressService = {
  // ---- Trigger ---------------------------------------------------------
  /**
   * Start the full panic response.
   * @param {'shake'|'button'|'duress-credential'|'silent'} source
   * @param {object} [opts]
   * @param {boolean} [opts.notifyContacts=true]
   * @param {boolean} [opts.sound=true]
   */
  async trigger(source = 'button', opts = {}) {
    const { notifyContacts = true, sound = true } = opts;
    const settings = Storage.getDuress();

    if (state.active) {
      // Already running: just surface it again rather than stacking alarms.
      return { ok: true, alreadyActive: true };
    }

    state.active = true;
    state.since = Date.now();
    state.source = source;
    dispatch('nikloc:alarm-start', eventData({}));

    // 1) Sound (best effort — a device without audio still gets the alert).
    let alarmResult = { ok: false, skipped: true };
    if (sound && settings.alarmEnabled) {
      alarmResult = await this.startAlarm();
    }

    // 2) Silent alert, if the user armed emergency messaging.
    let alertResult = null;
    if (notifyContacts && settings.enabled && settings.shareLocation) {
      alertResult = await EmergencyService.sendAlert(
        source === 'duress-credential' ? 'duress' : 'alarm',
        source === 'duress-credential' ? 'decoy credential used' : ''
      );
      if (alertResult.contacts > 0) EmergencyService.startTracking('duress');
    } else if (notifyContacts && settings.enabled) {
      // Armed but location sharing is off: still notify, without tracking.
      alertResult = await EmergencyService.sendAlert('distress', '');
    }

    dispatch('nikloc:alarm-state', eventData({ alarm: alarmResult, alert: alertResult }));
    return { ok: true, alarm: alarmResult, alert: alertResult };
  },

  async startAlarm() {
    if (!isNativePlatform() || !getPlugin('Nikloc')) {
      // Web fallback for development: a beep via WebAudio so the flow is
      // testable in a browser. Never used on device.
      return this.webBeep();
    }
    const res = await callPlugin('Nikloc', 'startAlarm', {
      kind: 'alarm',
      forceMaxVolume: !!CONFIG.alarmForceMaxVolume,
      vibrate: true
    });
    if (res.ok) return { ok: true, warning: res.result?.warning || null };
    return { ok: false, error: res.error };
  },

  webBeep() {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return { ok: false, error: 'no audio' };
      if (!this._ctx) this._ctx = new Ctx();
      const ctx = this._ctx;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'square';
      osc.frequency.value = 880;
      gain.gain.value = 0.15;
      osc.connect(gain).connect(ctx.destination);
      osc.start();
      state._osc = osc;
      return { ok: true, method: 'web' };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  },

  // ---- Silence (owner only) -------------------------------------------
  /**
   * Stop the alarm. Requires a real verification step so a bystander/thief
   * cannot silence it. Returns { ok, method }.
   */
  async silence(method) {
    if (!state.active) return { ok: true, alreadySilent: true };

    if (method === 'biometric') {
      const res = await BiometricService.authenticateAny('Silence the Nikloc alarm');
      if (!res.ok) return { ok: false, error: 'Biometric check failed.', code: res.code };
    } else if (method === 'pin') {
      if (!CredentialService.hasPin()) {
        return { ok: false, error: 'No app PIN set — use biometrics.' };
      }
      // The caller passes the PIN; handled in app.js via silenceWithPin().
      return { ok: false, error: 'Provide the PIN.' };
    } else if (method !== 'hold') {
      return { ok: false, error: 'Verification required to silence the alarm.' };
    }

    return this.forceStop('verified');
  },

  /** Verify a PIN then stop (used by the on-screen "Silence with PIN"). */
  async silenceWithPin(pin) {
    const ok = await CredentialService.verifyPin(pin);
    if (!ok) return { ok: false, error: 'Incorrect PIN.' };
    return this.forceStop('pin');
  },

  /** Immediate stop with no checks — internal use only (destructive actions). */
  async forceStop(reason = 'internal') {
    state.active = false;
    state.since = 0;
    state.source = null;

    EmergencyService.stopTracking();

    if (state._osc) {
      try { state._osc.stop(); } catch {}
      state._osc = null;
    }
    if (isNativePlatform() && getPlugin('Nikloc')) {
      await callPlugin('Nikloc', 'stopAlarm');
    }

    dispatch('nikloc:alarm-stop', { reason });
    return { ok: true, reason };
  },

  // ---- Shake / snatch listener ----------------------------------------
  /**
   * Enable the accelerometer panic gesture.
   * Android does not let apps observe power-button presses, so a shake is the
   * gesture we can actually detect (see README "Platform limits").
   */
  async enableShakeTrigger() {
    if (state.sensorListening) return { ok: true, already: true };
    if (!isNativePlatform() || !getPlugin('Nikloc')) {
      // Browser fallback: use devicemotion when the user allowed it.
      return this.enableWebMotion();
    }

    const res = await callPlugin('Nikloc', 'startPanicDetection', {
      threshold: CONFIG.snatchThreshold,
      cooldownMs: CONFIG.snatchCooldownMs
    });
    if (!res.ok) return { ok: false, error: res.error };
    if (res.result && res.result.sensorAvailable === false) {
      return { ok: false, error: res.result.note || 'No motion sensor.' };
    }

    const plugin = getPlugin('Nikloc');
    if (plugin && typeof plugin.addListener === 'function') {
      plugin.addListener('panicTriggered', (data) => {
        this.trigger('shake').catch(() => {});
      });
    }
    state.sensorListening = true;
    return { ok: true };
  },

  async disableShakeTrigger() {
    if (isNativePlatform() && getPlugin('Nikloc')) {
      await callPlugin('Nikloc', 'stopPanicDetection');
    }
    if (state._motionHandler) {
      window.removeEventListener('devicemotion', state._motionHandler);
      state._motionHandler = null;
    }
    state.sensorListening = false;
    return { ok: true };
  },

  enableWebMotion() {
    if (typeof DeviceMotionEvent === 'undefined') {
      return { ok: false, error: 'Motion sensors unavailable in this browser.' };
    }
    let hits = 0;
    let firstHit = 0;
    state._motionHandler = (ev) => {
      const a = ev.accelerationIncludingGravity;
      if (!a) return;
      const magnitude =
        Math.sqrt((a.x || 0) ** 2 + (a.y || 0) ** 2 + (a.z || 0) ** 2) - 9.8;
      if (Math.abs(magnitude) < CONFIG.snatchThreshold) return;
      const now = Date.now();
      if (hits === 0 || now - firstHit > 2500) {
        hits = 1;
        firstHit = now;
        return;
      }
      hits++;
      if (hits >= 3) {
        hits = 0;
        this.trigger('shake').catch(() => {});
      }
    };
    window.addEventListener('devicemotion', state._motionHandler);
    state.sensorListening = true;
    return { ok: true, backend: 'devicemotion' };
  },

  // ---- State -----------------------------------------------------------
  isActive() {
    return state.active;
  },

  snapshot() {
    return { ...state };
  }
};

export default DuressService;

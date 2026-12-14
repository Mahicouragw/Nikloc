// ============================================================================
// emergency.js — Distress alerts, live location & trusted contacts
// ----------------------------------------------------------------------------
// Triggered by the panic gesture (shake), by the Dashboard "Emergency" button,
// or by a duress credential (a decoy PIN that doubles as a silent SOS).
//
// Delivery has two independent channels, because in an emergency one may fail:
//   1. HTTPS  → CONFIG.alertEndpoint (YOUR backend). Preferred: the SMS/email
//      provider key stays on the server and delivery is verifiable.
//   2. SMS    → Nikloc.sendEmergencySms(), sent from native code to numbers
//      stored in NATIVE storage (the WebView cannot choose recipients).
//
// Location: navigator.geolocation in the WebView, which maps to the Android
// location permission. If it is denied or times out we still send the alert,
// just without coordinates — an alert without a map beats no alert.
//
// PRIVACY: contacts and the last alert are stored locally only. Nothing is
// uploaded except to the endpoint you configure.
// ============================================================================

import { CONFIG } from '../config.js';
import { Storage } from '../storage.js';
import { getPlugin, callPlugin, isNativePlatform } from '../capacitor.js';

const state = {
  tracking: false,
  trackTimer: null,
  lastLocation: null,
  lastAlert: null
};

// ---------------------------------------------------------------------------
// Location
// ---------------------------------------------------------------------------
function getPosition(timeoutMs = 8000) {
  return new Promise((resolve) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      resolve({ ok: false, error: 'Geolocation unavailable' });
      return;
    }
    let settled = false;
    const done = (val) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };

    const timer = setTimeout(() => done({ ok: false, error: 'Location timed out' }), timeoutMs);

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        clearTimeout(timer);
        const location = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: Math.round(pos.coords.accuracy || 0),
          at: Date.now()
        };
        state.lastLocation = location;
        done({ ok: true, location });
      },
      (err) => {
        clearTimeout(timer);
        done({ ok: false, error: err && err.message ? err.message : 'Location denied' });
      },
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 15000 }
    );
  });
}

function mapsLink(location) {
  if (!location) return '';
  return `https://maps.google.com/?q=${location.lat},${location.lng}`;
}

// ---------------------------------------------------------------------------
// Message composition
// ---------------------------------------------------------------------------
function composeMessage({ kind, location, note }) {
  const who = Storage.getSettings().ownerName || 'Nikloc user';
  const when = new Date().toLocaleString();
  const link = mapsLink(location);

  if (kind === 'alarm') {
    return (
      `[Nikloc ALARM] ${who}: an alarm was triggered on the device at ${when}. ` +
      `Possible theft or snatch.` +
      (link ? ` Live location: ${link}` : ' Location unavailable.')
    );
  }

  if (kind === 'duress') {
    return (
      `[Nikloc SOS] ${who} needs help. The device was unlocked with the emergency ` +
      `credential at ${when}.` +
      (link ? ` Location: ${link}` : ' Location unavailable.') +
      (note ? ` Note: ${note}` : '')
    );
  }

  return (
    `[Nikloc SOS] ${who} triggered an emergency alert at ${when}.` +
    (link ? ` Please check on them. Location: ${link}` : ' Please check on them.')
  );
}

// ---------------------------------------------------------------------------
// Delivery channels
// ---------------------------------------------------------------------------
async function deliverOverHttps({ contacts, location, message, kind }) {
  if (!CONFIG.alertEndpoint) {
    return { ok: false, skipped: 'no-endpoint' };
  }
  try {
    const resp = await fetch(CONFIG.alertEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // NOTE: the endpoint is YOUR backend, so it can hold the real provider key.
      body: JSON.stringify({
        contacts,
        location: location || null,
        locationUrl: mapsLink(location),
        message,
        kind,
        sentAt: new Date().toISOString()
      })
    });
    if (!resp.ok) return { ok: false, error: `endpoint ${resp.status}` };
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message || 'network' };
  }
}

async function deliverOverSms(message, kind) {
  if (!isNativePlatform() || !getPlugin('Nikloc')) {
    return { ok: false, skipped: 'native-only' };
  }
  const res = await callPlugin('Nikloc', 'sendEmergencySms', { message, kind });
  if (res.ok) return { ok: true, detail: res.result?.detail };
  return { ok: false, error: res.error || 'sms failed' };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------
export const EmergencyService = {
  // ---- Trusted contacts ------------------------------------------------
  getContacts() {
    return Storage.getTrustedContacts();
  },

  /**
   * @param {{name: string, phone: string, email?: string}} contact
   */
  addContact(contact) {
    const name = (contact.name || '').trim();
    const phone = (contact.phone || '').trim();
    if (!name) return { ok: false, error: 'Give the contact a name.' };
    // Permissive: allow +country, spaces, dashes and parentheses.
    if (!/^\+?[\d\s()-]{6,20}$/.test(phone)) {
      return { ok: false, error: 'Enter a valid phone number (digits, +, spaces).' };
    }

    const list = this.getContacts();
    if (list.some((c) => c.phone.replace(/\D/g, '') === phone.replace(/\D/g, ''))) {
      return { ok: false, error: 'That number is already a trusted contact.' };
    }

    const entry = { id: `ct-${Date.now()}`, name, phone };
    if (contact.email && contact.email.trim()) entry.email = contact.email.trim();
    list.push(entry);
    Storage.setTrustedContacts(list);
    this.syncToNative();
    return { ok: true, contact: entry };
  },

  removeContact(id) {
    const list = this.getContacts().filter((c) => c.id !== id);
    Storage.setTrustedContacts(list);
    this.syncToNative();
    return { ok: true };
  },

  /**
   * Mirror contacts + armed flag into NATIVE storage so the SMS receiver can
   * send without trusting the WebView. Called on every contact/setting change.
   */
  async syncToNative() {
    if (!isNativePlatform() || !getPlugin('Nikloc')) return { ok: false };
    const contacts = this.getContacts();
    const duress = Storage.getDuress();
    const numbers = contacts
      .map((c) => `${c.name}|${c.phone.replace(/[^\d+]/g, '')}`)
      .join('\n');

    return callPlugin('Nikloc', 'configureEmergencyContacts', {
      armed: !!duress.enabled,
      numbers
    });
  },

  // ---- Alerts ----------------------------------------------------------
  /**
   * Fire a distress alert over every configured channel.
   * @param {'distress'|'alarm'|'duress'} kind
   * @param {string} [note]
   */
  async sendAlert(kind = 'distress', note = '') {
    const contacts = this.getContacts();
    const geo = await getPosition();
    const location = geo.ok ? geo.location : null;
    const message = composeMessage({ kind, location, note });

    const results = {
      contacts: contacts.length,
      location,
      message,
      https: await deliverOverHttps({ contacts, location, message, kind }),
      sms: await deliverOverSms(message, kind)
    };

    const delivered = results.https.ok || results.sms.ok;
    const event = {
      kind,
      at: Date.now(),
      delivered,
      contacts: contacts.length,
      location,
      results
    };
    state.lastAlert = event;
    Storage.setLastAlarm(event);
    return event;
  },

  /**
   * Start repeating the alert while the panic is active (live location link).
   * Stops automatically after 15 minutes as a runaway guard.
   */
  startTracking(kind = 'distress') {
    if (state.tracking) return;
    state.tracking = true;
    const period = Math.max(10, CONFIG.emergencyTrackSeconds) * 1000;
    const startedAt = Date.now();

    const tick = async () => {
      if (!state.tracking) return;
      if (Date.now() - startedAt > 15 * 60 * 1000) {
        this.stopTracking();
        return;
      }
      await this.sendAlert(kind, 'live tracking update');
      if (state.tracking) {
        state.trackTimer = setTimeout(tick, period);
      }
    };

    tick();
  },

  stopTracking() {
    state.tracking = false;
    if (state.trackTimer) clearTimeout(state.trackTimer);
    state.trackTimer = null;
  },

  isTracking() {
    return state.tracking;
  },

  lastAlert() {
    return state.lastAlert || Storage.getLastAlarm();
  },

  lastLocation() {
    return state.lastLocation;
  },

  // ---- Duress settings -------------------------------------------------
  getSettings() {
    return Storage.getDuress();
  },

  setSettings(patch) {
    const merged = Storage.setDuress(patch);
    // Keep the native armed flag in sync (SMS may only be sent when armed).
    this.syncToNative();
    return merged;
  },

  /** Human-readable warning shown before enabling emergency messaging. */
  consentText() {
    return (
      'Emergency mode lets Nikloc send an SMS with a location link to your ' +
      'trusted contacts when you shake the phone 3 times or use the emergency ' +
      'credential. It needs SMS and location permission.'
    );
  }
};

export default EmergencyService;

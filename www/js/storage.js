// ============================================================================
// storage.js — Persistent settings store (localStorage backed)
// ----------------------------------------------------------------------------
// Central place for all persisted state: voice profiles, voice-lock toggle,
// protected apps, command routing, biometric preferences, and failure counters.
// Everything is namespaced under "nikloc." so it is easy to clear.
// ============================================================================

const NS = 'nikloc';

const KEY = {
  voiceProfiles: `${NS}.voiceProfiles`,   // array of enrolled voice profiles
  voiceLockEnabled: `${NS}.voiceLockEnabled`,
  protectedApps: `${NS}.protectedApps`,   // array of {name, packageName, command}
  biometrics: `${NS}.biometrics`,         // { fingerprint, face, deviceCredential }
  screenLockEnabled: `${NS}.screenLockEnabled`,
  voiceFailures: `${NS}.voiceFailures`,    // consecutive failure counter
  credentialFailures: `${NS}.credentialFailures`, // PIN/pattern failure counter
  settings: `${NS}.settings`,              // misc user settings
  trustedContacts: `${NS}.trustedContacts`,// emergency/distress recipients
  duress: `${NS}.duress`,                  // panic trigger + alarm settings
  alarm: `${NS}.alarm`,                    // last alarm event (for the UI banner)
  fakecall: `${NS}.fakecall`               // fake-call preferences
};

function read(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (raw == null) return fallback;
    return JSON.parse(raw);
  } catch (e) {
    console.warn(`[storage] read failed for ${key}`, e);
    return fallback;
  }
}

function write(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (e) {
    console.warn(`[storage] write failed for ${key}`, e);
    return false;
  }
}

export const Storage = {
  // ---- Voice profiles -----------------------------------------------------
  getVoiceProfiles() {
    return read(KEY.voiceProfiles, []);
  },
  setVoiceProfiles(profiles) {
    return write(KEY.voiceProfiles, profiles);
  },
  addVoiceProfile(profile) {
    const list = this.getVoiceProfiles();
    list.push(profile);
    this.setVoiceProfiles(list);
    return profile;
  },
  removeVoiceProfile(id) {
    const list = this.getVoiceProfiles().filter((p) => p.id !== id);
    this.setVoiceProfiles(list);
  },

  // ---- Voice lock toggle --------------------------------------------------
  isVoiceLockEnabled() {
    return read(KEY.voiceLockEnabled, false);
  },
  setVoiceLockEnabled(v) {
    return write(KEY.voiceLockEnabled, !!v);
  },

  // ---- Protected apps -----------------------------------------------------
  getProtectedApps() {
    return read(KEY.protectedApps, []);
  },
  setProtectedApps(apps) {
    return write(KEY.protectedApps, apps);
  },

  // ---- Biometric preferences ---------------------------------------------
  getBiometrics() {
    return read(KEY.biometrics, {});
  },
  setBiometrics(b) {
    return write(KEY.biometrics, b);
  },

  // ---- Screen lock --------------------------------------------------------
  isScreenLockEnabled() {
    return read(KEY.screenLockEnabled, false);
  },
  setScreenLockEnabled(v) {
    return write(KEY.screenLockEnabled, !!v);
  },

  // ---- Voice failure counter (anti-bruteforce) ---------------------------
  getVoiceFailures() {
    return read(KEY.voiceFailures, 0);
  },
  setVoiceFailures(n) {
    return write(KEY.voiceFailures, n);
  },
  resetVoiceFailures() {
    return write(KEY.voiceFailures, 0);
  },

  // ---- Credential failure counter (PIN / pattern) ------------------------
  getCredentialFailures() {
    return read(KEY.credentialFailures, 0);
  },
  setCredentialFailures(n) {
    return write(KEY.credentialFailures, n);
  },
  resetCredentialFailures() {
    return write(KEY.credentialFailures, 0);
  },

  // ---- Trusted contacts (emergency / distress) ---------------------------
  getTrustedContacts() {
    return read(KEY.trustedContacts, []);
  },
  setTrustedContacts(list) {
    return write(KEY.trustedContacts, Array.isArray(list) ? list : []);
  },

  // ---- Duress / panic trigger + alarm settings ---------------------------
  getDuress() {
    return read(KEY.duress, {
      trigger: 'power5',
      enabled: false,
      alarmEnabled: true,
      shareLocation: true
    });
  },
  setDuress(patch) {
    const merged = { ...this.getDuress(), ...patch };
    write(KEY.duress, merged);
    return merged;
  },

  // ---- Last alarm / panic event (survives reload for the UI banner) ------
  getLastAlarm() {
    return read(KEY.alarm, null);
  },
  setLastAlarm(event) {
    return write(KEY.alarm, event);
  },
  clearLastAlarm() {
    return write(KEY.alarm, null);
  },

  // ---- Fake call preferences --------------------------------------------
  getFakeCall() {
    return read(KEY.fakecall, { callerName: 'Mom', delaySeconds: 5, vibrate: true });
  },
  setFakeCall(patch) {
    const merged = { ...this.getFakeCall(), ...patch };
    write(KEY.fakecall, merged);
    return merged;
  },

  // ---- Generic settings ---------------------------------------------------
  getSettings() {
    return read(KEY.settings, {});
  },
  setSettings(obj) {
    const merged = { ...this.getSettings(), ...obj };
    write(KEY.settings, merged);
    return merged;
  },

  // ---- Utilities ----------------------------------------------------------
  clearAll() {
    Object.values(KEY).forEach((k) => localStorage.removeItem(k));
  }
};

export default Storage;

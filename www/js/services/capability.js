// ============================================================================
// capability.js — Device capability detection
// ----------------------------------------------------------------------------
// Automatically checks what sensors/biometrics and input modes are available
// on the current device, then exposes a single `capabilities` object the UI
// uses to enable/disable (or mark "unsupported") each security option.
// ============================================================================

import { isNativePlatform, getPlugin, callPlugin } from '../capacitor.js';

export const Capabilities = {
  microphone: false,
  speechRecognition: false,
  // Which speech backend is usable: 'web' (Web Speech API), 'native' (Nikloc
  // plugin SpeechRecognizer on Android) or 'none'.
  recognizerBackend: 'none',
  biometric: {
    available: false,
    fingerprint: false,
    face: false,
    deviceCredential: false,      // PIN / pattern / password
    strongBiometry: false,
    reason: ''                    // why unavailable (for UI hint)
  },
  platform: isNativePlatform() ? 'native' : 'web',
  pluginAvailable: {
    Biometric: false,
    Nikloc: false
  }
};

// Run once at startup to populate Capabilities.
export async function detectCapabilities() {
  Capabilities.platform = isNativePlatform() ? 'native' : 'web';
  Capabilities.pluginAvailable.Biometric = getPlugin('Biometric') != null;
  Capabilities.pluginAvailable.Nikloc = getPlugin('Nikloc') != null;

  // ---- Microphone ----
  try {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      Capabilities.microphone = false;
    } else {
      // Use permissions API when available for a fast, non-intrusive check.
      if (navigator.permissions && navigator.permissions.query) {
        try {
          const st = await navigator.permissions.query({ name: 'microphone' });
          Capabilities.microphone = st.state !== 'denied';
        } catch {
          // Some browsers throw for 'microphone' permission query; fall through.
          Capabilities.microphone = true; // assume present until used
        }
      } else {
        Capabilities.microphone = true;
      }
    }
  } catch {
    Capabilities.microphone = false;
  }

  // ---- Speech recognition (command parsing & passphrase capture) ----
  // Android WebViews do NOT implement the Web Speech API, so native builds use
  // the Nikloc plugin's SpeechRecognizer bridge instead. Either backend counts.
  const webSpeech =
    typeof window !== 'undefined' &&
    ('SpeechRecognition' in window || 'webkitSpeechRecognition' in window);
  const nik = getPlugin('Nikloc');
  const nativeSpeech =
    isNativePlatform() && !!(nik && typeof nik.startSpeechRecognition === 'function');

  if (webSpeech) Capabilities.recognizerBackend = 'web';
  else if (nativeSpeech) Capabilities.recognizerBackend = 'native';
  else Capabilities.recognizerBackend = 'none';

  // Voice needs a microphone AND a recognizer; on Android the RECORD_AUDIO
  // permission is requested lazily by the plugin, so we treat the native
  // platform as microphone-capable here.
  Capabilities.speechRecognition = webSpeech || nativeSpeech;
  if (nativeSpeech) Capabilities.microphone = true;

  // ---- Biometric (fingerprint / face / device credential) ----
  await detectBiometrics();

  return Capabilities;
}

async function detectBiometrics() {
  // Prefer the official @capacitor/biometric plugin; fall back to our Nikloc
  // plugin's checkBiometry() (AndroidX Biometric API).
  const providerName = getPlugin('Biometric') ? 'Biometric' : (getPlugin('Nikloc') ? 'Nikloc' : null);
  if (!providerName) {
    Capabilities.biometric.available = false;
    Capabilities.biometric.reason = 'Biometric plugin not loaded (running in browser?)';
    return;
  }

  const res = await callPlugin(providerName, 'checkBiometry');
  if (!res.ok) {
    Capabilities.biometric.available = false;
    Capabilities.biometric.reason = res.error || 'Biometric check failed';
    return;
  }
  const info = res.result || {};
  Capabilities.biometric.available = !!info.isAvailable;
  Capabilities.biometric.reason = info.reason || '';
  Capabilities.biometric.strongBiometry = !!info.strongBiometry;
  Capabilities.biometric.deviceCredential = !!info.hasDeviceCredential;

  // Determine which biometric modality the device exposes.
  const types = [].concat(info.biometryTypes || []).map((t) => String(t).toLowerCase());
  if (info.biometryType) types.push(String(info.biometryType).toLowerCase());

  const faceKeywords = ['face', 'facial', 'iris'];
  const fpKeywords = ['fingerprint', 'touch', 'thumb'];

  // If the API reports a specific type, trust it; otherwise allow both as
  // "supported" when strong biometry is available (conservative default).
  const hasFace = types.some((t) => faceKeywords.some((k) => t.includes(k)));
  const hasFp = types.some((t) => fpKeywords.some((k) => t.includes(k)));

  if (hasFace) Capabilities.biometric.face = true;
  if (hasFp) Capabilities.biometric.fingerprint = true;
  if (!hasFace && !hasFp && info.isAvailable) {
    // Unknown modality — expose both so the UI can offer them; the actual
    // prompt on device will use whatever the hardware supports.
    Capabilities.biometric.face = true;
    Capabilities.biometric.fingerprint = true;
  }
}

// Convenience predicate used across the UI.
export function isSupported(key) {
  switch (key) {
    case 'voice':
      return Capabilities.microphone && Capabilities.speechRecognition;
    case 'fingerprint':
      return Capabilities.biometric.available && Capabilities.biometric.fingerprint;
    case 'face':
      return Capabilities.biometric.available && Capabilities.biometric.face;
    case 'screen':
      // Screen lock works via device credential prompt even without biometrics.
      return Capabilities.biometric.deviceCredential || Capabilities.biometric.available;
    case 'app':
      // App launching needs the Nikloc native plugin (launchApp). On web we
      // provide a graceful fallback, so mark supported but note plugin state.
      return true;
    default:
      return false;
  }
}

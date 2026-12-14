// ============================================================================
// config.js — Runtime configuration for Nikloc
// ----------------------------------------------------------------------------
// All tunable values live here. Secrets (voice API key, etc.) should NOT be
// hard-coded. They are injected at build time from ".env" into
// window.__NIKLOC_ENV__ (see scripts/build.mjs), and can also be overridden by
// a <meta name="nikloc-config" content='{...}'> tag in index.html.
//
// Override order (highest priority first):
//   1. <meta name="nikloc-config"> (JSON)        — per-deployment overrides
//   2. window.__NIKLOC_ENV__                     — injected from .env at build
//   3. DEFAULT_CONFIG                           — safe built-in defaults
// ============================================================================

const DEFAULT_CONFIG = {
  // ---- Voice / speaker verification ---------------------------------------
  // Base URL of the voice verification service. Empty => local passphrase +
  // randomized liveness challenge is used (works fully offline / in browser).
  voiceApiUrl: '',
  // Optional proxy URL. RECOMMENDED in production: your own backend that
  // holds the real API key and forwards to the provider. Keeps the key off
  // the device bundle.
  voiceProxyUrl: '',
  // API key (only used when talking to the provider directly — prefer proxy).
  voiceApiKey: '',
  // Similarity/score threshold (0..1) required to treat a voice as a match.
  voiceMatchThreshold: 0.82,
  // Replay/spoof protection: require a fresh random phrase each unlock.
  voiceLivenessChallenge: true,
  // Language passed to the speech engine (BCP-47).
  speechLang: 'en-US',

  // ---- Security behaviour --------------------------------------------------
  // Minutes before the voice profile is considered "stale" and re-verification
  // of the live challenge is forced again. 0 = every unlock uses liveness.
  voiceSessionMinutes: 0,
  // Maximum number of authorized/enrolled voice profiles.
  maxVoiceProfiles: 3,
  // Hard lock-out after this many consecutive failed voice unlock attempts.
  voiceMaxFailures: 5,

  // ---- Session / in-app lock ---------------------------------------------
  // Relock the app after this many seconds of inactivity (0 = never).
  sessionLockSeconds: 120,
  // Hard lock-out for PIN/pattern after this many consecutive failures.
  credentialMaxFailures: 8,

  // ---- Emergency, decoy & alarm -----------------------------------------
  // Emergency alert delivery. Put the URL of YOUR backend here (or in .env) so
  // the SMS/email provider key never ships in the APK. Expected contract:
  //   POST {contacts:[{name,phone,email}], location:{lat,lng,accuracy},
  //         locationUrl, message, kind:'distress'|'alarm'}
  //   -> 200 {delivered:[...]}
  alertEndpoint: '',
  // Seconds between repeated location updates while a panic alert is active.
  emergencyTrackSeconds: 30,
  // Silent alarm: max out media/alarm volume even if the phone was on vibrate.
  alarmForceMaxVolume: true,
  // Shake/snatch detection sensitivity (higher = less sensitive).
  snatchThreshold: 18,
  snatchCooldownMs: 8000,

  // ---- Fake call ----------------------------------------------------------
  fakeCallDefaultDelay: 5,
  fakeCallRingSeconds: 30,

  // ---- In-app updates ------------------------------------------------------
  // Version shown in the UI when the native version cannot be read (browser).
  // Keep in sync with android/app/build.gradle versionName.
  appVersion: '1.1',
  // URL of the version manifest (version.json). Empty = update checks disabled,
  // which is the safe default: nothing is fetched until you set this.
  // The manifest must be served over HTTPS and looks like:
  //   { "version_name":"1.1.0", "version_code":2,
  //     "apk_url":"https://.../Nikloc-1.1.0.apk",
  //     "title":"...", "changelog":["..."], "force_update":false }
  updateManifestUrl: '',
  // Minutes between automatic checks while the app is open (0 = only manual).
  updateCheckMinutes: 360,
  // Ask before downloading on mobile data (Android reports the network type).
  updateWifiOnly: false,
  // How long to wait for the manifest before giving up, in milliseconds.
  updateFetchTimeoutMs: 8000,

  // ---- App Lock ------------------------------------------------------------
  // Default package names used when launching protected apps on Android.
  // (These are publicly known package ids; adjust per your installed apps.)
  knownPackages: {
    Browser: 'com.android.chrome',
    Chrome: 'com.android.chrome',
    WhatsApp: 'com.whatsapp',
    Gmail: 'com.google.android.gm',
    Maps: 'com.google.android.apps.maps',
    Camera: 'com.android.camera2',
    Settings: 'com.android.settings',
    YouTube: 'com.google.android.youtube',
    Files: 'com.android.documentsui'
  }
};

// ---- Merge helpers --------------------------------------------------------

function readMetaOverrides() {
  try {
    const meta = document.querySelector('meta[name="nikloc-config"]');
    if (meta && meta.content) return JSON.parse(meta.content);
  } catch (e) {
    console.warn('[config] failed to parse nikloc-config meta', e);
  }
  return {};
}

function deepMerge(base, override) {
  const out = Array.isArray(base) ? [...base] : { ...base };
  for (const key of Object.keys(override || {})) {
    const o = override[key];
    if (o && typeof o === 'object' && !Array.isArray(o) && base[key] && typeof base[key] === 'object') {
      out[key] = deepMerge(base[key], o);
    } else {
      out[key] = o;
    }
  }
  return out;
}

const envInjected = (typeof window !== 'undefined' && window.__NIKLOC_ENV__) || {};
const metaOverrides = (typeof document !== 'undefined' && readMetaOverrides()) || {};

export const CONFIG = deepMerge(
  deepMerge(DEFAULT_CONFIG, envInjected),
  metaOverrides
);

export default CONFIG;

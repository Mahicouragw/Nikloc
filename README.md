# 🔐 Nikloc — Multi-Layer Android Security App (Capacitor)

Nikloc is an Android security app, wrapped with **Capacitor**, that combines five
lock layers behind one clean dashboard:

| Layer | What it does | How it's implemented |
|-------|--------------|----------------------|
| 🎙️ **Voice Lock** | Speak a passphrase to unlock / open apps. Only the enrolled voice(s) match, with randomized **liveness challenges** for replay protection. | `www/js/services/voice.js` — native `SpeechRecognizer` on Android (Web Speech API in browsers) + pluggable speaker-verification API |
| 📱 **Screen Lock** | Lock the device / run a device-credential flow. | `ScreenLockService` → Nikloc plugin (`lockNow` via Device Admin; BiometricPrompt for auth) |
| 🔒 **Fingerprint Lock** | Fingerprint authentication. | AndroidX `BiometricPrompt` inside the Nikloc plugin (falls back to `@capacitor/biometric` if installed) |
| 😊 **Face Lock** | Face authentication (where supported). | AndroidX `BiometricPrompt` inside the Nikloc plugin |
| 🗂️ **App Lock** | Protect apps, then launch them only after a successful voice check. | `AppLockService` → Nikloc plugin (`listInstalledApps`, `launchApp`) |

First-time users **must register their voice** before Voice Lock can be used.
Multiple authorized voice profiles can be enrolled (toggle in Settings).

---

## 📂 Folder structure

```
Nikloc/
├── www/                      # Web frontend (the Capacitor "webDir")
│   ├── index.html            # Dashboard UI
│   ├── css/styles.css        # Styling
│   └── js/
│       ├── config.js         # Runtime config (reads .env at build time)
│       ├── storage.js        # localStorage-backed settings store
│       ├── capacitor.js      # Safe plugin access (native vs web fallback)
│       ├── utils.js          # DOM / string / similarity helpers
│       ├── app.js            # Dashboard controller (wires UI ↔ services)
│       └── services/
│           ├── capability.js # Device capability detection
│           ├── biometric.js  # Fingerprint / Face / device credential
│           ├── voice.js      # Voice recording + verification + liveness
│           ├── screenlock.js # Screen lock / auth flow
│           ├── applock.js    # Protected-app registry & launcher
│           └── command-router.js # Spoken phrase → action
│
├── plugins/nikloc-plugin/    # Custom Capacitor native plugin (Android)
│   ├── src/definitions.ts    # Type contract
│   ├── dist/index.js         # Web implementation (prebuilt)
│   └── android/              # Java: biometric prompt, speech recognition,
│                             #       app launcher, device admin / lockNow
│
├── scripts/
│   ├── build.mjs             # Injects .env → window.__NIKLOC_ENV__
│   └── serve.mjs             # Local static dev server
│
├── android/                  # Capacitor Android project (COMMITTED — ready to build)
├── docs/SETUP.md             # Full setup & APK build guide
├── .github/workflows/        # CI for build readiness
├── capacitor.config.json     # Capacitor app config
├── package.json
└── .env.example              # Copy to .env and fill secrets
```

---

## 🚀 Quick start

> Requires **Node 22+**, **JDK 21** and the **Android SDK (API 36)** — Android
> Studio bundles all three. The `android/` project is already committed, so no
> `cap add android` step is needed. The web app runs in any modern browser.

```bash
# 1. Install dependencies (includes the local Nikloc plugin)
npm install

# 2. (Optional) configure voice verification API key
cp .env.example .env
#   edit .env — leave blank to use the offline passphrase + liveness matcher

# 3. Build (injects .env into the bundle)
npm run build

# 4. Sync web assets + native plugins into ./android
npx cap sync android

# 5. Build the APK straight from the CLI ...
npm run android:build          # -> android/app/build/outputs/apk/debug/app-debug.apk

#    ... or open Android Studio instead:
npx cap open android
#   then: Build > Build Bundle(s) / APK(s) > Build APK
```

To preview the **web UI** on desktop:

```bash
npm run serve      # http://localhost:5173
```

---

## 🔑 Where to plug in API keys / native permissions

- **Voice verification API key** → `NIKLOC_VOICE_API_URL` / `NIKLOC_VOICE_API_KEY`
  (or better, `NIKLOC_VOICE_PROXY_URL`) in `.env` — consumed by
  `www/js/config.js` and `www/js/services/voice.js`. See
  [docs/SETUP.md §Voice verification](docs/SETUP.md) for provider wiring.
- **Android permissions** → `android/app/src/main/AndroidManifest.xml`
  (`INTERNET`, `RECORD_AUDIO`, `MODIFY_AUDIO_SETTINGS`, optional feature flags)
  and the Device Admin receiver declared in
  `plugins/nikloc-plugin/android/src/main/AndroidManifest.xml`.
- **Device Admin** → enable in system settings for Screen Lock (the app guides
  the user via `openDeviceAdminSettings()`).

---

## 🧠 Security notes

- Voice Lock uses a **randomized liveness challenge** each attempt (replay/spoof
  protection): a random passphrase (when several are enrolled) or a random
  numeric nonce appended to the passphrase.
- A **brute-force guard** locks voice unlock after `NIKLOC_VOICE_MAX_FAILURES`
  (default 5) consecutive failures.
- True *speaker* verification (not just passphrase text matching) requires a
  backend/provider — wire `NIKLOC_VOICE_PROXY_URL` so the API key never ships
  in the app bundle.
- A recognised spoken command is **not** authorisation: every protected-app
  launch and device unlock still runs the speaker/liveness check first
  (`verifySpeakerForProtectedApp` in `www/js/app.js`).
- The client **cannot** truly hide secrets; always proxy provider calls through
  your own backend for production.

See [`docs/SETUP.md`](docs/SETUP.md) for the complete guide.

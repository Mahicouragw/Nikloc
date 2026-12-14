# 🔐 Nikloc — Multi-Layer Android Security App (Capacitor)

[![Build & Publish APK](https://github.com/Mahicouragw/Nikloc/actions/workflows/build-android.yml/badge.svg)](https://github.com/Mahicouragw/Nikloc/actions/workflows/build-android.yml)

> ### ⬇️ [Download the latest APK](https://github.com/Mahicouragw/Nikloc/releases/latest/download/latest.apk)
>
> **`https://github.com/Mahicouragw/Nikloc/releases/latest/download/latest.apk`**
>
> One permanent link. Every push to `main` rebuilds the APK and replaces the
> `latest.apk` asset, so the URL never changes — just share it once.
> Manifest: [`/releases/latest/download/version.json`](https://github.com/Mahicouragw/Nikloc/releases/latest/download/version.json)
> · Checksum: [`latest.apk.sha256`](https://github.com/Mahicouragw/Nikloc/releases/latest/download/latest.apk.sha256)

Nikloc is an Android security app, wrapped with **Capacitor**, that combines five
lock layers behind one clean dashboard:

| Layer | What it does | How it's implemented |
|-------|--------------|----------------------|
| 🎙️ **Voice Lock** | Speak a passphrase to unlock / open apps. Only the enrolled voice(s) match, with randomized **liveness challenges** for replay protection. | `www/js/services/voice.js` — native `SpeechRecognizer` on Android (Web Speech API in browsers) + pluggable speaker-verification API |
| 📱 **Screen Lock** | Lock the device / run a device-credential flow. | `ScreenLockService` → Nikloc plugin (`lockNow` via Device Admin; BiometricPrompt for auth) |
| 🔒 **Fingerprint Lock** | Fingerprint authentication. | AndroidX `BiometricPrompt` inside the Nikloc plugin (falls back to `@capacitor/biometric` if installed) |
| 😊 **Face Lock** | Face authentication (where supported). | AndroidX `BiometricPrompt` inside the Nikloc plugin |
| 🗂️ **App Lock** | Protect apps, then launch them only after a successful voice check. | `AppLockService` → Nikloc plugin (`listInstalledApps`, `launchApp`) |
| 🔢 **PIN & Pattern** | A 6-digit PIN and/or a drawn pattern lock the app *and* every protected app. | `CredentialService` + `LockGate` (PBKDF2 hashes) |
| 🎭 **Decoy Mode** | A second PIN/pattern opens a fake home screen with dummy apps. | `classifyPin()` → decoy branch |
| 🆘 **Emergency & Alarm** | Panic trigger → max-volume alarm + live-location alert to trusted contacts. | `DuressService`, `EmergencyService`, native SMS |
| 📞 **Fake Call** | A realistic incoming-call screen to exit risky situations — by button, from the lock screen, or by saying "fake call". | `FakeCallService` + native ring/overlay |
| 🔑 **Recovery** | Forgot PIN/pattern: say **“forgot pin”** (or tap *Forgot credentials?*) → confirm with the security question, the current pattern, or fingerprint/face → set a new PIN/pattern. | `RecoveryService` + `LockScreen` |
| ⬆️ **Self-cleaning updates** | Checks a `version.json` over HTTPS, downloads the new APK into the app's private cache, opens the system installer, and deletes every trace afterwards. | `Updater` + native `NiklocUpdater` (FileProvider → package installer) |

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
│       ├── lockscreen.js      # PIN pad + pattern canvas + forgot flow
│       ├── update-ui.js      # Update card + modal wiring
│       └── services/
│           ├── capability.js # Device capability detection
│           ├── biometric.js  # Fingerprint / Face / device credential
│           ├── voice.js      # Voice recording + verification + liveness
│           ├── screenlock.js # Screen lock / auth flow
│           ├── applock.js    # Protected-app registry & launcher
│           ├── command-router.js # Spoken phrase → action
│           ├── crypto.js     # PBKDF2 hashing for all credentials
│           ├── credential.js # PIN / pattern / decoy / recovery storage
│           ├── lockgate.js   # Session lock state (single choke point)
│           ├── recovery.js   # Forgot-PIN flow + attempt lockout
│           ├── emergency.js  # Trusted contacts, location, alert delivery
│           ├── duress.js     # Panic trigger → alarm → alert
│           └── fakecall.js   # Fake incoming-call lifecycle
│
├── plugins/nikloc-plugin/    # Custom Capacitor native plugin (Android)
│   ├── src/definitions.ts    # Type contract
│   ├── dist/index.js         # Web implementation (prebuilt)
│   └── android/              # Java: biometric prompt, speech recognition,
│                             #       app launcher, device admin, alarm player,
│                             #       panic (shake) sensor, emergency SMS,
│                             #       self-cleaning APK downloader
│
├── scripts/
│   ├── build.mjs             # Injects .env → window.__NIKLOC_ENV__
│   └── serve.mjs             # Local static dev server
│
├── android/                  # Capacitor Android project (COMMITTED — ready to build)
├── docs/SETUP.md             # Full setup & APK build guide
├── docs/version.json         # Sample update manifest (copy + edit)
├── .github/workflows/        # CI for build readiness
├── capacitor.config.json     # Capacitor app config
├── package.json
├── tests/                    # jsdom suites (`npm test`)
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

To run the security smoke tests (headless, ~20s):

```bash
npm test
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
- **In-app updates** → `NIKLOC_UPDATE_MANIFEST_URL` (HTTPS `version.json`),
  `NIKLOC_UPDATE_CHECK_MINUTES`, `NIKLOC_UPDATE_WIFI_ONLY` in `.env`. Leave the
  URL empty to disable updates and hide the card entirely. See
  [docs/SETUP.md §9](docs/SETUP.md).

---

## 🔓 How unlocking works

There is exactly **one** lock state, and one place that changes it
(`www/js/services/lockgate.js`). Every unlock method produces the same result:

| Method | Unlocks the app | Unlocks protected apps | Notes |
|--------|:-:|:-:|---|
| 6-digit PIN | ✅ | ✅ | Checked before the decoy PIN |
| Drawn pattern | ✅ | ✅ | Android "pass-through" rule applied |
| Fingerprint / face | ✅ | ✅ | AndroidX `BiometricPrompt` |
| Voice passphrase | ✅ | ✅ | Requires an enrolled profile + liveness challenge |
| Device credential | ✅ | ✅ | PIN/pattern/password via the OS prompt |

The lock screen appears **when a protected app is opened** (or on "Lock App") —
not on every launch. Any configured method unlocks it, and the protected app
then opens automatically. Only the methods you actually configured are shown:
no PIN → no PIN tab, no pattern → no pattern tab, no voice profile → no mic key,
no usable biometrics → no biometric button.

The session **relocks** after `sessionLockSeconds` (default 120) of inactivity,
on "Lock App", and on a wrong-credential lockout.

While the lock screen is up, **the Back button / back gesture (including
TalkBack's back) is blocked natively** by `MainActivity` (`OnBackPressedCallback`),
the system bars are hidden, and — with the **Hard lock** setting (default on) —
the app also enters screen-pinning/lock-task mode so the **notification shade
and Home/Recents are blocked**. Android confirms screen pinning once unless
Nikloc is provisioned as Device Owner; the pinning gesture (hold Back +
Overview) is the only way out without unlocking. See *Platform limits* below.

Decoy PIN/pattern → `LockGate.grant('decoy')`: the dashboard is wiped and hidden,
a fake home screen is shown, and **no** protected app can be opened.

Safety actions (fake call, emergency alert) remain available **while locked** —
that is when they are needed — and neither reveals protected data nor unlocks
anything.

## 🧠 Security notes

- Voice Lock uses a **randomized liveness challenge** each attempt (replay/spoof
  protection): a random passphrase (when several are enrolled) or a random
  numeric nonce appended to the passphrase.
- A **brute-force guard** locks voice unlock after `NIKLOC_VOICE_MAX_FAILURES`
  (default 5) consecutive failures; PIN/pattern lock out after
  `NIKLOC_CREDENTIAL_MAX_FAILURES` (default 8).
- True *speaker* verification (not just passphrase text matching) requires a
  backend/provider — wire `NIKLOC_VOICE_PROXY_URL` so the API key never ships
  in the app bundle.
- A recognised spoken command is **not** authorisation: every protected-app
  launch and device unlock still runs the speaker/liveness check first
  (`verifySpeakerForProtectedApp` in `www/js/app.js`).
- PINs, patterns, decoy credentials and recovery answers are stored **only** as
  salted PBKDF2-SHA256 hashes (210k iterations). Plaintext is never persisted.
  A 6-digit PIN still has just 10^6 possibilities, so a device with filesystem
  access can always brute-force the *local* hash — the Android lock screen
  (keystore-backed) remains the real device boundary.
- The decoy PIN/pattern is checked **after** the real one, so a decoy can never
  shadow the real credential, and a decoy session can never open a protected app.
- **Updates** are HTTPS-only (enforced in JS *and* Java), refuse any manifest
  whose `version_code` is **lower** than the installed build (no rollback), and
  never download without an explicit tap. Even a hostile manifest cannot replace
  the app: Android itself rejects an APK signed with a different key.

## ⬇️ Download the APK

Every push to `main` builds the APK on GitHub Actions and republishes it to one
rolling release, so this link **never changes** — it always serves the newest
build:

**https://github.com/Mahicouragw/Nikloc/releases/latest/download/latest.apk**

```
APK        → https://github.com/Mahicouragw/Nikloc/releases/latest/download/latest.apk
manifest   → https://github.com/Mahicouragw/Nikloc/releases/latest/download/version.json
checksum   → https://github.com/Mahicouragw/Nikloc/releases/latest/download/latest.apk.sha256
```

Because the published `version.json` points at that same permanent `latest.apk`,
every installed copy can update itself. Every build is signed with the same
committed identity ([`release/`](release/README.md)), so updates install over
older versions. See [docs/SETUP.md §9](docs/SETUP.md) for the release checklist.

> **Installing on a device:** the current build is release-signed
> (certificate `14CAB370…92A8`). If you installed an earlier **debug-signed**
> build, uninstall it once — Android rejects a differently-signed APK over an
> existing app. After that, every future `latest.apk` updates in place, because
> all of them share this one key.

## ⬆️ Updating the app without a store

Nikloc can update itself and **cleans up after itself** — no `update(1).apk`
pile-ups, no files left in shared storage:

```
version.json  ──HTTPS──►  compare version_code  ──►  cacheDir/updates/update.apk
                                                        │  (always overwritten)
                                                        ▼
                                       FileProvider ──► Android package installer
                                                        │
                                     next app start ──► cache wiped
```

| Guarantee | How |
|-----------|-----|
| One file, always overwritten | destination is hard-coded to `cache/updates/update.apk` |
| Private, never external storage | `cacheDir` only; `file_paths.xml` exposes just `updates/` |
| Interrupted downloads can't be installed | written to `.part`, renamed on success only |
| Nothing survives a restart | `cleanup()` runs in the plugin's `load()` on every app start |
| No clutter after a failure/cancel | cleanup runs on every error, cancel, and failed install |
| No silent installs | the OS installer always asks the user to confirm |

Setup (build → host → point `.env` at the manifest) is documented step by step
in [docs/SETUP.md §9](docs/SETUP.md); [`docs/version.json`](docs/version.json) is
a ready-to-edit sample manifest.

## ⚠️ Platform limits (read before promising these features to users)

Two of the requested features are **not achievable by a normal Android app**.
Nikloc does the closest thing that actually works and says so in the UI:

| Requested | Reality | What Nikloc does instead |
|-----------|---------|--------------------------|
| **Power button pressed 3–5×** as a secret trigger | Android exposes **no API** to observe power-button presses. An AccessibilityService cannot see the power menu either, and apps cannot block it. | **Shake/snatch gesture** (accelerometer) triggers the same panic flow: 3 sharp hits → alarm + alert. Also a hold-to-send Emergency button. |
| **Block power-off / airplane mode from the lock screen** | Requires an OEM/enterprise MDM policy. `DevicePolicyManager` cannot disable the power menu or quick settings tiles for a normal app. | `enforceQuickLock()` sets the maximum screen-off timeout (needs Device Admin) so the device re-locks in 15s, and Settings shows the honest posture (device secure? admin active?). |
| **Block the notification shade + Back while locked** | Back can be blocked outright (`OnBackPressedCallback`). The shade can only be blocked *system-enforced* in lock-task mode, which needs Device Owner / an allowlisting DPC. A normal app can only hide the bars (best effort) or enter screen pinning, which Android gates behind a user confirmation and which the user can leave with the pin gesture. | Native `setLockedState()` blocks Back/back-gesture and hides the system bars; **Hard lock** (default on) also enters lock-task/screen pinning so the shade is unreachable — and the app exits it automatically before launching a protected app. Settings reports the real state. |
| **Alarm at max volume over silent/vibrate** | Works, with one caveat: if the phone is in Do Not Disturb **and** DND access is denied, Android blocks volume/mute changes. | Alarm plays on `STREAM_ALARM` (audible over muted media), raises + unmutes that stream when permitted, restores the old volume on stop, and surfaces a warning when policy blocks it. |
| **Emergency SMS that survives app-closure from the lock screen** | `SpeechRecognizer`/sensors are throttled in the background; a WebView app is suspended. | The alert fires while the app is running (which is when the panic gesture was detected), and the HTTPS channel repeats location updates for 15 minutes. A `BroadcastReceiver` performs the SMS send itself. |

If you need true power-menu blocking, that requires device-owner (MDM) mode —
see "Enterprise / kiosk mode" in [`docs/SETUP.md`](docs/SETUP.md).

See [`docs/SETUP.md`](docs/SETUP.md) for the complete guide.

# Nikloc — Complete Setup & Build Guide

This document walks from a fresh clone to a signed release APK. It assumes
**Node 22+**, **JDK 21** and **Android Studio with SDK 36** are installed on your
build machine (Capacitor 8 / AGP 8.13 / Gradle 8.14 toolchain).

---

## 1. Install & configure

```bash
git clone <your-repo-url> Nikloc && cd Nikloc
npm install
cp .env.example .env        # edit as needed
npm run build               # injects .env into www/index.html
```

### Environment variables (`.env`)

| Variable | Meaning |
|----------|---------|
| `NIKLOC_VOICE_API_URL` | Direct base URL of a speaker-verification provider. |
| `NIKLOC_VOICE_API_KEY` | Provider key. **Avoid in production** — use the proxy instead. |
| `NIKLOC_VOICE_PROXY_URL` | Your own backend that holds the key and forwards to the provider. **Recommended.** |
| `NIKLOC_VOICE_MATCH_THRESHOLD` | Score (0–1) required to treat a voice as a match. Default `0.82`. |
| `NIKLOC_VOICE_LIVENESS_CHALLENGE` | `true` → randomized challenge each attempt. Default `true`. |
| `NIKLOC_SPEECH_LANG` | BCP-47 language for the speech engine. Default `en-US`. |
| `NIKLOC_ALERT_ENDPOINT` | **Your** backend that sends the emergency SMS/email. Recommended over native SMS (provider key stays server-side). |
| `NIKLOC_EMERGENCY_TRACK_SECONDS` | Seconds between live-location updates while a panic alert is active. Default `30`. |

> If both `*_API_URL` and `*_PROXY_URL` are empty, the app works **fully
> offline** using local passphrase matching + liveness challenge.

---

## 2. Sync the Android project

`android/` **is committed**, so you do not need `cap add android`. Just sync the
web assets and plugin wiring:

```bash
npm run build           # web assets -> www/ (with env injected)
npx cap sync android    # copies www/ + registers native plugins
```

`cap sync` reads `@nikloc/plugin` from `package.json` (a local
`file:plugins/nikloc-plugin` dependency), adds it to
`android/capacitor.settings.gradle`, and registers the `Nikloc` native plugin:

```
Found 2 Capacitor plugins for android:
  @capacitor/haptics, @nikloc/plugin
```

> Deleting `android/`? Regenerate it with `npx cap add android` (or
> `npm run cap:add:android`) and re-apply the permission block from §3 — the
> manifest is committed, so keep a copy.

---

## 3. Android permissions & manifest

Open `android/app/src/main/AndroidManifest.xml` and ensure these are present:

```xml
<!-- Microphone for voice registration + voice unlock -->
<uses-permission android:name="android.permission.RECORD_AUDIO" />
<uses-permission android:name="android.permission.MODIFY_AUDIO_SETTINGS" />

<!-- Optional hardware: keeps the app installable on devices lacking them -->
<uses-feature android:name="android.hardware.microphone" android:required="false" />
<uses-feature android:name="android.hardware.fingerprint" android:required="false" />

<!-- In-app updates: launching the package installer (Android 8.0+).
     Declaring it is NOT enough - the user must also enable
     "Install unknown apps" for com.nikloc.app (see section 9). -->
<uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES" />

<!-- Android 11+ package visibility -->
<queries>
    <!-- Native speech recognition service (voice commands on Android) -->
    <intent><action android:name="android.speech.RecognitionService" /></intent>
    <!-- Installed-app picker in the App Lock manager -->
    <intent>
        <action android:name="android.intent.action.MAIN" />
        <category android:name="android.intent.category.LAUNCHER" />
    </intent>
</queries>
```

`INTERNET` is already declared. **No** `USE_BIOMETRIC` permission is needed for
the bundled implementation: the plugin uses `androidx.biometric`, which declares
it transitively and merges it into the final manifest.

### Permissions requested at runtime

| Permission | Requested when | Handled by |
|------------|----------------|------------|
| `RECORD_AUDIO` | First voice registration / voice command | `Nikloc.startSpeechRecognition` (Capacitor permission alias `microphone`); Capacitor's WebChromeClient also grants mic capture to the WebView for the audio-recording blob |
| Biometric / device credential | Face Lock, Fingerprint Lock, Screen Lock | AndroidX `BiometricPrompt` (no runtime permission on API 28+) |
| Device Admin | Screen Lock `lockNow()`, quick-lock policy | `NiklocDeviceAdminReceiver` (user enables it in system settings) |
| `SEND_SMS` | Only when the user arms Emergency mode | `Nikloc.sendEmergencySms` → `NiklocSmsReceiver` |
| `ACCESS_FINE_LOCATION` | Emergency live-location link | `EmergencyService.sendAlert()` |
| `VIBRATE` | Alarm / fake-call vibration | native alarm player |
| `REQUEST_INSTALL_PACKAGES` | Only when the user taps Install on an update | `Nikloc.installUpdate()` + the per-app "Install unknown apps" toggle (section 9) |

The `FileProvider` used to hand the update APK to the installer is declared in
`android/app/src/main/AndroidManifest.xml` with authority `${applicationId}.fileprovider`,
and only exposes `cacheDir/updates/` (`res/xml/file_paths.xml`).

The **Device Admin** receiver for Screen Lock lives in the plugin's
`AndroidManifest.xml` (`NiklocDeviceAdminReceiver`) and needs no extra manifest
edits in your app.

---

## 4. Enable Screen Lock (Device Admin)

`lockScreen()` calls `DevicePolicyManager.lockNow()`, which **requires** Nikloc
to be an active Device Admin. The app guides the user:

1. User taps **Screen Lock** → if not admin, the plugin rejects with a clear message.
2. The app can call `Nikloc.openDeviceAdminSettings()` to open
   *Settings → Security → Device admin apps → Nikloc*.
3. After enabling, `lockScreen()` works.

Until enabled, Screen Lock gracefully falls back to a biometric / device-credential prompt.

---

## 5. Build the APK / App Bundle

### Debug APK (fast, self-signed by the SDK)

```bash
npm run build && npx cap sync android
cd android && ./gradlew assembleDebug
# output: android/app/build/outputs/apk/debug/app-debug.apk
```

Or from the repo root: `npm run android:build`.

> Requires `JAVA_HOME` pointing at **JDK 21** and the Android SDK with
> `platforms;android-36` + `build-tools;36.0.0` installed
> (`sdkmanager "platforms;android-36" "build-tools;36.0.0"`).

### Release (signed) APK / AAB

Create a signing key (once):

```bash
keytool -genkey -v -keystore nikloc-release.keystore \
  -alias nikloc -keyalg RSA -keysize 2048 -validity 10000
```

Point Gradle at it via `android/gradle.properties` (git-ignored):

```properties
NIKLOC_RELEASE_STORE_FILE=nikloc-release.keystore
NIKLOC_RELEASE_STORE_PASSWORD=***
NIKLOC_RELEASE_KEY_ALIAS=nikloc
NIKLOC_RELEASE_KEY_PASSWORD=***
```

And in `android/app/build.gradle` under `android { signingConfigs { release { ... } } }`:

```groovy
release {
    storeFile file(System.getenv("NIKLOC_RELEASE_STORE_FILE") ?: NIKLOC_RELEASE_STORE_FILE)
    storePassword NIKLOC_RELEASE_STORE_PASSWORD
    keyAlias NIKLOC_RELEASE_KEY_ALIAS
    keyPassword NIKLOC_RELEASE_KEY_PASSWORD
}
buildTypes.release.signingConfig = signingConfigs.release
```

Then:

```bash
cd android && ./gradlew assembleRelease      # APK
cd android && ./gradlew bundleRelease        # AAB (for Play Store)
```

> For **GitHub Actions** automated builds, store the keystore as a base64
> secret and decode it in the workflow (see `.github/workflows/build-android.yml`).

---

## 6. Wiring a voice verification provider

`www/js/services/voice.js` already handles the full local flow (record →
transcribe → passphrase match → liveness). To add **true speaker verification**:

1. Implement an endpoint `POST /verify` that accepts `{ audio, phrase, profileId }`
   and returns `{ score }` (0–1) from your provider (Azure Speaker Recognition,
   AWS Voice ID, AssemblyAI, etc.).
2. Set `NIKLOC_VOICE_PROXY_URL=https://your-backend/verify`.
3. The service sends the audio blob + expected phrase, combines the provider
   score with the local text-match score, and applies `NIKLOC_VOICE_MATCH_THRESHOLD`.

The key is sent **only** to your proxy, never embedded in the app.

---

## 7. PIN, pattern, decoy & recovery

### Where the credentials live
`www/js/services/credential.js` keeps everything under `nikloc.credentials` and
`nikloc.recovery` in `localStorage` as **hashes only** (see `crypto.js`):

```
nikloc.credentials = { pinHash, patternHash, decoyPinHash, decoyPatternHash }
nikloc.recovery    = { question, answerHash }
```

### Rules enforced in code
| Rule | Where |
|------|-------|
| PIN must be exactly 6 digits | `validatePin()` |
| `123456`, `111111`, `121212` rejected | `isWeakPin()` |
| Pattern needs ≥4 dots, no repeats, no straight line | `validatePattern()` |
| Crossing an unvisited dot auto-selects it (Android behaviour) | `lockscreen.js` → `addPatternDot()` |
| Decoy must differ from the real credential | `setDecoyPin()` / `setDecoyPattern()` |
| Real credential is always checked before the decoy | `classifyPin()` / `classifyPattern()` |
| 8 failures → throttled | `LockGate.isThrottled()` |
| Every protected action requires an unlocked session | `LockGate.requireUnlocked()` |

### Decoy behaviour
Using the decoy PIN/pattern sets `LockGate.isDecoy()` and shows
`#decoy-home` (dummy apps only). While in a decoy session:
`launchProtectedApp()` refuses, `renderAppList()` renders nothing, and no toast
reveals that a decoy was used. If Emergency mode is armed the app sends a
`duress` alert **silently**.

### Forgot credentials
1. Lock screen → **Forgot credentials?** (or say **“forgot pin”** / **“reset pin”**;
   the lock screen mic key and the voice-command bar both route to it).
2. Confirm it is you with any configured gate: the security question
   (case-insensitive, peppered hash), the **current pattern** (decoy refused), or
   a **fingerprint/face/device-credential** prompt.
3. Wrong answers: 5 → 15-minute lockout; after 3, biometrics are required first.
4. Verified → set a new 6-digit PIN or draw a new pattern.
5. Resets clear the credential/voice failure counters and are logged in Settings.

### Lock screen behaviour
- The lock screen appears when a **protected app is opened** (or on *Lock App*),
  not on every launch. Only configured methods are shown.
- While locked, **Back/back-gesture is blocked natively** and the system bars are
  hidden. **Hard lock** (Settings, default on) also uses screen pinning /
  lock-task so the notification shade and Home/Recents are blocked; Android asks
  to confirm pinning once unless Nikloc is **Device Owner** (then it is silent).
  The plugin leaves lock-task automatically before launching a protected app.

---

## 8. Emergency alerts, silent alarm & fake call

### Delivery channels
1. **HTTPS** → `NIKLOC_ALERT_ENDPOINT` (recommended). Expected contract:

```http
POST /your-endpoint
{
  "contacts": [{ "name": "Priya", "phone": "+919876543210" }],
  "location": { "lat": 17.38, "lng": 78.48, "accuracy": 12, "at": 1700000000000 },
  "locationUrl": "https://maps.google.com/?q=17.38,78.48",
  "message": "[Nikloc SOS] …",
  "kind": "distress|alarm|duress",
  "sentAt": "2026-12-13T…"
}
```

Return `200 {"delivered":["Priya"]}`. Keep the SMS/email provider key here.

2. **Native SMS** → `Nikloc.sendEmergencySms()`. Recipients are written to
   native `SharedPreferences` by `configureEmergencyContacts()`, **never** passed
   from the WebView at send time.

### Panic trigger
| Path | How |
|------|-----|
| Shake / snatch | 3 acceleration spikes in 2.5 s (`PanicSensor`) |
| Dashboard | Hold **Emergency Alert** for 1 s |
| Decoy credential | Silent `duress` alert when Emergency mode is armed |

### Silencing
The alarm stops only after `BiometricService.authenticateAny()` succeeds, or via
`DuressService.silenceWithPin(pin)`. The on-screen button requires a hold.

### Volume behaviour
`NiklocAlarmPlayer` plays on `STREAM_ALARM` for alarms and `STREAM_RING` for the
fake call, raises + unmutes the stream when `forceMaxVolume` is set, and restores
the previous volume on stop. DND policy can still block it; the plugin returns a
`warning` instead of silently failing.

---

## 9. In-app APK updates (self-cleaning)

### Permanent download link (no extra setup)

Every push to `main` (or to an `arena/**` branch) builds the APK on GitHub
Actions and **replaces** the assets of a single rolling release tagged
`latest`. That gives you links that never change:

| Purpose | Permanent URL |
|---------|---------------|
| **Download the newest APK** | `https://github.com/Mahicouragw/Nikloc/releases/latest/download/latest.apk` |
| Update manifest (read by the app) | `https://github.com/Mahicouragw/Nikloc/releases/latest/download/version.json` |
| Checksum | `https://github.com/Mahicouragw/Nikloc/releases/latest/download/latest.apk.sha256` |

* `/releases/latest/download/<asset>` always resolves to the newest release, so
  the URL stays valid even though the build behind it changes.
* The workflow writes `version.json` itself: `apk_url` is the permanent
  `latest.apk` link above, so **every published APK updates itself** with no
  configuration. `version_name` / `version_code` are read from
  `android/app/build.gradle`.
* `latest.apk` is overwritten with `--clobber` on each run — the release keeps
  exactly one APK asset, so no version pile-up.
* Pull requests build and run the tests but never publish.
* Older builds stay in the Actions "Artifacts" tab (30 days) if you need one.

**Signing — one key, reused forever.** Every build is signed with the committed
identity in [`release/`](../release/README.md) (`nikloc-release.keystore` +
`signing.properties`). On the first run the CI generates it with `keytool` and
commits it back; every later build reuses the same file, so updates install as
updates. The workflow verifies the APK's certificate fingerprint against
`release/signing-key.sha256` on every build.

The committed key fingerprint is `14CAB370781A536973ECC89F8F7B55BA95B10B699316A3AC5E002B630ACE92A8`
(stored in `release/signing-key.sha256`); the workflow refuses to publish if the
built APK's certificate differs.

If you prefer keeping the key in GitHub secrets instead, add these (the workflow
still supports them):

```bash
# one-time, on your machine
keytool -genkey -v -keystore nikloc-release.keystore -alias nikloc \
  -keyalg RSA -keysize 2048 -validity 10000
base64 -w0 nikloc-release.keystore        # paste as NIKLOC_KEYSTORE_BASE64
```

| Secret | Value |
|--------|-------|
| `NIKLOC_KEYSTORE_BASE64` | `base64 -w0 nikloc-release.keystore` |
| `NIKLOC_KEYSTORE_PASSWORD` | keystore password |
| `NIKLOC_KEY_ALIAS` | `nikloc` |
| `NIKLOC_KEY_PASSWORD` | key password |

Without those secrets the workflow still succeeds but publishes a
**debug-signed** APK: installable, yet the key changes between runs, so in-app
updates need a manual uninstall/reinstall. Keep the keystore backed up — losing
it means the same for every user.

**Bumping a version.** Edit `android/app/build.gradle` (`versionCode` **and**
`versionName`), commit, push. The workflow republishes `latest.apk` +
`version.json`; installed apps see the higher `version_code` and offer the
update. `tests/updater.mjs` fails if `versionCode` is missing or if the web
fallback version drifts from `versionName`.

Nikloc can update itself without a store: it reads a small `version.json`,
downloads the new APK into its **private cache**, hands it to Android's package
installer, and deletes every trace afterwards.

### How the loop works

```
app start ──► NiklocUpdater.cleanup()          (native load(), always)
              │
user/auto ───► Updater.check()  ── HTTPS ──►  version.json
              │                               compare version_code
              │
              ▼  newer version?
           Updater.download() ──► cacheDir/updates/update.apk
              │                     (.part → rename, always overwritten)
              ▼
           Updater.install()  ──► FileProvider content:// ──► installer
              │
              ▼
           Android installs ──► next launch starts clean
```

### Where the files go, and why nothing piles up

| Path | Contents | Cleaned by |
|------|----------|-----------|
| `<app cacheDir>/updates/update.apk` | the downloaded payload | `cleanup()` on every app start, after a failed/cancelled download, and from the "Clean Cache" button |
| `<app cacheDir>/updates/update.apk.part` | in-flight download only | renamed on success, deleted on any error |

Rules the code enforces:

* **One file name, always overwritten.** The destination is hard-coded, so no
  `update(1).apk` / `update(2).apk` duplicates can ever appear. The server's
  `Content-Disposition` name is only logged, never used.
* **Private cache, never external storage.** No `WRITE_EXTERNAL_STORAGE`, no
  Downloads folder, no `file_paths.xml` entry outside `cache/updates/`. Android
  may also reclaim the cache under storage pressure, which is exactly right for
  a throw-away installer payload.
* **Atomic-ish writes.** The download goes to `.part` and is renamed only when
  complete, so an interrupted download cannot masquerade as a valid APK.
* **Cleanup is idempotent.** Deleting files in `cache/updates` is safe at any
  time, including twice in a row.
* **HTTPS only.** Enforced in `updater.js` *and* `NiklocUpdater.java`; a
  `http://` manifest URL or `apk_url` is rejected before any bytes are fetched.

### 1. Build the new APK

Bump **both** values in `android/app/build.gradle` — `version_code` is what the
updater compares, `version_name` is what users see:

```gradle
defaultConfig {
    versionCode 2        // must increase every release
    versionName "1.1.0"
}
```

Then build and sign it as described in §5.

> **Keep the same signing key.** Android refuses to install an APK signed with a
> different key over an existing app. Losing `nikloc-release.keystore` means
> every user must uninstall (losing local data) before updating.

### 2. Host the APK and the manifest

Any HTTPS host works. GitHub Releases is the simplest:

1. Create a release `v1.1.0` and upload `Nikloc-1.1.0.apk`.
2. Copy the asset's direct download URL
   (`https://github.com/<you>/Nikloc/releases/download/v1.1.0/Nikloc-1.1.0.apk`).
3. Publish a `version.json` (copy [`docs/version.json`](version.json)) next to it
   — raw.githubusercontent.com, GitHub Pages, Gist, S3, your own server.

```json
{
  "version_name": "1.1.0",
  "version_code": 2,
  "apk_url": "https://github.com/<you>/Nikloc/releases/download/v1.1.0/Nikloc-1.1.0.apk",
  "title": "Faster unlock",
  "changelog": ["Voice unlock is faster", "Fixed alarm volume"],
  "force_update": false,
  "min_supported_code": 1
}
```

| Field | Required | Meaning |
|-------|----------|---------|
| `version_name` | ✔ | shown to the user |
| `version_code` | ✔ | compared with the installed `versionCode` |
| `apk_url` | ✔ | must be `https://` and point at the `.apk` |
| `title` / `changelog` | – | shown in the update panel |
| `force_update` | – | `true` = the panel is not dismissible |
| `min_supported_code` | – | installed codes below this are forced to update |
| `size_bytes` / `sha256` | – | display only / manual verification |

### 3. Point the app at the manifest

```bash
# .env
NIKLOC_UPDATE_MANIFEST_URL=https://raw.githubusercontent.com/<you>/Nikloc/main/docs/version.json
NIKLOC_UPDATE_CHECK_MINUTES=360   # 0 = manual "Check for Updates" only
NIKLOC_UPDATE_WIFI_ONLY=false
```

```bash
npm run build        # injects .env into window.__NIKLOC_ENV__
npx cap sync android
```

Leave `NIKLOC_UPDATE_MANIFEST_URL` empty and the **entire update card is
hidden** — a build with no update source never shows a dead button and never
makes a network request.

### 4. Let the user grant "Install unknown apps"

Downloading needs no permission; *installing* does, on Android 8.0+. The flow is
handled for you:

1. `installUpdate()` returns `{ ok: false, code: "INSTALL_PERMISSION_REQUIRED" }`.
2. The panel shows **Allow installs**, which opens
   `Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES` for `com.nikloc.app`.
3. Returning to the app makes the button re-check and continue.

`REQUEST_INSTALL_PACKAGES` is declared in `AndroidManifest.xml`; it is necessary
but **not sufficient** — the per-app toggle above is the real gate.

### 5. Verify a download by hand (optional)

```bash
sha256sum Nikloc-1.1.0.apk                 # compare with the value you publish
curl -sI <apk_url> | grep -i content-length
```

### Testing the flow without publishing a release

* **Browser:** open the app, tap "Check for Updates". The check, the comparison
  and the changelog all work; download/install report `NOT_NATIVE` by design.
* **Device:** install version 1, then release 2 and re-check. To force the
  prompt while developing, publish a manifest whose `version_code` is higher
  than your build's.
* **Cache must be empty after a restart:** `adb shell run-as com.nikloc.app ls
  cache/updates` → `No such file or directory`. That is the cleanup working.

### Things that will make an install fail

| Symptom | Cause |
|---------|-------|
| "App not installed" | APK signed with a different key |
| "There was a problem parsing the package" | truncated download / not an APK |
| Nothing happens on Install | `Install unknown apps` still off |
| `downgrade-refused` in the panel | manifest `version_code` ≤ installed |
| `HTTP 404` | release asset renamed or the release was deleted |

---

## 10. Platform limits

See the table in the main [README](../README.md#️-platform-limits-read-before-promising-these-features-to-users).
Short version: **apps cannot observe or block the power button**, and cannot
block the power-off menu or airplane-mode tile from the lock screen. Nikloc uses
a shake gesture, a hold-to-send button, and a device-policy quick-lock instead.

### Enterprise / kiosk mode (if you truly need power-menu blocking)
1. Provision the device as **device owner** (`adb shell dpm set-device-owner
   com.nikloc.app/.NiklocDeviceAdminReceiver` on a factory-reset device).
2. Add `<device-admin>` policies you need (`force-lock`, `disable-keyguard-features`).
3. Use `DevicePolicyManager` APIs: `setKeyguardDisabledFeatures()`,
   `addUserRestriction(USER_RESTRICTION_…)`, and lock-task mode for kiosk.
This is enterprise provisioning, not a consumer Play Store app.

---

## 11. Architecture recap

```
UI (www/index.html + app.js)
        │
        ├─ CapabilityService  → checkBiometry + recognizer backend → button states
        ├─ VoiceService       → capture (native SpeechRecognizer on Android,
        │                        Web Speech API in browsers) + liveness + provider
        ├─ BiometricService   → Nikloc.authenticateBiometric (AndroidX BiometricPrompt)
        │                        or @capacitor/biometric when installed
        ├─ ScreenLockService  → Nikloc.lockScreen (Device Admin) / BiometricPrompt
        ├─ AppLockService     → Nikloc.listInstalledApps + launchApp
        ├─ CommandRouter      → transcript → unlock / launch action
        │                        (authorisation happens AFTER routing)
        ├─ LockGate           → is the session unlocked? real or decoy?
        ├─ CredentialService  → PIN / pattern / decoy / recovery hashes
        ├─ RecoveryService    → forgot-credentials flow + lockout
        ├─ EmergencyService   → contacts, location, HTTPS + native SMS
        ├─ DuressService      → panic → alarm → alert → tracking
        ├─ FakeCallService    → fake incoming call lifecycle
        └─ Updater            → version.json → HTTPS APK → private cache →
                                FileProvider → package installer → cleanup
```

### Native plugin API (`@nikloc/plugin`)

| Method | Purpose |
|--------|---------|
| `checkBiometry()` | BiometricManager availability + enrolled modality |
| `authenticateBiometric({reason, allowDeviceCredential})` | BiometricPrompt (fingerprint / face / PIN) |
| `startSpeechRecognition({lang})` | Native speech-to-text (WebView has no Web Speech API) |
| `stopSpeechRecognition()` | Abort an in-flight recognition session |
| `listInstalledApps()` | Launchable apps for the App Lock picker |
| `launchApp({packageName})` | Launch a protected app |
| `lockScreen()` / `isDeviceAdminActive()` / `openDeviceAdminSettings()` | Screen Lock via Device Admin |
| `enrollVoice({profileId, name})` | Hook for server-side voiceprint enrollment |
| `startAlarm({kind, forceMaxVolume, vibrate})` | Looping alarm/ringtone at max volume |
| `stopAlarm()` / `isAlarmPlaying()` | Stop and query the alarm |
| `startPanicDetection({threshold, cooldownMs})` | Accelerometer shake/snatch detector |
| `stopPanicDetection()` | Stop the detector |
| `configureEmergencyContacts({armed, numbers})` | Mirror contacts into **native** storage |
| `sendEmergencySms({message, kind})` | Send SMS to native-stored recipients |
| `getSecurityPosture()` | Device lock screen / admin / power-menu capabilities |
| `enforceQuickLock({timeoutSeconds})` | Device-policy maximum screen-off timeout |
| `openAppSettings()` | Open system app-details (permissions) |
| `showFakeCallOverlay()` | Bring the app over the lockscreen for a fake call |
| `getAppVersionInfo()` | Installed `versionName` / `versionCode` read from the APK |
| `getUpdateInfo()` | Version + install-permission + cache state |
| `canInstallUpdates()` | `canRequestPackageInstalls()` (Android 8+) |
| `openInstallPermissionSettings()` | System "Install unknown apps" screen |
| `downloadUpdate({url})` | HTTPS APK → `cacheDir/updates/update.apk` (progress events) |
| `installUpdate()` / `resumeInstall()` | FileProvider URI → package installer |
| `cancelUpdate()` / `cleanupUpdateCache()` | Abort + delete cached payloads |

### Notes on speech on Android

Google's `SpeechRecognizer` requires an on-device speech service (normally the
Google app). If a device has none, `startSpeechRecognition` rejects with
`NO_RECOGNIZER` and the UI reports that voice unlock is unavailable there — it
does **not** silently accept an unlock. Configure `NIKLOC_VOICE_PROXY_URL` for a
cloud fallback if you need voice on those devices.

Everything degrades gracefully: in a desktop browser (no native plugins) the
UI still renders, capability detection marks native features "unsupported", and
voice flows use the Web Speech API with web fallbacks.

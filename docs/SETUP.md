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
Found 3 Capacitor plugins for android:
  @capacitor/haptics, @capacitor/local-notifications, @nikloc/plugin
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
| Device Admin | Screen Lock `lockNow()` | `NiklocDeviceAdminReceiver` (user enables it in system settings) |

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

## 7. Architecture recap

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
        └─ CommandRouter      → transcript → unlock / launch action
                                 (authorisation happens AFTER routing)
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

### Notes on speech on Android

Google's `SpeechRecognizer` requires an on-device speech service (normally the
Google app). If a device has none, `startSpeechRecognition` rejects with
`NO_RECOGNIZER` and the UI reports that voice unlock is unavailable there — it
does **not** silently accept an unlock. Configure `NIKLOC_VOICE_PROXY_URL` for a
cloud fallback if you need voice on those devices.

Everything degrades gracefully: in a desktop browser (no native plugins) the
UI still renders, capability detection marks native features "unsupported", and
voice flows use the Web Speech API with web fallbacks.

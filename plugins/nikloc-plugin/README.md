# @nikloc/plugin (Capacitor native plugin)

Native (Android) capabilities used by the Nikloc web app that the standard
Capacitor plugins don't cover:

| Method | Purpose |
| ------ | ------- |
| `checkBiometry` | `BiometricManager` availability + enrolled modality. |
| `authenticateBiometric` | `BiometricPrompt` → fingerprint / face / device credential. |
| `startSpeechRecognition` | Native speech-to-text (Android WebViews have no Web Speech API). |
| `stopSpeechRecognition` | Abort an in-flight recognition session. |
| `listInstalledApps` | Launchable apps for the App Lock picker. |
| `launchApp` | Open a protected app by its Android package name (Intent). |
| `lockScreen` | Lock the device via `DevicePolicyManager.lockNow()`. |
| `isDeviceAdminActive` | Whether Nikloc is an active device administrator. |
| `openDeviceAdminSettings` | Open system settings to enable Device Admin. |
| `enrollVoice` | Hook for server-side voice enrollment (no-op placeholder). |

### Biometrics

Fingerprint/face/device-credential authentication uses
**AndroidX `BiometricPrompt`** (`androidx.biometric:biometric`), so no extra
third-party plugin is required. The web layer (`www/js/services/biometric.js`)
prefers `@capacitor/biometric` **if** it is installed, otherwise it calls
`Nikloc.authenticateBiometric`. Permission aliases: `microphone`
(`RECORD_AUDIO`) is declared on the plugin for voice commands.

## Screen lock & Device Admin

`lockScreen()` requires Nikloc to be an **active Device Admin**. The plugin
ships a `NiklocDeviceAdminReceiver` that requests only the `force-lock` policy.
The user enables it at: **Settings → Security → Device admin apps → Nikloc**.

If Device Admin is not active, `lockScreen()` rejects with a clear message and
the web app falls back to a biometric / device-credential prompt.

## Integration

This plugin is referenced from the app's `package.json` as a local dependency:

```json
"@nikloc/plugin": "file:plugins/nikloc-plugin"
```

After `npm install`, run `npx cap sync android` to register this module with the
`android/` project (`android/capacitor.settings.gradle` and
`android/app/capacitor.build.gradle` are generated — do not edit them by hand).
The web app accesses the plugin through `window.Capacitor.Plugins.Nikloc`
(see `www/js/services/*.js`) and degrades gracefully when it is absent, e.g. in
a desktop browser.

> **npm warning:** installing a local `file:` dependency creates a symlink, and
> npm may rename an existing `node_modules` folder inside the plugin to
> `node_modules.bak`. That folder is git-ignored and harmless — delete it.

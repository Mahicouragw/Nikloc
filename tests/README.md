# Nikloc smoke tests

Fast, headless regression tests for the security-critical flows. They load the
**real** `www/index.html` and the **real** ES modules in [jsdom](https://github.com/jsdom/jsdom)
and drive them like a user would — no device or emulator needed.

```bash
npm install     # installs jsdom
npm test        # runs every suite, exits non-zero on failure
node tests/smoke.mjs   # or run one suite
```

| Suite | What it protects |
|-------|------------------|
| `smoke.mjs` | PIN/pattern rules, hashing, decoy classification, LockGate unlock/throttle, recovery reset + lockout, real keypad entry against the DOM |
| `boot.mjs` / `boot2.mjs` | The app boots cleanly with and without credentials; booting with a credential no longer forces the lock screen (the dashboard stays visible) |
| `bypass.mjs` | Lock-bypass attempts: direct service launch while locked, voice/biometric unlocks without a profile/hardware, throttled gate rejecting the correct PIN |
| `methods.mjs` | PIN, pattern **and** fingerprint each unlock both the app and protected apps; a failed biometric stays locked |
| `decoy.mjs` | The decoy surface reveals no protected-app names, packages, voice profiles or contacts in the DOM |
| `safety.mjs` | Fake-call lifecycle and the alarm → alert flow, including that silencing without verification is refused |
| `locked_safety.mjs` | Fake call and emergency alert are usable while locked, and do not unlock anything |
| `settings.mjs` | Settings modal: safety toggles persist, contacts add/render, decoy PIN, recovery question, device-posture text, arming emergency mode |
| `router.mjs` | Spoken commands map to the right action ("fake call" is never read as an app launch) |
| `lockflow.mjs` | Lock appears when a protected app is opened (not on launch) and the app launches after unlock; only configured methods are shown; native lock hardening (`setLockedState`) is toggled; "forgot pin" routes to recovery; recovery via current pattern (decoy refused) and via biometrics |
| `updater.mjs` | Version comparison (numeric, not lexical), manifest validation, HTTPS-only URLs, **downgrade refusal**, timeout/offline/HTTP-error paths, download → install → permission detour, and that failures/cancels leave **no cached APK** |
| `update_ui.mjs` | The update card hides itself when unconfigured and fetches nothing; version/changelog render; decoy mode wipes every update element |

These are smoke tests, not proof of security. Real verification still requires a
device: biometric prompts, the SMS send, volume override under Do Not Disturb,
the speech recognizer, and the real APK download/install cannot be exercised in
jsdom.

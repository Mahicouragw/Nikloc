# Nikloc release signing identity

This folder holds the **one** signing key that signs every Nikloc APK, so that
future builds install *as updates* over older ones.

| File | What it is |
|------|------------|
| `nikloc-release.keystore` | PKCS#12 keystore, RSA 4096, alias `nikloc`, valid 10000 days |
| `signing.properties` | The store/key passwords (same, non-secret value) |
| `signing-key.sha256` | SHA-256 fingerprint of the signing certificate |

## Why this is safe to commit

An Android signing key is an *identity*, not an account password:

* It does **not** let anyone upload to your GitHub releases or access your
  GitHub account — that is controlled by your GitHub credentials.
* It does **not** let anyone silently replace your APK on GitHub — only the
  repository's CI can replace the `latest.apk` asset, and the CLI checks the
  certificate fingerprint on every build.
* Anyone *can* verify that an APK was signed by this identity (that is public
  information, printed in every build log), and anyone who takes this repo could
  sign a *different* app with the same key — but they could not publish it under
  your releases.

The usual advice ("never commit a keystore") is about **private, per-developer
or Play Store upload keys**. For a self-hosted, auto-built open-source app the
trade-off is worth it: committing the key is the only way CI can rebuild with
the same identity after each fresh runner, which is exactly what makes in-place
updates work.

## How it is used

**GitHub Actions (automatic).** The workflow runs
`.github/scripts/ensure-keystore.sh` before building. If this folder is empty
(first run) it generates the key with `keytool`, then commits it back so every
later build — and every branch — reuses the same file.

**Locally.**

```bash
cd android && ./gradlew assembleRelease
```

`android/app/build.gradle` resolves the signing config from
`release/signing.properties` (relative to this folder), so a local release
build is signed with the same key as CI.

## Rotating the key (only if you must)

Deleting/regenerating this folder changes the identity: every installed copy
will then reject the next update ("App not installed") and users have to
uninstall + reinstall. To rotate:

```bash
rm -rf release/nikloc-release.keystore release/signing.properties release/signing-key.sha256
# push — the next build regenerates and commits a fresh key
```

## Backing it up

Because it is in the repository, it is already backed up wherever the repo is
cloned. You can additionally download the two files from GitHub's file view.

#!/usr/bin/env bash
# ============================================================================
# ensure-keystore.sh — one signing key for every Nikloc build
# ----------------------------------------------------------------------------
# Problem: each CI run is a fresh machine. A randomly generated key per run
# would make every APK reject the previous one as an update ("App not
# installed" — signing key mismatch).
#
# Solution: the release identity lives in release/ at the repo root and is
# COMMITTED. This script:
#   * uses release/nikloc-release.keystore if it already exists;
#   * otherwise generates it ONCE with keytool and writes release/signing.properties;
#   * always prints the SHA-256 certificate fingerprint so every build log shows
#     which identity signed the APK.
#
# Exit codes: 0 = keystore ready, 2 = created a new one this run (caller should
# commit it), 1 = failure (e.g. keytool missing).
# ============================================================================
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
RELEASE_DIR="$ROOT/release"
KEYSTORE="$RELEASE_DIR/nikloc-release.keystore"
PROPS="$RELEASE_DIR/signing.properties"

mkdir -p "$RELEASE_DIR"

if [ -f "$KEYSTORE" ] && [ -f "$PROPS" ]; then
  echo "Reusing the committed signing key: $KEYSTORE"
  CREATED=0
else
  if ! command -v keytool >/dev/null 2>&1; then
    echo "::error::keytool not found - cannot create the signing key (needs a JDK)."
    exit 1
  fi

  # Stable, non-secret password. It is committed next to the keystore; the
  # keystore is a signing identity, not a password vault. Anyone can verify an
  # APK was signed by this key, and only this repository's CI publishes APKs.
  PASSWORD="nikloc-release-2026"

  echo "Generating a new release signing key (first run only)…"
  rm -f "$KEYSTORE"
  keytool -genkeypair \
    -keystore "$KEYSTORE" \
    -storetype PKCS12 \
    -alias nikloc \
    -keyalg RSA \
    -keysize 4096 \
    -validity 10000 \
    -storepass "$PASSWORD" \
    -keypass "$PASSWORD" \
    -dname "CN=Nikloc, OU=Mobile, O=Nikloc, L=Hyderabad, ST=Telangana, C=IN" \
    -noprompt || { echo "::error::keytool failed"; exit 1; }

  cat > "$PROPS" <<EOF
# Committed on purpose: this is the project's ONE signing identity, reused by
# every build so future APKs install as updates over older ones.
# storeFile is relative to this directory.
storeFile=nikloc-release.keystore
storePassword=$PASSWORD
keyAlias=nikloc
keyPassword=$PASSWORD
EOF
  CREATED=2
fi

# Fingerprint is public information — print it so every build log proves the
# key has not changed.
echo "Signing key fingerprint (SHA-256):"
# Normalise to uppercase hex WITHOUT colons so it compares directly with the
# "SHA-256 digest" line printed by apksigner in the workflow.
FINGERPRINT=$(keytool -list -v -keystore "$KEYSTORE" -storepass "$(grep '^storePassword=' "$PROPS" | cut -d= -f2-)" 2>/dev/null \
  | grep -m1 'SHA256:' | sed 's/.*SHA256: //' | tr -d ': ' | tr 'a-f' 'A-F')
echo "  $FINGERPRINT"
echo "$FINGERPRINT" > "$RELEASE_DIR/signing-key.sha256"

if [ -n "${GITHUB_OUTPUT:-}" ]; then
  echo "sha256=$FINGERPRINT" >> "$GITHUB_OUTPUT"
  echo "keystore=$KEYSTORE" >> "$GITHUB_OUTPUT"
fi

if [ "$CREATED" -eq 2 ]; then
  echo "A new signing key was created and will be committed."
fi
exit 0

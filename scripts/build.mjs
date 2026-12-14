// ============================================================================
// scripts/build.mjs — Inject environment configuration into the web bundle.
// ----------------------------------------------------------------------------
// Reads .env (if present) and embeds it as window.__NIKLOC_ENV__ inside
// www/index.html, replacing the <script id="nikloc-env"></script> placeholder.
// This keeps API keys / tunables out of source control while remaining
// available at runtime in the Capacitor WebView.
//
// Usage:  node scripts/build.mjs   (or `npm run build`)
// ============================================================================

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');
const envPath = resolve(root, '.env');
const indexPath = resolve(root, 'www', 'index.html');

// Tiny .env parser (KEY=VALUE, ignores comments & blanks).
function parseEnv(text) {
  const out = {};
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

function loadEnv() {
  if (!existsSync(envPath)) return {};
  try {
    return parseEnv(readFileSync(envPath, 'utf8'));
  } catch (e) {
    console.warn('[build] could not read .env:', e.message);
    return {};
  }
}

// Only forward keys the app understands (whitelist to avoid leaking other vars).
const KNOWN = [
  'NIKLOC_VOICE_API_URL',
  'NIKLOC_VOICE_API_KEY',
  'NIKLOC_VOICE_PROXY_URL',
  'NIKLOC_VOICE_MATCH_THRESHOLD',
  'NIKLOC_VOICE_LIVENESS_CHALLENGE',
  'NIKLOC_SPEECH_LANG',
  'NIKLOC_ALERT_ENDPOINT',
  'NIKLOC_EMERGENCY_TRACK_SECONDS',
  'NIKLOC_UPDATE_MANIFEST_URL',
  'NIKLOC_UPDATE_CHECK_MINUTES',
  'NIKLOC_UPDATE_WIFI_ONLY'
];

function buildEnvObject(env) {
  const obj = {};
  for (const key of KNOWN) {
    if (env[key] === undefined) continue;
    // Convert booleans / numbers where appropriate.
    if (key.endsWith('THRESHOLD')) obj.voiceMatchThreshold = Number(env[key]);
    else if (key.endsWith('CHALLENGE')) obj.voiceLivenessChallenge = env[key] === 'true' || env[key] === '1';
    else if (key === 'NIKLOC_SPEECH_LANG') obj.speechLang = env[key];
    else if (key === 'NIKLOC_VOICE_API_URL') obj.voiceApiUrl = env[key];
    else if (key === 'NIKLOC_VOICE_API_KEY') obj.voiceApiKey = env[key];
    else if (key === 'NIKLOC_VOICE_PROXY_URL') obj.voiceProxyUrl = env[key];
    else if (key === 'NIKLOC_ALERT_ENDPOINT') obj.alertEndpoint = env[key];
    else if (key === 'NIKLOC_EMERGENCY_TRACK_SECONDS') {
      obj.emergencyTrackSeconds = Number(env[key]) || 30;
    }
    else if (key === 'NIKLOC_UPDATE_MANIFEST_URL') obj.updateManifestUrl = env[key].trim();
    else if (key === 'NIKLOC_UPDATE_CHECK_MINUTES') {
      obj.updateCheckMinutes = Number(env[key]) || 0;
    }
    else if (key === 'NIKLOC_UPDATE_WIFI_ONLY') {
      obj.updateWifiOnly = env[key] === 'true' || env[key] === '1';
    }
  }
  return obj;
}

function main() {
  const env = loadEnv();
  const config = buildEnvObject(env);
  const serialized = JSON.stringify(config);

  let html = readFileSync(indexPath, 'utf8');
  const placeholder = /<script id="nikloc-env">[\s\S]*?<\/script>/;
  const replacement = `<script id="nikloc-env">window.__NIKLOC_ENV__ = ${serialized};</script>`;
  if (!placeholder.test(html)) {
    console.warn('[build] nikloc-env placeholder not found; skipping injection.');
  } else {
    html = html.replace(placeholder, replacement);
    writeFileSync(indexPath, html, 'utf8');
  }

  const keys = Object.keys(config);
  console.log(`[build] index.html prepared. Injected ${keys.length} env config key(s): ${keys.join(', ') || '(none)'}`);
  if (config.voiceApiKey) {
    console.log('[build] WARNING: a VOICE_API_KEY was injected into the client bundle. For production prefer NIKLOC_VOICE_PROXY_URL so the key stays server-side.');
  }
}

main();

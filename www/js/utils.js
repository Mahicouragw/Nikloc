// ============================================================================
// utils.js — Small shared helpers (DOM, async, formatting, security)
// ============================================================================

// ---- DOM helpers ----------------------------------------------------------
export function $(selector, root = document) {
  return root.querySelector(selector);
}
export function $$(selector, root = document) {
  return Array.from(root.querySelectorAll(selector));
}
export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'html') node.innerHTML = v;
    else if (k.startsWith('on') && typeof v === 'function') {
      node.addEventListener(k.slice(2).toLowerCase(), v);
    } else if (v != null) {
      node.setAttribute(k, v);
    }
  }
  (Array.isArray(children) ? children : [children]).forEach((c) => {
    if (c == null) return;
    node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  });
  return node;
}

// ---- Async sleep ----------------------------------------------------------
export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---- Random helpers (used for liveness challenges) ------------------------
export function randomInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}
export function pickRandom(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}
export function uid() {
  return 'id-' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

// ---- String / passphrase matching -----------------------------------------
// Normalize text for fuzzy comparison: lowercase, collapse whitespace,
// strip punctuation so spoken variations still match.
export function normalizeText(text) {
  return (text || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Levenshtein-ish similarity ratio between two normalized strings (0..1).
export function similarity(a, b) {
  const s1 = normalizeText(a);
  const s2 = normalizeText(b);
  if (!s1 && !s2) return 1;
  if (!s1 || !s2) return 0;
  const dist = levenshtein(s1, s2);
  return 1 - dist / Math.max(s1.length, s2.length);
}

function levenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const dp = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
}

// ---- Toast / status banner ------------------------------------------------
let toastTimer = null;
// ---- Haptic feedback (native only, best effort) ---------------------------
// Uses @capacitor/haptics when running on Android so security-relevant events
// (verified / rejected) are felt as well as seen. Silent no-op in a browser.
function haptic(kind) {
  const plugins = (typeof window !== 'undefined' && window.Capacitor && window.Capacitor.Plugins) || null;
  const Haptics = plugins && plugins.Haptics;
  if (!Haptics) return;
  try {
    if (kind === 'success') {
      if (Haptics.impact) Haptics.impact({ style: 'MEDIUM' });
    } else if (kind === 'error') {
      // Two short buzzes for a rejection.
      if (Haptics.vibrate) Haptics.vibrate({ duration: 220 });
    } else if (Haptics.selectionChanged) {
      Haptics.selectionChanged();
    }
  } catch {
    /* haptics are decorative — never break a flow because of them */
  }
}

export function toast(message, type = 'info', ms = 2600) {
  if (type === 'success') haptic('success');
  else if (type === 'error') haptic('error');

  const host = document.getElementById('toast-host');
  if (!host) {
    console.log(`[toast:${type}] ${message}`);
    return;
  }
  const node = el('div', { class: `toast toast--${type}`, text: message });
  host.appendChild(node);
  requestAnimationFrame(() => node.classList.add('toast--show'));
  clearTimeout(toastTimer);
  setTimeout(() => {
    node.classList.remove('toast--show');
    setTimeout(() => node.remove(), 300);
  }, ms);
}

// ---- Guard against brute-force timing ------------------------------------
export function nowMs() {
  return Date.now();
}

// ============================================================================
// lockscreen.js — The lock surface (PIN pad + pattern canvas) and decoy home
// ----------------------------------------------------------------------------
// Kept out of app.js so the dashboard controller stays readable and the lock UI
// can be reasoned about (and tested) on its own.
//
// Responsibilities
//   * Render/collect a 6-digit PIN on an accessible keypad.
//   * Render/detect a 3x3 pattern with Android's "must pass through the middle
//     dot" rule (see services/credential.js → intermediates()).
//   * Route the result through LockGate, which decides real vs decoy vs fail.
//   * Run the "Forgot credentials?" recovery flow.
//
// It never talks to storage directly — everything goes through the services.
// ============================================================================

import { $, $$, el, toast } from './utils.js';
import { LockGate } from './services/lockgate.js';
import { CredentialService, isValidPattern, intermediates } from './services/credential.js';
import { RecoveryService } from './services/recovery.js';
import { BiometricService } from './services/biometric.js';
import { getPlugin, callPlugin, isNativePlatform } from './capacitor.js';
import { Storage } from './storage.js';

const pattern = {
  seq: [],
  drawing: false,
  canvas: null,
  ctx: null,
  dotRadius: 12,
  cell: 0,
  padding: 0
};

const ui = {
  pin: '',
  mode: 'pin',
  busy: false,
  onUnlocked: null,
  onDecoy: null,
  pendingPattern: null
};

// ===========================================================================
// PIN entry
// ===========================================================================
function renderPinDots() {
  const host = $('#pin-dots');
  if (!host) return;
  host.innerHTML = '';
  host.classList.remove('pin-dots--error');
  for (let i = 0; i < 6; i++) {
    host.appendChild(el('span', { class: i < ui.pin.length ? 'filled' : '' }));
  }
}

function setLockError(message) {
  const node = $('#lock-error');
  if (node) node.textContent = message || '';
}

async function submitPin() {
  if (ui.busy) return;
  if (ui.pin.length !== 6) {
    setLockError('Enter all 6 digits.');
    return;
  }

  ui.busy = true;
  const attempt = ui.pin;
  const result = await LockGate.attempt({ pin: attempt });
  ui.busy = false;

  if (result.ok) {
    ui.pin = '';
    renderPinDots();
    handleUnlockResult(result.kind);
    return;
  }

  // Failure: shake-ish feedback and reset the dots.
  ui.pin = '';
  renderPinDots();
  const dots = $('#pin-dots');
  if (dots) {
    dots.classList.add('pin-dots--error');
    setTimeout(() => dots.classList.remove('pin-dots--error'), 600);
  }
  setLockError(result.error || 'Incorrect PIN.');
}

function pressKey(key) {
  if (key === 'del') {
    ui.pin = ui.pin.slice(0, -1);
    renderPinDots();
    return;
  }
  if (key === 'voice') {
    if (ui.onVoice) ui.onVoice();
    return;
  }
  if (!/^\d$/.test(key)) return;
  if (ui.pin.length >= 6) return;

  ui.pin += key;
  renderPinDots();
  if (ui.pin.length === 6) {
    // Small delay so the last dot is visible before we check.
    setTimeout(submitPin, 120);
  }
}

// ===========================================================================
// Pattern drawing
// ===========================================================================
function layoutPattern() {
  const canvas = pattern.canvas;
  if (!canvas) return;
  const dpr = window.devicePixelRatio || 1;
  const size = canvas.clientWidth || 280;
  canvas.width = size * dpr;
  canvas.height = size * dpr;
  pattern.ctx = canvas.getContext('2d');
  pattern.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  pattern.padding = size * 0.14;
  pattern.cell = (size - pattern.padding * 2) / 2;
  pattern.dotRadius = size * 0.045;
  drawPattern();
}

function dotCenter(index) {
  const col = index % 3;
  const row = Math.floor(index / 3);
  return {
    x: pattern.padding + col * pattern.cell,
    y: pattern.padding + row * pattern.cell
  };
}

function drawPattern(cursor) {
  const ctx = pattern.ctx;
  if (!ctx) return;
  const size = pattern.canvas.clientWidth || 280;
  ctx.clearRect(0, 0, size, size);

  // Lines between selected dots.
  if (pattern.seq.length > 1) {
    ctx.strokeStyle = 'rgba(79,140,255,0.85)';
    ctx.lineWidth = Math.max(3, size * 0.014);
    ctx.lineCap = 'round';
    ctx.beginPath();
    pattern.seq.forEach((idx, i) => {
      const { x, y } = dotCenter(idx);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    if (cursor && pattern.drawing) {
      ctx.lineTo(cursor.x, cursor.y);
    }
    ctx.stroke();
  }

  // Dots.
  for (let i = 0; i < 9; i++) {
    const { x, y } = dotCenter(i);
    const selected = pattern.seq.includes(i);
    ctx.beginPath();
    ctx.arc(x, y, selected ? pattern.dotRadius * 1.5 : pattern.dotRadius, 0, Math.PI * 2);
    ctx.fillStyle = selected ? '#4f8cff' : 'rgba(255,255,255,0.22)';
    ctx.fill();
  }
}

function canvasPoint(evt) {
  const rect = pattern.canvas.getBoundingClientRect();
  const point = evt.touches ? evt.touches[0] : evt;
  return { x: point.clientX - rect.left, y: point.clientY - rect.top };
}

function hitDot({ x, y }) {
  const tolerance = pattern.dotRadius * 2.6;
  for (let i = 0; i < 9; i++) {
    const c = dotCenter(i);
    if (Math.hypot(c.x - x, c.y - y) <= tolerance) return i;
  }
  return -1;
}

function addPatternDot(index) {
  if (index < 0) return;
  if (pattern.seq.includes(index)) return;

  const last = pattern.seq[pattern.seq.length - 1];
  if (last != null) {
    // Android behaviour: dragging from one dot to another across an unvisited
    // dot also selects the dot in between (the finger physically passes over
    // it). Auto-inserting keeps fast drags working and, more importantly,
    // guarantees that one drawn shape always maps to exactly one sequence —
    // the same rule `isValidPattern()` enforces when validating.
    const mid = intermediates(last, index);
    if (mid !== -1 && !pattern.seq.includes(mid)) {
      pattern.seq.push(mid);
    }
  }

  pattern.seq.push(index);
  drawPattern();
}

async function finishPattern() {
  pattern.drawing = false;
  const seq = pattern.seq.slice();

  if (seq.length < 4) {
    drawPattern();
    setLockError('Connect at least 4 dots.');
    setTimeout(() => {
      pattern.seq = [];
      drawPattern();
    }, 500);
    return;
  }

  // ---- Verification mode: draw the current pattern once, hand it back ----
  if (verifyMode) {
    const cb = verifyMode.onCaptured;
    verifyMode = null;
    pattern.seq = [];
    drawPattern();
    LockScreen.hide();
    if (cb) cb(seq);
    return;
  }

  // ---- Enrolment mode: capture twice, then hand back the sequence ----
  if (enrol) {
    const check = isValidPattern(seq);
    if (!check) {
      setLockError('Connect at least 4 dots without reusing one.');
      setTimeout(() => { pattern.seq = []; drawPattern(); }, 400);
      return;
    }

    if (enrol.step === 1) {
      enrol.first = seq;
      enrol.step = 2;
      setLockError('');
      toast('Now draw the same pattern again to confirm.', 'info');
      pattern.seq = [];
      drawPattern();
      return;
    }

    const same = enrol.first.length === seq.length &&
      enrol.first.every((dot, i) => dot === seq[i]);

    if (!same) {
      enrol.step = 1;
      enrol.first = null;
      setLockError('Patterns did not match. Start again.');
      pattern.seq = [];
      drawPattern();
      return;
    }

    const cb = enrol.onCaptured;
    enrol = null;
    pattern.seq = [];
    drawPattern();
    LockScreen.hide();
    if (cb) cb(seq);
    return;
  }

  if (ui.busy) return;
  ui.busy = true;
  const result = await LockGate.attempt({ pattern: seq });
  ui.busy = false;

  if (result.ok) {
    pattern.seq = [];
    drawPattern();
    handleUnlockResult(result.kind);
    return;
  }

  setLockError(result.error || 'Incorrect pattern.');
  setTimeout(() => {
    pattern.seq = [];
    drawPattern();
  }, 400);
}

function bindPatternCanvas() {
  pattern.canvas = $('#pattern-canvas');
  if (!pattern.canvas) return;

  layoutPattern();
  window.addEventListener('resize', layoutPattern);

  const start = (evt) => {
    evt.preventDefault();
    pattern.seq = [];
    pattern.drawing = true;
    setLockError('');
    const idx = hitDot(canvasPoint(evt));
    if (idx >= 0) addPatternDot(idx);
    drawPattern(canvasPoint(evt));
  };

  const move = (evt) => {
    if (!pattern.drawing) return;
    evt.preventDefault();
    const p = canvasPoint(evt);
    const idx = hitDot(p);
    if (idx >= 0) addPatternDot(idx);
    drawPattern(p);
  };

  const end = (evt) => {
    if (!pattern.drawing) return;
    if (evt && evt.cancelable) evt.preventDefault();
    finishPattern();
  };

  pattern.canvas.addEventListener('mousedown', start);
  pattern.canvas.addEventListener('mousemove', move);
  window.addEventListener('mouseup', end);
  pattern.canvas.addEventListener('touchstart', start, { passive: false });
  pattern.canvas.addEventListener('touchmove', move, { passive: false });
  pattern.canvas.addEventListener('touchend', end);

  const reset = $('#pattern-reset');
  if (reset) {
    reset.addEventListener('click', () => {
      pattern.seq = [];
      pattern.drawing = false;
      drawPattern();
      setLockError('');
    });
  }
}

// ===========================================================================
// Unlock routing
// ===========================================================================
function handleUnlockResult(kind) {
  setLockError('');
  LockScreen.hide();

  if (kind === 'decoy') {
    if (ui.onDecoy) ui.onDecoy();
    return;
  }
  if (ui.onUnlocked) ui.onUnlocked();
}

// When the lock screen is used to CAPTURE a new pattern (from Settings) it runs
// in enrolment mode instead of unlock mode: the drawing is stored, not checked.
let enrol = null;
// Verification mode: draw the CURRENT pattern once (used by recovery when the
// PIN is forgotten but the pattern is still remembered).
let verifyMode = null;

// Ask the native host to harden the UI while the lock screen is up (block the
// Back button / back gesture, hide system bars, enter lock-task when
// allowlisted). No-op in a desktop browser.
function syncNativeLock(locked) {
  try {
    if (!isNativePlatform()) return;
    const plugin = getPlugin('Nikloc');
    if (plugin && typeof plugin.setLockedState === 'function') {
      // hardLock (default ON): also enter lock-task / screen-pinning so the
      // notification shade is unreachable. Android asks for confirmation the
      // first time unless Nikloc is Device Owner; the user can turn this off
      // in Settings.
      const settings = Storage.getSettings ? Storage.getSettings() : {};
      const hardLock = locked && settings.hardLock !== false;
      callPlugin('Nikloc', 'setLockedState', { locked, hardLock }).catch(() => {});
    }
  } catch (e) {
    console.warn('[lockscreen] native lock sync failed', e);
  }
}

export const LockScreen = {
  /**
   * Show the lock screen purely to draw a pattern.
   * @param {(seq:number[])=>void} onCaptured
   */
  beginPatternCapture(onCaptured) {
    enrol = { step: 1, first: null, onCaptured };
    this.show('Draw your new pattern');
    this.setMode('pattern', true);
    setLockError('');
  },

  cancelCapture() {
    enrol = null;
    verifyMode = null;
  },

  /**
   * Show the lock screen purely to draw the CURRENT pattern (recovery gate).
   * @param {(seq:number[])=>void} onCaptured
   */
  beginPatternVerify(onCaptured) {
    verifyMode = { onCaptured };
    this.show('Draw your current pattern to confirm it is you');
    this.setMode('pattern', true);
    setLockError('');
  },

  /**
   * Wire the lock UI.
   * @param {{onUnlocked?: Function, onDecoy?: Function, onVoice?: Function}} handlers
   */
  init(handlers = {}) {
    ui.onUnlocked = handlers.onUnlocked || null;
    ui.onDecoy = handlers.onDecoy || null;
    ui.onVoice = handlers.onVoice || null;
    this.onFakeCall = handlers.onFakeCall || null;
    this.onEmergency = handlers.onEmergency || null;

    // Keypad
    $$('#pinpad .pinpad__key').forEach((btn) => {
      btn.addEventListener('click', () => pressKey(btn.dataset.key));
    });

    // Physical keyboard support (desktop testing + accessibility).
    window.addEventListener('keydown', (evt) => {
      if ($('#lockscreen').hidden) return;
      if (ui.mode !== 'pin') return;
      if (/^\d$/.test(evt.key)) pressKey(evt.key);
      else if (evt.key === 'Backspace') pressKey('del');
    });

    // Tabs
    $('#lock-tab-pin').addEventListener('click', () => this.setMode('pin'));
    $('#lock-tab-pattern').addEventListener('click', () => this.setMode('pattern'));

    bindPatternCanvas();

    // Alternate methods
    $('#lock-biometric').addEventListener('click', async () => {
      const res = await BiometricService.authenticateAny('Unlock Nikloc');
      if (res.ok) {
        LockGate.grantExternal();
        handleUnlockResult('real');
      } else if (res.code === 'USER_CANCEL') {
        setLockError('');
      } else {
        setLockError(res.error || 'Biometric unlock unavailable.');
      }
    });

    $('#lock-voice').addEventListener('click', () => {
      if (ui.onVoice) ui.onVoice();
    });

    // Forgot credentials
    const forgot = $('#lock-forgot');
    if (forgot) forgot.addEventListener('click', () => this.openRecovery());

    // Recovery gate buttons + new-pattern capture
    const recBio = $('#forgot-use-biometric');
    if (recBio) recBio.addEventListener('click', () => this._recoverWithBiometric());
    const recPat = $('#forgot-use-pattern');
    if (recPat) recPat.addEventListener('click', () => this._recoverWithPattern());
    const recSetPattern = $('#forgot-set-pattern');
    if (recSetPattern) recSetPattern.addEventListener('click', () => this._captureNewPattern());

    // Safety actions available while locked (no data is revealed by either).
    const fake = $('#lock-fakecall');
    if (fake) fake.addEventListener('click', () => this.onFakeCall && this.onFakeCall());

    const sos = $('#lock-emergency');
    if (sos) sos.addEventListener('click', () => this.onEmergency && this.onEmergency());

    this.refresh();
  },

  setMode(mode, force = false) {
    const avail = LockGate.availableMethods();
    let wanted = mode === 'pattern' ? 'pattern' : 'pin';
    // Never select a method the user has not configured — unless the screen is
    // being used to capture/verify a pattern (recovery / enrolment), where the
    // pattern panel must open even when no pattern is stored yet.
    if (!force) {
      if (wanted === 'pattern' && !avail.pattern) wanted = 'pin';
      if (wanted === 'pin' && !avail.pin) wanted = 'pattern';
    }
    ui.mode = wanted;
    const isPin = ui.mode === 'pin';

    $('#lock-panel-pin').hidden = !isPin;
    $('#lock-panel-pattern').hidden = isPin;

    $('#lock-tab-pin').classList.toggle('is-active', isPin);
    $('#lock-tab-pattern').classList.toggle('is-active', !isPin);
    $('#lock-tab-pin').setAttribute('aria-selected', String(isPin));
    $('#lock-tab-pattern').setAttribute('aria-selected', String(!isPin));

    $('#lock-sub').textContent = isPin
      ? 'Enter your 6-digit PIN'
      : 'Draw your pattern';

    setLockError('');
    if (!isPin) {
      pattern.seq = [];
      layoutPattern();
    }
  },

  /** Show the lock screen, choosing a sensible default method. */
  show(reason = '') {
    const screen = $('#lockscreen');
    if (!screen) return;

    ui.pin = '';
    pattern.seq = [];
    renderPinDots();
    setLockError(reason);
    drawPattern();

    // Default to whichever credential exists; if only a pattern is set, use it.
    const creds = CredentialService.getCredentials();
    this.setMode(creds.patternHash && !creds.pinHash ? 'pattern' : 'pin');

    // Hide every method the user has not configured so the lock screen only
    // offers what can actually unlock it.
    this.refresh();

    screen.hidden = false;
    // Harden the native UI: block Back/back-gesture + hide system bars.
    syncNativeLock(true);
    // The canvas has no layout until it is visible, so size it after showing.
    if (ui.mode === 'pattern') layoutPattern();
  },

  /**
   * Show only the unlock controls that are configured:
   *   PIN tab     -> a PIN is set
   *   Pattern tab -> a pattern is set
   *   Biometrics  -> device biometry or device credential is usable
   *   Voice       -> a voice profile is enrolled (and speech is available)
   *   Forgot      -> a recovery question exists
   * The PIN pad (and the voice key on it) is hidden when there is no PIN and
   * no pattern at all.
   */
  applyMethodVisibility() {
    const methods = LockGate.availableMethods();
    const showPin = methods.pin;
    const showPattern = methods.pattern;

    const tabPin = $('#lock-tab-pin');
    const tabPattern = $('#lock-tab-pattern');
    if (tabPin) tabPin.hidden = !showPin;
    if (tabPattern) tabPattern.hidden = !showPattern;

    // The segmented tab bar is pointless with a single configured method.
    const seg = tabPin ? tabPin.closest('.seg') : null;
    if (seg) seg.hidden = !(showPin && showPattern);

    if (!showPin && !showPattern) {
      // Credential-less setup (voice / biometric only): hide both panels.
      const panelPin = $('#lock-panel-pin');
      const panelPattern = $('#lock-panel-pattern');
      if (panelPin) panelPin.hidden = true;
      if (panelPattern) panelPattern.hidden = true;
    }

    const voiceBtn = $('#lock-voice');
    if (voiceBtn) voiceBtn.hidden = !methods.voice;

    const bioBtn = $('#lock-biometric');
    if (bioBtn) bioBtn.hidden = !methods.biometric;

    // Hide the voice key on the PIN pad when there is no voice profile.
    const voiceKey = document.querySelector('#pinpad .pinpad__key[data-key="voice"]');
    if (voiceKey) voiceKey.hidden = !methods.voice;

    // Forgot link shows whenever at least one recovery gate is usable: the
    // security question, the current pattern, or device biometrics.
    const gates = RecoveryService.availableGates();
    const forgot = $('#lock-forgot');
    if (forgot) forgot.hidden = !(gates.question || gates.pattern || gates.biometric);

    // Hide the whole alt row when neither alternate method is available.
    const alts = voiceBtn ? voiceBtn.closest('.lockscreen__alts') : null;
    if (alts) alts.hidden = !(methods.voice || methods.biometric);
  },

  hide() {
    const screen = $('#lockscreen');
    if (screen) screen.hidden = true;
    // Release the native hardening (Back button, system bars, lock task).
    syncNativeLock(false);
  },

  isVisible() {
    const screen = $('#lockscreen');
    return !!(screen && !screen.hidden);
  },

  // ---- Recovery --------------------------------------------------------
  /**
   * Open the "Forgot credentials?" flow. Identity can be proven with the
   * security question, the current pattern, or a device biometric — whichever
   * the user has configured. Works from the lock screen and from the voice
   * command "forgot pin".
   */
  openRecovery() {
    const gates = RecoveryService.availableGates();

    if (!gates.question && !gates.pattern && !gates.biometric) {
      toast('No recovery method is set up. Ask an admin to reset the app.', 'error');
      return;
    }
    if (RecoveryService.isLockedOut()) {
      const mins = Math.ceil(RecoveryService.lockoutRemainingMs() / 60000);
      toast(`Recovery locked. Try again in ${mins} minute(s).`, 'error');
      return;
    }

    const qWrap = $('#forgot-question-wrap');
    const qText = $('#forgot-question');
    if (qWrap) qWrap.hidden = !gates.question;
    if (qText && gates.question) qText.textContent = RecoveryService.getQuestion();

    const bioBtn = $('#forgot-use-biometric');
    if (bioBtn) bioBtn.hidden = !gates.biometric;
    const patBtn = $('#forgot-use-pattern');
    if (patBtn) patBtn.hidden = !gates.pattern;

    // Show the "or" hint only when there is more than one way to prove it.
    const altCount = [gates.pattern, gates.biometric].filter(Boolean).length;
    const orHint = $('#forgot-or');
    if (orHint) orHint.hidden = !gates.question || altCount === 0;

    const answer = $('#forgot-answer');
    if (answer) answer.value = '';
    $('#forgot-error').textContent = '';
    const gatesBox = $('#forgot-gates');
    if (gatesBox) gatesBox.hidden = false;
    $('#forgot-reset').hidden = true;
    $('#forgot-new-pin').value = '';
    ui.pendingPattern = null;

    // Drive the native hardening as well while the recovery modal is up: the
    // lock screen stays visible underneath and Back must remain blocked.
    const modal = $('#modal-forgot');
    if (modal) modal.hidden = false;
    syncNativeLock(true);
    if (gates.question && answer) setTimeout(() => answer.focus(), 50);
  },

  /** Reveal step 2 (choose a new credential) after a successful gate. */
  _showResetStep() {
    $('#forgot-error').textContent = '';
    const gatesBox = $('#forgot-gates');
    if (gatesBox) gatesBox.hidden = true;
    $('#forgot-reset').hidden = false;
    const qText = $('#forgot-question');
    if (qText) qText.textContent = 'Identity confirmed. Choose a new credential.';
  },

  async verifyRecovery() {
    const answer = $('#forgot-answer').value;
    const btn = $('#forgot-verify');

    btn.disabled = true;
    const res = await RecoveryService.verifyAnswer(answer);
    btn.disabled = false;

    if (!res.ok) {
      $('#forgot-error').textContent = res.error || 'Incorrect answer.';
      return;
    }

    this._showResetStep();
  },

  /** Recovery gate: device biometric / device credential. */
  async _recoverWithBiometric() {
    const btn = $('#forgot-use-biometric');
    if (btn) btn.disabled = true;
    const res = await RecoveryService.verifyBiometric('Confirm it is you to reset your PIN');
    if (btn) btn.disabled = false;

    if (!res.ok) {
      if (res.code !== 'USER_CANCEL') {
        $('#forgot-error').textContent = res.error || 'Biometric confirmation failed.';
      }
      return;
    }
    this._showResetStep();
  },

  /** Recovery gate: draw the CURRENT pattern. */
  _recoverWithPattern() {
    const err = $('#forgot-error');
    if (err) err.textContent = '';
    // Hide the modal while the pattern canvas is drawn on the lock screen.
    const modal = $('#modal-forgot');
    if (modal) modal.hidden = true;

    this.beginPatternVerify(async (seq) => {
      const res = await RecoveryService.verifyPattern(seq);
      // Re-show the lock screen; the modal sits above it.
      this.show('Draw your current pattern to confirm it is you');
      if (!res.ok) {
        toast(res.error || 'That pattern does not match.', 'error');
        // Return to the recovery modal so the user can retry or pick another gate.
        const again = $('#modal-forgot');
        if (again) again.hidden = false;
        const e = $('#forgot-error');
        if (e) e.textContent = res.error || 'That pattern does not match.';
        return;
      }
      const again = $('#modal-forgot');
      if (again) again.hidden = false;
      this._showResetStep();
    });
  },

  async saveRecoveredCredential() {
    const pin = $('#forgot-new-pin').value.trim();
    const pendingPattern = ui.pendingPattern || null;

    if (pin && !/^\d{6}$/.test(pin)) {
      $('#forgot-error').textContent = 'The new PIN must be exactly 6 digits.';
      return;
    }
    if (!pin && !pendingPattern) {
      $('#forgot-error').textContent = 'Enter a new PIN, or draw a new pattern.';
      return;
    }

    const payload = {};
    if (pin) payload.pin = pin;
    if (pendingPattern) payload.pattern = pendingPattern;

    const res = await RecoveryService.resetCredential(payload);
    if (!res.ok) {
      $('#forgot-error').textContent = res.error || 'Could not save the new credential.';
      return;
    }

    ui.pendingPattern = null;
    RecoveryService.finishVerification();
    $('#modal-forgot').hidden = true;
    // Apply the new credential's visibility on the lock screen.
    this.applyMethodVisibility();
    toast(pendingPattern && !pin ? 'Pattern updated. Unlock with your new pattern.' : 'PIN updated. Unlock with your new PIN.', 'success');
    this.refresh();
  },

  /**
   * Step 2 alternative: draw a NEW pattern (stored only when "Save" is tapped).
   * Runs as a capture on the lock screen canvas, then returns to the modal.
   */
  _captureNewPattern() {
    const err = $('#forgot-error');
    if (err) err.textContent = '';
    const modal = $('#modal-forgot');
    if (modal) modal.hidden = true;

    this.beginPatternCapture(async (seq) => {
      ui.pendingPattern = seq;
      // Show the lock screen again (it is the backdrop for the modal).
      this.show('New pattern ready — tap Save');
      const again = $('#modal-forgot');
      if (again) again.hidden = false;
      const hint = $('#forgot-error');
      if (hint) {
        hint.textContent = 'New pattern captured. Tap “Save new credential” to apply it.';
      }
    });
  },

  refresh() {
    const methods = LockGate.availableMethods();
    // If the currently selected panel is not configured any more, move to the
    // one that is (e.g. a pattern was added/removed after recovery).
    if ((ui.mode === 'pin' && !methods.pin && methods.pattern) ||
        (ui.mode === 'pattern' && !methods.pattern && methods.pin)) {
      this.setMode(methods.pattern ? 'pattern' : 'pin');
    }
    const sub = $('#lock-sub');
    if (sub && !methods.pin && !methods.pattern) {
      sub.textContent = methods.voice
        ? 'Use voice or biometrics to unlock'
        : 'Use biometrics to unlock';
    } else if (sub && methods.pin && !methods.pattern) {
      sub.textContent = 'Enter your 6-digit PIN';
    } else if (sub && !methods.pin && methods.pattern) {
      sub.textContent = 'Draw your pattern';
    }
    this.applyMethodVisibility();
  },

  // Exposed for the decoy surface and tests
  _pattern: pattern,
  _ui: ui
};

export default LockScreen;

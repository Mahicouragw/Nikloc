// ============================================================================
// app.js — Nikloc dashboard controller
// ----------------------------------------------------------------------------
// Wires the UI to the service layer. On load it detects device capabilities,
// restores saved state, and binds every button. Each security action delegates
// to its service module so behaviour stays testable and isolated.
// ============================================================================

import { CONFIG } from './config.js';
import { Storage } from './storage.js';
import { Capabilities, detectCapabilities, isSupported } from './services/capability.js';
import { BiometricService } from './services/biometric.js';
import { VoiceService } from './services/voice.js';
import { ScreenLockService } from './services/screenlock.js';
import { AppLockService } from './services/applock.js';
import { CommandRouter } from './services/command-router.js';
import { LockGate } from './services/lockgate.js';
import { CredentialService } from './services/credential.js';
import { RecoveryService } from './services/recovery.js';
import { EmergencyService } from './services/emergency.js';
import { DuressService } from './services/duress.js';
import { FakeCallService } from './services/fakecall.js';
import { LockScreen } from './lockscreen.js';
import { UpdateUI } from './update-ui.js';
import { $, $$, el, toast, uid } from './utils.js';
import { isNativePlatform, callPlugin, getPlugin } from './capacitor.js';

// ---- App-level state -------------------------------------------------------
const state = {
  profiles: [],          // enrolled voice profiles
  voiceLock: false,
  listening: false,
  abort: null,
  decoy: false,          // decoy surface is showing
  enrollingPattern: null, // pending pattern capture ('main' | 'decoy' | 'recover')
  pendingLaunch: null     // protected app waiting behind the lock screen
};

// Decoy home screen contents: harmless apps only. The real protected-app list
// is never rendered here.
const DECOY_APPS = [
  { icon: '📅', name: 'Calendar' },
  { icon: '🧮', name: 'Calculator' },
  { icon: '🌤', name: 'Weather' },
  { icon: '📝', name: 'Notes' },
  { icon: '🎵', name: 'Music' },
  { icon: '📷', name: 'Camera' },
  { icon: '🗺', name: 'Maps' },
  { icon: '⚙️', name: 'Settings' }
];

// ===========================================================================
// Bootstrap
// ===========================================================================
async function init() {
  state.profiles = Storage.getVoiceProfiles();
  state.voiceLock = Storage.isVoiceLockEnabled();

  bindStaticControls();
  bindSafetyControls();
  bindAlarmLifecycle();
  initLockScreen();
  initUpdates();
  await refreshCapabilities();
  renderAll();
  renderCredentialCard();
  renderSafetyCard();

  // Restore the panic gesture if the user has it enabled.
  if (Storage.getDuress().enabled) {
    DuressService.enableShakeTrigger().catch(() => {});
  }

  // The lock screen appears when a protected app is opened (or the user taps
  // "Lock App"), NOT on every launch: the dashboard itself holds no secrets
  // and locking at startup only got in the way. Every path that could reveal
  // or launch something protected goes through LockGate and shows the lock.
  if (state.profiles.length === 0) {
    toast('Register your voice to enable Voice Lock.', 'info');
  }

  // Auto-relock on inactivity (touch/keyboard reset the timer).
  ['pointerdown', 'keydown', 'touchstart'].forEach((evt) =>
    window.addEventListener(evt, () => LockGate.touch(), { passive: true })
  );
  // Poll for the inactivity timeout. isUnlocked() relocks internally when the
  // TTL has passed, so we remember the previous answer and react to the change.
  let wasUnlocked = LockGate.isUnlocked();
  setInterval(() => {
    if (!wasUnlocked) return;
    if (!LockGate.isUnlocked()) {
      wasUnlocked = false;
      onLocked('Session expired');
      return;
    }
    wasUnlocked = true;
  }, 5000);
}

// ===========================================================================
// In-app updates
// ===========================================================================
function initUpdates() {
  // The panel hides itself when no manifest URL is configured, and cleanup()
  // asks native to delete any APK left over from a previous interrupted run.
  try {
    UpdateUI.init();
  } catch (e) {
    console.warn('[app] update panel unavailable', e);
  }
}

// ===========================================================================
// Lock screen wiring
// ===========================================================================
function initLockScreen() {
  LockScreen.init({
    onUnlocked: () => {
      state.decoy = false;
      $('#decoy-home').hidden = true;
      $('#dashboard').hidden = false;
      toast('Unlocked.', 'success');
      renderAll();
      continuePendingLaunch();
    },
    onDecoy: () => enterDecoyMode(),
    onVoice: () => {
      voiceUnlockOrCommand().finally(() => {
        if (!LockGate.isUnlocked() && !LockScreen.isVisible()) LockScreen.show();
      });
    },
    // Both are safe while locked: they reveal no protected data and do not
    // unlock anything. The alarm/alert still requires the normal gestures.
    onFakeCall: () => startFakeCall({ immediate: true }),
    onEmergency: () => {
      // Emergency alert from the lock screen is a single tap: in a real
      // emergency a 1-second hold is a usability trap. Deliberate trade-off.
      triggerEmergency();
    }
  });

  // Forgot-credentials modal actions
  const verifyBtn = $('#forgot-verify');
  if (verifyBtn) verifyBtn.addEventListener('click', () => LockScreen.verifyRecovery());
  const saveBtn = $('#forgot-save');
  if (saveBtn) saveBtn.addEventListener('click', () => LockScreen.saveRecoveredCredential());

  LockGate.onLockStateChange(({ unlocked }) => {
    if (!unlocked) $('#dashboard').hidden = true;
    else $('#dashboard').hidden = false;
  });
}

// Called after ANY successful unlock (PIN/pattern on the lock screen, the
// biometric button, or voice): if the lock appeared because a protected app was
// opened, finish that launch now.
function continuePendingLaunch() {
  const pending = state.pendingLaunch;
  state.pendingLaunch = null;
  if (pending) launchApp(pending);
}

function onLocked(reason) {
  DuressService.stopTracking?.();
  LockGate.lock();
  $('#dashboard').hidden = true;
  LockScreen.show(reason || '');
  renderAll();
}

// ===========================================================================
// Decoy mode
// ===========================================================================
function enterDecoyMode() {
  state.decoy = true;
  // A decoy session must never resume a protected-app launch queued before it.
  state.pendingLaunch = null;

  // Hide the real dashboard AND wipe the data-bearing parts of it. Hiding is
  // not enough on its own: a decoy viewer can inspect the DOM or use
  // accessibility tools, so voice profile names, protected-app package names
  // and contact details must not be sitting in the document while the decoy
  // surface is up.
  $('#dashboard').hidden = true;
  ['#voice-badges', '#app-list', '#app-manage-list', '#cred-badges', '#safety-badges',
   '#contact-list', '#app-picker-list', '#listen-feedback',
   // Update card: version numbers and changelog reveal which build is running.
   '#update-version', '#update-note', '#update-changelog', '#update-progress-wrap']
    .forEach((sel) => {
      const node = $(sel);
      if (node) node.innerHTML = '';
    });

  $('#decoy-home').hidden = false;

  const grid = $('#decoy-grid');
  grid.innerHTML = '';
  DECOY_APPS.forEach((app) => {
    grid.appendChild(
      el('div', { class: 'decoy__app' }, [
        el('span', { text: app.icon }),
        el('span', { text: app.name })
      ])
    );
  });
  updateDecoyClock();
  setInterval(updateDecoyClock, 30000);

  // A decoy unlock is a coercion signal: never announce it, but do let the
  // owner's trusted contacts know if emergency mode is armed.
  if (EmergencyService.getSettings().enabled) {
    EmergencyService.sendAlert('duress', 'decoy credential used').catch(() => {});
  }
}

function updateDecoyClock() {
  const node = $('#decoy-clock');
  if (node) node.textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

// ===========================================================================
// Capability detection + UI reflection
// ===========================================================================
async function refreshCapabilities() {
  try {
    await detectCapabilities();
  } catch (e) {
    console.warn('[capability] detection error', e);
  }
  reflectCapabilities();
}

function reflectCapabilities() {
  const banner = $('#capability-banner');
  const dot = banner.querySelector('.dot');
  const text = $('#capability-text');

  const parts = [];
  if (isSupported('voice')) parts.push('Voice ✓');
  else parts.push('Voice ✗');

  parts.push(`Fingerprint ${Capabilities.biometric.fingerprint ? '✓' : '✗'}`);
  parts.push(`Face ${Capabilities.biometric.face ? '✓' : '✗'}`);
  parts.push(`Screen ${isSupported('screen') ? '✓' : '✗'}`);

  dot.className = 'dot ' + (isSupported('voice') || Capabilities.biometric.available ? 'dot--ok' : 'dot--warn');
  const backend = Capabilities.recognizerBackend || 'none';
  text.textContent =
    `Capabilities — ${parts.join('  ·  ')}  (${Capabilities.platform}, speech: ${backend})`;

  // Screen lock pill
  setPill('#screen-pill', isSupported('screen'), 'Device credential');

  // Fingerprint / face pills
  setPill('#fp-pill', isSupported('fingerprint'), 'Fingerprint');
  setPill('#face-pill', isSupported('face'), 'Face');

  // Enable/disable biometric buttons. `isSupported` already folds in the
  // biometric provider availability (see services/capability.js).
  $('#btn-fingerprint').disabled = !isSupported('fingerprint');
  $('#btn-face').disabled = !isSupported('face');
  // Voice Unlock also depends on a working recognizer backend.
  $('#btn-voice-unlock').disabled = !isSupported('voice') || state.profiles.length === 0;
  // Screen Lock always has a usable path: Device Admin `lockNow` or the
  // biometric / device-credential fallback.
  $('#btn-screen-lock').disabled = !(ScreenLockService.hasNativeLock() || isSupported('screen'));
}

function setPill(selector, supported, label) {
  const pill = $(selector);
  if (!pill) return;
  if (supported) {
    pill.textContent = `${label}: On`;
    pill.className = 'pill pill--ok';
  } else {
    pill.textContent = `${label}: Unsupported`;
    pill.className = 'pill pill--warn';
  }
}

// ===========================================================================
// Rendering
// ===========================================================================
function renderAll() {
  renderVoiceCard();
  renderAppList();
  renderAppManageList();
}

function renderVoiceCard() {
  const toggle = $('#voice-lock-toggle');
  const registerBtn = $('#btn-voice-register');
  const unlockBtn = $('#btn-voice-unlock');
  const statusText = $('#voice-status-text');
  const badges = $('#voice-badges');

  toggle.checked = state.voiceLock;
  toggle.disabled = state.profiles.length === 0;

  if (state.profiles.length === 0) {
    statusText.textContent = 'Enroll your voice to enable voice unlock.';
    unlockBtn.disabled = true;
    registerBtn.textContent = 'Register Voice';
  } else {
    statusText.textContent = state.voiceLock
      ? `${state.profiles.length} voice profile(s) enrolled · Voice Lock ON`
      : `${state.profiles.length} voice profile(s) enrolled · Voice Lock OFF`;
    unlockBtn.disabled = !isSupported('voice');
    registerBtn.textContent = 'Re-register / Add Voice';
  }

  // Badges: show each enrolled profile + extra-voice setting.
  badges.innerHTML = '';
  state.profiles.forEach((p) => {
    badges.appendChild(el('span', { class: 'pill pill--info', text: `🎙 ${p.name}` }));
  });
  if (Storage.getSettings().allowExtraVoices) {
    badges.appendChild(el('span', { class: 'pill pill--info', text: 'Extra voices allowed' }));
  }
  if (CONFIG.voiceLivenessChallenge) {
    badges.appendChild(el('span', { class: 'pill pill--info', text: 'Liveness on' }));
  }
}

function renderAppList() {
  // In decoy mode the dashboard is hidden, but guard anyway: real protected-app
  // names must never be rendered into a surface the decoy can reveal.
  if (state.decoy) return;

  const list = $('#app-list');
  const empty = $('#app-empty');
  list.innerHTML = '';
  const apps = AppLockService.list();
  if (apps.length === 0) {
    empty.style.display = '';
    return;
  }
  empty.style.display = 'none';
  apps.forEach((app) => {
    const li = el('li', {}, [
      el('div', {}, [
        el('div', { class: 'app-name', text: app.name }),
        el('div', { class: 'app-cmd', text: `cmd: "${app.command}"` })
      ]),
      el('button', {
        class: 'btn btn--small btn--primary',
        text: 'Unlock & Launch',
        onClick: () => launchProtectedApp(app)
      })
    ]);
    list.appendChild(li);
  });
}

function renderAppManageList() {
  const list = $('#app-manage-list');
  list.innerHTML = '';
  const apps = AppLockService.list();
  if (apps.length === 0) {
    list.appendChild(el('li', { class: 'app-cmd', text: 'No protected apps yet.' }));
    return;
  }
  apps.forEach((app) => {
    const li = el('li', {}, [
      el('div', {}, [
        el('div', { class: 'app-name', text: app.name }),
        el('div', { class: 'app-cmd', text: `${app.packageName} · "${app.command}"` })
      ]),
      el('button', {
        class: 'btn btn--small btn--danger',
        text: 'Remove',
        onClick: () => {
          AppLockService.remove(app.id);
          renderAppList();
          renderAppManageList();
          toast(`Removed ${app.name}`, 'info');
        }
      })
    ]);
    list.appendChild(li);
  });
}

// ===========================================================================
// Voice registration
// ===========================================================================
function openRegisterModal() {
  $('#reg-steps').innerHTML = '';
  showModal('#modal-register');
}

async function startRegistration() {
  const name = $('#reg-name').value.trim() || 'Owner';
  const passphrases = $('#reg-passphrases').value
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  if (passphrases.length === 0) {
    toast('Enter at least one passphrase.', 'error');
    return;
  }
  if (state.profiles.length >= CONFIG.maxVoiceProfiles && !Storage.getSettings().allowExtraVoices) {
    toast(`Max ${CONFIG.maxVoiceProfiles} profiles. Enable extra voices in Settings.`, 'error');
    return;
  }

  const steps = $('#reg-steps');
  steps.innerHTML = '';
  passphrases.forEach((p) => steps.appendChild(el('li', { text: `Say: “${p}”` })));

  hideModal('#modal-register');
  showOverlay('Preparing…', '');

  try {
    let i = 0;
    // registerProfile captures each passphrase; we surface progress via events.
    const onProgress = (e) => {
      const idx = e.detail?.index ?? i;
      $$('#reg-steps li').forEach((li, k) => {
        li.className = k < idx ? 'done' : k === idx ? 'active' : '';
      });
    };
    window.addEventListener('nikloc:voice-step', onProgress);

    const profile = await VoiceService.registerProfile({ name, passphrases });
    window.removeEventListener('nikloc:voice-step', onProgress);

    // Guard against "enrolment" that never actually heard the owner: at least
    // one sample must contain recognised speech, otherwise the profile would
    // hold no usable voice data.
    const heard = (profile.samples || []).some((smp) => (smp.transcript || '').trim());
    if (!heard) {
      toast(
        'No speech was recognised. Check the microphone / speech service and try again.',
        'error'
      );
      return;
    }

    state.profiles.push(profile);
    Storage.setVoiceProfiles(state.profiles);
    renderVoiceCard();
    toast(`Voice profile “${name}” enrolled.`, 'success');
  } catch (e) {
    toast('Registration failed: ' + (e.message || e), 'error');
  } finally {
    hideOverlay();
  }
}

// ===========================================================================
// Voice unlock / recovery command from the lock screen mic key
// ---------------------------------------------------------------------------
// The lock screen mic key first listens for a command: saying "forgot pin"
// (or "reset pin") opens the recovery flow. Anything else falls through to the
// normal passphrase voice-unlock challenge.
// ===========================================================================
async function voiceUnlockOrCommand() {
  if (!isSupported('voice')) {
    toast('Voice input is unavailable on this device.', 'error');
    return;
  }
  showOverlay('Listening…', 'Say “forgot pin” or your unlock phrase');
  setListenFeedback('Listening…', '');
  let transcript = '';
  try {
    const captured = await VoiceService.captureSpeech({ timeoutMs: 8000 });
    transcript = captured.transcript || '';
  } catch (e) {
    hideOverlay();
    toast('Listen error: ' + (e.message || e), 'error');
    return;
  }
  hideOverlay();

  if (transcript) {
    const route = CommandRouter.route(transcript);
    if (route.action === 'recover') {
      if (!LockScreen.isVisible()) LockScreen.show();
      LockScreen.openRecovery();
      return;
    }
    if (route.action === 'fakecall') {
      await startFakeCall({ immediate: true });
      if (!LockScreen.isVisible()) LockScreen.show();
      return;
    }
  }

  // Not a recovery command: run the normal voice unlock challenge.
  await voiceUnlock();
}

// ===========================================================================
// Voice unlock
// ===========================================================================
async function voiceUnlock() {
  if (state.profiles.length === 0) {
    toast('Register your voice first.', 'error');
    return;
  }
  // Anti-bruteforce guard.
  const failures = Storage.getVoiceFailures();
  if (failures >= CONFIG.voiceMaxFailures) {
    toast(`Too many failed attempts. Use biometrics to reset.`, 'error');
    return;
  }

  const profile = state.profiles[0];
  const { challenge } = VoiceService.buildChallenge(profile);
  showOverlay('Listening for your voice…', `Say: “${challenge}”`);
  setListenFeedback('', '');

  try {
    const result = await VoiceService.verify({ profile });
    hideOverlay();

    if (result.ok) {
      Storage.resetVoiceFailures();
      LockGate.grantExternal();
      if (LockScreen.isVisible()) LockScreen.hide();
      toast('Voice verified — unlocked!', 'success');
      setListenFeedback('✅ Voice verified', 'ok');
      continuePendingLaunch();
    } else {
      const n = Storage.getVoiceFailures() + 1;
      Storage.setVoiceFailures(n);
      const why = humanizeVoiceReason(result.reason);
      toast(`Voice rejected (${why}). Attempt ${n}/${CONFIG.voiceMaxFailures}.`, 'error');
      setListenFeedback(`❌ Rejected: ${why}`, 'err');
    }
  } catch (e) {
    hideOverlay();
    toast('Voice unlock error: ' + (e.message || e), 'error');
  }
}

function humanizeVoiceReason(reason) {
  return ({
    'too-short': 'speech too short (possible replay)',
    'too-long': 'speech too long (possible replay)',
    'no-speech': 'nothing detected',
    mismatch: 'passphrase did not match',
    'no-provider': 'verification backend unreachable'
  })[reason] || reason;
}

// ===========================================================================
// Voice command (route to unlock / launch app)
// ===========================================================================
async function startListening() {
  if (state.listening) return;
  if (!isSupported('voice')) {
    toast('Voice input is unavailable on this device.', 'error');
    return;
  }
  state.listening = true;
  $('#btn-listen').disabled = true;
  showOverlay('Say a command…', '"unlock device" or "open <app>"');
  setListenFeedback('Listening…', '');

  try {
    const captured = await VoiceService.captureSpeech({ timeoutMs: 8000 });
    hideOverlay();

    if (!captured.transcript) {
      setListenFeedback('❌ No speech detected', 'err');
      return;
    }
    setListenFeedback(`Heard: “${captured.transcript}”`, '');

    const route = CommandRouter.route(captured.transcript);
    if (route.action === 'fakecall') {
      // Works while locked too: escaping a situation should not require
      // unlocking first, and it reveals no protected data.
      await startFakeCall({ immediate: true });
    } else if (route.action === 'recover') {
      // "forgot pin" / "reset pin" opens the recovery flow (security question,
      // current pattern, or biometrics). No secrets are revealed by the modal.
      setListenFeedback('Opening recovery…', '');
      if (!LockScreen.isVisible()) onLocked('Recover access');
      LockScreen.openRecovery();
    } else if (route.action === 'unlock') {
      await voiceUnlock();
    } else if (route.action === 'launch' && route.app) {
      // The voice command must not bypass the app lock.
      if (!LockGate.isUnlocked()) {
        setListenFeedback('🔒 Unlock Nikloc first', 'err');
        onLocked('Unlock to use voice commands');
        return;
      }
      // SECURITY: a recognised command is not enough — the speaker must also be
      // an enrolled voice before a protected app is opened.
      setListenFeedback(`Command matched. Verifying your voice…`, '');
      const authorized = await verifySpeakerForProtectedApp(route.app);
      if (authorized) {
        setListenFeedback(`Launching ${route.app.name}…`, 'ok');
        await launchApp(route.app);
      }
    } else {
      setListenFeedback('❌ Command not recognized', 'err');
    }
  } catch (e) {
    hideOverlay();
    toast('Listen error: ' + (e.message || e), 'error');
  } finally {
    state.listening = false;
    $('#btn-listen').disabled = false;
  }
}

// ===========================================================================
// Speaker authorization for protected-app launches
// ---------------------------------------------------------------------------
// Shared by the voice-command flow and the "unlock & open" button: verifies the
// speaker against an enrolled profile (with liveness challenge) and applies the
// same failed-attempt throttling as device voice unlock.
// ===========================================================================
async function verifySpeakerForProtectedApp(app) {
  if (state.profiles.length === 0) {
    toast('Register your voice before using voice commands.', 'error');
    return false;
  }
  const failures = Storage.getVoiceFailures();
  if (failures >= CONFIG.voiceMaxFailures) {
    toast('Too many failed attempts. Unlock with biometrics first.', 'error');
    return false;
  }

  const profile = state.profiles[0];
  const challenge = VoiceService.buildChallenge(profile).challenge;
  showOverlay(`Verify voice for ${app.name}`, `Say: “${challenge}”`);

  try {
    const result = await VoiceService.verify({ profile });
    hideOverlay();
    if (result.ok) {
      Storage.resetVoiceFailures();
      setListenFeedback('✅ Voice verified', 'ok');
      return true;
    }
    const n = Storage.getVoiceFailures() + 1;
    Storage.setVoiceFailures(n);
    const why = humanizeVoiceReason(result.reason);
    setListenFeedback(`❌ Voice rejected: ${why}`, 'err');
    toast(`Voice rejected (${why}). Attempt ${n}/${CONFIG.voiceMaxFailures}.`, 'error');
    return false;
  } catch (e) {
    hideOverlay();
    toast('Voice verification error: ' + (e.message || e), 'error');
    return false;
  }
}

// ===========================================================================
// App launching
// ---------------------------------------------------------------------------
// All entry points funnel through launchProtectedApp() so a protected app is
// never opened without a successful voice (or biometric) check.
// ===========================================================================
async function launchProtectedApp(app) {
  // Opening a protected app is what puts the lock screen up. Any configured
  // method (PIN, pattern, fingerprint, face, voice) unlocks it, then the
  // launch continues automatically (see onUnlocked -> state.pendingLaunch).
  const gate = await LockGate.requireUnlocked();
  if (!gate) {
    state.pendingLaunch = app;
    LockGate.lock();
    onLocked(`Unlock to open ${app.name}`);
    return;
  }
  if (gate === 'decoy') {
    // Decoy surface must never reveal or open a real protected app.
    toast('That app is not available here.', 'error');
    return;
  }

  await launchApp(app);
}

async function launchApp(app) {
  // Defence in depth: even though both callers already checked the gate, the
  // only function that actually opens another app re-checks it. If a future
  // code path forgets to gate, this still refuses.
  const gate = LockGate.isUnlocked() ? (LockGate.isDecoy() ? 'decoy' : 'real') : null;
  if (!gate || gate === 'decoy') {
    onLocked('Unlock to open apps');
    return;
  }

  toast(`Launching ${app.name}…`, 'info');
  const res = await AppLockService.launch(app);
  if (res.ok) {
    toast(`${app.name} opened (${res.method}).`, 'success');
  } else {
    toast(`${app.name}: ${res.error || 'could not launch'}.`, 'error');
  }
}

// ===========================================================================
// Biometrics / screen lock
// ===========================================================================
async function doFingerprint() {
  const res = await BiometricService.authenticateWithFingerprint('Unlock with Fingerprint');
  handleBioResult(res, 'Fingerprint');
}
async function doFace() {
  const res = await BiometricService.authenticateWithFace('Unlock with Face Lock');
  handleBioResult(res, 'Face');
}
async function doScreenAuthenticate() {
  const res = await ScreenLockService.unlock('Authenticate to unlock');
  handleBioResult(res, 'Device');
}
async function doScreenLock() {
  // Device Admin gives a true instantaneous lock; without it we fall back to a
  // device-credential prompt (still a real authentication step).
  const admin = await ScreenLockService.isDeviceAdminActive();
  if (!admin) {
    const choice = window.confirm(
      'Nikloc is not a Device Admin yet.\n\n' +
      'OK  → open Device Admin settings to enable it\n' +
      'Cancel → use the device-credential prompt instead'
    );
    if (choice) {
      const res = await ScreenLockService.openDeviceAdminSettings();
      if (!res.ok) toast(res.error || 'Could not open Device Admin settings.', 'error');
      return;
    }
  }

  toast('Locking screen…', 'info');
  const res = await ScreenLockService.lockNow();
  if (res.ok) toast('Screen lock triggered.', 'success');
  else toast('Could not lock: ' + (res.error || 'unsupported'), 'error');
}
function handleBioResult(res, label) {
  if (res.ok) toast(`${label} verified ✓`, 'success');
  else if (res.code === 'USER_CANCEL') toast('Cancelled.', 'info');
  else if (res.code === 'NOT_ENROLLED') toast('No biometric enrolled on device.', 'error');
  else if (/permission|denied/i.test(res.error || '')) {
    toast(`${label}: microphone/recognition permission was denied.`, 'error');
  } else toast(`${label} failed: ${res.error || 'unknown'}`, 'error');
}

// ===========================================================================
// App lock manager modal
// ===========================================================================
function bindAppForm() {
  const pickBtn = $('#app-pick');
  if (pickBtn) pickBtn.addEventListener('click', openAppPicker);

  $('#app-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = $('#app-name').value.trim();
    const command = $('#app-command').value.trim();
    const packageName = $('#app-package').value.trim();
    const res = AppLockService.add({ name, command, packageName });
    if (!res.ok) {
      toast(res.error, 'error');
      return;
    }
    $('#app-command').value = '';
    $('#app-package').value = '';
    renderAppList();
    renderAppManageList();
    toast(`Added ${name} to protected apps.`, 'success');
  });
}

// ---------------------------------------------------------------------------
// Installed-app picker (native only). Uses Nikloc.listInstalledApps() so users
// can choose real packages instead of typing them. Falls back to a toast when
// the native method/plugins are unavailable (e.g. desktop browser).
// ---------------------------------------------------------------------------
let installedApps = null; // cached after first successful fetch

async function openAppPicker() {
  const picker = $('#app-picker');
  const nik = getPlugin('Nikloc');
  if (!nik || typeof nik.listInstalledApps !== 'function' || !isNativePlatform()) {
    toast('Installed-app picker needs the Android build.', 'info');
    return;
  }

  picker.hidden = false;
  const list = $('#app-picker-list');
  const search = $('#app-picker-search');
  search.value = '';
  list.innerHTML = '<li class="app-cmd">Loading installed apps…</li>';

  if (!installedApps) {
    const res = await callPlugin('Nikloc', 'listInstalledApps');
    if (!res.ok || !res.result || !Array.isArray(res.result.apps)) {
      list.innerHTML = `<li class="app-cmd">Could not load apps: ${(res.error || 'unknown')}</li>`;
      return;
    }
    installedApps = res.result.apps.slice().sort((a, b) => a.name.localeCompare(b.name));
  }

  const renderPickerList = (filter = '') => {
    const q = filter.trim().toLowerCase();
    list.innerHTML = '';
    const matches = installedApps.filter(
      (a) => !q || a.name.toLowerCase().includes(q) || a.packageName.toLowerCase().includes(q)
    );
    if (matches.length === 0) {
      list.appendChild(el('li', { class: 'app-cmd', text: 'No matching apps.' }));
      return;
    }
    matches.slice(0, 100).forEach((a) => {
      list.appendChild(el('li', {}, [
        el('div', {}, [
          el('div', { class: 'app-name', text: a.name }),
          el('div', { class: 'app-cmd', text: a.packageName })
        ]),
        el('button', {
          class: 'btn btn--small btn--primary',
          type: 'button',
          text: 'Select',
          onClick: () => {
            $('#app-name').value = a.name; // may not exist in the <select>
            const select = $('#app-name');
            if (select.tagName === 'SELECT') {
              // Add a matching option so the form submits the picked app.
              const opt = el('option', { value: a.name, text: a.name });
              select.appendChild(opt);
              select.value = a.name;
            }
            $('#app-package').value = a.packageName;
            picker.hidden = true;
            toast(`Selected ${a.name}`, 'success');
          }
        })
      ]));
    });
  };

  search.oninput = () => renderPickerList(search.value);
  renderPickerList('');
}

// ===========================================================================
// Credential (PIN / pattern) card
// ===========================================================================
function renderCredentialCard() {
  const pill = $('#pin-pill');
  const badges = $('#cred-badges');
  if (!pill || !badges) return;

  const hasPin = CredentialService.hasPin();
  const hasPattern = CredentialService.hasPattern();
  const hasDecoy = CredentialService.hasDecoy();

  if (hasPin || hasPattern) {
    pill.textContent = [hasPin ? 'PIN' : null, hasPattern ? 'Pattern' : null]
      .filter(Boolean).join(' + ');
    pill.className = 'pill pill--ok';
  } else {
    pill.textContent = 'Not set';
    pill.className = 'pill pill--warn';
  }

  badges.innerHTML = '';
  const add = (text, cls = 'pill pill--info') => badges.appendChild(el('span', { class: cls, text }));
  if (hasPin) add('🔢 6-digit PIN');
  if (hasPattern) add('〰️ Pattern');
  if (hasDecoy) add('🎭 Decoy credential', 'pill pill--warn');
  if (RecoveryService.hasRecovery()) add('🔑 Recovery question');

  const setPinBtn = $('#btn-set-pin');
  if (setPinBtn) setPinBtn.textContent = hasPin ? 'Change PIN' : 'Set PIN';
  const setPatBtn = $('#btn-set-pattern');
  if (setPatBtn) setPatBtn.textContent = hasPattern ? 'Change Pattern' : 'Set Pattern';

  const lockBtn = $('#btn-lock-now');
  if (lockBtn) lockBtn.disabled = !(hasPin || hasPattern || state.profiles.length > 0);
}

function promptForPin(title, hint) {
  // A native prompt is adequate here and avoids inventing a second keypad.
  const value = window.prompt(`${title}\n${hint || 'Enter exactly 6 digits.'}`, '');
  if (value == null) return null;
  return value.trim();
}

async function setPinFlow() {
  const pin = promptForPin('Set a 6-digit PIN', 'Choose a PIN that is not 123456 or repeated digits.');
  if (pin == null) return;

  const confirm = window.prompt('Re-enter the same PIN to confirm:', '');
  if (confirm == null) return;
  if (confirm.trim() !== pin) {
    toast('The two PINs did not match.', 'error');
    return;
  }

  const res = await CredentialService.setPin(pin);
  if (!res.ok) {
    toast(res.error, 'error');
    return;
  }
  renderCredentialCard();
  toast('PIN saved. It now locks this app and every protected app.', 'success');
}

async function setPatternFlow() {
  // Pattern capture reuses the lock-screen canvas so there is exactly one
  // drawing implementation: draw once, draw again to confirm, then hash+store.
  LockScreen.beginPatternCapture(async (seq) => {
    const res = await CredentialService.setPattern(seq);
    if (!res.ok) {
      toast(res.error, 'error');
      onLocked('');
      return;
    }
    renderCredentialCard();
    toast('Pattern saved.', 'success');
    LockGate.lock();
    onLocked('Pattern saved — unlock to continue');
  });
}

async function lockNow() {
  LockGate.lock();
  onLocked('Locked');
  toast('Nikloc locked.', 'info');
}

// ===========================================================================
// Safety card (emergency / fake call / decoy / recovery)
// ===========================================================================
function renderSafetyCard() {
  const pill = $('#safety-pill');
  const badges = $('#safety-badges');
  if (!pill || !badges) return;

  const duress = Storage.getDuress();
  const contacts = EmergencyService.getContacts().length;
  const alarmOn = DuressService.isActive();

  if (alarmOn) {
    pill.textContent = 'ALARM';
    pill.className = 'pill pill--warn';
  } else if (duress.enabled && contacts > 0) {
    pill.textContent = 'Armed';
    pill.className = 'pill pill--ok';
  } else {
    pill.textContent = 'Off';
    pill.className = 'pill pill--warn';
  }

  badges.innerHTML = '';
  const add = (text, cls = 'pill pill--info') => badges.appendChild(el('span', { class: cls, text }));
  add(`${contacts} trusted contact${contacts === 1 ? '' : 's'}`);
  if (duress.alarmEnabled) add('🚨 Shake alarm');
  if (CredentialService.hasDecoy()) add('🎭 Decoy PIN', 'pill pill--warn');
  if (RecoveryService.hasRecovery()) add('🔑 Recovery');
}

async function triggerEmergency() {
  const duress = Storage.getDuress();
  const contacts = EmergencyService.getContacts().length;

  toast('Sending emergency alert…', 'info');
  const event = await DuressService.trigger('button', {
    notifyContacts: true,
    sound: duress.alarmEnabled
  });

  if (contacts === 0 && !CONFIG.alertEndpoint) {
    toast('No trusted contacts yet — add one in Setup.', 'error');
  } else if (event.alert && event.alert.delivered) {
    toast(`Alert sent to ${event.alert.contacts} contact(s).`, 'success');
  } else {
    toast('Alert attempted; check Setup for delivery problems.', 'error');
  }
  renderSafetyCard();
  showAlarmBanner();
}

function showAlarmBanner() {
  const banner = $('#alarm-banner');
  if (!banner) return;
  const event = EmergencyService.lastAlert();
  const text = $('#alarm-banner-text');
  if (!text) return;

  if (event && event.delivered) {
    text.textContent = `Alert sent to ${event.contacts} contact(s).`;
  } else if (!event || event.contacts === 0) {
    text.textContent = 'Alarm running. Add trusted contacts in Setup to send alerts.';
  } else {
    // Contacts exist but nothing went out: say why instead of blaming setup.
    const reasons = [];
    if (!CONFIG.alertEndpoint) reasons.push('no alert endpoint configured');
    if (!isNativePlatform()) reasons.push('SMS needs the Android build');
    text.textContent = `Alarm running — alert not delivered (${reasons.join(', ') || 'delivery failed'}).`;
  }
  banner.hidden = false;
}

function hideAlarmBanner() {
  const banner = $('#alarm-banner');
  if (banner) banner.hidden = true;
}

// ===========================================================================
// Fake call
// ===========================================================================
/**
 * Start the fake call.
 * @param {{immediate?: boolean}} [opts] Lock-screen use is immediate: a caller
 *        escaping a situation should not wait 5 seconds staring at a lock.
 */
async function startFakeCall({ immediate = false } = {}) {
  const res = await FakeCallService.start({ delaySeconds: immediate ? 0 : undefined });
  if (!res.ok) {
    toast(res.error || 'Could not start the fake call.', 'error');
  }
}

function bindFakeCallUI() {
  const screen = $('#fakecall');
  if (!screen) return;

  window.addEventListener('nikloc:fakecall-pending', (e) => {
    toast(`Incoming call in ${e.detail.delay}s…`, 'info');
  });

  window.addEventListener('nikloc:fakecall-incoming', (e) => {
    $('#fakecall-name').textContent = e.detail.caller;
    $('#fakecall-label').textContent = 'Incoming call';
    $('#fakecall-timer').hidden = true;
    $('#fakecall-actions').hidden = false;
    $('#fakecall-incontrols').hidden = true;
    screen.hidden = false;
  });

  window.addEventListener('nikloc:fakecall-answered', () => {
    $('#fakecall-label').textContent = 'Ongoing call';
    $('#fakecall-timer').hidden = false;
    $('#fakecall-timer').textContent = '00:00';
    $('#fakecall-actions').hidden = true;
    $('#fakecall-incontrols').hidden = false;
  });

  window.addEventListener('nikloc:fakecall-tick', (e) => {
    $('#fakecall-timer').textContent = e.detail.duration;
  });

  window.addEventListener('nikloc:fakecall-end', () => {
    screen.hidden = true;
  });

  $('#fakecall-answer').addEventListener('click', () => FakeCallService.answer());
  $('#fakecall-decline').addEventListener('click', () => FakeCallService.decline());
  $('#fakecall-hangup').addEventListener('click', () => FakeCallService.end('hungup'));
}

// ===========================================================================
// Safety / duress bindings
// ===========================================================================
function bindSafetyControls() {
  bindFakeCallUI();

  const setPin = $('#btn-set-pin');
  if (setPin) setPin.addEventListener('click', setPinFlow);

  const setPat = $('#btn-set-pattern');
  if (setPat) setPat.addEventListener('click', setPatternFlow);

  const lockBtn = $('#btn-lock-now');
  if (lockBtn) lockBtn.addEventListener('click', lockNow);

  const emergency = $('#btn-emergency');
  if (emergency) {
    // Long-press is deliberate: an emergency alert must not fire on a stray tap.
    emergency.addEventListener('click', () => toast('Hold the button for 1 second to send an alert.', 'info'));
    bindHoldToTrigger(emergency, 1000, triggerEmergency);
  }

  const fake = $('#btn-fakecall');
  // Bind explicitly: passing the listener directly would hand the click Event
  // in as the options object.
  if (fake) fake.addEventListener('click', () => startFakeCall());

  const setup = $('#btn-safety-settings');
  if (setup) setup.addEventListener('click', () => { openSettings(); });

  const silence = $('#alarm-silence');
  if (silence) {
    bindHoldToTrigger(silence, 800, async () => {
      const res = await DuressService.silence('biometric');
      if (res.ok) {
        hideAlarmBanner();
        renderSafetyCard();
        toast('Alarm silenced.', 'success');
      } else {
        toast(res.error || 'Verification required.', 'error');
      }
    });
  }

  // Decoy "Lock" button just re-locks.
  const exit = $('#decoy-exit');
  if (exit) {
    exit.addEventListener('click', () => {
      $('#decoy-home').hidden = true;
      state.decoy = false;
      LockGate.lock();
      onLocked('Locked');
    });
  }
}

/** Fire `fn` only after the user holds the element for `ms` milliseconds. */
function bindHoldToTrigger(node, ms, fn) {
  let timer = null;
  const start = () => {
    timer = setTimeout(() => {
      timer = null;
      fn();
    }, ms);
  };
  const stop = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  node.addEventListener('pointerdown', start);
  node.addEventListener('pointerup', stop);
  node.addEventListener('pointerleave', stop);
  node.addEventListener('pointercancel', stop);
}

// ===========================================================================
// Alarm lifecycle
// ===========================================================================
function bindAlarmLifecycle() {
  window.addEventListener('nikloc:alarm-start', () => {
    // Note: this fires BEFORE the alert is sent, so the banner text here is
    // provisional — nikloc:alarm-state updates it once delivery is known.
    showAlarmBanner();
    renderSafetyCard();
  });

  // Fired after the alert attempt resolves: refresh the banner text so it
  // reflects what actually happened (sent / not delivered / no contacts).
  window.addEventListener('nikloc:alarm-state', () => {
    showAlarmBanner();
    renderSafetyCard();
  });
  window.addEventListener('nikloc:alarm-stop', () => {
    hideAlarmBanner();
    renderSafetyCard();
  });
}

// ===========================================================================
// Settings modal
// ===========================================================================
function openSettings() {
  const s = Storage.getSettings();
  $('#set-extra-voices').checked = !!s.allowExtraVoices;
  $('#set-liveness').checked = CONFIG.voiceLivenessChallenge;
  $('#set-screen-on-close').checked = !!s.screenOnClose;
  const hardLockBox = $('#set-hard-lock');
  if (hardLockBox) hardLockBox.checked = s.hardLock !== false;
  showModal('#modal-settings');

  $('#set-extra-voices').onchange = (e) => {
    Storage.setSettings({ allowExtraVoices: e.target.checked });
    renderVoiceCard();
  };
  $('#set-liveness').onchange = (e) => {
    // Persist a local override (CONFIG is read-only at runtime; we mirror it).
    window.__NIKLOC_ENV__ = window.__NIKLOC_ENV__ || {};
    window.__NIKLOC_ENV__.voiceLivenessChallenge = e.target.checked;
    // Re-import config is overkill; just toast + note.
    toast('Liveness setting updated for this session.', 'info');
  };
  $('#set-screen-on-close').onchange = (e) => {
    Storage.setSettings({ screenOnClose: e.target.checked });
  };
  const hardLockToggle = $('#set-hard-lock');
  if (hardLockToggle) {
    hardLockToggle.onchange = (e) => {
      Storage.setSettings({ hardLock: e.target.checked });
      toast(e.target.checked
        ? 'Hard lock on: shade and Home/Recents blocked while locked.'
        : 'Hard lock off: shade is hidden only (best effort).', 'info');
    };
  }

  bindSettingsSafety();
  renderSettingsSafety();
  $('#set-reset').onclick = async () => {
    if (!window.confirm('Erase every Nikloc credential, voice profile and contact?')) return;
    await CredentialService.resetAll();
    Storage.clearAll();
    LockGate.lock();
    state.profiles = [];
    state.voiceLock = false;
    renderAll();
    renderCredentialCard();
    renderSafetyCard();
    reflectCapabilities();
    hideModal('#modal-settings');
    toast('All Nikloc data cleared.', 'success');
  };
}

// ===========================================================================
// Settings → Safety / decoy / recovery / power-off
// ===========================================================================
function bindSettingsSafety() {
  const duressEnabled = $('#set-duress-enabled');
  const alarmEnabled = $('#set-alarm-enabled');
  const shareLocation = $('#set-share-location');
  const note = $('#set-duress-note');

  const applyDuress = async () => {
    const enabled = !!duressEnabled.checked;
    EmergencyService.setSettings({
      enabled,
      alarmEnabled: !!alarmEnabled.checked,
      shareLocation: !!shareLocation.checked
    });

    if (enabled) {
      // Ask for the native permissions only when the feature is turned on.
      const armed = await EmergencyService.syncToNative();
      if (armed && armed.ok === false && armed.error) {
        toast('SMS permission not granted — alerts will use the web endpoint only.', 'info');
      }
      const shake = await DuressService.enableShakeTrigger();
      if (!shake.ok) {
        toast(shake.error || 'Motion sensor unavailable — use the Emergency button.', 'info');
      }
      if (note) note.textContent = EmergencyService.consentText();
    } else {
      await DuressService.disableShakeTrigger();
      if (note) note.textContent = 'Emergency alerts are off.';
    }
    renderSafetyCard();
  };

  if (duressEnabled) duressEnabled.onchange = applyDuress;
  if (alarmEnabled) alarmEnabled.onchange = applyDuress;
  if (shareLocation) shareLocation.onchange = applyDuress;

  // ---- trusted contacts ------------------------------------------------
  const addBtn = $('#set-contact-add');
  if (addBtn) {
    addBtn.onclick = () => {
      const name = $('#set-contact-name').value;
      const phone = $('#set-contact-phone').value;
      const res = EmergencyService.addContact({ name, phone });
      if (!res.ok) {
        toast(res.error, 'error');
        return;
      }
      $('#set-contact-name').value = '';
      $('#set-contact-phone').value = '';
      renderContactList();
      renderSafetyCard();
      toast(`${res.contact.name} added as a trusted contact.`, 'success');
    };
  }

  // ---- decoy -----------------------------------------------------------
  const decoySave = $('#set-decoy-save');
  if (decoySave) {
    decoySave.onclick = async () => {
      const pin = $('#set-decoy-pin').value.trim();
      const res = await CredentialService.setDecoyPin(pin);
      if (!res.ok) {
        toast(res.error, 'error');
        return;
      }
      $('#set-decoy-pin').value = '';
      renderCredentialCard();
      renderSafetyCard();
      toast('Decoy PIN saved: it opens a harmless home screen.', 'success');
    };
  }

  const decoyClear = $('#set-decoy-clear');
  if (decoyClear) {
    decoyClear.onclick = async () => {
      await CredentialService.clearDecoy();
      renderCredentialCard();
      renderSafetyCard();
      toast('Decoy credential removed.', 'info');
    };
  }

  // ---- recovery question ----------------------------------------------
  const recBtn = $('#set-recovery');
  if (recBtn) {
    recBtn.onclick = async () => {
      const questions = RecoveryService.suggestedQuestions();
      const choice = window.prompt(
        'Security question — type a number:\n\n' +
          questions.map((q, i) => `${i + 1}. ${q}`).join('\n') +
          '\n\n0. Type my own question',
        '1'
      );
      if (choice == null) return;

      let question = questions[Number(choice) - 1];
      if (choice === '0' || !question) {
        question = window.prompt('Enter your security question:', '');
        if (!question) return;
      }

      const answer = window.prompt(`${question}\n\nYour answer (case-insensitive):`, '');
      if (answer == null) return;

      const res = await RecoveryService.setQuestion(question, answer);
      if (!res.ok) {
        toast(res.error, 'error');
        return;
      }
      renderCredentialCard();
      renderSafetyCard();
      renderSettingsSafety();
      toast('Recovery question saved.', 'success');
    };
  }

  // ---- power-off / lock posture ---------------------------------------
  const enforce = $('#set-enforce-lock');
  if (enforce) {
    enforce.onclick = async () => {
      if (!isNativePlatform() || !getPlugin('Nikloc')) {
        toast('Device policy requires the Android build.', 'info');
        return;
      }
      const res = await callPlugin('Nikloc', 'enforceQuickLock', { timeoutSeconds: 15 });
      if (res.ok) toast('Device will now lock 15s after the screen turns off.', 'success');
      else toast(res.error || 'Could not apply the policy.', 'error');
    };
  }
}

function renderContactList() {
  const list = $('#contact-list');
  if (!list) return;
  list.innerHTML = '';
  const contacts = EmergencyService.getContacts();

  if (contacts.length === 0) {
    list.appendChild(el('li', { class: 'app-cmd', text: 'No trusted contacts yet.' }));
    return;
  }

  contacts.forEach((c) => {
    list.appendChild(
      el('li', {}, [
        el('div', {}, [
          el('div', { class: 'app-name', text: c.name }),
          el('div', { class: 'app-cmd', text: c.phone })
        ]),
        el('button', {
          class: 'btn btn--small btn--danger',
          text: 'Remove',
          onClick: () => {
            EmergencyService.removeContact(c.id);
            renderContactList();
            renderSafetyCard();
          }
        })
      ])
    );
  });
}

function renderSettingsSafety() {
  const duress = Storage.getDuress();
  const set = (sel, val) => {
    const node = $(sel);
    if (node) node.checked = !!val;
  };
  set('#set-duress-enabled', duress.enabled);
  set('#set-alarm-enabled', duress.alarmEnabled);
  set('#set-share-location', duress.shareLocation);

  const note = $('#set-duress-note');
  if (note) {
    note.textContent = duress.enabled
      ? EmergencyService.consentText()
      : 'Emergency alerts are off.';
  }

  renderContactList();

  const recNote = $('#set-recovery-note');
  if (recNote) {
    recNote.textContent = RecoveryService.hasRecovery()
      ? `Security question: “${RecoveryService.getQuestion()}”`
      : 'No security question set. Without one, a forgotten PIN cannot be reset.';
  }

  const posture = $('#set-posture');
  if (posture) {
    posture.textContent = 'Checking device security…';
    if (isNativePlatform() && getPlugin('Nikloc')) {
      callPlugin('Nikloc', 'getSecurityPosture').then((res) => {
        if (!res.ok) {
          posture.textContent = 'Could not read device security state.';
          return;
        }
        const p = res.result || {};
        posture.textContent =
          `Device lock screen: ${p.deviceSecure ? 'set' : 'NOT set'} · ` +
          `Device Admin: ${p.deviceAdminActive ? 'active' : 'not enabled'} · ` +
          `Back button blocked while locked: yes · ` +
          `Notification shade: ${p.canBlockNotificationShade
            ? 'blocked (lock-task / Device Owner)'
            : 'hidden only (full block needs Device Owner)'} · ` +
          'Power-menu blocking: not possible for third-party apps ' +
          '(Android gives no API for it).';
      });
    } else {
      posture.textContent =
        'On the Android build, the Back button/gesture is blocked while the lock ' +
        'screen is up and the system bars are hidden. Fully blocking the ' +
        'notification shade and the power menu requires Device Owner / OEM ' +
        'management — Android does not expose those to normal apps.';
    }
  }
}

// ===========================================================================
// UI helpers: modals / overlay / feedback
// ===========================================================================
function showModal(sel) { $(sel).hidden = false; }
function hideModal(sel) { $(sel).hidden = true; }

function showOverlay(text, challenge) {
  $('#overlay-text').textContent = text;
  $('#overlay-challenge').textContent = challenge || '';
  $('#listen-overlay').hidden = false;
}
function hideOverlay() {
  $('#listen-overlay').hidden = true;
}
function setListenFeedback(msg, kind) {
  const fb = $('#listen-feedback');
  fb.textContent = msg;
  fb.className = 'listen-feedback' + (kind ? ` listen-feedback--${kind}` : '');
}

// ===========================================================================
// Static control bindings
// ===========================================================================
function bindStaticControls() {
  // Voice lock toggle
  $('#voice-lock-toggle').addEventListener('change', (e) => {
    if (state.profiles.length === 0) {
      e.target.checked = false;
      toast('Register your voice first.', 'error');
      return;
    }
    state.voiceLock = e.target.checked;
    Storage.setVoiceLockEnabled(state.voiceLock);
    renderVoiceCard();
    toast(state.voiceLock ? 'Voice Lock enabled.' : 'Voice Lock disabled.', 'info');
  });

  $('#btn-voice-register').addEventListener('click', openRegisterModal);
  $('#btn-voice-unlock').addEventListener('click', voiceUnlock);
  $('#reg-start').addEventListener('click', startRegistration);

  $('#btn-screen-lock').addEventListener('click', doScreenLock);
  $('#btn-screen-unlock').addEventListener('click', doScreenAuthenticate);
  $('#btn-fingerprint').addEventListener('click', doFingerprint);
  $('#btn-face').addEventListener('click', doFace);

  $('#btn-listen').addEventListener('click', startListening);
  $('#overlay-cancel').addEventListener('click', () => {
    state.listening = false;
    hideOverlay();
  });

  $('#btn-app-manage').addEventListener('click', () => showModal('#modal-apps'));
  bindAppForm();

  $('#btn-settings').addEventListener('click', openSettings);

  // Close modals via backdrop / [data-close]
  $$('[data-close]').forEach((node) =>
    node.addEventListener('click', () => {
      const modal = node.closest('.modal');
      if (modal) modal.hidden = true;
    })
  );

  // Reflect interim speech in the overlay for nicer UX.
  window.addEventListener('nikloc:voice-interim', (e) => {
    const t = e.detail?.text;
    if (t) setListenFeedback(`Heard: “${t}”`, '');
  });
}

// ===========================================================================
// Boot
// ===========================================================================
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}

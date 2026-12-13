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
import { $, $$, el, toast, uid } from './utils.js';
import { isNativePlatform, callPlugin, getPlugin } from './capacitor.js';

// ---- App-level state -------------------------------------------------------
const state = {
  profiles: [],          // enrolled voice profiles
  voiceLock: false,
  listening: false,
  abort: null
};

// ===========================================================================
// Bootstrap
// ===========================================================================
async function init() {
  state.profiles = Storage.getVoiceProfiles();
  state.voiceLock = Storage.isVoiceLockEnabled();

  bindStaticControls();
  await refreshCapabilities();
  renderAll();

  if (state.profiles.length === 0) {
    toast('Register your voice to enable Voice Lock.', 'info');
  }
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
      toast('Voice verified — unlocked!', 'success');
      setListenFeedback('✅ Voice verified', 'ok');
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
    if (route.action === 'unlock') {
      await voiceUnlock();
    } else if (route.action === 'launch' && route.app) {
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
  const authorized = await verifySpeakerForProtectedApp(app);
  if (authorized) await launchApp(app);
}

async function launchApp(app) {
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
// Settings modal
// ===========================================================================
function openSettings() {
  const s = Storage.getSettings();
  $('#set-extra-voices').checked = !!s.allowExtraVoices;
  $('#set-liveness').checked = CONFIG.voiceLivenessChallenge;
  $('#set-screen-on-close').checked = !!s.screenOnClose;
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
  $('#set-reset').onclick = () => {
    Storage.clearAll();
    state.profiles = [];
    state.voiceLock = false;
    renderAll();
    reflectCapabilities();
    hideModal('#modal-settings');
    toast('All Nikloc data cleared.', 'success');
  };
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

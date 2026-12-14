// ============================================================================
// update-ui.js — Dashboard + modal wiring for the in-app updater
// ----------------------------------------------------------------------------
// Keeps all DOM work out of services/updater.js so the update logic stays
// testable without a browser. app.js calls UpdateUI.init() once at boot.
//
// The card is hidden entirely when no manifest URL is configured, so a build
// with updates turned off never shows a dead button.
// ============================================================================

import { CONFIG } from './config.js';
import { Updater } from './services/updater.js';
import { $, el, toast } from './utils.js';

const ui = {
  bound: false,
  latestResult: null,
  unsubscribe: null
};

const PILL_TEXT = {
  idle: 'Idle',
  checking: 'Checking…',
  available: 'Update available',
  downloading: 'Downloading…',
  ready: 'Ready to install',
  uptodate: 'Up to date',
  error: 'Error',
  unconfigured: 'Not configured'
};

function setPill(state, tone) {
  const pill = $('#update-pill');
  if (!pill) return;
  pill.textContent = PILL_TEXT[state] || state;
  pill.className = 'pill' + (tone ? ` pill--${tone}` : '');
}

function setNote(text, tone) {
  const note = $('#update-note');
  if (!note) return;
  note.textContent = text || '';
  if (tone) note.dataset.tone = tone;
  else delete note.dataset.tone;

  const modalNote = $('#upd-note');
  if (modalNote) {
    modalNote.textContent = text || '';
    if (tone) modalNote.dataset.tone = tone;
    else delete modalNote.dataset.tone;
  }
}

function renderProgress(progress) {
  const wrap = $('#update-progress-wrap');
  const modalWrap = $('#upd-progress-wrap');
  if (!wrap) return;

  const downloading = Updater.status().downloading;
  const show = downloading || (progress && progress.percent >= 0 && progress.percent < 100);

  for (const [container, bar, label] of [
    [wrap, '#update-progress-bar', '#update-progress-label'],
    [modalWrap, '#upd-progress-bar', '#upd-progress-label']
  ]) {
    if (!container) continue;
    container.hidden = !show;
    if (!show) continue;

    const barEl = $(bar);
    const labelEl = $(label);
    const pct = progress && progress.percent >= 0 ? progress.percent : 0;
    if (barEl) barEl.style.width = `${pct}%`;

    if (labelEl) {
      if (progress && progress.bytes > 0) {
        const total = progress.total > 0
          ? ` of ${Updater.formatBytes(progress.total)}`
          : '';
        labelEl.textContent = `${Updater.formatBytes(progress.bytes)}${total} · ${pct}%`;
      } else {
        labelEl.textContent = 'Starting download…';
      }
    }
  }
}

function renderChangelog(manifest) {
  const box = $('#update-changelog');
  const list = $('#upd-changelog');
  const items = (manifest && manifest.changelog) || [];

  if (box) {
    box.hidden = items.length === 0;
    box.textContent = '';
    if (items.length) {
      const h = el('strong', {}, manifest.title || 'What’s new');
      box.appendChild(h);
      const ul = el('ul', { class: 'update-changelog__list' });
      for (const line of items) ul.appendChild(el('li', {}, line));
      box.appendChild(ul);
    }
  }

  if (list) {
    list.textContent = '';
    for (const line of items) list.appendChild(el('li', {}, line));
  }
}

function renderButtons(result) {
  const status = Updater.status();
  const available = !!(result && result.available && result.manifest);
  const downloading = status.downloading;
  // Install is only meaningful for an APK downloaded in THIS session; the
  // cache is wiped on every app start (that is the self-cleaning guarantee).
  const downloaded = status.downloaded === true;
  const forced = !!(result && result.forced);

  const download = $('#btn-download-update');
  const install = $('#btn-install-update');
  const clean = $('#btn-clean-cache');
  const check = $('#btn-check-update');

  if (download) {
    download.hidden = !available || downloading || downloaded;
    download.textContent = forced ? 'Download (required)' : 'Download';
  }
  if (install) install.hidden = !available || downloading || !downloaded;
  if (clean) clean.hidden = !available && !downloaded;
  if (check) {
    check.disabled = downloading;
    check.textContent = Updater.status().checking ? 'Checking…' : 'Check for Updates';
  }

  const modalDownload = $('#upd-download');
  if (modalDownload) {
    modalDownload.hidden = !available;
    modalDownload.disabled = downloading;
    modalDownload.textContent = forced ? 'Download required update' : 'Download update';
  }
  const modalCancel = $('#upd-cancel');
  if (modalCancel) modalCancel.hidden = !downloading;
}

function renderVersionLine(result) {
  const node = $('#update-version');
  if (!node) return;
  const installed = (result && result.installed) || {};
  const installedText = installed.versionName
    ? `${installed.versionName}${installed.versionCode ? ` (${installed.versionCode})` : ''}`
    : 'unknown';
  node.textContent = `Installed: ${installedText}`;
}

function renderMeta(result) {
  const dl = $('#upd-meta');
  if (!dl) return;
  dl.textContent = '';
  if (!result || !result.manifest) return;

  const installed = result.installed || {};
  const m = result.manifest;
  const rows = [
    ['Installed', `${installed.versionName || '?'}${installed.versionCode ? ` (${installed.versionCode})` : ''}`],
    ['Available', `${m.versionName} (${m.versionCode})`]
  ];
  if (m.sizeBytes) rows.push(['Download size', Updater.formatBytes(m.sizeBytes)]);
  if (m.forceUpdate || result.forced) rows.push(['Type', 'Required']);

  for (const [k, v] of rows) {
    dl.appendChild(el('dt', {}, k));
    dl.appendChild(el('dd', {}, v));
  }
}

function renderSummary(result) {
  const p = $('#upd-summary');
  if (!p) return;
  if (!Updater.canUpdate() && !Updater.isConfigured()) {
    p.textContent = 'This build has no update source configured.';
    return;
  }
  if (!result) {
    p.textContent = 'Tap “Check for Upgrades” to look for a newer version.';
    return;
  }
  if (result.available) {
    p.textContent = result.manifest.title
      ? `Version ${result.manifest.versionName}: ${result.manifest.title}`
      : `Version ${result.manifest.versionName} is available.`;
    return;
  }
  p.textContent = result.reason === 'up-to-date'
    ? 'You are on the latest version.'
    : (result.error || 'No update is available.');
}

/** Re-render everything from the service status snapshot. */
function render() {
  const status = Updater.status();
  const result = ui.latestResult || status.lastResult;

  if (status.checking) setPill('checking');
  else if (status.downloading) setPill('downloading');
  else if (status.error) setPill('error', 'warn');
  else if (result && result.available) setPill('available', 'warn');
  else if (result && result.ok) setPill('uptodate');
  else setPill('idle');

  renderVersionLine(result);
  renderChangelog(result && result.manifest);
  renderButtons(result);
  renderMeta(result);
  renderSummary(result);
  renderProgress(status.progress);

  if (status.error) setNote(status.error, 'error');
}

function openModal() {
  const modal = $('#modal-update');
  if (!modal) return;
  render();
  modal.hidden = false;
}

function closeModal() {
  const modal = $('#modal-update');
  if (modal) modal.hidden = true;
}

/**
 * Run the whole flow: download then install, handling the Android
 * "Install unknown apps" detour in between.
 */
async function downloadAndInstall() {
  const downloadBtn = $('#btn-download-update');
  const installBtn = $('#btn-install-update');
  if (downloadBtn) downloadBtn.disabled = true;
  if (installBtn) installBtn.disabled = true;

  try {
    setNote('Downloading…', null);
    const dl = await Updater.download();
    if (!dl.ok) {
      setNote(dl.error || 'Download failed.', 'error');
      toast(dl.error || 'Download failed.', 'error');
      return;
    }
    setNote('Download complete. Opening the installer…', 'ok');

    const installed = await Updater.install();
    if (installed.ok) {
      setNote('Android’s installer is open. Confirm the update there.', 'ok');
      return;
    }
    if (installed.code === 'INSTALL_PERMISSION_REQUIRED') {
      setNote(
        'Android needs permission to install updates. Tap “Allow installs”, enable Nikloc, then come back and tap Install.',
        'warn'
      );
      const permBtn = $('#upd-permission');
      if (permBtn) permBtn.hidden = false;
      openModal();
      return;
    }
    setNote(installed.error || 'Could not start the installer.', 'error');
  } finally {
    if (downloadBtn) downloadBtn.disabled = false;
    if (installBtn) installBtn.disabled = false;
    render();
  }
}

/** Subscribe + bind every control. Safe to call more than once. */
export function init() {
  const card = $('#card-update');
  if (!card) return;

  // Hidden entirely when the build has no update source: no dead buttons.
  if (!Updater.isConfigured()) {
    card.hidden = true;
    return;
  }
  card.hidden = false;

  if (ui.bound) return;
  ui.bound = true;

  const check = async (silent) => {
    const result = await Updater.check({ silent });
    ui.latestResult = result;
    if (!silent) {
      if (!result.ok) toast(result.error || 'Update check failed.', 'error');
      else if (result.available) toast(`Version ${result.manifest.versionName} is available.`, 'info');
      else if (result.reason === 'up-to-date') toast('You are on the latest version.', 'success');
    }
    render();
    return result;
  };

  $('#btn-check-update')?.addEventListener('click', () => { check(false); });
  $('#btn-download-update')?.addEventListener('click', () => { downloadAndInstall(); });
  $('#btn-install-update')?.addEventListener('click', async () => {
    const res = await Updater.install();
    if (!res.ok && res.code === 'INSTALL_PERMISSION_REQUIRED') {
      const permBtn = $('#upd-permission');
      if (permBtn) permBtn.hidden = false;
      openModal();
      setNote(res.error, 'warn');
    }
    render();
  });

  $('#btn-clean-cache')?.addEventListener('click', async () => {
    const res = await Updater.cleanup();
    toast(res.removed ? `Removed ${res.removed} cached file(s).` : 'Cache is already empty.', 'info');
    render();
  });

  // Modal controls
  $('#upd-download')?.addEventListener('click', () => { downloadAndInstall(); });
  $('#upd-cancel')?.addEventListener('click', async () => {
    await Updater.cancel();
    setNote('Download cancelled. Nothing was left on the device.', 'warn');
    closeModal();
  });
  $('#upd-permission')?.addEventListener('click', async () => {
    const res = await Updater.openInstallPermission();
    if (!res.ok) {
      setNote(res.error || 'Could not open settings.', 'error');
      return;
    }
    if (res.alreadyAllowed) {
      setNote('Permission already granted. Tap Install again.', 'ok');
      return;
    }
    setNote(
      'Enable “Allow from this source” for Nikloc, then return to the app.',
      'warn'
    );
  });

  // Show the details modal when the pill is tapped.
  $('#update-pill')?.addEventListener('click', openModal);
  document.querySelectorAll('#modal-update [data-close]').forEach((node) => {
    node.addEventListener('click', closeModal);
  });

  // Re-check after the user returns from the Android settings screen so the
  // "Allow installs" button reflects reality without a manual refresh.
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState !== 'visible') return;
    const p = Updater.canUpdate();
    if (p) render();
  });

  ui.unsubscribe = Updater.subscribe((status) => {
    renderProgress(status.progress);
    if (status.downloading) setPill('downloading');
    if (status.error) setNote(status.error, 'error');
    renderButtons(ui.latestResult);
  });

  render();

  // Background checks: silent, and only when the app is in the foreground.
  Updater.startAutoCheck();

  // Cleans any APK left from a previous session / failed download.
  Updater.cleanup().catch(() => {});
}

export const UpdateUI = { init, render, openModal, closeModal, downloadAndInstall };
export default UpdateUI;

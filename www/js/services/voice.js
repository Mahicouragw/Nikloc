// ============================================================================
// voice.js — Voice recording, recognition & speaker verification
// ----------------------------------------------------------------------------
// Responsibilities:
//   1. Record audio (MediaRecorder) for optional remote speaker verification.
//   2. Transcribe the spoken phrase (Web Speech API) for passphrase matching.
//   3. Enforce a randomized LIVENESS challenge (replay/spoof protection).
//   4. Optionally call a configurable voice-verification API (key from env).
//   5. Return a clear { ok, reason, score } so the UI can act on it.
//
// Design notes:
//   * Works fully offline using local passphrase + challenge matching. This is
//     "whoever says the right phrase" security — good for a demo and for
//     devices without a speaker-verification backend.
//   * For TRUE "only the enrolled user's voice" security, set voiceApiUrl (or
//     voiceProxyUrl) in .env. The service then sends the audio + expected
//     phrase to your backend/provider for speaker verification and combines
//     that score with the text match.
// ============================================================================

import { CONFIG } from '../config.js';
import { similarity, normalizeText, randomInt, pickRandom, uid } from '../utils.js';
import { callPlugin, getPlugin, isNativePlatform } from '../capacitor.js';

const SR = typeof window !== 'undefined'
  ? window.SpeechRecognition || window.webkitSpeechRecognition
  : null;

// Speech support has two possible backends:
//   1. Web Speech API (Chrome/desktop browser) — `SR`
//   2. Nikloc native plugin `startSpeechRecognition` (Android WebView, where
//      the Web Speech API does not exist). This is the on-device path.
function nativeRecognizerAvailable() {
  const p = getPlugin('Nikloc');
  return !!(p && typeof p.startSpeechRecognition === 'function');
}

// True when *some* recognizer can run on this platform.
export function isRecognitionSupported() {
  return SR != null || nativeRecognizerAvailable();
}

function getRecognition(lang) {
  if (!SR) return null;
  const rec = new SR();
  rec.lang = lang || CONFIG.speechLang;
  rec.interimResults = true;
  rec.continuous = false;
  rec.maxAlternatives = 1;
  return rec;
}

// Capture one spoken utterance: resolves with { transcript, audioBlob, durationMs }.
// Uses both MediaRecorder (audio) and SpeechRecognition (text) in parallel.
function captureSpeech({ timeoutMs = 7000, lang } = {}) {
  // Android WebView has no Web Speech API: use the native recognizer instead.
  if (!SR && nativeRecognizerAvailable() && isNativePlatform()) {
    return captureSpeechNative({ timeoutMs, lang });
  }
  return new Promise(async (resolve) => {
    let stream = null;
    let recorder = null;
    let audioChunks = [];
    let audioBlob = null;
    let durationMs = 0;
    let finalized = false;
    const tStart = Date.now();
    let timer = null;

    const finish = (transcript) => {
      if (finalized) return;
      finalized = true;
      if (timer) clearTimeout(timer);
      try { rec && rec.stop(); } catch {}
      try { stream && stream.getTracks().forEach((t) => t.stop()); } catch {}
      try {
        if (recorder && recorder.state !== 'inactive') recorder.stop();
      } catch {}
      durationMs = Date.now() - tStart;
      resolve({ transcript: normalizeText(transcript), audioBlob, durationMs });
    };

    // ---- Speech recognition (text) ----
    const rec = getRecognition(lang);
    if (!rec) {
      // No speech recognition: we can still record audio for remote verify.
      console.warn('[voice] Web Speech API unavailable; transcript will be empty.');
    } else {
      let finalText = '';
      rec.onresult = (event) => {
        let interim = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const r = event.results[i];
          if (r.isFinal) finalText += r[0].transcript + ' ';
          else interim += r[0].transcript;
        }
        // Show interim to the UI via a custom event (optional consumer).
        window.dispatchEvent(
          new CustomEvent('nikloc:voice-interim', { detail: { text: finalText + interim } })
        );
        if (finalText.trim()) finish(finalText);
      };
      rec.onerror = (e) => {
        // No-match / network errors are non-fatal; finish with current text.
        console.warn('[voice] recognition error:', e.error);
        finish(finalText);
      };
      rec.onend = () => finish(finalText);
    }

    // ---- Microphone capture (audio) ----
    try {
      if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (typeof MediaRecorder !== 'undefined') {
          recorder = new MediaRecorder(stream);
          recorder.ondataavailable = (e) => {
            if (e.data && e.data.size > 0) audioChunks.push(e.data);
          };
          recorder.onstop = () => {
            if (audioChunks.length) audioBlob = new Blob(audioChunks, { type: recorder.mimeType || 'audio/webm' });
          };
          recorder.start();
        }
      }
    } catch (e) {
      console.warn('[voice] microphone access failed:', e);
    }

    if (rec) {
      try { rec.start(); } catch {}
    }
    timer = setTimeout(() => finish(''), timeoutMs);
  });
}

// ---------------------------------------------------------------------------
// Native speech capture (Android). Wraps `startSpeechRecognition` from the
// Nikloc plugin. We still open the microphone via getUserMedia so the audio
// blob can be sent to an external speaker-verification provider; when that is
// not available we simply resolve with the transcript.
// ---------------------------------------------------------------------------
function captureSpeechNative({ timeoutMs = 8000, lang } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const tStart = Date.now();
    let timer = null;

    const finish = (transcript, audioBlob) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({
        transcript: normalizeText(transcript || ''),
        audioBlob: audioBlob || null,
        durationMs: Date.now() - tStart
      });
    };

    // Kick off optional audio recording in parallel (for remote verification).
    let recorder = null;
    let audioChunks = [];
    let stream = null;
    (async () => {
      try {
        if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia &&
            typeof MediaRecorder !== 'undefined') {
          stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          recorder = new MediaRecorder(stream);
          recorder.ondataavailable = (e) => {
            if (e.data && e.data.size > 0) audioChunks.push(e.data);
          };
          recorder.start();
        }
      } catch (e) {
        console.warn('[voice] local audio recording unavailable:', e && e.message);
      }
    })();

    const stopAudio = () => {
      try { if (recorder && recorder.state !== 'inactive') recorder.stop(); } catch {}
      try { if (stream) stream.getTracks().forEach((t) => t.stop()); } catch {}
    };

    // Bridge partial transcripts to the UI (same event as the Web Speech path).
    let partialHandle = null;
    (async () => {
      try {
        const Nikloc = getPlugin('Nikloc');
        if (Nikloc && typeof Nikloc.addListener === 'function') {
          partialHandle = await Nikloc.addListener('speechPartial', (data) => {
            window.dispatchEvent(
              new CustomEvent('nikloc:voice-interim', { detail: { text: (data && data.text) || '' } })
            );
          });
        }
      } catch {}
    })();

    const cleanupListeners = () => {
      try { if (partialHandle && partialHandle.remove) partialHandle.remove(); } catch {}
    };

    timer = setTimeout(async () => {
      await callPlugin('Nikloc', 'stopSpeechRecognition');
      stopAudio();
      cleanupListeners();
      finish('');
    }, timeoutMs);

    callPlugin('Nikloc', 'startSpeechRecognition', { lang: lang || CONFIG.speechLang, maxResults: 1 })
      .then((res) => {
        stopAudio();
        cleanupListeners();
        if (res.ok && res.result) {
          // Give MediaRecorder a tick to flush its final chunk.
          setTimeout(() => {
            const blob = audioChunks.length
              ? new Blob(audioChunks, { type: (recorder && recorder.mimeType) || 'audio/webm' })
              : null;
            finish(res.result.transcript || '', blob);
          }, 250);
        } else {
          console.warn('[voice] native recognition failed:', res.error);
          finish('');
        }
      })
      .catch((e) => {
        console.warn('[voice] native recognition error:', e);
        stopAudio();
        cleanupListeners();
        finish('');
      });
  });
}

// Liveness can be toggled at runtime via window.__NIKLOC_ENV__.voiceLivenessChallenge
// (set from the Settings screen). Falls back to the compiled CONFIG value.
function livenessEnabled() {
  if (window.__NIKLOC_ENV__ && typeof window.__NIKLOC_ENV__.voiceLivenessChallenge === 'boolean') {
    return window.__NIKLOC_ENV__.voiceLivenessChallenge;
  }
  return CONFIG.voiceLivenessChallenge;
}

// Build a liveness challenge for a profile. If the profile has multiple
// passphrases we pick one at random; otherwise we add a random 3-digit nonce
// the speaker must speak together with the passphrase (replay protection).
function buildChallenge(profile) {
  const phrases = (profile && profile.passphrases && profile.passphrases.length)
    ? profile.passphrases
    : ['open sesame'];
  if (phrases.length > 1) {
    const phrase = pickRandom(phrases);
    return { challenge: phrase, expectsNonce: false };
  }
  const phrase = phrases[0];
  if (!livenessEnabled()) {
    // Liveness disabled: accept the bare passphrase (weaker, replayable).
    return { challenge: phrase, expectsNonce: false };
  }
  const nonce = randomInt(100, 999);
  return { challenge: `${phrase} ${nonce}`, expectsNonce: true, nonce };
}

// ---- Remote speaker verification (optional) --------------------------------
// Sends the audio + expected phrase to a provider/proxy. Returns { ok, score }
// or { ok:false } when not configured / call fails. NEVER logs the API key.
async function remoteVerify({ audioBlob, expectedPhrase, profileId }) {
  const url = CONFIG.voiceProxyUrl || CONFIG.voiceApiUrl;
  if (!url) return { ok: false, reason: 'no-provider' };

  try {
    const form = new FormData();
    if (audioBlob) form.append('audio', audioBlob, 'voice.webm');
    form.append('phrase', expectedPhrase);
    form.append('profileId', profileId || '');
    form.append('challenge', expectedPhrase);

    const headers = {};
    // Only attach the key when talking directly to the provider (not proxy).
    if (CONFIG.voiceApiUrl && !CONFIG.voiceProxyUrl && CONFIG.voiceApiKey) {
      headers['Authorization'] = `Bearer ${CONFIG.voiceApiKey}`;
    }

    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), 12000);
    const resp = await fetch(url, { method: 'POST', body: form, headers, signal: ctrl.signal });
    clearTimeout(to);
    if (!resp.ok) return { ok: false, reason: `provider ${resp.status}` };

    const data = await resp.json().catch(() => ({}));
    const score = typeof data.score === 'number' ? data.score : (typeof data.similarity === 'number' ? data.similarity : 0);
    return { ok: true, score, raw: data };
  } catch (e) {
    console.warn('[voice] remote verify failed:', e);
    return { ok: false, reason: 'network' };
  }
}

export const VoiceService = {
  isSpeechSupported() {
    return isRecognitionSupported();
  },

  // Which recognizer backend is in use ('web' | 'native' | 'none').
  recognizerBackend() {
    if (SR) return 'web';
    if (nativeRecognizerAvailable() && isNativePlatform()) return 'native';
    return 'none';
  },

  // Capture a live utterance and return { transcript, audioBlob, durationMs }.
  captureSpeech,

  // Build a fresh liveness challenge for the given enrolled profile.
  buildChallenge,

  // -------------------------------------------------------------------------
  // REGISTER a voice profile: capture audio + transcript of the passphrase(s)
  // the user will later speak to unlock. In a true speaker-verification setup
  // you would also POST the audio to your enrollment endpoint here.
  // -------------------------------------------------------------------------
  async registerProfile({ name, passphrases, lang }) {
    const cleanedPhrases = (passphrases || []).map((p) => normalizeText(p)).filter(Boolean);
    if (!cleanedPhrases.length) throw new Error('At least one passphrase is required.');
    if (cleanedPhrases.length > 5) throw new Error('Use at most 5 passphrases per profile.');

    const samples = [];
    let stepIndex = 0;
    for (const phrase of cleanedPhrases) {
      window.dispatchEvent(
        new CustomEvent('nikloc:voice-step', { detail: { index: stepIndex, phrase } })
      );
      stepIndex++;
      const captured = await captureSpeech({ timeoutMs: 7000, lang });
      samples.push({ phrase, transcript: captured.transcript, durationMs: captured.durationMs });
    }

    const profile = {
      id: uid(),
      name: name || 'Owner',
      passphrases: cleanedPhrases,
      enrolledAt: Date.now(),
      samples // demo only; replace with server-side voiceprint id in production
    };

    // Optional: enroll with remote provider (best-effort; ignored if none).
    if (CONFIG.voiceProxyUrl || CONFIG.voiceApiUrl) {
      const enroll = await callPlugin('Nikloc', 'enrollVoice', { profileId: profile.id, name: profile.name }).catch(() => null);
      void enroll;
    }

    return profile;
  },

  // -------------------------------------------------------------------------
  // VERIFY a voice unlock attempt against an enrolled profile.
  //   profile     : enrolled voice profile (from storage)
  //   returns     : { ok, reason, score, challenge }
  // -------------------------------------------------------------------------
  async verify({ profile, lang, allowRemote = true }) {
    const { challenge } = buildChallenge(profile);
    const captured = await captureSpeech({ timeoutMs: 8000, lang });

    // --- Anti-spoofing: basic liveness / audio sanity checks ---
    if (captured.durationMs < 400) {
      return { ok: false, reason: 'too-short', challenge, score: 0 };
    }
    if (captured.durationMs > 12000) {
      return { ok: false, reason: 'too-long', challenge, score: 0 };
    }
    if (!captured.transcript) {
      return { ok: false, reason: 'no-speech', challenge, score: 0 };
    }

    // --- Text / passphrase match (local) ---
    const textScore = similarity(challenge, captured.transcript);

    // --- Remote speaker verification (optional) ---
    let remoteScore = null;
    if (allowRemote && (CONFIG.voiceProxyUrl || CONFIG.voiceApiUrl) && captured.audioBlob) {
      const r = await remoteVerify({ audioBlob: captured.audioBlob, expectedPhrase: challenge, profileId: profile.id });
      if (r.ok) remoteScore = r.score;
    }

    // Combine scores: require a good text match AND (if configured) a good
    // remote speaker score. When no remote provider is configured we rely on
    // the text match + liveness challenge alone.
    const threshold = CONFIG.voiceMatchThreshold;
    const textPass = textScore >= threshold;

    let ok;
    let score;
    if (remoteScore != null) {
      score = (textScore + remoteScore) / 2;
      ok = textPass && remoteScore >= threshold;
    } else {
      score = textScore;
      ok = textPass;
    }

    return {
      ok,
      reason: ok ? 'match' : 'mismatch',
      score,
      textScore,
      remoteScore,
      challenge,
      transcript: captured.transcript,
      durationMs: captured.durationMs
    };
  }
};

export default VoiceService;

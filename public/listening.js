import { SpeechPlayer } from './vox-player.js';
// Local listening helpers: per-user local volume/mute and spoken events.
// Policy helpers are from the reviewed staging/security proposal. Speech uses the
// browser's local speech engines or device voices (SpeechSynthesisVoice.localService); text never
// goes to a remote speech service, and nothing here sends anything to the server.

export function speakerGain(percent, muted) {
  if (muted) return 0;
  return Number.isFinite(percent) ? Math.min(200, Math.max(0, percent)) / 100 : 1;
}

export function localVoice(voices, language = 'en', preferredURI) {
  const local = voices.filter((v) => v.localService === true);
  const lang = String(language).toLowerCase().split('-')[0];
  return local.find((v) => preferredURI && v.voiceURI === preferredURI)
      ?? local.find((v) => v.default)
      ?? local.find((v) => v.lang?.toLowerCase().split('-')[0] === lang)
      ?? local[0] ?? null;
}

// Visible text only, never markup or SSML.
export function speechText(text, isName = false) {
  if (typeof text !== 'string') return '';
  const plain = text.slice(0, 4096)
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .replace(/(?:https?:\/\/|www\.)\S+/giu, ' link ')
    .replace(/[<>\[\]{}]/g, ' ').replace(/\s+/gu, ' ').trim();
  return Array.from(plain).slice(0, isName ? 40 : 240).join('');
}

export function maySpeak(event, state) {
  if (!state.enabled || !state.synced || state.deaf || state.transmitting ||
      event.generation !== state.generation || !Number.isSafeInteger(state.generation)) return false;
  if (event.kind === 'chat') return !!(state.chat && state.chatAllowed && (!event.self || state.selfOptIn === true) &&
    !event.muted && (!event.private || state.privateOptIn === true));
  return !!state.status && ['connected', 'joined', 'moved', 'left', 'kicked', 'banned', 'disconnected'].includes(event.kind);
}

const MAX_QUEUE = 5, EXPIRE_MS = 15000, UTTER_TIMEOUT_MS = 20000;

export class Speaker {
  // getState() -> the state object maySpeak() expects (without `enabled`/`chat`/... which come from prefs)
  constructor(store, getState, audioContext, enableVox = false, enableSam = false) {
    this.audioContext = audioContext;
    this.vox = enableVox ? new SpeechPlayer('./vox-worker.js?use-scheduling-api', 11025) : null;
    this.sam = enableSam ? new SpeechPlayer('./sam-worker.js', 22050) : null;
    this.store = store;
    this.getState = getState;
    this.prefs = {
      pauseOnTalk: store.get('speechPauseOnTalk', false) === true,
      enabled: store.get('speech', true), chat: store.get('speechChat', true), status: store.get('speechEvents', true),
      privateOptIn: store.get('speechPrivate', false), selfOptIn: store.get('speechSelf', true), voice: store.get('speechVoice', ''), volume: store.get('speechVolume', 80),
    };
    this.queue = [];
    this.busy = false;
    this.timer = null;
    this.api = typeof speechSynthesis !== 'undefined' && typeof SpeechSynthesisUtterance === 'function' ? speechSynthesis : null;
    this.voices = [];
    if (this.api) {
      const load = () => { this.voices = this.api.getVoices(); this.onVoices?.(); };
      load();
      this.api.addEventListener?.('voiceschanged', load);
    }
  }
  setPref(k, v) {
    if (k === 'voice') { this.cancel(); this.workerVoice()?.release(); this.workerStatus = ''; }
    this.prefs[k] = v;
    this.store.set({ pauseOnTalk: 'speechPauseOnTalk', enabled: 'speech', chat: 'speechChat', status: 'speechEvents', privateOptIn: 'speechPrivate', selfOptIn: 'speechSelf', voice: 'speechVoice', volume: 'speechVolume' }[k], v);
    if (k === 'enabled' && !v) this.cancel();
    if (k === 'pauseOnTalk' && this.getState().transmitting) {
      if (v) this.pauseForTalk(); else this.resume();
    }
  }
  localVoices() {
    // Windows may expose the same voice under separate Desktop and OneCore URIs.
    const unique = new Map();
    for (const v of this.voices) {
      if (v.localService !== true) continue;
      const name = v.name.trim().toLowerCase();
      const ms = name.match(/^(?:microsoft\s+)?(david|zira)\b/);
      const key = (ms ? ms[1] : name) + ':' + v.lang.toLowerCase().replaceAll('_', '-');
      if (!unique.has(key) || v.voiceURI === this.prefs.voice) unique.set(key, v);
    }
    return [...unique.values()];
  }
  voice() { return localVoice(this.voices, navigator.language || 'en', this.prefs.voice); }
  workerVoice() {
    if (this.prefs.voice === 'builtin:sam') return this.sam;
    if (this.prefs.voice === 'builtin:vox') return this.vox;
    return null;
  }
  workerName() { return this.workerVoice() === this.sam ? 'SAM (Software Automatic Mouth)' : 'VOX via VoxTalk'; }
  engineLabel() {
    if (this.workerVoice()) return this.workerStatus || this.workerName() + ' (local, loads on first use)';
    if (!this.api) return 'Speech isn’t available in this browser.';
    const v = this.voice();
    return v ? `On-device voice: ${v.name}` : 'No on-device voice found, so events are shown but not spoken.';
  }
  state() {
    const live = this.getState();
    // Only expose transmission as a speech blocker when the user opts in.
    return { ...live, transmitting: live.transmitting && this.prefs.pauseOnTalk,
      enabled: this.prefs.enabled, chat: this.prefs.chat, status: this.prefs.status, privateOptIn: this.prefs.privateOptIn, selfOptIn: this.prefs.selfOptIn };
  }

  // event: {kind, generation, text, self?, muted?, private?}
  // Keep eligible messages queued even when playback is paused.
  say(event) {
    if ((!this.api && !this.workerVoice()) || !maySpeak(event, { ...this.state(), transmitting: false })) return;
    const text = speechText(event.text);
    if (!text) return;
    const now = Date.now();
    if (event.kind === 'joined') {
      const pend = this.queue.find((e) => e.kind === 'joined' && e.generation === event.generation);
      if (pend) { pend.count = (pend.count || 1) + 1; pend.text = `${pend.count} people joined`; return; }
    }
    this.queue = this.queue.filter((e) => now - e.at < EXPIRE_MS);
    if (this.queue.length >= MAX_QUEUE) {
      // chat outranks status chatter
      const drop = this.queue.findIndex((e) => e.kind !== 'chat');
      if (drop >= 0 && event.kind === 'chat') this.queue.splice(drop, 1); else return;
    }
    this.queue.push({ ...event, text, at: now });
    this.next();
  }
  next() {
    if (this.busy || !this.queue.length) return;
    if (this.state().transmitting) return;   // resumed by resume() when transmission ends
    const ev = this.queue.shift();
    if (Date.now() - ev.at > EXPIRE_MS || !maySpeak(ev, this.state())) return this.next();
    if (this.workerVoice()) return this.playWorker(ev);
    this.playDevice(ev);
  }
  playDevice(ev) {
    const voice = this.voice();
    if (!voice) { this.queue.length = 0; return; }
    const u = new SpeechSynthesisUtterance(ev.text);
    u.voice = voice; u.lang = voice.lang;
    u.volume = Math.min(1, Math.max(0, this.prefs.volume / 100));
    this.busy = true;
    this.current = ev;
    const done = () => { if (!this.busy || this.current !== ev) return; this.busy = false; this.current = null; clearTimeout(this.timer); this.next(); };
    u.onend = done; u.onerror = done;
    this.timer = setTimeout(() => { this.api.cancel(); done(); }, UTTER_TIMEOUT_MS);
    this.api.speak(u);
  }
  playWorker(ev) {
    this.current = ev;
    this.busy = true;
    this.workerStatus = this.workerName() + ' - preparing speech...';
    this.onStatus?.();
    const allowed = () => {
      const state = this.state();
      return this.current === ev && !state.deaf && !state.transmitting &&
        (ev.test || (Date.now() - ev.at <= EXPIRE_MS && maySpeak(ev, state)));
    };
    this.workerVoice().play(this.audioContext(), ev.text, this.prefs.volume, allowed, () => {
      this.workerStatus = this.workerName() + ' - speaking';
      this.onStatus?.();
    }, error => {
      if (this.current !== ev) return;
      this.workerStatus = error ? this.workerName() + ' unavailable. Retry or choose a device voice.' : this.workerName() + ' (local)';
      this.current = null;
      this.busy = false;
      this.onStatus?.();
      if (error) this.queue.length = 0;
      this.next();
    });
  }
  test() {
    const state = this.state();
    if (state.deaf || state.transmitting) return;
    this.cancel();
    if (this.workerVoice()) return this.playWorker({test:true, text:'Attention. This is how chat will sound.'});
    if (this.api) this.playDevice({test:true, text:'This is how chat will sound.'});
  }
  pauseForTalk() {
    if (!this.prefs.pauseOnTalk || !this.busy) return;
    // A late cancellation callback must not finish the restarted utterance.
    if (this.current && !this.current.test) this.queue.unshift({ ...this.current });
    this.current = null;
    this.stopWorker();
    clearTimeout(this.timer);
    this.busy = false;
    try { this.api?.cancel(); } catch {}
  }
  resume() { this.next(); }
  stopWorker() {
    this.workerVoice()?.stop();
    if (this.workerVoice()) { this.workerStatus = ''; this.onStatus?.(); }
  }
  cancel() {
    this.stopWorker();
    this.current = null;
    this.queue.length = 0;
    clearTimeout(this.timer);
    this.busy = false;
    try { this.api?.cancel(); } catch {}
  }
}

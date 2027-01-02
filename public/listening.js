import { SpeechPlayer } from './vox-player.js';
// Local listening helpers: per-user local volume/mute and spoken events.
// Policy helpers are from the reviewed staging/security proposal. Speech uses the
// browser's local speech engines or device voices (SpeechSynthesisVoice.localService); text never
// goes to a remote speech service, and nothing here sends anything to the server.

export function speakerGain(percent, muted) {
  if (muted) return 0;
  return Number.isFinite(percent) ? Math.min(200, Math.max(0, percent)) / 100 : 1;
}

// Firefox (and forks like Pale Moon) only ever expose OS speech engines, never network
// voices, but Linux speech-dispatcher voices may not be flagged localService; trust them there.
export const GECKO = typeof navigator !== 'undefined' && /(Firefox|Goanna)\//.test(navigator.userAgent || '');
export const isLocalVoice = (v, trustAll = GECKO) => v.localService === true || trustAll;

export function localVoice(voices, language = 'en', preferredURI, trustAll = GECKO) {
  const local = voices.filter((v) => isLocalVoice(v, trustAll));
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

// Status announcements, like desktop Mumble's text-to-speech log: connection progress and your
// own state are spoken before sync and while deafened; others' joins/moves need sync; chat also
// needs you to be undeafened.
export const STATUS_KINDS = ['welcome', 'connecting', 'connected', 'disconnected', 'error', 'mic', 'self'];
export const ACTIVITY_KINDS = ['joined', 'moved', 'left', 'kicked', 'banned'];
export function maySpeak(event, state) {
  if (!state.enabled || state.transmitting ||
      event.generation !== state.generation || !Number.isSafeInteger(state.generation)) return false;
  if (event.kind === 'chat') return !!(state.synced && !state.deaf && state.chat && state.chatAllowed && (!event.self || state.selfOptIn === true) &&
    !event.muted && (!event.private || state.privateOptIn === true));
  if (STATUS_KINDS.includes(event.kind)) return !!state.status;
  return !!state.status && !!state.synced && ACTIVITY_KINDS.includes(event.kind);
}

// Count pending loads too: two messages can arrive before the first decode completes.
export class MessageSounds {
  constructor(speaker) {
    this.speaker = speaker;
    this.active = new Set();
    this.cache = new Map();
    this.volume = 0.5;
  }
  setVolume(value) {
    this.volume = value;
    for (const job of this.active) if (job.gain) job.gain.gain.value = value;
  }
  stop() {
    for (const job of this.active) job.finish();
  }
  async play(ctx, url) {
    if (!ctx || !url || !this.volume) return;
    const job = {};
    this.active.add(job);
    const release = this.speaker.holdSpeech();
    job.finish = () => {
      if (!this.active.delete(job)) return;
      clearTimeout(job.timer);
      if (job.source) {
        job.source.onended = null;
        job.source.stop();
        job.source.disconnect();
      }
      job.gain?.disconnect();
      release();
    };
    job.timer = setTimeout(job.finish, 10000);
    try {
      if (!this.cache.has(url)) {
        const load = fetch(url, { signal: AbortSignal.timeout(8000) }).then(r => {
          if (!r.ok) throw Error('Sound unavailable');
          return r.arrayBuffer();
        }).then(bytes => ctx.decodeAudioData(bytes));
        this.cache.set(url, load);
        load.catch(() => this.cache.delete(url));
      }
      const [buffer] = await Promise.all([this.cache.get(url), ctx.resume()]);
      if (!this.active.has(job)) return;
      const gain = job.gain = ctx.createGain();
      gain.gain.value = this.volume;
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(gain).connect(ctx.destination);
      source.onended = job.finish;
      source.start();
      job.source = source;
      clearTimeout(job.timer);
      job.timer = setTimeout(job.finish, buffer.duration * 1000 + 3000);
    } catch (e) {
      job.finish();
      throw e;
    }
  }
}

const MAX_QUEUE = 64, EXPIRE_MS = 120000, UTTER_TIMEOUT_MS = 20000;

export class Speaker {
  // getState() -> the state object maySpeak() expects (without `enabled`/`chat`/... which come from prefs)
  constructor(store, getState, audioContext, enableVox = false, enableSam = false, xpVoices = []) {
    this.audioContext = audioContext;
    this.vox = enableVox ? new SpeechPlayer('./vox-worker.js?use-scheduling-api', 11025) : null;
    this.sam = enableSam ? new SpeechPlayer('./sam-worker.js', 22050) : null;
    // Microsoft Sam / Mike / Mary: the XP voices, reconstructed in C and run locally (xpvoice-worker.js)
    this.xp = new Map((Array.isArray(xpVoices) ? xpVoices : []).filter((n) => ['Sam', 'Mike', 'Mary'].includes(n))
      .map((n) => [n, new SpeechPlayer(`./xpvoice-worker.js?voice=${n}`, 22050)]));
    this.store = store;
    this.getState = getState;
    this.prefs = {
      pauseOnTalk: store.get('speechPauseOnTalk', false) === true,
      enabled: store.get('speech', true), chat: store.get('speechChat', true), status: store.get('speechEvents', true),
      privateOptIn: store.get('speechPrivate', false), selfOptIn: store.get('speechSelf', true), voice: store.get('speechVoice', 'auto'), volume: store.get('speechVolume', 80),
    };
    this.queue = [];
    this.holds = new Set();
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
      if (!isLocalVoice(v)) continue;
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
    if (this.prefs.voice.startsWith('builtin:xp-') && this.xp.has(this.prefs.voice.slice(11))) return this.xp.get(this.prefs.voice.slice(11));
    // Automatic (the default): Microsoft Sam when offered, else the device voice, else SAM
    if (this.prefs.voice === 'auto' && this.xp.has('Sam')) return this.xp.get('Sam');
    // "Device default" with no usable device voice (common on Linux): fall back to SAM
    if (!this.prefs.voice.startsWith('builtin:') && this.sam && !this.voice()) return this.sam;
    return null;
  }
  workerName() {
    const w = this.workerVoice();
    for (const [n, v] of this.xp) if (v === w) return `Microsoft ${n} (Windows XP voice)`;
    return w === this.sam ? 'SAM (Software Automatic Mouth)' : 'VOX via VoxTalk';
  }
  engineLabel() {
    if (this.workerVoice() === this.sam && !this.prefs.voice.startsWith('builtin:'))
      return this.workerStatus || 'No device voice found, so SAM (Software Automatic Mouth) is used instead.';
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
  holdSpeech() {
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    this.holds.add(pending);
    return () => {
      if (!this.holds.delete(pending)) return;
      release();
      this.next();
    };
  }
  async waitForSounds() {
    while (this.holds.size) await Promise.all(this.holds);
  }
  next() {
    if (this.holds.size || this.busy || !this.queue.length) return;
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
    }, () => this.waitForSounds());
  }
  test() {
    const state = this.state();
    if (state.deaf || state.transmitting || this.holds.size) return;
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

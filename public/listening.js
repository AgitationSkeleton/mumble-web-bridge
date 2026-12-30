// Local listening helpers: per-user local volume/mute and spoken events.
// Policy helpers are from the reviewed staging/security proposal. Speech uses the
// browser's on-device voices only (SpeechSynthesisVoice.localService); text never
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
  constructor(store, getState) {
    this.store = store;
    this.getState = getState;
    this.prefs = {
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
    this.prefs[k] = v;
    this.store.set({ enabled: 'speech', chat: 'speechChat', status: 'speechEvents', privateOptIn: 'speechPrivate', selfOptIn: 'speechSelf', voice: 'speechVoice', volume: 'speechVolume' }[k], v);
    if (k === 'enabled' && !v) this.cancel();
  }
  localVoices() { return this.voices.filter((v) => v.localService === true); }
  voice() { return localVoice(this.voices, navigator.language || 'en', this.prefs.voice); }
  engineLabel() {
    if (!this.api) return 'Speech isn’t available in this browser.';
    const v = this.voice();
    return v ? `On-device voice: ${v.name}` : 'No on-device voice found, so events are shown but not spoken.';
  }
  state() { return { ...this.getState(), enabled: this.prefs.enabled, chat: this.prefs.chat, status: this.prefs.status, privateOptIn: this.prefs.privateOptIn, selfOptIn: this.prefs.selfOptIn }; }

  // event: {kind, generation, text, self?, muted?, private?}
  // Events that arrive while you're transmitting are queued (not dropped) and spoken once you
  // stop, so speech never plays into an open mic but your own sent messages still get read.
  say(event) {
    if (!this.api || !maySpeak(event, { ...this.state(), transmitting: false })) return;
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
    if (Date.now() - ev.at > EXPIRE_MS || !maySpeak(ev, { ...this.state(), transmitting: false })) return this.next();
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
  test() {
    if (!this.api) return;
    const v = this.voice(); if (!v) return;
    this.api.cancel();
    const u = new SpeechSynthesisUtterance('This is how chat will sound.');
    u.voice = v; u.lang = v.lang; u.volume = Math.min(1, this.prefs.volume / 100);
    this.api.speak(u);
  }
  // transmission started: stop the current utterance but keep it (and the queue) for later
  pauseForTalk() {
    if (!this.busy) return;
    if (this.current) this.queue.unshift(this.current);
    clearTimeout(this.timer);
    this.busy = false;
    try { this.api?.cancel(); } catch {}
  }
  resume() { this.next(); }
  cancel() {
    this.current = null;
    this.queue.length = 0;
    clearTimeout(this.timer);
    this.busy = false;
    try { this.api?.cancel(); } catch {}
  }
}

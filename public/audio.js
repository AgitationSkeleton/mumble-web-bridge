// Voice in/out using Opus. Playback: one decoder per speaker, decoded frames scheduled
// on a shared AudioContext with a small jitter buffer. Capture: AudioWorklet -> 20 ms
// frames -> encoder -> callback. WebCodecs (AudioDecoder/AudioEncoder) when available;
// otherwise libopus in WebAssembly (opus-worker.js), e.g. Firefox ESR 128 and Pale Moon.

const hasWebCodecsDecode = () => typeof AudioDecoder === 'function' && typeof EncodedAudioChunk === 'function';
const hasWebCodecsEncode = () => typeof AudioEncoder === 'function' && typeof AudioData === 'function';
const hasWasm = () => typeof WebAssembly === 'object' && typeof Worker === 'function';

export function voiceSupport() {
  return {
    decode: hasWebCodecsDecode() || hasWasm(),
    encode: (hasWebCodecsEncode() || hasWasm()) && !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia),
    worklet: typeof AudioWorkletNode === 'function',
    codec: hasWebCodecsDecode() && hasWebCodecsEncode() ? 'webcodecs' : hasWasm() ? 'wasm' : 'none',
  };
}

function opusWorker() { return new Worker(new URL('./opus-worker.js', import.meta.url), { type: 'module' }); }

const JITTER = 0.06;     // seconds of buffer when a stream (re)starts
const MAX_AHEAD = 0.4;   // drop audio that would play this far in the future

export class VoiceOut {
  constructor(ctx) {
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.connect(ctx.destination);
    this.streams = new Map(); // session -> {decoder, gain, next, ts}
    this.deaf = false;
    this.decoded = 0;
    this.native = hasWebCodecsDecode();
    if (!this.native) {
      this.worker = opusWorker();
      this.worker.onmessage = ({ data }) => {
        if (data.op === 'pcm') { const s = this.streams.get(data.session); if (s) { this.decoded++; this.schedule(s, data.pcm, 48000); } }
        else if (data.op === 'error') console.warn('opus worker:', data.message);
      };
    }
  }
  // local-only: never sent to the server
  setUserGain(session, g) {
    const s = this.streams.get(session);
    if (!s) return;
    const t = this.ctx.currentTime;
    s.gain.gain.cancelScheduledValues(t);
    s.gain.gain.setValueAtTime(s.gain.gain.value, t);
    s.gain.gain.linearRampToValueAtTime(g, t + 0.015);
  }
  setVolume(v) { this.master.gain.value = this.deaf ? 0 : v; this.volume = v; }
  setDeaf(d) { this.deaf = d; this.master.gain.value = d ? 0 : (this.volume ?? 1); }

  stream(session) {
    let s = this.streams.get(session);
    if (s && (!this.native || s.decoder.state !== 'closed')) return s;
    const gain = this.ctx.createGain();
    gain.gain.value = this.gainFor ? this.gainFor(session) : 1;   // local per-user volume/mute, set before the first sample
    gain.connect(this.master);
    s = { gain, next: 0, ts: 0, decoder: null };
    if (!this.native) { this.streams.set(session, s); return s; }
    s.decoder = new AudioDecoder({
      output: (ad) => this.play(s, ad),
      error: () => { /* recreated on next packet */ },
    });
    s.decoder.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: 1 });
    this.streams.set(session, s);
    return s;
  }

  packet(session, data) {
    if (this.deaf || data.length === 0) return;
    const s = this.stream(session);
    if (!this.native) { this.worker.postMessage({ op: 'dec', session, data: data.slice() }); return; }
    if (s.decoder.decodeQueueSize > 20) return;
    try {
      s.decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp: s.ts, data }));
      s.ts += 20000;
    } catch { this.drop(session); }
  }

  play(s, ad) {
    try {
      this.decoded++;
      const tmp = new Float32Array(ad.numberOfFrames);
      ad.copyTo(tmp, { planeIndex: 0, format: 'f32-planar' });
      this.schedule(s, tmp, ad.sampleRate);
    } finally { ad.close(); }
  }

  schedule(s, pcm, rate) {
    {
      const buf = this.ctx.createBuffer(1, pcm.length, rate);
      buf.copyToChannel(pcm, 0);
      const now = this.ctx.currentTime;
      if (s.next < now + 0.005) s.next = now + JITTER;
      if (s.next > now + MAX_AHEAD) return; // too far behind; skip to catch up
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.connect(s.gain);
      src.start(s.next);
      s.next += buf.duration;
    }
  }

  drop(session) {
    const s = this.streams.get(session);
    if (!s) return;
    if (!this.native) this.worker?.postMessage({ op: 'dec-drop', session });
    try { s.decoder?.close(); } catch {}
    s.gain.disconnect();
    this.streams.delete(session);
  }

  close() { for (const k of [...this.streams.keys()]) this.drop(k); this.worker?.terminate(); this.worker = null; }
}

export class VoiceIn {
  // onPacket(Uint8Array opusData, boolean terminator); onLevel(rms)
  constructor(ctx, { onPacket, onLevel, bitrate = 40000 }) {
    this.ctx = ctx;
    this.onPacket = onPacket;
    this.onLevel = onLevel;
    this.bitrate = bitrate;
    this.transmitting = false;
    this.ts = 0;
    this.endTs = -1;
  }

  async start(constraints) {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true, ...constraints },
      video: false,
    });
    // Firefox can't connect a mic running at another sample rate into a 48 kHz context
    // ("different sample-rate is currently not supported"); then capture in a context at
    // the device's native rate. The worklet resamples to 48 kHz either way.
    let cap = this.ctx;
    try { this.src = cap.createMediaStreamSource(this.stream); }
    catch (e) {
      cap = this.capCtx = new AudioContext();
      this.src = cap.createMediaStreamSource(this.stream);
    }
    await cap.audioWorklet.addModule('capture-worklet.js');
    this.node = new AudioWorkletNode(cap, 'capture-processor', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: 'explicit' });
    this.node.port.onmessage = (e) => this.frame(e.data.pcm, e.data.rms);
    // route through a silent gain so every browser keeps pulling the node
    this.sink = cap.createGain();
    this.sink.gain.value = 0;
    this.src.connect(this.node);
    this.node.connect(this.sink);
    this.sink.connect(cap.destination);
    if (cap.state === 'suspended') await cap.resume().catch(() => {});
    await this.makeEncoder();
  }

  async makeEncoder() {
    if (!hasWebCodecsEncode()) {
      this.wasm = true;
      this.worker ??= opusWorker();
      this.worker.onmessage = ({ data }) => {
        if (data.op === 'packet') this.onPacket(data.data, data.term);
        else if (data.op === 'error') console.warn('opus worker:', data.message);
      };
      this.worker.postMessage({ op: 'enc-init', bitrate: this.bitrate });
      return;
    }
    const base = { codec: 'opus', sampleRate: 48000, numberOfChannels: 1, bitrate: this.bitrate };
    const want = { ...base, opus: { frameDuration: 20000, complexity: 8, application: 'voip', format: 'opus' } };
    let cfg = base;
    try { if ((await AudioEncoder.isConfigSupported(want)).supported) cfg = want; } catch {}
    this.encoder = new AudioEncoder({
      output: (chunk) => {
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        const term = this.endTs >= 0 && chunk.timestamp >= this.endTs;
        if (term) this.endTs = -1;
        this.onPacket(data, term);
      },
      error: (e) => { console.warn('encoder error', e); this.makeEncoder(); },
    });
    this.encoder.configure(cfg);
  }

  frame(pcm, rms) {
    this.onLevel?.(rms);
    if (!this.transmitting) return;
    if (this.wasm) { this.worker?.postMessage({ op: 'enc', pcm, term: false }, [pcm.buffer]); return; }
    if (!this.encoder || this.encoder.state !== 'configured') return;
    this.encode(pcm);
  }

  encode(pcm) {
    const ad = new AudioData({ format: 'f32-planar', sampleRate: 48000, numberOfFrames: pcm.length, numberOfChannels: 1, timestamp: this.ts, data: pcm });
    this.ts += 20000;
    try { this.encoder.encode(ad); } finally { ad.close(); }
  }

  setTransmitting(on) {
    if (on === this.transmitting) return;
    this.transmitting = on;
    if (!on && this.wasm) { this.worker?.postMessage({ op: 'enc', pcm: new Float32Array(960), term: true }); return; }
    if (!on && this.encoder && this.encoder.state === 'configured') {
      // end the talk spurt: one silent frame flagged as terminator, then flush
      this.endTs = this.ts;
      this.encode(new Float32Array(960));
      this.encoder.flush().catch(() => {});
    }
  }

  stop() {
    this.transmitting = false;
    try { this.src?.disconnect(); } catch {}
    try { this.sink?.disconnect(); } catch {}
    try { this.node?.port.close(); } catch {}
    this.stream?.getTracks().forEach((t) => t.stop());
    try { this.encoder?.close(); } catch {}
    this.encoder = null;
    this.worker?.terminate(); this.worker = null;
    this.capCtx?.close().catch(() => {}); this.capCtx = null;
  }
}

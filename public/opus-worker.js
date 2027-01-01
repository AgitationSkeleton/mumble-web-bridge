// Opus encode/decode in WebAssembly, for browsers without WebCodecs audio
// (Firefox ESR 128, Pale Moon, ...). libopus 1.6.1, see opus/README.txt.
// Messages in:  {op:'enc-init', bitrate} | {op:'enc', pcm:Float32Array(960), term}
//               {op:'dec', session, data:Uint8Array} | {op:'dec-drop', session}
// Messages out: {op:'ready'} | {op:'packet', data, term} | {op:'pcm', session, pcm} | {op:'error', message}
const APPLICATION_VOIP = 2048, SET_BITRATE = 4002, SET_COMPLEXITY = 4010, FRAME = 960, MAX_FRAME = 5760;
let x, enc = 0, pcmIn = 0, pkt = 0, pcmOut = 0, arg = 0, err = 0;
const decoders = new Map();   // session -> decoder pointer
const pending = [];

const ready = (async () => {
  const { instance } = await WebAssembly.instantiateStreaming(fetch('./opus.wasm'), {});
  x = instance.exports;
  x._initialize();
  pcmIn = x.malloc(FRAME * 4); pkt = x.malloc(1500); pcmOut = x.malloc(MAX_FRAME * 4); arg = x.malloc(4); err = x.malloc(4);
})();

function i32(ptr) { return new Int32Array(x.memory.buffer, ptr, 1); }

function handle(m) {
  if (m.op === 'enc-init') {
    if (enc) x.opus_encoder_destroy(enc);
    enc = x.opus_encoder_create(48000, 1, APPLICATION_VOIP, err);
    if (i32(err)[0] !== 0 || !enc) throw new Error('opus encoder init failed');
    i32(arg)[0] = Math.max(8000, Math.min(128000, m.bitrate | 0 || 40000)); x.opus_encoder_ctl(enc, SET_BITRATE, arg);
    i32(arg)[0] = 8; x.opus_encoder_ctl(enc, SET_COMPLEXITY, arg);
  } else if (m.op === 'enc') {
    if (!enc || !(m.pcm instanceof Float32Array) || m.pcm.length !== FRAME) return;
    new Float32Array(x.memory.buffer, pcmIn, FRAME).set(m.pcm);
    const n = x.opus_encode_float(enc, pcmIn, FRAME, pkt, 1500);
    if (n > 0) self.postMessage({ op: 'packet', data: new Uint8Array(x.memory.buffer, pkt, n).slice(), term: !!m.term });
  } else if (m.op === 'dec') {
    const data = m.data;
    if (!(data instanceof Uint8Array) || !data.length || data.length > 1500) return;
    let d = decoders.get(m.session);
    if (!d) {
      if (decoders.size >= 256) return;   // bounded: one decoder per speaking user
      d = x.opus_decoder_create(48000, 1, err);
      if (i32(err)[0] !== 0 || !d) return;
      decoders.set(m.session, d);
    }
    new Uint8Array(x.memory.buffer, pkt, data.length).set(data);
    const n = x.opus_decode_float(d, pkt, data.length, pcmOut, MAX_FRAME, 0);
    if (n > 0) {
      const pcm = new Float32Array(x.memory.buffer, pcmOut, n).slice();
      self.postMessage({ op: 'pcm', session: m.session, pcm }, [pcm.buffer]);
    }
  } else if (m.op === 'dec-drop') {
    const d = decoders.get(m.session);
    if (d) { x.opus_decoder_destroy(d); decoders.delete(m.session); }
  }
}

self.onmessage = ({ data }) => {
  if (!x) { pending.push(data); return; }
  try { handle(data); } catch (e) { self.postMessage({ op: 'error', message: String(e.message || e) }); }
};
ready.then(() => {
  for (const m of pending.splice(0)) { try { handle(m); } catch (e) { self.postMessage({ op: 'error', message: String(e.message || e) }); } }
  self.postMessage({ op: 'ready' });
}, (e) => self.postMessage({ op: 'error', message: 'opus.wasm failed to load: ' + (e.message || e) }));

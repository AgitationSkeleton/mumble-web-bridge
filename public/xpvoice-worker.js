// Microsoft Sam / Mike / Mary (Windows XP SAPI 5 voices), synthesized locally in the browser.
// Engine: github.com/KamiKitsune420/ms-sam-mike-mary-decomp (MIT, portable C reconstruction, no
// Microsoft code) compiled to xpvoice.wasm (tools/xpvoice/). Voice data: the original Microsoft
// files served from xpvoices/ and fetched on first use. Same message contract as sam-worker.js:
//   in  {id, text}   out {id, samples: Float32Array (22050 Hz)} | {id, empty:true} | {id, error}
// The voice comes from this worker's URL: xpvoice-worker.js?voice=Sam|Mike|Mary
const VOICES = { Sam: ['Sam.spd', 'Sam.sdf'], Mike: ['Mike.spd', 'Mike.sdf'], Mary: ['Mary.spd', 'Mary.sdf'] };
const voice = new URL(self.location.href).searchParams.get('voice');
let engine;

function wasi(getMemory) {
  const view = () => new DataView(getMemory().buffer);
  return {
    fd_write: (fd, iovs, n, out) => { const v = view(); let t = 0; for (let i = 0; i < n; i++) t += v.getUint32(iovs + i * 8 + 4, true); v.setUint32(out, t, true); return 0; },
    fd_close: () => 0, fd_seek: () => 0,
    environ_sizes_get: (a, b) => { const v = view(); v.setUint32(a, 0, true); v.setUint32(b, 0, true); return 0; },
    environ_get: () => 0,
    proc_exit: (code) => { throw new Error('engine exit ' + code); },
  };
}

async function load() {
  if (!VOICES[voice]) throw new Error('unknown voice');
  const bytes = async (name) => {
    const r = await fetch('./xpvoices/' + name);
    if (!r.ok) throw new Error('voice data unavailable');
    return new Uint8Array(await r.arrayBuffer());
  };
  let x;
  const [{ instance }, spd, sdf, lex, lts] = await Promise.all([
    WebAssembly.instantiateStreaming(fetch('./xpvoice.wasm'), { wasi_snapshot_preview1: wasi(() => x.memory) }),
    bytes(VOICES[voice][0]), bytes(VOICES[voice][1]), bytes('LTTS1033.LXA'), bytes('r1033tts.LXA'),
  ]);
  x = instance.exports;
  x._initialize();
  const put = (buf) => { const p = x.xp_alloc(buf.length); new Uint8Array(x.memory.buffer, p, buf.length).set(buf); return p; };
  // base pitch: "Vois" header, little-endian int at 0x318 of the .sdf (Sam 100, Mike 110, Mary 189 Hz)
  const pitch = sdf.length >= 0x31c && String.fromCharCode(...sdf.subarray(0, 4)) === 'Vois'
    ? new DataView(sdf.buffer, sdf.byteOffset).getInt32(0x318, true) : 0;
  const handle = x.xp_open(put(spd), spd.length, put(lex), lex.length, put(lts), lts.length, pitch);
  if (!handle) throw new Error('voice failed to load');
  return { x, handle, put };
}

function clean(text) {
  return String(text).slice(0, 300).normalize('NFKC')
    .replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cs}<>]/gu, ' ').replace(/\s+/g, ' ').trim();
}

self.onmessage = async ({ data: { id, text } }) => {
  try {
    const plain = clean(text);
    if (!/[\p{L}\p{N}]/u.test(plain)) return self.postMessage({ id, empty: true });
    const { x, handle, put } = await (engine ??= load());
    const utf8 = new TextEncoder().encode(plain + '\0');
    const tp = put(utf8);
    const n = x.xp_speak(handle, tp);
    x.xp_free(tp);
    if (n <= 0) return self.postMessage({ id, empty: true });
    const pcm = new Int16Array(x.memory.buffer, x.xp_pcm(), n);
    const samples = new Float32Array(n);
    for (let i = 0; i < n; i++) samples[i] = pcm[i] / 32768;
    self.postMessage({ id, samples }, [samples.buffer]);
  } catch (error) {
    engine = null;
    self.postMessage({ id, error: String(error.message || error) });
  }
};

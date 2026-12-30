// s-macke/SAM's reciter and synthesizer, running locally with no host imports.
let modulePromise;
function phrases(text) {
  const plain = text.slice(0, 240).normalize('NFKD').toUpperCase()
    .replace(/[\u0300-\u036f]/g, '').replace(/[^A-Z0-9' ,.!?]/g, ' ')
    .replace(/[.!?]+/g, s => s[0] === '?' ? '?' : '.').replace(/,+/g, ',');
  // Bound each call to the vintage reciter. Digits can expand to several phonemes.
  const result = [];
  let part = '', cost = 0;
  for (const word of plain.match(/[A-Z0-9']+[,.?]?/g) || []) {
    const weight = w => w.length + 3 * (w.match(/[0-9]/g) || []).length;
    if (part && cost + 1 + weight(word) > 32) { result.push(part); part = ''; cost = 0; }
    for (const c of (part ? ' ' : '') + word) {
      if (cost + weight(c) > 32) { result.push(part); part = ''; cost = 0; }
      part += c;
      cost += weight(c);
    }
    if (/[.?]$/.test(word)) { result.push(part); part = ''; cost = 0; }
  }
  if (part) result.push(part);
  return result;
}

self.onmessage = async ({data: {id, text}}) => {
  try {
    const parts = phrases(text).filter(s => /[A-Z0-9]/.test(s));
    if (!parts.length) return self.postMessage({id, empty:true});
    const module = await (modulePromise ??= WebAssembly.compileStreaming(fetch('./sam.wasm')));
    const chunks = [];
    let size = 0;
    for (const part of parts) {
      // SAM uses global state. Start each phrase with a clean memory image.
      const api = new WebAssembly.Instance(module).exports;
      new Uint8Array(api.memory.buffer, api.text(), part.length).set(new TextEncoder().encode(part));
      const n = api.render(part.length);
      if (!n) continue;
      const bytes = new Uint8Array(api.memory.buffer, api.GetBuffer(), n);
      chunks.push(Float32Array.from(bytes, b => (b - 128) / 128));
      size += n + 880;
      if (size > 22050 * 30) break;
    }
    if (!chunks.length) return self.postMessage({id, empty:true});
    const samples = new Float32Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      samples.set(chunk, offset);
      offset += chunk.length + 880;
    }
    self.postMessage({id, samples}, [samples.buffer]);
  } catch (error) {
    self.postMessage({id, error: String(error.message)});
  }
};

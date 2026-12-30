// Lazy, same-origin synthesis. Only this worker receives Wasm permission.
import { V86 } from './vox/vendor/libv86.mjs';
import { createEngine } from './vox/js/engine.js';
import { render, voxDefaults, SOUND_EFFECTS } from './vox/js/voice.js';

SOUND_EFFECTS.length = 0; // message words are never sound commands
async function asset(path) {
  const response = await fetch('./vox/engine/' + path);
  if (!response.ok) throw Error('Missing VOX asset');
  return response;
}
async function start() {
  const [boot, data] = await Promise.all([asset('kernel.bin'), asset('engine.vxrd.gz')]);
  const stream = data.body.pipeThrough(new DecompressionStream('gzip'));
  const engine = createEngine({
    V86, wasmPath: new URL('./vox/vendor/v86.wasm', self.location.href).href,
    kernel: await boot.arrayBuffer(), ramdisk: await new Response(stream).arrayBuffer()
  });
  await engine.ready;
  return engine;
}
let ready;
self.onmessage = async ({data}) => {
  try {
    const plain = data.text.slice(0,240).normalize('NFKD')
      .replace(/[^a-zA-Z0-9 ',.?!-]/g, ' ').replace(/[,!?.]+/g, '.').trim();
    if (!/[a-zA-Z0-9]/.test(plain)) return self.postMessage({id:data.id, empty:true});
    const engine = await (ready ??= start());
    const samples = await render(engine, voxDefaults(), {sampleRate:11025, eightBit:true}, plain);
    self.postMessage({id:data.id, samples}, [samples.buffer]);
  } catch (error) {
    self.postMessage({id:data.id, error:String(error.message)});
  }
};

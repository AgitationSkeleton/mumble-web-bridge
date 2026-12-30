// Copy the local synthesis subset only. No web UI, MP3 encoder or game sound effects.
import { copyFile, mkdir } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
if (!process.argv[2]) throw Error('Usage: node install-vox.mjs /path/to/voxtalk');
const root = resolve(process.argv[2]);
const target = fileURLToPath(new URL('./public/vox/', import.meta.url));
const files = [
  'js/voice.js', 'js/dsp.js', 'js/engine.js', 'js/voxdata.js',
  'engine/kernel.bin', 'engine/engine.vxrd.gz',
  'vendor/libv86.mjs', 'vendor/v86.wasm', 'vendor/v86-LICENSE.txt'
];
for (const name of files) {
  await mkdir(resolve(target, dirname(name)), { recursive: true });
  await copyFile(resolve(root, 'docs', name), resolve(target, name));
}
await copyFile(resolve(root, 'LICENSE'), resolve(target, 'LICENSE.txt'));
await copyFile(resolve(root, 'THIRD_PARTY_NOTICES.md'), resolve(target, 'THIRD_PARTY_NOTICES.txt'));
console.log('VOX installed. Set SITE.vox to true in public/config.js and restart the bridge.');

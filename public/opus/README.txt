opus.wasm: libopus 1.6.1 (https://opus-codec.org, BSD-3-Clause, see LICENSE-libopus.txt),
built unmodified from the official release tarball
  https://downloads.xiph.org/releases/opus/opus-1.6.1.tar.gz
  sha256 6ffcb593207be92584df15b32466ed64bbec99109f007c82205f0194572411a1
with zig 0.17.1 (zig cc -target wasm32-wasi -O2 -mexec-model=reactor, float build,
no DNN/DRED), via tools/build_opus_wasm.py. The module has no imports; it is used only
by opus-worker.js as a fallback when the browser lacks WebCodecs audio (e.g. Firefox ESR 128).

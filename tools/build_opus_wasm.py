"""Build libopus (float, no DNN/DRED) to a small wasm32-wasip1 reactor module with zig.

usage: python build_opus_wasm.py <opus-src-dir> <zig.exe> <out.wasm>
"""
import re
import subprocess
import sys
from pathlib import Path

src, zig, out = Path(sys.argv[1]), sys.argv[2], Path(sys.argv[3])


def mk(name, var):
    """Return the .c files listed in a make variable (VAR = a.c \\ b.c ...)."""
    files, on = [], False
    for line in (src / name).read_text().splitlines():
        if not on:
            if not re.match(r"^" + var + r"\s*=", line):
                continue
            on = True
            line = line.split("=", 1)[1]
        cont = line.rstrip().endswith("\\")
        files += [t for t in line.replace("\\", " ").split() if t.endswith(".c")]
        if not cont:
            break
    return files


files = (mk("celt_sources.mk", "CELT_SOURCES") + mk("silk_sources.mk", "SILK_SOURCES")
         + mk("silk_sources.mk", "SILK_SOURCES_FLOAT") + mk("opus_sources.mk", "OPUS_SOURCES")
         + mk("opus_sources.mk", "OPUS_SOURCES_FLOAT"))
exports = ["opus_encoder_create", "opus_encoder_destroy", "opus_encode_float", "opus_encoder_ctl",
           "opus_decoder_create", "opus_decoder_destroy", "opus_decode_float", "opus_packet_get_nb_samples",
           "malloc", "free"]
inc = ["include", "celt", "silk", "silk/float", "src", "."]
cmd = [zig, "cc", "-target", "wasm32-wasi", "-O2", "-mexec-model=reactor",
       "-DOPUS_BUILD", "-DUSE_ALLOCA", "-DHAVE_LRINTF", "-DHAVE_LRINT", "-DNDEBUG",
       *[a for d in inc for a in ("-I", str(src / d))],
       *[str(src / f) for f in files],
       "-Wl,--no-entry", "-Wl,--strip-all", "-s", *[f"-Wl,--export={e}" for e in exports], "-o", str(out)]
print(len(files), "source files")
r = subprocess.run(cmd, capture_output=True, text=True)
print(chr(10).join(l for l in (r.stdout + r.stderr).splitlines() if "error" in l.lower())[:3000])
if r.returncode: sys.exit(r.returncode)
print("built", out, out.stat().st_size, "bytes")

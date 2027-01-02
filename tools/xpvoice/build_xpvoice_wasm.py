"""Build xpvoice.wasm: the ms-sam-mike-mary-decomp library + xpvoice_wasm.c, with zig.

usage: python build_xpvoice_wasm.py <decomp-repo-dir> <zig.exe> <out.wasm>
"""
import subprocess, sys
from pathlib import Path
repo, zig, out = Path(sys.argv[1]), sys.argv[2], Path(sys.argv[3])
here = Path(__file__).resolve().parent
lib = ["sam.c", "sam_lex.c", "sam_morph.c", "sam_pos.c", "sam_norm.c", "sam_front.c"]
cmd = [zig, "cc", "-target", "wasm32-wasi", "-O2", "-std=c99", "-mexec-model=reactor",
       "-I", str(repo / "src"), *[str(repo / "src" / f) for f in lib], str(here / "xpvoice_wasm.c"),
       "-Wl,--no-entry", "-Wl,--strip-all", "-s", "-o", str(out)]
r = subprocess.run(cmd, capture_output=True, text=True)
print("\n".join(l for l in (r.stdout + r.stderr).splitlines() if "error" in l.lower())[:3000])
if r.returncode: sys.exit(r.returncode)
print("built", out, out.stat().st_size, "bytes")

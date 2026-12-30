"""Build a local SAM worker module from s-macke/SAM with Zig 0.13.0."""
from pathlib import Path
import argparse
import subprocess
import tempfile

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('checkout', type=Path, help='s-macke/SAM checkout')
parser.add_argument('--zig', default='zig')
parser.add_argument('--out', type=Path, default=Path(__file__).resolve().parent / 'public' / 'sam.wasm')
args = parser.parse_args()
src = args.checkout.resolve() / 'src'
with tempfile.TemporaryDirectory() as temp:
    d = Path(temp)
    # No filesystem, devices or OS calls. Each short phrase gets a fresh instance.
    (d/'stdio.h').write_text('#define printf(...) ((void)0)\n')
    (d/'stdlib.h').write_text('#define NULL ((void*)0)\nvoid *malloc(unsigned);\n#define abs(x) __builtin_abs(x)\n')
    (d/'string.h').write_text('unsigned strlen(const char *);\n')
    (d/'bridge.c').write_text("""
#include "sam.h"
#include "reciter.h"
int debug = 0;
static unsigned char phrase[256];
static unsigned char pcm[22050 * 20];
unsigned strlen(const char *s) { unsigned i=0; while (s[i]) i++; return i; }
void *malloc(unsigned n) { if (n > sizeof pcm) __builtin_trap(); return pcm; }
unsigned char *text(void) { return phrase; }
int render(int n) {
    if (n < 1 || n > 36) return 0;
    phrase[n] = '[';
    if (!TextToPhonemes(phrase)) return 0;
    SetInput((char *)phrase);
    if (!SAMMain()) return 0;
    int size = GetBufferLength()/50;
    return size > 0 && size <= sizeof pcm ? size : 0;
}
""")
    cmd = [args.zig, 'cc', '-target', 'wasm32-freestanding', '-nostdlib', '-fno-builtin',
           '-Os', '-flto', '-fcommon', '-Wl,--no-entry', '-Wl,--export-memory',
           '-Wl,--export=text', '-Wl,--export=render', '-Wl,--export=GetBuffer',
           '-I', str(d), '-I', str(src), str(d/'bridge.c')]
    for name in ['sam.c', 'reciter.c', 'render.c']:
        if name == 'reciter.c':
            # Share the legacy register globals with sam.c on modern linkers.
            code = (src/name).read_text(encoding='latin1')
            (d/name).write_text(code.replace('unsigned char A, X, Y;', 'extern unsigned char A, X, Y;'), encoding='latin1')
            cmd.append(str(d/name))
        else:
            cmd.append(str(src/name))
    subprocess.run(cmd + ['-o', str(d/'sam.wasm')], check=True, cwd=d)
    args.out.write_bytes((d/'sam.wasm').read_bytes())
    print('Built', args.out, args.out.stat().st_size, 'bytes')

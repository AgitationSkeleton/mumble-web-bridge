/* WebAssembly wrapper for the Microsoft Sam/Mike/Mary reconstruction
 * (github.com/KamiKitsune420/ms-sam-mike-mary-decomp, MIT). The browser fetches the original
 * voice data (Voice.spd, LTTS1033.LXA, r1033tts.LXA) and hands the bytes in; text is plain
 * (no SAPI XML); output is 16-bit mono PCM at the voice's rate, capped at MAX_SAMPLES. */
#include <stdlib.h>
#include <string.h>
#include "sam.h"

#define MAX_SAMPLES (22050 * 40)

static int16_t *out_buf;
static size_t out_len, out_cap;

__attribute__((export_name("xp_alloc"))) void *xp_alloc(size_t n) { return malloc(n); }
__attribute__((export_name("xp_free"))) void xp_free(void *p) { free(p); }

/* spd/lex/lts must stay allocated for the handle's lifetime (the engine may keep pointers). */
__attribute__((export_name("xp_open")))
sam_tts *xp_open(const void *spd, size_t spd_n, const void *lex, size_t lex_n, const void *lts, size_t lts_n, int base_pitch) {
    sam_params p;
    char err[256];
    sam_params_default(&p);
    if (base_pitch > 40 && base_pitch < 400) p.base_pitch = (float)base_pitch;
    return sam_tts_new_mem(spd, spd_n, lex, lex_n, lts, lts_n, &p, err, sizeof err);
}

static void collect(const int16_t *pcm, size_t n, void *user) {
    (void)user;
    if (out_len >= MAX_SAMPLES) return;
    if (n > MAX_SAMPLES - out_len) n = MAX_SAMPLES - out_len;
    if (out_len + n > out_cap) {
        size_t cap = out_cap ? out_cap * 2 : 65536;
        while (cap < out_len + n) cap *= 2;
        int16_t *b = realloc(out_buf, cap * sizeof *b);
        if (!b) return;
        out_buf = b; out_cap = cap;
    }
    memcpy(out_buf + out_len, pcm, n * sizeof *pcm);
    out_len += n;
}

/* Renders NUL-terminated UTF-8 text; returns the number of samples (read them via xp_pcm). */
__attribute__((export_name("xp_speak"))) int xp_speak(sam_tts *t, const char *text) {
    out_len = 0;
    if (!t || !text) return -1;
    if (sam_tts_speak_pcm(t, text, collect, NULL) < 0) return -1;
    return (int)out_len;
}
__attribute__((export_name("xp_pcm"))) const int16_t *xp_pcm(void) { return out_buf; }
__attribute__((export_name("xp_rate"))) int xp_rate(sam_tts *t) { (void)t; return 22050; }
__attribute__((export_name("xp_close"))) void xp_close(sam_tts *t) { if (t) sam_tts_free(t); }

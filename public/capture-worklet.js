// Captures mono mic audio, resamples to 48 kHz if the context runs at another
// rate, and posts 20 ms frames (960 samples) with their RMS level.
class CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 48000;   // input samples per output sample
    this.pos = 0;                       // fractional read position in `prev`+current
    this.last = 0;                      // last input sample of previous block
    this.out = new Float32Array(960);
    this.n = 0;
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    if (this.ratio === 1) {
      for (let i = 0; i < ch.length; i++) this.push(ch[i]);
    } else {
      // linear interpolation; position is relative to sample -1 (= this.last)
      let pos = this.pos;
      while (pos < ch.length - 1) {
        const i = Math.floor(pos);
        const frac = pos - i;
        const a = i < 0 ? this.last : ch[i];
        const b = ch[i + 1];
        this.push(a + (b - a) * frac);
        pos += this.ratio;
      }
      this.pos = pos - ch.length;
      this.last = ch[ch.length - 1];
    }
    return true;
  }
  push(v) {
    this.out[this.n++] = v;
    if (this.n === 960) {
      let sum = 0;
      for (let i = 0; i < 960; i++) sum += this.out[i] * this.out[i];
      const pcm = this.out;
      this.port.postMessage({ pcm, rms: Math.sqrt(sum / 960) }, [pcm.buffer]);
      this.out = new Float32Array(960);
      this.n = 0;
    }
  }
}
registerProcessor('capture-processor', CaptureProcessor);

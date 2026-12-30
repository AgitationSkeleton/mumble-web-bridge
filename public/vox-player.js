// Worker synthesis is opt-in. No network speech API or microphone routing.
export class SpeechPlayer {
  constructor(workerPath, rate) {
    this.job = 0;
    this.url = new URL(workerPath, import.meta.url);
    this.rate = rate;
  }
  release() {
    clearTimeout(this.idle);
    this.worker?.terminate();
    this.worker = null;
  }
  stop() {
    this.job++;
    clearTimeout(this.timeout);
    if (this.rendering) this.release();
    this.rendering = false;
    if (this.source) {
      this.source.onended = null;
      this.source.stop();
      this.source.disconnect();
      this.source = null;
    }
    if (this.worker) this.idle = setTimeout(() => this.release(), 60000);
  }
  play(ctx, text, volume, allowed, started, finish, waitForSounds) {
    this.stop();
    clearTimeout(this.idle);
    const id = this.job;
    const done = error => {
      if (id !== this.job) return;
      this.stop();
      if (error) this.release();
      finish(error);
    };
    try {
      if (!ctx) throw Error('Audio unavailable');
      ctx.resume().catch(done);
      this.worker ??= new Worker(this.url, {type:'module'});
      this.rendering = true;
      this.timeout = setTimeout(() => done(Error('Synthesis timed out')), 30000);
      this.worker.onerror = () => done(Error('Worker unavailable'));
      this.worker.onmessage = async ({data}) => {
        if (id !== this.job || data.id !== id) return;
        this.rendering = false;
        if (data.error) return done(Error(data.error));
        // Notifications can arrive while the worker is rendering the utterance.
        clearTimeout(this.timeout);
        await waitForSounds?.();
        if (id !== this.job) return;
        if (data.empty || !allowed()) return done();
        try {
          const buffer = ctx.createBuffer(1, data.samples.length, this.rate);
          buffer.copyToChannel(data.samples, 0);
          const out = ctx.createGain();
          out.gain.value = Math.min(1, Math.max(0, volume / 100));
          const src = this.source = ctx.createBufferSource();
          src.buffer = buffer;
          src.connect(out).connect(ctx.destination);
          src.onended = () => done();
          clearTimeout(this.timeout);
          this.timeout = setTimeout(() => done(Error('Playback timed out')), 1000 * buffer.duration + 3000);
          src.start();
          started();
        } catch (error) { done(error); }
      };
      this.worker.postMessage({id, text});
    } catch (error) { done(error); }
  }
}

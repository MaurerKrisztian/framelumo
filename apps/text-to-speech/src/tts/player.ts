/** Plays pieces of speech as they are made, so listening starts before the whole text is done. */
export class LivePlayer {
  private ctx: AudioContext | null = null;
  private origin = 0;
  private sources: AudioBufferSourceNode[] = [];

  /** Starts a session; call from a click so the browser lets it play. */
  start() {
    this.stop();
    try {
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return;
      this.ctx = new Ctx();
      void this.ctx.resume();
      this.origin = this.ctx.currentTime + 0.15;
    } catch {
      this.ctx = null;
    }
  }

  /** Queues a piece at `at` seconds into the recording (later if playback has caught up). */
  push(samples: Float32Array, rate: number, at: number) {
    const ctx = this.ctx;
    if (!ctx || !samples.length) return;
    // If generation fell behind playback, shift the timeline so nothing is skipped.
    const when = this.origin + at;
    if (when < ctx.currentTime + 0.05) this.origin += ctx.currentTime + 0.05 - when;
    const buffer = ctx.createBuffer(1, samples.length, rate);
    buffer.copyToChannel(samples as Float32Array<ArrayBuffer>, 0);
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(ctx.destination);
    src.start(this.origin + at);
    this.sources.push(src);
  }

  stop() {
    for (const s of this.sources) {
      try {
        s.stop();
      } catch {
        /* not started */
      }
    }
    this.sources = [];
    void this.ctx?.close().catch(() => {});
    this.ctx = null;
  }

  get playing(): boolean {
    return !!this.ctx;
  }
}

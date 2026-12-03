/**
 * The speakers' end of playback: an AudioWorklet that plays the blocks the engine worker renders
 * (they come straight from the worker over a MessageChannel, never through the page), tells the
 * worker how much it has played so the worker keeps a short queue filled, and tells the page which
 * frame is playing so the playhead follows the sound.
 */
import type { WorkletReport } from './protocol';

const WORKLET = /* js */ `
class MixerOutput extends AudioWorkletProcessor {
  constructor() {
    super();
    this.q = [];
    this.epoch = -1;
    this.played = 0;
    this.engine = null;
    this.tick = 0;
    this.fadeIn = 0;
    this.old = null;
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'port') {
        this.engine = m.port;
        this.engine.onmessage = (ev) => {
          const b = ev.data;
          if (b.epoch !== this.epoch) return;
          b.off = 0;
          this.q.push(b);
        };
      } else if (m.type === 'epoch') {
        // What is playing fades out over the next quantum; the new sound fades in.
        if (this.q.length && !this.old) this.old = this.q[0];
        this.q = [];
        this.epoch = m.epoch;
        this.played = 0;
        this.fadeIn = 0;
      }
    };
  }

  process(inputs, outputs) {
    const out = outputs[0];
    const L = out[0];
    const R = out[1] || out[0];
    const n = L.length;
    if (this.old) {
      const b = this.old;
      this.old = null;
      const m = Math.min(n, b.L.length - b.off);
      for (let i = 0; i < m; i++) {
        const g = 1 - i / m;
        L[i] = b.L[b.off + i] * g;
        R[i] = b.R[b.off + i] * g;
      }
      return true;
    }
    let i = 0;
    let frame = -1;
    while (i < n && this.q.length) {
      const b = this.q[0];
      if (frame < 0) frame = b.frame + b.off;
      const m = Math.min(n - i, b.L.length - b.off);
      L.set(b.L.subarray(b.off, b.off + m), i);
      R.set(b.R.subarray(b.off, b.off + m), i);
      b.off += m;
      i += m;
      if (b.off >= b.L.length) this.q.shift();
    }
    if (this.fadeIn < 256 && i > 0) {
      for (let k = 0; k < i && this.fadeIn < 256; k++, this.fadeIn++) {
        const g = this.fadeIn / 256;
        L[k] *= g;
        R[k] *= g;
      }
    }
    this.played += i;
    if (++this.tick >= 8 || (i < n && i > 0)) {
      this.tick = 0;
      if (this.engine) this.engine.postMessage({ epoch: this.epoch, played: this.played });
      this.port.postMessage({ epoch: this.epoch, frame, time: currentTime, starved: i < n });
    }
    return true;
  }
}
registerProcessor('mixer-output', MixerOutput);
`;

export class Player {
  ctx: AudioContext | null = null;
  private node: AudioWorkletNode | null = null;
  private gain: GainNode | null = null;
  private starting: Promise<AudioContext> | null = null;
  private report: WorkletReport | null = null;
  private vol = 1;
  /** Called with every report from the worklet. */
  onReport: ((r: WorkletReport) => void) | null = null;

  /** Sample rate playback runs at (the device's), or null before the first play. */
  get sampleRate(): number | null {
    return this.ctx?.sampleRate ?? null;
  }

  /**
   * Creates the audio output (call it from a click: browsers only start sound after one) and hands
   * the worklet's end of a channel to `connect`, which gives the other end to the engine.
   */
  start(connect: (port: MessagePort) => void): Promise<AudioContext> {
    if (!this.starting) {
      this.starting = (async () => {
        const ctx = new AudioContext({ latencyHint: 'playback' });
        const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
        try {
          await ctx.audioWorklet.addModule(url);
        } finally {
          URL.revokeObjectURL(url);
        }
        const node = new AudioWorkletNode(ctx, 'mixer-output', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
        const gain = ctx.createGain();
        gain.gain.value = this.vol;
        node.connect(gain).connect(ctx.destination);
        node.port.onmessage = (e: MessageEvent<WorkletReport>) => {
          this.report = e.data;
          this.onReport?.(e.data);
        };
        const channel = new MessageChannel();
        node.port.postMessage({ type: 'port', port: channel.port1 }, [channel.port1]);
        connect(channel.port2);
        this.ctx = ctx;
        this.node = node;
        this.gain = gain;
        return ctx;
      })();
      this.starting.catch(() => (this.starting = null));
    }
    return this.starting;
  }

  /** Drops what is queued (with a short fade) and plays blocks of `epoch` from now on. */
  setEpoch(epoch: number) {
    this.report = null;
    this.node?.port.postMessage({ type: 'epoch', epoch });
  }

  async resume() {
    if (this.ctx && this.ctx.state !== 'running') await this.ctx.resume().catch(() => {});
  }

  async suspend() {
    if (this.ctx && this.ctx.state === 'running') await this.ctx.suspend().catch(() => {});
  }

  set volume(v: number) {
    this.vol = v;
    if (this.gain && this.ctx) this.gain.gain.setTargetAtTime(v, this.ctx.currentTime, 0.02);
  }

  get volume(): number {
    return this.vol;
  }

  /** The mix frame the listener hears right now (by the worklet's last report and the audio clock), or null. */
  heardFrame(epoch: number): number | null {
    const r = this.report;
    const ctx = this.ctx;
    if (!r || !ctx || r.epoch !== epoch || r.frame < 0) return null;
    let now: number;
    const ts = typeof ctx.getOutputTimestamp === 'function' ? ctx.getOutputTimestamp() : null;
    if (ts && ts.contextTime !== undefined && ts.performanceTime !== undefined && ts.contextTime > 0) {
      now = ts.contextTime + Math.max(0, (performance.now() - ts.performanceTime) / 1000);
    } else {
      now = ctx.currentTime - (ctx.outputLatency || ctx.baseLatency || 0);
    }
    // Negative while the reported sound is still on its way to the speakers.
    const dt = Math.max(-0.5, Math.min(0.5, now - r.time));
    return r.frame + (r.starved ? Math.min(0, dt) : dt) * ctx.sampleRate;
  }

  async close() {
    this.node?.disconnect();
    await this.ctx?.close().catch(() => {});
    this.ctx = null;
    this.node = null;
    this.starting = null;
  }
}

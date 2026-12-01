/**
 * Playback with Web Audio. Each segment of the document plays from its block's AudioBuffer,
 * scheduled back to back a little ahead of time, so edits never need the audio to be copied and
 * long files start instantly. Supports a play range, looping, a live effect "insert" (for hearing
 * an effect while its settings change) and level meters.
 */
import { segmentAt, type Doc } from './doc';

/** A chain of Web Audio nodes that an effect puts between the sources and the speakers. */
export interface Chain {
  input: AudioNode;
  output: AudioNode;
  dispose?: () => void;
}

export interface PlayOptions {
  /** First frame to play. */
  from: number;
  /** Frame to stop (or loop) at; the end of the document by default. */
  end?: number;
  /** Repeat [loopStart, end) after reaching `end`. */
  loop?: boolean;
  loopStart?: number;
}

interface Piece {
  /** Context time when the piece starts. */
  time: number;
  frame: number;
  frames: number;
}

const LOOKAHEAD = 1.5;
const TICK_MS = 60;

export class Player {
  private ctx: AudioContext | null = null;
  private input: GainNode | null = null;
  private post: GainNode | null = null;
  private master: GainNode | null = null;
  private analysers: AnalyserNode[] = [];
  private meterBuf = new Float32Array(2048);
  private insert: Chain | null = null;
  private sources = new Set<AudioBufferSourceNode>();
  private pieces: Piece[] = [];
  private timer = 0;

  private doc: Doc | null = null;
  private end = 0;
  private loop = false;
  private loopStart = 0;
  private nextFrame = 0;
  private nextTime = 0;
  private endTime = Infinity;
  private volume = 1;

  playing = false;
  /** Called when playback stops by itself (end reached). */
  onEnded: (() => void) | null = null;

  /** The audio context (created on first use, at the document's sample rate when possible). */
  context(sampleRate: number): AudioContext {
    if (this.ctx && this.ctx.state !== 'closed' && Math.abs(this.ctx.sampleRate - sampleRate) < 1) return this.ctx;
    if (this.ctx && this.ctx.state !== 'closed' && this.rateFallback === sampleRate) return this.ctx;
    this.stopSources();
    void this.ctx?.close().catch(() => {});
    // An effect chain belongs to its context and can't move to the new one.
    this.insert?.dispose?.();
    this.insert = null;
    let ctx: AudioContext;
    try {
      ctx = new AudioContext({ sampleRate, latencyHint: 'interactive' });
      this.rateFallback = null;
    } catch {
      // Rate not supported for output: play through the default rate (resampled by the browser).
      ctx = new AudioContext({ latencyHint: 'interactive' });
      this.rateFallback = sampleRate;
    }
    this.ctx = ctx;
    this.input = ctx.createGain();
    this.post = ctx.createGain();
    this.master = ctx.createGain();
    this.master.gain.value = this.volume;
    this.input.connect(this.post);
    this.post.connect(this.master);
    this.master.connect(ctx.destination);
    const split = ctx.createChannelSplitter(2);
    this.master.connect(split);
    this.analysers = [0, 1].map((c) => {
      const a = ctx.createAnalyser();
      a.fftSize = 2048;
      split.connect(a, c);
      return a;
    });
    return ctx;
  }
  private rateFallback: number | null = null;

  get audioContext(): AudioContext | null {
    return this.ctx;
  }

  setVolume(v: number) {
    this.volume = v;
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.02);
  }

  // -------------------------------------------------------------------------
  // Effect insert
  // -------------------------------------------------------------------------

  private wireInsert() {
    if (!this.input || !this.post) return;
    this.input.disconnect();
    if (this.insert) {
      this.input.connect(this.insert.input);
      this.insert.output.connect(this.post);
    } else this.input.connect(this.post);
  }

  /** Puts an effect between the sources and the output (or removes it with null). */
  setInsert(make: ((ctx: AudioContext) => Chain) | null, sampleRate: number): Chain | null {
    if (this.insert) {
      try {
        this.insert.output.disconnect();
      } catch {
        /* already disconnected */
      }
      this.insert.dispose?.();
      this.insert = null;
    }
    if (make) {
      const ctx = this.context(sampleRate);
      this.insert = make(ctx);
    }
    this.wireInsert();
    return this.insert;
  }

  // -------------------------------------------------------------------------
  // Playback
  // -------------------------------------------------------------------------

  play(doc: Doc, opts: PlayOptions): void {
    this.stopSources();
    const ctx = this.context(doc.sampleRate);
    void ctx.resume();
    this.doc = doc;
    this.end = Math.min(doc.length, opts.end ?? doc.length);
    this.loop = !!opts.loop;
    this.loopStart = Math.max(0, Math.min(opts.loopStart ?? opts.from, this.end - 1));
    this.nextFrame = Math.max(0, Math.min(opts.from, this.end));
    this.nextTime = ctx.currentTime + 0.03;
    this.endTime = Infinity;
    this.pieces = [];
    this.playing = true;
    this.pump();
    clearInterval(this.timer);
    this.timer = window.setInterval(() => this.pump(), TICK_MS);
  }

  /** Keeps playing from the same position with a changed document (after an edit). */
  replaceDoc(doc: Doc, position = this.position()): void {
    if (!this.playing) return;
    const end = Math.min(doc.length, this.end);
    this.play(doc, { from: Math.min(position, Math.max(0, end - 1)), end, loop: this.loop, loopStart: this.loopStart });
  }

  stop(): void {
    this.stopSources();
    this.playing = false;
    clearInterval(this.timer);
    this.timer = 0;
  }

  private stopSources() {
    for (const s of this.sources) {
      try {
        s.onended = null;
        s.stop();
        s.disconnect();
      } catch {
        /* not started */
      }
    }
    this.sources.clear();
  }

  private pump() {
    const ctx = this.ctx;
    const doc = this.doc;
    if (!ctx || !doc || !this.playing || !this.input) return;
    const now = ctx.currentTime;
    if (now >= this.endTime) {
      this.stop();
      this.onEnded?.();
      return;
    }
    // Fell behind (e.g. a background tab): skip ahead instead of playing late.
    if (this.nextTime < now + 0.005 && this.endTime === Infinity) {
      const behind = now + 0.03 - this.nextTime;
      this.advance(Math.round(behind * doc.sampleRate));
      this.nextTime = now + 0.03;
    }
    const rate = doc.sampleRate;
    let guard = 0;
    while (this.nextTime < now + LOOKAHEAD && this.endTime === Infinity && guard++ < 2000) {
      if (this.nextFrame >= this.end) {
        if (this.loop && this.end - this.loopStart > 0) {
          this.nextFrame = this.loopStart;
          continue;
        }
        this.endTime = this.nextTime;
        break;
      }
      const i = segmentAt(doc, this.nextFrame);
      const seg = doc.segments[i];
      if (!seg) {
        this.endTime = this.nextTime;
        break;
      }
      const into = this.nextFrame - doc.starts[i];
      const frames = Math.min(seg.length - into, this.end - this.nextFrame);
      const buffer = seg.block.audio;
      if (buffer && frames > 0) {
        const src = ctx.createBufferSource();
        src.buffer = buffer;
        src.connect(this.input);
        const br = seg.block.sampleRate;
        src.start(this.nextTime, (seg.offset + into) / br, frames / br);
        src.onended = () => {
          this.sources.delete(src);
          src.disconnect();
        };
        this.sources.add(src);
      }
      this.pieces.push({ time: this.nextTime, frame: this.nextFrame, frames });
      this.nextFrame += frames;
      this.nextTime += frames / rate;
    }
    // Forget pieces that finished a while ago.
    const keepAfter = now - 2;
    while (this.pieces.length > 1 && this.pieces[1].time < keepAfter) this.pieces.shift();
  }

  /** Moves the next scheduling point forward by `frames` (wrapping in a loop). */
  private advance(frames: number) {
    let f = this.nextFrame + frames;
    if (this.loop && this.end > this.loopStart) {
      const span = this.end - this.loopStart;
      while (f >= this.end) f -= span;
    }
    this.nextFrame = Math.min(f, this.end);
  }

  /** Time being heard right now, in context seconds (output latency taken into account). */
  private heardTime(): number {
    const ctx = this.ctx;
    if (!ctx) return 0;
    const ts = ctx.getOutputTimestamp?.();
    if (ts && ts.contextTime !== undefined && ts.performanceTime !== undefined && ts.contextTime > 0) {
      return ts.contextTime + Math.max(0, (performance.now() - ts.performanceTime) / 1000);
    }
    return ctx.currentTime - (ctx.outputLatency || ctx.baseLatency || 0);
  }

  /** The frame being heard (meaningful while playing). */
  position(): number {
    const doc = this.doc;
    if (!doc || !this.pieces.length) return this.nextFrame;
    const t = this.heardTime();
    let p = this.pieces[0];
    for (const q of this.pieces) {
      if (q.time <= t) p = q;
      else break;
    }
    const into = Math.max(0, Math.min(p.frames, (t - p.time) * doc.sampleRate));
    return p.frame + into;
  }

  /** Peak level of the output per channel (0..1), for meters. */
  levels(): [number, number] {
    if (!this.analysers.length || !this.playing) return [0, 0];
    const out: [number, number] = [0, 0];
    this.analysers.forEach((a, c) => {
      const buf = this.meterBuf.subarray(0, a.fftSize);
      a.getFloatTimeDomainData(buf);
      let m = 0;
      for (let i = 0; i < buf.length; i++) {
        const v = Math.abs(buf[i]);
        if (v > m) m = v;
      }
      out[c] = m;
    });
    return out;
  }
}

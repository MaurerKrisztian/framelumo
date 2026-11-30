/**
 * Real-time audio playback: every audible clip segment streams decoded buffers into
 * AudioBufferSourceNodes scheduled on the AudioContext clock, with a gain node carrying the
 * clip's volume envelope (keyframes, fades and transition crossfades).
 */
import { sourceTimeAt, type AudioSegment } from '../core/scene';
import { media } from '../media/media-manager';

const LOOKAHEAD = 1.6;

class SegmentPlayer {
  private gain: GainNode;
  private nodes = new Set<AudioBufferSourceNode>();
  private stopped = false;
  private iterator: AsyncGenerator<{ buffer: AudioBuffer; timestamp: number; duration: number }, void, unknown> | null = null;

  constructor(
    private ctx: AudioContext,
    destination: AudioNode,
    readonly seg: AudioSegment,
    private fromTimeline: number,
    private ctxTimeOf: (timeline: number) => number,
    private currentTimeline: () => number,
  ) {
    this.gain = ctx.createGain();
    this.gain.connect(destination);
    this.scheduleEnvelope();
    void this.run();
  }

  private scheduleEnvelope() {
    const g = this.gain.gain;
    const from = Math.max(this.fromTimeline, this.seg.start);
    const startAt = Math.max(this.ctx.currentTime, this.ctxTimeOf(from));
    g.cancelScheduledValues(0);
    g.setValueAtTime(this.seg.gainAt(from), startAt);
    for (const bp of this.seg.breakpoints) {
      if (bp <= from) continue;
      g.linearRampToValueAtTime(this.seg.gainAt(Math.min(bp, this.seg.end - 1e-6)), this.ctxTimeOf(bp));
    }
  }

  private async run() {
    const seg = this.seg;
    const from = Math.max(this.fromTimeline, seg.start);
    const srcFrom = sourceTimeAt(seg, from);
    const srcTo = sourceTimeAt(seg, seg.end);
    this.iterator = media.audioChunks(seg.assetId, srcFrom);
    try {
      for await (const chunk of this.iterator) {
        if (this.stopped) break;
        const cStart = Math.max(chunk.timestamp, srcFrom);
        const cEnd = Math.min(chunk.timestamp + chunk.duration, srcTo);
        if (cEnd <= cStart) {
          if (chunk.timestamp >= srcTo) break;
          continue;
        }
        const timelineAt = seg.clipStart + (cStart - seg.in) / seg.speed;
        let when = this.ctxTimeOf(timelineAt);
        let offset = cStart - chunk.timestamp;
        let dur = cEnd - cStart;
        const now = this.ctx.currentTime;
        if (when < now) {
          const late = (now - when) * seg.speed;
          if (late >= dur) continue;
          offset += late;
          dur -= late;
          when = now;
        }
        const node = this.ctx.createBufferSource();
        node.buffer = chunk.buffer;
        node.playbackRate.value = seg.speed;
        node.connect(this.gain);
        node.start(when, offset, dur);
        this.nodes.add(node);
        node.onended = () => {
          this.nodes.delete(node);
          node.disconnect();
        };
        // Stay roughly LOOKAHEAD seconds ahead of the playhead.
        const chunkTimelineEnd = seg.clipStart + (cEnd - seg.in) / seg.speed;
        while (!this.stopped && chunkTimelineEnd - this.currentTimeline() > LOOKAHEAD) {
          await sleep(60);
        }
        if (cEnd >= srcTo) break;
      }
    } catch (e) {
      if (!this.stopped) console.warn('[audio] segment failed', e);
    }
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    void this.iterator?.return(undefined);
    for (const n of this.nodes) {
      try {
        n.stop();
      } catch {
        /* not started */
      }
      n.disconnect();
    }
    this.nodes.clear();
    const g = this.gain;
    // Short ramp avoids clicks when stopping mid-buffer.
    try {
      g.gain.cancelScheduledValues(0);
      g.gain.setTargetAtTime(0, this.ctx.currentTime, 0.01);
    } catch {
      /* ignore */
    }
    setTimeout(() => g.disconnect(), 80);
  }
}

export class AudioEngine {
  private players = new Map<string, SegmentPlayer>();
  private segments: AudioSegment[] = [];
  private active = false;
  private ctxTimeOf: (t: number) => number = (t) => t;
  private now: () => number = () => 0;

  constructor(
    private ctx: AudioContext,
    private destination: AudioNode,
  ) {}

  setSegments(segs: AudioSegment[]) {
    this.segments = segs;
  }

  start(fromTimeline: number, ctxTimeOf: (t: number) => number, now: () => number) {
    this.stopAll();
    this.active = true;
    this.ctxTimeOf = ctxTimeOf;
    this.now = now;
    this.update(fromTimeline);
  }

  /** Starts players for segments entering the lookahead window. */
  update(t: number) {
    if (!this.active) return;
    for (const seg of this.segments) {
      const key = seg.clipId;
      if (this.players.has(key)) continue;
      if (seg.end <= t + 1e-3 || seg.start > t + LOOKAHEAD) continue;
      this.players.set(key, new SegmentPlayer(this.ctx, this.destination, seg, t, this.ctxTimeOf, this.now));
    }
    for (const [key, p] of this.players) {
      if (p.seg.end < t - 0.5) {
        p.stop();
        this.players.delete(key);
      }
    }
  }

  /** Restarts every player at time t (after edits during playback). */
  resync(t: number) {
    if (!this.active) return;
    this.stopAll();
    this.active = true;
    this.update(t);
  }

  stopAll() {
    for (const p of this.players.values()) p.stop();
    this.players.clear();
    this.active = false;
  }
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

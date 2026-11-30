/**
 * Offline audio mixer for export: streams the decoded source audio of every audible segment,
 * resamples (incl. speed changes) with linear interpolation, applies the gain envelope and sums
 * into a stereo output. Memory stays bounded regardless of the project length.
 */
import { buildAudioSegments, sourceTimeAt, type AudioSegment } from '../core/scene';
import type { Project } from '../core/types';
import { media, type AudioChunk } from '../media/media-manager';

interface Chunk {
  start: number; // source seconds
  sr: number;
  frames: number;
  l: Float32Array;
  r: Float32Array;
}

class SourceCursor {
  private chunks: Chunk[] = [];
  private it: AsyncGenerator<AudioChunk, void, unknown>;
  private ended = false;
  private idx = 0;

  constructor(assetId: string, srcStart: number) {
    this.it = media.audioChunks(assetId, Math.max(0, srcStart - 0.05));
  }

  /** Loads chunks until source time `t` is covered (or the media ended). */
  async ensure(t: number) {
    while (!this.ended) {
      const last = this.chunks[this.chunks.length - 1];
      if (last && last.start + last.frames / last.sr > t) return;
      const r = await this.it.next();
      if (r.done || !r.value) {
        this.ended = true;
        return;
      }
      const b = r.value.buffer;
      const l = b.getChannelData(0);
      const rr = b.numberOfChannels > 1 ? b.getChannelData(1) : l;
      this.chunks.push({ start: r.value.timestamp, sr: b.sampleRate, frames: b.length, l, r: rr });
    }
  }

  /** Drops chunks entirely before source time t. */
  drop(t: number) {
    let n = 0;
    while (n < this.chunks.length - 1 && this.chunks[n].start + this.chunks[n].frames / this.chunks[n].sr < t) n++;
    if (n > 0) {
      this.chunks.splice(0, n);
      this.idx = Math.max(0, this.idx - n);
    }
  }

  /** Linear-interpolated stereo sample at source time t. */
  sample(t: number, out: [number, number]) {
    const cs = this.chunks;
    if (!cs.length) {
      out[0] = out[1] = 0;
      return;
    }
    let i = Math.min(this.idx, cs.length - 1);
    while (i > 0 && cs[i].start > t) i--;
    while (i < cs.length - 1 && cs[i].start + cs[i].frames / cs[i].sr <= t) i++;
    this.idx = i;
    const c = cs[i];
    const pos = (t - c.start) * c.sr;
    if (pos < 0 || pos >= c.frames) {
      out[0] = out[1] = 0;
      return;
    }
    const i0 = Math.floor(pos);
    const f = pos - i0;
    let i1 = i0 + 1;
    let nl: number;
    let nr: number;
    if (i1 < c.frames) {
      nl = c.l[i1];
      nr = c.r[i1];
    } else if (i + 1 < cs.length) {
      nl = cs[i + 1].l[0];
      nr = cs[i + 1].r[0];
      i1 = 0;
    } else {
      nl = c.l[i0];
      nr = c.r[i0];
    }
    out[0] = c.l[i0] + (nl - c.l[i0]) * f;
    out[1] = c.r[i0] + (nr - c.r[i0]) * f;
  }
}

export class AudioMixer {
  private segments: AudioSegment[];
  private cursors = new Map<string, SourceCursor>();
  private tmp: [number, number] = [0, 0];

  constructor(
    p: Project,
    readonly sampleRate = 48000,
  ) {
    this.segments = buildAudioSegments(p);
  }

  get hasAudio(): boolean {
    return this.segments.length > 0;
  }

  /** Renders timeline range [t0, t1) to planar stereo Float32 data (L block then R block). */
  async render(t0: number, t1: number): Promise<{ data: Float32Array; frames: number }> {
    const R = this.sampleRate;
    const frames = Math.max(0, Math.round((t1 - t0) * R));
    const data = new Float32Array(frames * 2);
    const L = data.subarray(0, frames);
    const Rt = data.subarray(frames);
    for (const seg of this.segments) {
      const a = Math.max(seg.start, t0);
      const b = Math.min(seg.end, t1);
      if (b <= a) {
        if (seg.end <= t0) this.cursors.delete(seg.clipId);
        continue;
      }
      let cur = this.cursors.get(seg.clipId);
      if (!cur) {
        cur = new SourceCursor(seg.assetId, sourceTimeAt(seg, a));
        this.cursors.set(seg.clipId, cur);
      }
      const n0 = Math.max(0, Math.round((a - t0) * R));
      const n1 = Math.min(frames, Math.round((b - t0) * R));
      const step = seg.speed / R;
      let src = sourceTimeAt(seg, t0 + n0 / R);
      await cur.ensure(src + (n1 - n0) * step + 0.02);
      const block = 64;
      for (let n = n0; n < n1; n += block) {
        const end = Math.min(n1, n + block);
        const g0 = seg.gainAt(t0 + n / R);
        const g1 = seg.gainAt(t0 + end / R);
        const span = end - n;
        for (let k = n; k < end; k++) {
          const g = g0 + ((g1 - g0) * (k - n)) / span;
          cur.sample(src, this.tmp);
          L[k] += this.tmp[0] * g;
          Rt[k] += this.tmp[1] * g;
          src += step;
        }
      }
      cur.drop(src - 0.1);
    }
    // Soft limit to avoid harsh clipping when many sources overlap.
    for (let i = 0; i < data.length; i++) {
      const v = data[i];
      if (v > 0.95 || v < -0.95) data[i] = Math.tanh(v);
    }
    return { data, frames };
  }
}

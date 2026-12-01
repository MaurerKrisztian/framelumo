/**
 * Waveform overview data. Every block keeps a pyramid of min/max/mean-square values (128 frames
 * per bucket, then 8× coarser per level), so a column of pixels at any zoom costs only a handful
 * of lookups, even for an hour of audio.
 */
import { segmentAt, type Doc } from './doc';

/** Frames per bucket of the finest level. */
export const PEAK_BASE = 128;
const FACTOR = 8;

export interface PeakLevel {
  /** Frames per bucket. */
  readonly bucket: number;
  /** Per channel: lowest and highest sample and mean square of each bucket. */
  readonly min: readonly Float32Array[];
  readonly max: readonly Float32Array[];
  readonly ms: readonly Float32Array[];
}

export type Peaks = readonly PeakLevel[];

export function computePeaks(data: readonly Float32Array[], length: number): Peaks {
  const n0 = Math.ceil(length / PEAK_BASE);
  const first: PeakLevel = { bucket: PEAK_BASE, min: [], max: [], ms: [] };
  for (const ch of data) {
    const mn = new Float32Array(n0);
    const mx = new Float32Array(n0);
    const ms = new Float32Array(n0);
    for (let b = 0; b < n0; b++) {
      const a = b * PEAK_BASE;
      const e = Math.min(length, a + PEAK_BASE);
      let lo = Infinity;
      let hi = -Infinity;
      let sq = 0;
      for (let i = a; i < e; i++) {
        const v = ch[i];
        if (v < lo) lo = v;
        if (v > hi) hi = v;
        sq += v * v;
      }
      mn[b] = lo;
      mx[b] = hi;
      ms[b] = sq / Math.max(1, e - a);
    }
    (first.min as Float32Array[]).push(mn);
    (first.max as Float32Array[]).push(mx);
    (first.ms as Float32Array[]).push(ms);
  }
  const levels: PeakLevel[] = [first];
  let prev = first;
  while ((prev.min[0]?.length ?? 0) > FACTOR) {
    const n = Math.ceil(prev.min[0].length / FACTOR);
    const next: PeakLevel = { bucket: prev.bucket * FACTOR, min: [], max: [], ms: [] };
    for (let c = 0; c < prev.min.length; c++) {
      const pmn = prev.min[c];
      const pmx = prev.max[c];
      const pms = prev.ms[c];
      const mn = new Float32Array(n);
      const mx = new Float32Array(n);
      const ms = new Float32Array(n);
      for (let b = 0; b < n; b++) {
        const a = b * FACTOR;
        const e = Math.min(pmn.length, a + FACTOR);
        let lo = Infinity;
        let hi = -Infinity;
        let sq = 0;
        for (let i = a; i < e; i++) {
          if (pmn[i] < lo) lo = pmn[i];
          if (pmx[i] > hi) hi = pmx[i];
          sq += pms[i];
        }
        mn[b] = lo;
        mx[b] = hi;
        ms[b] = sq / Math.max(1, e - a);
      }
      (next.min as Float32Array[]).push(mn);
      (next.max as Float32Array[]).push(mx);
      (next.ms as Float32Array[]).push(ms);
    }
    levels.push(next);
    prev = next;
  }
  return levels;
}

export interface Columns {
  min: Float32Array;
  max: Float32Array;
  /** Root mean square. */
  rms: Float32Array;
  /** 1 where the column holds audio, 0 past the end. */
  has: Uint8Array;
}

export const makeColumns = (n: number): Columns => ({ min: new Float32Array(n), max: new Float32Array(n), rms: new Float32Array(n), has: new Uint8Array(n) });

/**
 * Min, max and RMS of `channel` for `count` columns, column i covering frames
 * [x0 + i·fpp, x0 + (i+1)·fpp). `fpp` (frames per column) should be at least 1.
 */
export function columns(doc: Doc, channel: number, x0: number, fpp: number, count: number, out: Columns): void {
  out.has.fill(0, 0, count);
  if (!doc.segments.length || count <= 0) return;
  // The coarsest level whose buckets are at most half a column (edges then matter little).
  let level = -1;
  const peaks0 = doc.segments[0].block.peaks;
  for (let l = 0; l < peaks0.length; l++) if (peaks0[l].bucket * 2 <= fpp) level = l;

  let si = segmentAt(doc, Math.max(0, Math.floor(x0)));
  for (let i = 0; i < count; i++) {
    const a = Math.max(0, Math.floor(x0 + i * fpp));
    const b = Math.min(doc.length, Math.floor(x0 + (i + 1) * fpp));
    if (b <= a) continue;
    let lo = Infinity;
    let hi = -Infinity;
    let sq = 0;
    let n = 0;
    while (si < doc.segments.length - 1 && doc.starts[si + 1] <= a) si++;
    for (let s = si; s < doc.segments.length && doc.starts[s] < b; s++) {
      const seg = doc.segments[s];
      const s0 = doc.starts[s];
      const p = Math.max(a, s0) - s0 + seg.offset;
      const q = Math.min(b, s0 + seg.length) - s0 + seg.offset;
      if (q <= p) continue;
      const block = seg.block;
      const c = Math.min(channel, block.data.length - 1);
      const lv = level >= 0 ? block.peaks[Math.min(level, block.peaks.length - 1)] : null;
      if (!lv) {
        const d = block.data[c];
        for (let k = p; k < q; k++) {
          const v = d[k];
          if (v < lo) lo = v;
          if (v > hi) hi = v;
          sq += v * v;
        }
        n += q - p;
      } else {
        const mn = lv.min[c];
        const mx = lv.max[c];
        const ms = lv.ms[c];
        const b0 = Math.floor(p / lv.bucket);
        const b1 = Math.min(mn.length, Math.ceil(q / lv.bucket));
        for (let k = b0; k < b1; k++) {
          if (mn[k] < lo) lo = mn[k];
          if (mx[k] > hi) hi = mx[k];
          sq += ms[k];
        }
        n += b1 - b0;
      }
    }
    if (n > 0) {
      out.min[i] = lo;
      out.max[i] = hi;
      out.rms[i] = Math.sqrt(sq / n);
      out.has[i] = 1;
    }
  }
}

/** Highest absolute sample in [start, end) over all channels (approximate at bucket edges). */
export function peakOf(doc: Doc, start: number, end: number): number {
  const len = end - start;
  if (len <= 0) return 0;
  const count = Math.min(512, Math.max(1, Math.ceil(len)));
  const cols = makeColumns(count);
  let peak = 0;
  for (let c = 0; c < doc.channels; c++) {
    columns(doc, c, start, len / count, count, cols);
    for (let i = 0; i < count; i++) {
      if (!cols.has[i]) continue;
      const v = Math.max(Math.abs(cols.min[i]), Math.abs(cols.max[i]));
      if (v > peak) peak = v;
    }
  }
  return peak;
}

/**
 * Peak level of every `window` frames of [start, end), all channels together: a quick envelope for
 * finding pauses without reading the samples.
 */
export function envelope(doc: Doc, start: number, end: number, window: number): Float32Array {
  const count = Math.max(0, Math.ceil((end - start) / window));
  const env = new Float32Array(count);
  const cols = makeColumns(count);
  for (let c = 0; c < doc.channels; c++) {
    columns(doc, c, start, window, count, cols);
    for (let i = 0; i < count; i++) {
      if (!cols.has[i]) continue;
      const v = Math.max(Math.abs(cols.min[i]), Math.abs(cols.max[i]));
      if (v > env[i]) env[i] = v;
    }
  }
  return env;
}

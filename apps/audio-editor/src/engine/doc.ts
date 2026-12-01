/**
 * The audio being edited, as a piece table: a list of segments, each a slice of an immutable block
 * of samples. Cutting, pasting, deleting and undoing only rearrange segments, so they are instant
 * at any length and the undo history never copies audio. Effects make new blocks for the part they
 * change and splice them in.
 *
 * Pure TypeScript (no browser APIs), so it runs in tests too. Positions are in frames (samples per
 * channel) at the document's sample rate.
 */
import type { Peaks } from './peaks';

export interface Block {
  readonly id: number;
  /** One array per channel, at least `length` samples each. Never changed after the block is made. */
  readonly data: readonly Float32Array[];
  readonly length: number;
  readonly sampleRate: number;
  /** Min/max/RMS overview, for drawing the waveform at any zoom. */
  readonly peaks: Peaks;
  /** A Web Audio buffer that holds the same samples (in the browser), for playback. */
  readonly audio: AudioBuffer | null;
}

export interface Segment {
  readonly block: Block;
  /** First frame of the block that is used. */
  readonly offset: number;
  readonly length: number;
}

export interface Doc {
  readonly sampleRate: number;
  readonly channels: number;
  readonly segments: readonly Segment[];
  /** Frame (in the document) where each segment starts. */
  readonly starts: readonly number[];
  readonly length: number;
}

export interface Range {
  start: number;
  end: number;
}

export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

/** Joins neighbouring segments that continue each other in the same block. */
function merge(segments: readonly Segment[]): Segment[] {
  const out: Segment[] = [];
  for (const s of segments) {
    if (s.length <= 0) continue;
    const last = out[out.length - 1];
    if (last && last.block === s.block && last.offset + last.length === s.offset) {
      out[out.length - 1] = { block: s.block, offset: last.offset, length: last.length + s.length };
    } else out.push(s);
  }
  return out;
}

export function makeDoc(sampleRate: number, channels: number, segments: readonly Segment[]): Doc {
  const merged = merge(segments);
  const starts = new Array<number>(merged.length);
  let t = 0;
  for (let i = 0; i < merged.length; i++) {
    starts[i] = t;
    t += merged[i].length;
  }
  return { sampleRate, channels, segments: merged, starts, length: t };
}

export const emptyDoc = (sampleRate: number, channels: number): Doc => makeDoc(sampleRate, channels, []);

/** Segments covering whole blocks, in order. */
export const blockSegments = (blocks: readonly Block[]): Segment[] => blocks.map((block) => ({ block, offset: 0, length: block.length }));

export const segmentsLength = (segments: readonly Segment[]): number => segments.reduce((n, s) => n + s.length, 0);

/** Index of the segment that holds `frame` (the last segment for frames at or past the end). */
export function segmentAt(doc: Doc, frame: number): number {
  let lo = 0;
  let hi = doc.segments.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (doc.starts[mid] <= frame) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** The segments that make up [start, end). */
export function slice(doc: Doc, start: number, end: number): Segment[] {
  const a0 = clamp(Math.round(start), 0, doc.length);
  const b0 = clamp(Math.round(end), a0, doc.length);
  if (b0 <= a0 || !doc.segments.length) return [];
  const out: Segment[] = [];
  for (let i = segmentAt(doc, a0); i < doc.segments.length && doc.starts[i] < b0; i++) {
    const s = doc.segments[i];
    const s0 = doc.starts[i];
    const a = Math.max(a0, s0);
    const b = Math.min(b0, s0 + s.length);
    if (b > a) out.push({ block: s.block, offset: s.offset + (a - s0), length: b - a });
  }
  return out;
}

/** Replaces [start, end) with `insert` (which may be empty, or longer or shorter). */
export function replace(doc: Doc, start: number, end: number, insert: readonly Segment[]): Doc {
  const a = clamp(Math.round(start), 0, doc.length);
  const b = clamp(Math.round(end), a, doc.length);
  return makeDoc(doc.sampleRate, doc.channels, [...slice(doc, 0, a), ...insert, ...slice(doc, b, doc.length)]);
}

export const remove = (doc: Doc, start: number, end: number): Doc => replace(doc, start, end, []);
export const insertAt = (doc: Doc, at: number, segments: readonly Segment[]): Doc => replace(doc, at, at, segments);

/**
 * Copies [start, end) into new arrays, one per channel (`channels` of them, mixing or duplicating
 * when a block has a different channel count).
 */
export function read(doc: Doc, start: number, end: number, channels = doc.channels): Float32Array[] {
  const a = clamp(Math.round(start), 0, doc.length);
  const b = clamp(Math.round(end), a, doc.length);
  const out = Array.from({ length: channels }, () => new Float32Array(b - a));
  let o = 0;
  for (const seg of slice(doc, a, b)) {
    copySegment(seg, out, o);
    o += seg.length;
  }
  return out;
}

/** Copies one segment into `out` at `at`, adapting the channel count. */
export function copySegment(seg: Segment, out: Float32Array[], at: number): void {
  const src = seg.block.data;
  const end = seg.offset + seg.length;
  if (src.length === out.length) {
    for (let c = 0; c < out.length; c++) out[c].set(src[c].subarray(seg.offset, end), at);
  } else if (out.length === 1) {
    // Mix down to mono.
    const dst = out[0];
    const k = 1 / src.length;
    for (let i = 0; i < seg.length; i++) {
      let v = 0;
      for (let c = 0; c < src.length; c++) v += src[c][seg.offset + i];
      dst[at + i] = v * k;
    }
  } else {
    for (let c = 0; c < out.length; c++) out[c].set(src[Math.min(c, src.length - 1)].subarray(seg.offset, end), at);
  }
}

// ---------------------------------------------------------------------------
// Markers
// ---------------------------------------------------------------------------

export interface Marker {
  id: number;
  frame: number;
  label: string;
}

/**
 * Moves markers after [start, end) was replaced by `inserted` frames: markers after the change
 * shift with it, markers inside the replaced part move to its start.
 */
export function shiftMarkers(markers: readonly Marker[], start: number, end: number, inserted: number): Marker[] {
  const delta = inserted - (end - start);
  return markers.map((m) => (m.frame >= end ? { ...m, frame: m.frame + delta } : m.frame > start ? { ...m, frame: start + Math.min(m.frame - start, inserted) } : m));
}

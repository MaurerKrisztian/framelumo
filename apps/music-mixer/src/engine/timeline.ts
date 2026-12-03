/**
 * Maths of the mix timeline: piecewise-linear curves (volume, EQ, filter…) and playback-rate
 * segments, with the position in the file at any mix time and the mix time of any position in the
 * file, both in closed form. Exact positions (rather than adding up small steps) keep two songs'
 * beats together however long they play side by side.
 */
import type { Env, RateSeg } from './types';

// ---------------------------------------------------------------------------
// Curves
// ---------------------------------------------------------------------------

/** Builds a curve, merging points that share a time (the later one wins). */
export class EnvBuilder {
  private t: number[] = [];
  private v: number[] = [];

  /** Adds a point; points must come in time order. */
  add(t: number, v: number): this {
    const n = this.t.length;
    if (n && t < this.t[n - 1] - 1e-9) throw new Error(`Curve points out of order (${t} after ${this.t[n - 1]})`);
    if (n && Math.abs(t - this.t[n - 1]) < 1e-9) {
      // A step: keep both values a hair apart, so the curve jumps.
      this.t.push(this.t[n - 1] + 1e-6);
      this.v.push(v);
      return this;
    }
    this.t.push(t);
    this.v.push(v);
    return this;
  }

  /** Adds `fn(x)` for x in 0..1 over [t0, t1], with `steps` straight pieces. */
  curve(t0: number, t1: number, fn: (x: number) => number, steps = 8): this {
    if (t1 - t0 < 1e-6) return this.add(t0, fn(1));
    for (let i = 0; i <= steps; i++) this.add(t0 + ((t1 - t0) * i) / steps, fn(i / steps));
    return this;
  }

  build(): Env {
    return { t: this.t, v: this.v };
  }
}

export const constant = (v: number): Env => ({ t: [0], v: [v] });

/** Value of a curve at time t. */
export function envAt(env: Env, t: number): number {
  const { t: ts, v } = env;
  const n = ts.length;
  if (!n) return 0;
  if (t <= ts[0]) return v[0];
  if (t >= ts[n - 1]) return v[n - 1];
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (ts[mid] <= t) lo = mid;
    else hi = mid;
  }
  const span = ts[hi] - ts[lo];
  return span > 0 ? v[lo] + ((v[hi] - v[lo]) * (t - ts[lo])) / span : v[hi];
}

/** True when the curve never leaves `value`. */
export const envIsFlat = (env: Env, value: number, tolerance = 1e-6): boolean => env.v.every((x) => Math.abs(x - value) <= tolerance);

/** Highest value of a curve. */
export const envMax = (env: Env): number => Math.max(...env.v);

/**
 * Reads a curve sample by sample (or block by block) going forward in time, without searching
 * from the start every time.
 */
export class EnvCursor {
  private i = 0;

  constructor(private env: Env) {}

  at(t: number): number {
    const { t: ts, v } = this.env;
    const n = ts.length;
    if (!n) return 0;
    if (this.i > 0 && t < ts[this.i - 1]) this.i = 0;
    while (this.i < n && ts[this.i] <= t) this.i++;
    if (this.i === 0) return v[0];
    if (this.i >= n) return v[n - 1];
    const a = this.i - 1;
    const span = ts[this.i] - ts[a];
    return span > 0 ? v[a] + ((v[this.i] - v[a]) * (t - ts[a])) / span : v[this.i];
  }

  /** True when the curve holds one value all the way from t0 to t1. */
  flat(t0: number, t1: number): boolean {
    const { t: ts, v } = this.env;
    const n = ts.length;
    this.at(t0);
    const i = this.i;
    if (i >= n) return true;
    if (ts[i] < t1) return false;
    return i === 0 || v[i - 1] === v[i];
  }
}

// ---------------------------------------------------------------------------
// Rate segments
// ---------------------------------------------------------------------------

/** Position in the file at mix time t within a segment. */
function segPos(s: RateSeg, t: number): number {
  const tau = t - s.t0;
  if (tau <= 0 || !isFinite(s.t1) || s.r0 === s.r1) return s.s0 + s.r0 * tau;
  const a = (s.r1 - s.r0) / (s.t1 - s.t0);
  return s.s0 + s.r0 * tau + 0.5 * a * tau * tau;
}

function segRate(s: RateSeg, t: number): number {
  if (t <= s.t0 || !isFinite(s.t1) || s.r0 === s.r1) return s.r0;
  return s.r0 + ((s.r1 - s.r0) * (t - s.t0)) / (s.t1 - s.t0);
}

function segIndex(segs: RateSeg[], t: number): number {
  let lo = 0;
  let hi = segs.length - 1;
  if (t <= segs[0].t0) return 0;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (segs[mid].t0 <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Position in the file (seconds) at mix time t. Before the first segment the first rate continues backwards. */
export function sourceAt(segs: RateSeg[], t: number): number {
  return segPos(segs[segIndex(segs, t)], t);
}

/** Playback rate at mix time t. */
export function rateAt(segs: RateSeg[], t: number): number {
  return segRate(segs[segIndex(segs, t)], t);
}

/** Mix time at which the file reaches position `s` (seconds). Rates are always positive. */
export function timeAt(segs: RateSeg[], s: number): number {
  if (s <= segs[0].s0) return segs[0].t0 + (s - segs[0].s0) / segs[0].r0;
  let i = 0;
  // The first segment whose end position is beyond s.
  while (i < segs.length - 1 && segPos(segs[i], segs[i].t1) <= s) i++;
  const seg = segs[i];
  const ds = s - seg.s0;
  if (!isFinite(seg.t1) || Math.abs(seg.r1 - seg.r0) < 1e-12) return seg.t0 + ds / seg.r0;
  const a = (seg.r1 - seg.r0) / (seg.t1 - seg.t0);
  // 0.5·a·τ² + r0·τ − ds = 0
  const disc = seg.r0 * seg.r0 + 2 * a * ds;
  const tau = disc <= 0 ? -seg.r0 / a : (-seg.r0 + Math.sqrt(disc)) / a;
  return seg.t0 + tau;
}

/**
 * Builds the segments of a placement piece by piece: each piece runs from the end of the last one
 * to `t1` with the rate moving linearly to `r1`.
 */
export class RateBuilder {
  private segs: RateSeg[] = [];

  constructor(
    private t: number,
    private s: number,
    private r: number,
  ) {}

  get rate(): number {
    return this.r;
  }

  get time(): number {
    return this.t;
  }

  /** Position in the file (seconds) at `time`. */
  get position(): number {
    return this.s;
  }

  /** Rate moves linearly to r1 until t1. */
  to(t1: number, r1: number): this {
    if (t1 - this.t < 1e-9) {
      this.r = r1;
      return this;
    }
    const seg: RateSeg = { t0: this.t, t1, r0: this.r, r1, s0: this.s };
    this.segs.push(seg);
    this.s = segPos(seg, t1);
    this.t = t1;
    this.r = r1;
    return this;
  }

  /** Ends with the current rate running on forever. */
  build(): RateSeg[] {
    return [...this.segs, { t0: this.t, t1: Infinity, r0: this.r, r1: this.r, s0: this.s }];
  }
}

/** The segments between t0 and t1 (mix seconds), with their rates multiplied by k. */
export function scaledSegs(segs: RateSeg[], t0: number, t1: number, k: number): { t0: number; t1: number; r0: number; r1: number }[] {
  const out: { t0: number; t1: number; r0: number; r1: number }[] = [];
  for (const s of segs) {
    const a = Math.max(t0, s.t0);
    const b = Math.min(t1, s.t1);
    if (b - a < 1e-9) continue;
    out.push({ t0: a, t1: b, r0: segRate(s, a) * k, r1: segRate(s, b) * k });
  }
  return out;
}

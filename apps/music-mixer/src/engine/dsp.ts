/**
 * The mixer's signal processing, all streaming and on planar Float32 audio: biquad filters, a DJ
 * three-band EQ (Linkwitz-Riley crossovers, so a band can be switched off completely and the bands
 * add up flat), a DJ filter knob, a tempo echo, a windowed-sinc interpolator for any playback rate,
 * and a WSOLA time-stretcher that changes tempo without changing the key.
 */

export type Planes = Float32Array[];

export const dbToGain = (db: number): number => Math.pow(10, db / 20);
export const gainToDb = (g: number): number => (g > 0 ? 20 * Math.log10(g) : -Infinity);

// ---------------------------------------------------------------------------
// Biquad
// ---------------------------------------------------------------------------

/** A second-order IIR filter with its own state per channel (RBJ cookbook designs). */
export class Biquad {
  b0 = 1;
  b1 = 0;
  b2 = 0;
  a1 = 0;
  a2 = 0;
  private z1: Float64Array;
  private z2: Float64Array;

  constructor(channels: number) {
    this.z1 = new Float64Array(channels);
    this.z2 = new Float64Array(channels);
  }

  private set(b0: number, b1: number, b2: number, a0: number, a1: number, a2: number): this {
    this.b0 = b0 / a0;
    this.b1 = b1 / a0;
    this.b2 = b2 / a0;
    this.a1 = a1 / a0;
    this.a2 = a2 / a0;
    return this;
  }

  lowpass(sampleRate: number, f: number, q = Math.SQRT1_2): this {
    const w = (2 * Math.PI * Math.min(f, sampleRate * 0.49)) / sampleRate;
    const c = Math.cos(w);
    const alpha = Math.sin(w) / (2 * q);
    return this.set((1 - c) / 2, 1 - c, (1 - c) / 2, 1 + alpha, -2 * c, 1 - alpha);
  }

  highpass(sampleRate: number, f: number, q = Math.SQRT1_2): this {
    const w = (2 * Math.PI * Math.min(f, sampleRate * 0.49)) / sampleRate;
    const c = Math.cos(w);
    const alpha = Math.sin(w) / (2 * q);
    return this.set((1 + c) / 2, -(1 + c), (1 + c) / 2, 1 + alpha, -2 * c, 1 - alpha);
  }

  allpass(sampleRate: number, f: number, q = Math.SQRT1_2): this {
    const w = (2 * Math.PI * Math.min(f, sampleRate * 0.49)) / sampleRate;
    const c = Math.cos(w);
    const alpha = Math.sin(w) / (2 * q);
    return this.set(1 - alpha, -2 * c, 1 + alpha, 1 + alpha, -2 * c, 1 - alpha);
  }

  reset() {
    this.z1.fill(0);
    this.z2.fill(0);
  }

  /** Filters `n` samples of one channel from `src` into `dst` (may be the same array). */
  run(src: Float32Array, dst: Float32Array, channel: number, from = 0, n = src.length - from) {
    const { b0, b1, b2, a1, a2 } = this;
    let z1 = this.z1[channel];
    let z2 = this.z2[channel];
    for (let i = from, end = from + n; i < end; i++) {
      const x = src[i];
      const y = b0 * x + z1;
      z1 = b1 * x - a1 * y + z2;
      z2 = b2 * x - a2 * y;
      dst[i] = y;
    }
    // Flush denormals: a filter left ringing in silence would slow everything down.
    this.z1[channel] = Math.abs(z1) < 1e-25 ? 0 : z1;
    this.z2[channel] = Math.abs(z2) < 1e-25 ? 0 : z2;
  }
}

// ---------------------------------------------------------------------------
// DJ EQ
// ---------------------------------------------------------------------------

/** Crossover frequencies of the EQ bands, in Hz. */
export const EQ_LOW = 200;
export const EQ_HIGH = 2500;

/**
 * Three-band isolator EQ. Fourth-order Linkwitz-Riley crossovers split the sound into bass, mids
 * and treble, each band gets its gain, and the bands are added back. With every gain at 1 the
 * result has the original's frequency response exactly (only the phase turns a little), and a
 * gain of 0 removes a band completely, as on a DJ mixer.
 */
export class DjEq {
  private lp1: Biquad[];
  private hp1: Biquad[];
  private lp2: Biquad[];
  private hp2: Biquad[];
  private ap2: Biquad;
  private low = new Float32Array(0);
  private mid = new Float32Array(0);
  private high = new Float32Array(0);

  constructor(
    sampleRate: number,
    private readonly channels: number,
  ) {
    const lr = (kind: 'lowpass' | 'highpass', f: number) => [new Biquad(channels)[kind](sampleRate, f), new Biquad(channels)[kind](sampleRate, f)];
    this.lp1 = lr('lowpass', EQ_LOW);
    this.hp1 = lr('highpass', EQ_LOW);
    this.lp2 = lr('lowpass', EQ_HIGH);
    this.hp2 = lr('highpass', EQ_HIGH);
    // The bass band skips the second crossover, so it gets that crossover's phase turn here.
    this.ap2 = new Biquad(channels).allpass(sampleRate, EQ_HIGH);
  }

  /**
   * Processes `n` samples in place. Gains (linear) move from `from` to `to` across the block, so
   * changes never click.
   */
  process(planes: Planes, n: number, from: [number, number, number], to: [number, number, number]) {
    if (this.low.length < n) {
      this.low = new Float32Array(n);
      this.mid = new Float32Array(n);
      this.high = new Float32Array(n);
    }
    const { low, mid, high } = this;
    for (let c = 0; c < this.channels; c++) {
      const x = planes[c];
      this.lp1[0].run(x, low, c, 0, n);
      this.lp1[1].run(low, low, c, 0, n);
      this.ap2.run(low, low, c, 0, n);
      this.hp1[0].run(x, mid, c, 0, n);
      this.hp1[1].run(mid, mid, c, 0, n);
      this.hp2[0].run(mid, high, c, 0, n);
      this.hp2[1].run(high, high, c, 0, n);
      this.lp2[0].run(mid, mid, c, 0, n);
      this.lp2[1].run(mid, mid, c, 0, n);
      const [l0, m0, h0] = from;
      const dl = (to[0] - l0) / n;
      const dm = (to[1] - m0) / n;
      const dh = (to[2] - h0) / n;
      for (let i = 0; i < n; i++) x[i] = low[i] * (l0 + dl * i) + mid[i] * (m0 + dm * i) + high[i] * (h0 + dh * i);
    }
  }
}

// ---------------------------------------------------------------------------
// DJ filter
// ---------------------------------------------------------------------------

/**
 * One knob: below 0 a low-pass closes (20 kHz down to 20 Hz), above 0 a high-pass opens (20 Hz up
 * to 20 kHz), with a little resonance. Around 0 it does nothing.
 */
export function filterCutoff(knob: number): number {
  return knob < 0 ? 20000 * Math.pow(1000, knob) : 20 * Math.pow(1000, knob);
}

export class DjFilter {
  private lp: Biquad;
  private hp: Biquad;
  private mode: 'off' | 'lp' | 'hp' = 'off';

  constructor(
    private readonly sampleRate: number,
    private readonly channels: number,
  ) {
    this.lp = new Biquad(channels);
    this.hp = new Biquad(channels);
  }

  /** Filters `n` samples in place with the knob at `knob` (call per short block while it moves). */
  process(planes: Planes, from: number, n: number, knob: number) {
    const mode = Math.abs(knob) < 0.02 ? 'off' : knob < 0 ? 'lp' : 'hp';
    if (mode !== this.mode) {
      this.lp.reset();
      this.hp.reset();
      this.mode = mode;
    }
    if (mode === 'off') return;
    const f = filterCutoff(knob);
    const q = 0.9;
    const bq = mode === 'lp' ? this.lp.lowpass(this.sampleRate, f, q) : this.hp.highpass(this.sampleRate, f, q);
    for (let c = 0; c < this.channels; c++) bq.run(planes[c], planes[c], c, from, n);
  }
}

// ---------------------------------------------------------------------------
// Echo
// ---------------------------------------------------------------------------

/** A tempo echo: each repeat a little darker and thinner, so it fades away cleanly. */
export class Echo {
  private buf: Float32Array[];
  private pos = 0;
  private readonly delay: number;
  private lpState: Float64Array;
  private hpState: Float64Array;
  private readonly lpCoef: number;
  private readonly hpCoef: number;

  constructor(
    sampleRate: number,
    private readonly channels: number,
    delaySeconds: number,
    private readonly feedback: number,
  ) {
    this.delay = Math.max(1, Math.round(delaySeconds * sampleRate));
    this.buf = Array.from({ length: channels }, () => new Float32Array(this.delay));
    this.lpState = new Float64Array(channels);
    this.hpState = new Float64Array(channels);
    this.lpCoef = 1 - Math.exp((-2 * Math.PI * 3500) / sampleRate);
    this.hpCoef = 1 - Math.exp((-2 * Math.PI * 180) / sampleRate);
  }

  /**
   * Feeds `input` × send into the echo and adds the echoes to `out`. `send` moves linearly from
   * `send0` to `send1` across the block.
   */
  process(input: Planes, out: Planes, n: number, send0: number, send1: number) {
    const { delay, feedback, lpCoef, hpCoef } = this;
    const ds = (send1 - send0) / n;
    for (let c = 0; c < this.channels; c++) {
      const buf = this.buf[c];
      const x = input[c];
      const o = out[c];
      let lp = this.lpState[c];
      let hp = this.hpState[c];
      let p = this.pos;
      for (let i = 0; i < n; i++) {
        const y = buf[p];
        o[i] += y;
        // Darker (low-pass) and thinner (high-pass) on every repeat.
        lp += (y - lp) * lpCoef;
        hp += (lp - hp) * hpCoef;
        buf[p] = x[i] * (send0 + ds * i) + (lp - hp) * feedback;
        if (++p === delay) p = 0;
      }
      this.lpState[c] = Math.abs(lp) < 1e-25 ? 0 : lp;
      this.hpState[c] = Math.abs(hp) < 1e-25 ? 0 : hp;
    }
    this.pos = (this.pos + n) % delay;
  }
}

// ---------------------------------------------------------------------------
// Interpolation (any playback rate)
// ---------------------------------------------------------------------------

/** Taps of the interpolation kernel (half on each side of the point read). */
export const SINC_TAPS = 32;
const HALF = SINC_TAPS / 2;
const PHASES = 256;

function bessel0(x: number): number {
  let sum = 1;
  let term = 1;
  for (let k = 1; k < 30; k++) {
    term *= (x / (2 * k)) * (x / (2 * k));
    sum += term;
    if (term < 1e-12 * sum) break;
  }
  return sum;
}

/** Windowed-sinc kernels for one cutoff, one row of taps per fractional position. */
export class SincTable {
  readonly rows: Float32Array;

  constructor(readonly cutoff: number) {
    const beta = 8.5;
    const i0b = bessel0(beta);
    this.rows = new Float32Array((PHASES + 1) * SINC_TAPS);
    for (let p = 0; p <= PHASES; p++) {
      const frac = p / PHASES;
      let sum = 0;
      for (let t = 0; t < SINC_TAPS; t++) {
        // Tap t reads sample floor(pos) + t - HALF + 1, which is (t - HALF + 1 - frac) away from pos.
        const x = t - HALF + 1 - frac;
        const arg = Math.PI * cutoff * x;
        const sinc = Math.abs(arg) < 1e-12 ? 1 : Math.sin(arg) / arg;
        const r = x / HALF;
        const w = Math.abs(r) >= 1 ? 0 : bessel0(beta * Math.sqrt(1 - r * r)) / i0b;
        const v = cutoff * sinc * w;
        this.rows[p * SINC_TAPS + t] = v;
        sum += v;
      }
      // Unity gain at DC for every fractional position.
      if (cutoff < 1 || (p > 0 && p < PHASES)) for (let t = 0; t < SINC_TAPS; t++) this.rows[p * SINC_TAPS + t] /= sum;
    }
  }
}

const CUTOFFS = [1, 0.95, 0.9, 0.85, 0.8, 0.7, 0.6, 0.5, 0.4, 0.3, 0.25];
const tables = new Map<number, SincTable>();

/** The kernel for reading `step` source samples per output sample (lower cutoff when skipping samples). */
export function sincTable(step: number): SincTable {
  const want = step <= 1 ? 1 : 0.97 / step;
  const cutoff = CUTOFFS.find((c) => c <= want + 1e-9) ?? CUTOFFS[CUTOFFS.length - 1];
  let t = tables.get(cutoff);
  if (!t) {
    t = new SincTable(cutoff);
    tables.set(cutoff, t);
  }
  return t;
}

/**
 * Reads `src` at fractional position `pos` (in samples of `src`, which starts at absolute sample
 * `base`). Positions outside `src` read as silence.
 */
export function interpolate(src: Float32Array, base: number, pos: number, table: SincTable): number {
  const ip = Math.floor(pos);
  const frac = pos - ip;
  const fp = frac * PHASES;
  const p = Math.floor(fp);
  const blend = fp - p;
  const rows = table.rows;
  const r0 = p * SINC_TAPS;
  const r1 = r0 + SINC_TAPS;
  const first = ip - HALF + 1 - base;
  let sum = 0;
  if (first >= 0 && first + SINC_TAPS <= src.length) {
    for (let t = 0; t < SINC_TAPS; t++) {
      const k = rows[r0 + t] + (rows[r1 + t] - rows[r0 + t]) * blend;
      sum += src[first + t] * k;
    }
  } else {
    for (let t = 0; t < SINC_TAPS; t++) {
      const i = first + t;
      if (i < 0 || i >= src.length) continue;
      const k = rows[r0 + t] + (rows[r1 + t] - rows[r0 + t]) * blend;
      sum += src[i] * k;
    }
  }
  return sum;
}

/** Samples of margin `interpolate` needs on each side of the positions it reads. */
export const INTERP_MARGIN = HALF + 1;

/**
 * Reads `count` points (start, start + step, …) of every channel of `src` (which starts at
 * absolute sample `base`) into `out` from index `at`; the kernel is worked out once per point for
 * all channels.
 */
export function resampleRun(src: Planes, base: number, start: number, step: number, count: number, table: SincTable, out: Planes, at: number) {
  if (src.length !== 2) {
    for (let c = 0; c < src.length; c++) for (let i = 0; i < count; i++) out[c][at + i] = interpolate(src[c], base, start + step * i, table);
    return;
  }
  const rows = table.rows;
  const [a, b] = src;
  const [oa, ob] = out;
  const len = a.length;
  for (let i = 0; i < count; i++) {
    const pos = start + step * i;
    const ip = Math.floor(pos);
    const fp = (pos - ip) * PHASES;
    const p = Math.floor(fp);
    const blend = fp - p;
    const r0 = p * SINC_TAPS;
    const r1 = r0 + SINC_TAPS;
    const first = ip - HALF + 1 - base;
    let sa = 0;
    let sb = 0;
    if (first >= 0 && first + SINC_TAPS <= len) {
      for (let t = 0; t < SINC_TAPS; t++) {
        const k0 = rows[r0 + t];
        const k = k0 + (rows[r1 + t] - k0) * blend;
        sa += a[first + t] * k;
        sb += b[first + t] * k;
      }
    } else {
      for (let t = 0; t < SINC_TAPS; t++) {
        const j = first + t;
        if (j < 0 || j >= len) continue;
        const k0 = rows[r0 + t];
        const k = k0 + (rows[r1 + t] - k0) * blend;
        sa += a[j] * k;
        sb += b[j] * k;
      }
    }
    oa[at + i] = sa;
    ob[at + i] = sb;
  }
}

// ---------------------------------------------------------------------------
// Time-stretching (tempo without pitch)
// ---------------------------------------------------------------------------

/** Reads `n` frames of the (unstretched) source starting at frame `start` (may be negative). */
export type FrameReader = (start: number, n: number) => Planes;

/**
 * WSOLA time-stretcher that streams: windows of the source are overlapped at a fixed hop on the
 * output, each taken from near where the source "should" be at that moment (`ideal`), nudged by up
 * to ±10 ms to line up with the window before it. Because every window is placed relative to the
 * ideal position (not to the previous window), it never drifts: two stretched songs stay on the
 * beat for as long as they play together. At rate 1 it copies the source exactly.
 */
export class Stretcher {
  readonly size: number;
  readonly hop: number;
  readonly tolerance: number;
  private readonly win: Float32Array;
  private acc: Planes;
  private ready: Planes;
  private readyLen = 0;
  private readyPos = 0;
  /** Output frame where the next window starts. */
  private next: number;
  /** Source position of the previous window (null before the first). */
  private prev: number | null = null;

  constructor(
    sampleRate: number,
    private readonly channels: number,
    /** Output frame of the first sample `pull` returns. */
    start: number,
    /** Ideal source frame for an output frame, and the playback rate there. */
    private readonly ideal: (outFrame: number) => { pos: number; rate: number },
    private readonly read: FrameReader,
  ) {
    this.size = Math.max(512, Math.round((sampleRate * 0.046) / 2) * 2);
    this.hop = this.size / 2;
    this.tolerance = Math.round(sampleRate * 0.01);
    this.win = new Float32Array(this.size);
    for (let i = 0; i < this.size; i++) this.win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / this.size);
    this.acc = Array.from({ length: channels }, () => new Float32Array(this.size));
    this.ready = Array.from({ length: channels }, () => new Float32Array(this.hop));
    // Start one hop early, so the first frames returned already have both overlapping windows.
    this.next = start - this.hop;
    this.step();
  }

  /** The next `n` output frames. */
  pull(n: number): Planes {
    const out = Array.from({ length: this.channels }, () => new Float32Array(n));
    let o = 0;
    while (o < n) {
      if (this.readyPos >= this.readyLen) this.step();
      const take = Math.min(n - o, this.readyLen - this.readyPos);
      for (let c = 0; c < this.channels; c++) out[c].set(this.ready[c].subarray(this.readyPos, this.readyPos + take), o);
      this.readyPos += take;
      o += take;
    }
    return out;
  }

  /** Places one window and makes `hop` more output frames ready. */
  private step() {
    const { size, hop } = this;
    const center = this.ideal(this.next + hop);
    const ideal = center.pos - hop;
    let pos: number;
    if (this.prev === null || Math.abs(center.rate - 1) < 1e-6) {
      pos = Math.round(ideal);
    } else {
      pos = this.search(Math.round(ideal), this.prev + hop);
    }
    const src = this.read(pos, size);
    for (let c = 0; c < this.channels; c++) {
      const acc = this.acc[c];
      const s = src[Math.min(c, src.length - 1)];
      for (let i = 0; i < size; i++) acc[i] += s[i] * this.win[i];
      this.ready[c].set(acc.subarray(0, hop));
      acc.copyWithin(0, hop);
      acc.fill(0, size - hop);
    }
    // The first hop of a fresh stretcher only has half a window; it is the pre-roll and is dropped.
    const first = this.prev === null;
    this.prev = pos;
    this.next += hop;
    this.readyLen = hop;
    this.readyPos = 0;
    if (first) this.step();
  }

  /**
   * The source position within ±tolerance of `around` whose start best continues the previous
   * window (normalised cross-correlation against the source right after it).
   */
  private search(around: number, natural: number): number {
    const { hop, tolerance } = this;
    const len = hop;
    const lo = around - tolerance;
    const span = 2 * tolerance + len;
    const cand = this.mono(lo, span);
    const target = this.mono(natural, len);
    let tEnergy = 0;
    for (let i = 0; i < len; i += 4) tEnergy += target[i] * target[i];
    if (tEnergy < 1e-9) return around;
    const coarse = (off: number, stride: number) => {
      let dot = 0;
      let e = 0;
      for (let i = 0; i < len; i += stride) {
        const v = cand[off + i];
        dot += v * target[i];
        e += v * v;
      }
      return e > 1e-12 ? dot / Math.sqrt(e) : 0;
    };
    let best = tolerance;
    let bestScore = -Infinity;
    for (let off = 0; off <= 2 * tolerance; off += 4) {
      const s = coarse(off, 4);
      if (s > bestScore) {
        bestScore = s;
        best = off;
      }
    }
    // Refine around the best coarse match at full resolution.
    let fine = best;
    let fineScore = -Infinity;
    for (let off = Math.max(0, best - 4); off <= Math.min(2 * tolerance, best + 4); off++) {
      const s = coarse(off, 2);
      if (s > fineScore) {
        fineScore = s;
        fine = off;
      }
    }
    return lo + fine;
  }

  private mono(start: number, n: number): Float32Array {
    const planes = this.read(start, n);
    if (planes.length === 1) return planes[0];
    const out = new Float32Array(n);
    for (const p of planes) for (let i = 0; i < n; i++) out[i] += p[i];
    return out;
  }
}

/**
 * Sample processing for the editor: fades, crossfades, gain, loudness, channel changes, a
 * windowed-sinc resampler, speed and pitch changes, and generators. Works on planar Float32 audio
 * (one array per channel) and uses no browser APIs, so it runs in the effects worker and in tests.
 */
import { dbToGain, gainToDb, Limiter, LoudnessMeter, timeStretch } from '@framelumo/media/audio';

export type Planes = Float32Array[];

export { dbToGain, gainToDb };

const len = (p: Planes) => p[0]?.length ?? 0;

// ---------------------------------------------------------------------------
// Fades
// ---------------------------------------------------------------------------

export type FadeCurve = 'linear' | 'smooth' | 'power' | 'exponential';

/** Gain of a fade-in at x (0..1). Fade-outs use gain(1 - x). */
export function fadeGain(curve: FadeCurve, x: number): number {
  const t = x <= 0 ? 0 : x >= 1 ? 1 : x;
  switch (curve) {
    case 'linear':
      return t;
    case 'smooth':
      return 0.5 - 0.5 * Math.cos(Math.PI * t);
    case 'power':
      return Math.sin((Math.PI / 2) * t);
    case 'exponential':
      // Even in decibels over 60 dB, then pulled to exactly 0 at the start.
      return (Math.pow(10, 3 * (t - 1)) - 0.001) / 0.999;
  }
}

/** Fades the planes in or out over their whole length, in place. */
export function fade(planes: Planes, dir: 'in' | 'out', curve: FadeCurve): Planes {
  const n = len(planes);
  for (let i = 0; i < n; i++) {
    const x = n > 1 ? i / (n - 1) : 1;
    const g = fadeGain(curve, dir === 'in' ? x : 1 - x);
    for (const p of planes) p[i] *= g;
  }
  return planes;
}

/** Equal-power crossfade of two equally long pieces: `a` fades out while `b` fades in. */
export function crossfade(a: Planes, b: Planes): Planes {
  const n = Math.min(len(a), len(b));
  return a.map((pa, c) => {
    const pb = b[c] ?? b[0];
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = ((i + 0.5) / n) * (Math.PI / 2);
      out[i] = pa[i] * Math.cos(x) + pb[i] * Math.sin(x);
    }
    return out;
  });
}

// ---------------------------------------------------------------------------
// Level
// ---------------------------------------------------------------------------

export function gain(planes: Planes, g: number): Planes {
  if (g !== 1) for (const p of planes) for (let i = 0; i < p.length; i++) p[i] *= g;
  return planes;
}

export function peak(planes: Planes): number {
  let m = 0;
  for (const p of planes)
    for (let i = 0; i < p.length; i++) {
      const v = p[i] < 0 ? -p[i] : p[i];
      if (v > m) m = v;
    }
  return m;
}

export interface LevelStats {
  /** Integrated loudness, LUFS (-Infinity when silent). */
  lufs: number;
  /** Sample peak, dBFS. */
  peakDb: number;
  /** True peak (4× oversampled), dBTP. */
  truePeakDb: number;
  /** Loudness range, LU. */
  range: number;
}

export function measure(planes: Planes, sampleRate: number): LevelStats {
  const meter = new LoudnessMeter(sampleRate, planes.length, { truePeak: true });
  const step = 65536;
  for (let at = 0; at < len(planes); at += step) meter.push(planes.map((p) => p.subarray(at, Math.min(p.length, at + step))));
  const r = meter.result();
  return { lufs: r.integrated, peakDb: r.samplePeak, truePeakDb: r.truePeak, range: r.range };
}

/**
 * Multiplies by `g`; with `ceilingDb`, a look-ahead limiter then keeps peaks under the ceiling
 * (only where they would go over it). The result is as long as the input and stays in sync.
 */
export function gainLimited(planes: Planes, g: number, sampleRate: number, ceilingDb: number | null): Planes {
  gain(planes, g);
  if (ceilingDb === null || peak(planes) <= dbToGain(ceilingDb)) return planes;
  const limiter = new Limiter(sampleRate, planes.length, ceilingDb, 0.005, 0.08);
  const n = len(planes);
  const lat = limiter.latency;
  const out = planes.map(() => new Float32Array(n));
  let written = -lat;
  const put = (chunk: Planes) => {
    const m = len(chunk);
    for (let c = 0; c < out.length; c++) {
      for (let i = 0; i < m; i++) {
        const at = written + i;
        if (at >= 0 && at < n) out[c][at] = chunk[c][i];
      }
    }
    written += m;
  };
  const step = 65536;
  for (let at = 0; at < n; at += step) put(limiter.process(planes.map((p) => p.subarray(at, Math.min(n, at + step)))));
  put(limiter.flush());
  return out;
}

// ---------------------------------------------------------------------------
// Simple changes
// ---------------------------------------------------------------------------

export const reverse = (planes: Planes): Planes => {
  for (const p of planes) p.reverse();
  return planes;
};

export const invert = (planes: Planes): Planes => gain(planes, -1);

export const silence = (planes: Planes): Planes => {
  for (const p of planes) p.fill(0);
  return planes;
};

export function toMono(planes: Planes): Planes {
  if (planes.length === 1) return planes;
  const n = len(planes);
  const out = new Float32Array(n);
  const k = 1 / planes.length;
  for (const p of planes) for (let i = 0; i < n; i++) out[i] += p[i] * k;
  return [out];
}

export const toStereo = (planes: Planes): Planes => (planes.length >= 2 ? planes : [planes[0], planes[0].slice()]);

export const swapChannels = (planes: Planes): Planes => (planes.length >= 2 ? [planes[1], planes[0], ...planes.slice(2)] : planes);

/** Changes the channel count: mixes down to mono or copies mono to both sides. */
export const toChannels = (planes: Planes, channels: number): Planes => (channels === planes.length ? planes : channels === 1 ? toMono(planes) : toStereo(planes));

// ---------------------------------------------------------------------------
// Resampling (windowed sinc, Kaiser window)
// ---------------------------------------------------------------------------

function besselI0(x: number): number {
  let sum = 1;
  let term = 1;
  for (let k = 1; k < 40; k++) {
    term *= (x / (2 * k)) * (x / (2 * k));
    sum += term;
    if (term < 1e-12 * sum) break;
  }
  return sum;
}

const ZERO_CROSSINGS = 16;
const TABLE_RES = 512;
const KAISER_BETA = 8.6;

/**
 * Sample-rate conversion with a windowed-sinc filter that also removes what would alias when
 * lowering the rate. Feed it chunks with `process` and finish with `flush`; the output is
 * exactly round(input × outRate / inRate) frames, in sync with the input.
 */
export class Resampler {
  private readonly step: number;
  private readonly cutoff: number;
  /** Half width of the kernel in input samples. */
  private readonly half: number;
  private readonly table: Float32Array;
  private buf: Float32Array[];
  /** Absolute input frame of buf[0]. */
  private base = 0;
  private filled = 0;
  /** Output frames made so far. */
  private made = 0;
  private consumed = 0;

  constructor(
    readonly inRate: number,
    readonly outRate: number,
    readonly channels: number,
  ) {
    this.step = inRate / outRate;
    this.cutoff = Math.min(1, outRate / inRate) * 0.96;
    this.half = Math.ceil(ZERO_CROSSINGS / this.cutoff);
    const size = this.half * TABLE_RES + 2;
    this.table = new Float32Array(size);
    const i0b = besselI0(KAISER_BETA);
    for (let i = 0; i < size; i++) {
      const x = i / TABLE_RES;
      if (x >= this.half) break;
      const r = x / this.half;
      const w = besselI0(KAISER_BETA * Math.sqrt(1 - r * r)) / i0b;
      const s = x === 0 ? 1 : Math.sin(Math.PI * this.cutoff * x) / (Math.PI * this.cutoff * x);
      this.table[i] = this.cutoff * s * w;
    }
    this.buf = Array.from({ length: channels }, () => new Float32Array(0));
  }

  private kernel(d: number): number {
    const x = (d < 0 ? -d : d) * TABLE_RES;
    const i = x | 0;
    const f = x - i;
    const t = this.table;
    return i + 1 < t.length ? t[i] + (t[i + 1] - t[i]) * f : 0;
  }

  private append(planes: Planes) {
    const n = len(planes);
    if (!n) return;
    for (let c = 0; c < this.channels; c++) {
      const src = planes[c] ?? planes[0];
      let b = this.buf[c];
      if (b.length < this.filled + n) {
        const nb = new Float32Array(Math.max(this.filled + n, b.length * 2, 4096));
        nb.set(b.subarray(0, this.filled));
        b = nb;
        this.buf[c] = b;
      }
      b.set(src, this.filled);
    }
    this.filled += n;
    this.consumed += n;
  }

  /** Makes every output frame whose kernel lies within the input so far (all of it when `final`). */
  private run(final: boolean): Planes {
    const total = final ? Math.round((this.consumed * this.outRate) / this.inRate) : Infinity;
    const end = this.base + this.filled;
    const outs: number[] = [];
    let k = this.made;
    for (;;) {
      if (k >= total) break;
      const t = k * this.step;
      if (!final && Math.floor(t) + this.half >= end) break;
      outs.push(k);
      k++;
    }
    const n = outs.length;
    const out = Array.from({ length: this.channels }, () => new Float32Array(n));
    for (let j = 0; j < n; j++) {
      const t = outs[j] * this.step;
      const center = Math.floor(t);
      const lo = Math.max(this.base, center - this.half + 1);
      const hi = Math.min(end - 1, center + this.half);
      for (let c = 0; c < this.channels; c++) {
        const b = this.buf[c];
        let acc = 0;
        for (let i = lo; i <= hi; i++) acc += b[i - this.base] * this.kernel(t - i);
        out[c][j] = acc;
      }
    }
    this.made = k;
    // Drop input no future output frame needs.
    const keepFrom = Math.max(this.base, Math.floor(k * this.step) - this.half - 1);
    const drop = Math.min(this.filled, keepFrom - this.base);
    if (drop > 0) {
      for (let c = 0; c < this.channels; c++) this.buf[c].copyWithin(0, drop, this.filled);
      this.filled -= drop;
      this.base += drop;
    }
    return out;
  }

  process(planes: Planes): Planes {
    this.append(planes);
    return this.run(false);
  }

  flush(): Planes {
    return this.run(true);
  }
}

const concat = (parts: Planes[], channels: number): Planes => {
  const n = parts.reduce((s, p) => s + len(p), 0);
  const out = Array.from({ length: channels }, () => new Float32Array(n));
  let o = 0;
  for (const p of parts) {
    for (let c = 0; c < channels; c++) out[c].set(p[c], o);
    o += len(p);
  }
  return out;
};

/** Converts planes from one sample rate to another. */
export function resample(planes: Planes, inRate: number, outRate: number, onProgress?: (f: number) => void): Planes {
  if (Math.abs(inRate - outRate) < 1e-6) return planes;
  const r = new Resampler(inRate, outRate, planes.length);
  const n = len(planes);
  const parts: Planes[] = [];
  const step = 1 << 16;
  for (let at = 0; at < n; at += step) {
    parts.push(r.process(planes.map((p) => p.subarray(at, Math.min(n, at + step)))));
    onProgress?.(Math.min(1, (at + step) / n));
  }
  parts.push(r.flush());
  return concat(parts, planes.length);
}

// ---------------------------------------------------------------------------
// Speed and pitch
// ---------------------------------------------------------------------------

/**
 * Faster or slower. With `keepPitch` the voice keeps its pitch (time stretching); without, it plays
 * like a tape: faster is higher.
 */
export function changeSpeed(planes: Planes, sampleRate: number, speed: number, keepPitch: boolean): Planes {
  if (Math.abs(speed - 1) < 1e-4) return planes;
  return keepPitch ? timeStretch(planes, sampleRate, speed) : resample(planes, sampleRate * speed, sampleRate);
}

/** Higher or lower by `semitones`, keeping the length. */
export function shiftPitch(planes: Planes, sampleRate: number, semitones: number): Planes {
  if (Math.abs(semitones) < 1e-3) return planes;
  const n = len(planes);
  const f = Math.pow(2, semitones / 12);
  // Stretch to f× the length at the same pitch, then play it f× faster: same length, f× the pitch.
  const stretched = timeStretch(planes, sampleRate, 1 / f);
  const out = resample(stretched, sampleRate * f, sampleRate);
  // Rounding can leave a frame or two of difference.
  return out.map((p) => {
    if (p.length === n) return p;
    const q = new Float32Array(n);
    q.set(p.subarray(0, n));
    return q;
  });
}

// ---------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------

export type Waveform = 'sine' | 'square' | 'sawtooth' | 'triangle';
export type NoiseColor = 'white' | 'pink' | 'brown';

/** Short fade at both ends so generated sound starts and stops without a click. */
function softEdges(planes: Planes, sampleRate: number): Planes {
  const n = len(planes);
  const f = Math.min(Math.floor(n / 2), Math.round(sampleRate * 0.004));
  for (const p of planes)
    for (let i = 0; i < f; i++) {
      const g = i / f;
      p[i] *= g;
      p[n - 1 - i] *= g;
    }
  return planes;
}

export function tone(frames: number, sampleRate: number, channels: number, frequency: number, wave: Waveform, levelDb: number): Planes {
  const a = dbToGain(levelDb);
  const p = new Float32Array(frames);
  const inc = frequency / sampleRate;
  let ph = 0;
  for (let i = 0; i < frames; i++) {
    let v: number;
    switch (wave) {
      case 'sine':
        v = Math.sin(2 * Math.PI * ph);
        break;
      case 'square':
        v = ph < 0.5 ? 1 : -1;
        break;
      case 'sawtooth':
        v = 2 * ph - 1;
        break;
      case 'triangle':
        v = 1 - 4 * Math.abs(ph - 0.5);
        break;
    }
    p[i] = v * a;
    ph += inc;
    if (ph >= 1) ph -= 1;
  }
  const planes = [p, ...Array.from({ length: channels - 1 }, () => p.slice())];
  return softEdges(planes, sampleRate);
}

/** Small deterministic random generator, so previews and results match. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function noise(frames: number, sampleRate: number, channels: number, color: NoiseColor, levelDb: number): Planes {
  const a = dbToGain(levelDb);
  const planes = Array.from({ length: channels }, (_, c) => {
    const rnd = random(1234 + c * 977);
    const p = new Float32Array(frames);
    let b0 = 0,
      b1 = 0,
      b2 = 0,
      b3 = 0,
      b4 = 0,
      b5 = 0,
      b6 = 0,
      last = 0;
    for (let i = 0; i < frames; i++) {
      const w = rnd() * 2 - 1;
      let v: number;
      if (color === 'white') v = w;
      else if (color === 'pink') {
        // Paul Kellet's filter.
        b0 = 0.99886 * b0 + w * 0.0555179;
        b1 = 0.99332 * b1 + w * 0.0750759;
        b2 = 0.969 * b2 + w * 0.153852;
        b3 = 0.8665 * b3 + w * 0.3104856;
        b4 = 0.55 * b4 + w * 0.5329522;
        b5 = -0.7616 * b5 - w * 0.016898;
        v = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
        b6 = w * 0.115926;
      } else {
        last = (last + 0.02 * w) / 1.02;
        v = last * 3.5;
      }
      p[i] = v * a;
    }
    return p;
  });
  return softEdges(planes, sampleRate);
}

/** The classic censor beep: a 1 kHz tone with soft edges. */
export const bleep = (frames: number, sampleRate: number, channels: number): Planes => tone(frames, sampleRate, channels, 1000, 'sine', -9);

// ---------------------------------------------------------------------------
// Pauses
// ---------------------------------------------------------------------------

export interface Pause {
  start: number;
  end: number;
}

/**
 * Finds stretches quieter than `thresholdDb` lasting at least `minSeconds`, from a peak envelope
 * (one value per `window` frames). Returns the parts to cut so each pause is `keepSeconds` long,
 * in frames from the envelope's start.
 */
export function pauseCuts(env: Float32Array, window: number, sampleRate: number, thresholdDb: number, minSeconds: number, keepSeconds: number): Pause[] {
  const threshold = dbToGain(thresholdDb);
  const minWin = Math.max(1, Math.round((minSeconds * sampleRate) / window));
  const keep = keepSeconds * sampleRate;
  const out: Pause[] = [];
  let from = -1;
  const close = (to: number) => {
    if (from >= 0 && to - from >= minWin) {
      const s = from * window;
      const e = to * window;
      if (e - s > keep + window) {
        // Keep half of the remaining pause on each side (at the very start or end, keep it at the speech side).
        const atStart = from === 0;
        const atEnd = to === env.length;
        const a = atStart ? s : s + keep / 2;
        const b = atEnd ? e : atStart ? e - keep : e - keep / 2;
        if (b - a > window) out.push({ start: Math.round(a), end: Math.round(b) });
      }
    }
    from = -1;
  };
  for (let i = 0; i < env.length; i++) {
    if (env[i] < threshold) {
      if (from < 0) from = i;
    } else close(i);
  }
  close(env.length);
  return out;
}

/** A level just above the background noise: the 10th percentile of the envelope, plus 10 dB. */
export function suggestThreshold(env: Float32Array): number {
  const vals = Array.from(env).filter((v) => v > 0).sort((a, b) => a - b);
  if (!vals.length) return -50;
  const floor = gainToDb(vals[Math.floor(vals.length * 0.1)]);
  return Math.round(Math.min(-20, Math.max(-70, floor + 10)));
}

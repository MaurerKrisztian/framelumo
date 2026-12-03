/**
 * Audio maths shared by the tools: silence detection, peak normalisation, loudness measurement
 * (ITU-R BS.1770-4 / EBU R128, in LUFS), a look-ahead peak limiter and simple filters.
 * Everything works on planar Float32 samples in -1..1 and runs in streaming chunks, so files of
 * any length can be processed without holding them in memory. No browser APIs here.
 */

export interface TimeRange {
  start: number;
  end: number;
}

// ---------------------------------------------------------------------------
// Silence
// ---------------------------------------------------------------------------

export interface SilenceOptions {
  /** Level below which audio counts as silent, in dBFS (e.g. -40). */
  thresholdDb: number;
  /** Shortest stretch that counts as a pause, in seconds. */
  minSilence: number;
  /** Time kept at each side of a pause so words aren't clipped, in seconds. */
  padding: number;
}

export const dbToGain = (db: number): number => Math.pow(10, db / 20);
export const gainToDb = (gain: number): number => (gain > 0 ? 20 * Math.log10(gain) : -Infinity);

/**
 * Finds silent stretches between `start` and `end` (seconds). `amplitude(t, win)` returns the peak
 * level (0..1) of the audio in [t, t + win). Ranges touching `start` or `end` keep no padding there.
 */
export function findSilentRanges(amplitude: (t: number, win: number) => number, start: number, end: number, opts: SilenceOptions, win = 0.02): TimeRange[] {
  const threshold = dbToGain(opts.thresholdDb);
  const out: TimeRange[] = [];
  let silentFrom: number | null = null;
  for (let t = start; t < end; t += win) {
    const silent = amplitude(t, win) < threshold;
    if (silent && silentFrom === null) silentFrom = t;
    if ((!silent || t + win >= end) && silentFrom !== null) {
      const stop = silent ? end : t;
      if (stop - silentFrom >= opts.minSilence) {
        const s = silentFrom === start ? silentFrom : silentFrom + opts.padding;
        const e = stop >= end - 1e-3 ? stop : stop - opts.padding;
        if (e - s > 0.05) out.push({ start: s, end: e });
      }
      silentFrom = null;
    }
  }
  return out;
}

/** Gain that brings a peak level (linear) to `targetDb` dBFS, never more than `maxGain`. */
export function peakNormalizeGain(peak: number, targetDb = -1, maxGain = 4): number {
  if (!(peak > 1e-4)) return 1;
  return Math.min(maxGain, dbToGain(targetDb) / peak);
}

/**
 * Peak level of fixed windows (e.g. every 10 ms), collected while audio streams through.
 * Used to find pauses after a first pass over a file.
 */
export class LevelEnvelope {
  readonly windowSeconds: number;
  private readonly windowSamples: number;
  private levels: number[] = [];
  private current = 0;
  private filled = 0;

  constructor(
    readonly sampleRate: number,
    windowSeconds = 0.01,
  ) {
    this.windowSamples = Math.max(1, Math.round(sampleRate * windowSeconds));
    this.windowSeconds = this.windowSamples / sampleRate;
  }

  push(channels: Float32Array[]) {
    const n = channels[0]?.length ?? 0;
    for (let i = 0; i < n; i++) {
      let peak = 0;
      for (const ch of channels) {
        const v = Math.abs(ch[i]);
        if (v > peak) peak = v;
      }
      if (peak > this.current) this.current = peak;
      if (++this.filled === this.windowSamples) {
        this.levels.push(this.current);
        this.current = 0;
        this.filled = 0;
      }
    }
  }

  /** Peak levels so far, one per window (a partial last window included). */
  values(): Float32Array {
    const out = new Float32Array(this.levels.length + (this.filled ? 1 : 0));
    out.set(this.levels);
    if (this.filled) out[out.length - 1] = this.current;
    return out;
  }

  get duration(): number {
    return (this.levels.length * this.windowSamples + this.filled) / this.sampleRate;
  }

  /** Peak level in [t, t + win), for `findSilentRanges`. */
  amplitudeAt(levels: Float32Array): (t: number, win: number) => number {
    return (t, win) => {
      const a = Math.max(0, Math.floor(t / this.windowSeconds));
      const b = Math.min(levels.length, Math.max(a + 1, Math.ceil((t + win) / this.windowSeconds)));
      let peak = 0;
      for (let i = a; i < b; i++) if (levels[i] > peak) peak = levels[i];
      return peak;
    };
  }
}

/**
 * Turns pauses into cuts: every pause longer than `maxPause` is shortened to `maxPause`, keeping
 * half of it on each side. Returns the ranges to remove, in seconds.
 */
export function pauseCuts(silences: TimeRange[], maxPause: number): TimeRange[] {
  const cuts: TimeRange[] = [];
  for (const s of silences) {
    const len = s.end - s.start;
    if (len <= maxPause + 0.02) continue;
    const keep = maxPause / 2;
    cuts.push({ start: s.start + keep, end: s.end - keep });
  }
  return cuts;
}

/** Maps a time in the original to the time after `cuts` (sorted, non-overlapping) are removed. */
export function mapThroughCuts(t: number, cuts: TimeRange[]): number {
  let removed = 0;
  for (const c of cuts) {
    if (t <= c.start) break;
    removed += Math.min(t, c.end) - c.start;
  }
  return t - removed;
}

export function totalCut(cuts: TimeRange[]): number {
  return cuts.reduce((n, c) => n + (c.end - c.start), 0);
}

// ---------------------------------------------------------------------------
// Filters
// ---------------------------------------------------------------------------

/** A second-order IIR filter (one per channel). Coefficients are normalised (a0 = 1). */
export class Biquad {
  private z1: Float64Array;
  private z2: Float64Array;

  constructor(
    private b0: number,
    private b1: number,
    private b2: number,
    private a1: number,
    private a2: number,
    channels: number,
  ) {
    this.z1 = new Float64Array(channels);
    this.z2 = new Float64Array(channels);
  }

  /** High-pass (12 dB/octave), e.g. 80 Hz to remove rumble and handling noise. */
  static highPass(sampleRate: number, frequency: number, channels: number, q = Math.SQRT1_2): Biquad {
    const w = (2 * Math.PI * frequency) / sampleRate;
    const alpha = Math.sin(w) / (2 * q);
    const cos = Math.cos(w);
    const a0 = 1 + alpha;
    return new Biquad((1 + cos) / 2 / a0, -(1 + cos) / a0, (1 + cos) / 2 / a0, (-2 * cos) / a0, (1 - alpha) / a0, channels);
  }

  /** Filters one channel in place. */
  processChannel(data: Float32Array, channel: number, out: Float32Array = data) {
    let z1 = this.z1[channel];
    let z2 = this.z2[channel];
    const { b0, b1, b2, a1, a2 } = this;
    for (let i = 0; i < data.length; i++) {
      const x = data[i];
      const y = b0 * x + z1;
      z1 = b1 * x - a1 * y + z2;
      z2 = b2 * x - a2 * y;
      out[i] = y;
    }
    this.z1[channel] = z1;
    this.z2[channel] = z2;
  }

  process(channels: Float32Array[]) {
    channels.forEach((c, i) => this.processChannel(c, i));
  }
}

/** The two K-weighting filters of BS.1770 (head-related shelf + RLB high-pass) for any sample rate. */
function kWeighting(sampleRate: number, channels: number): [Biquad, Biquad] {
  // Pre-filter (high shelf), coefficients derived for arbitrary rates as in libebur128.
  let f0 = 1681.974450955533;
  const G = 3.999843853973347;
  let Q = 0.7071752369554196;
  let K = Math.tan((Math.PI * f0) / sampleRate);
  const Vh = Math.pow(10, G / 20);
  const Vb = Math.pow(Vh, 0.4996667741545416);
  let a0 = 1 + K / Q + K * K;
  const shelf = new Biquad((Vh + (Vb * K) / Q + K * K) / a0, (2 * (K * K - Vh)) / a0, (Vh - (Vb * K) / Q + K * K) / a0, (2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0, channels);
  // RLB high-pass.
  f0 = 38.13547087602444;
  Q = 0.5003270373238773;
  K = Math.tan((Math.PI * f0) / sampleRate);
  a0 = 1 + K / Q + K * K;
  const rlb = new Biquad(1, -2, 1, (2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0, channels);
  return [shelf, rlb];
}

// ---------------------------------------------------------------------------
// Loudness (BS.1770-4 integrated loudness, EBU R128)
// ---------------------------------------------------------------------------

/** Channel weights: L, R, C = 1, LFE ignored, surrounds = 1.41 (5.1 order L R C LFE Ls Rs). */
function channelWeights(channels: number): number[] {
  if (channels <= 2) return Array(channels).fill(1);
  return Array.from({ length: channels }, (_, i) => (i === 3 ? 0 : i >= 4 ? 1.41 : 1));
}

export interface LoudnessResult {
  /** Integrated loudness in LUFS (-Infinity for silence). */
  integrated: number;
  /** Highest sample level in dBFS. */
  samplePeak: number;
  /** Estimated true peak (4× oversampled) in dBTP; the sample peak unless measured with `truePeak`. */
  truePeak: number;
  /** Loudness range in LU (how much the loudness varies), EBU Tech 3342. */
  range: number;
}

/**
 * Measures integrated loudness while audio streams through `push`. Blocks are 400 ms with 75 %
 * overlap; the absolute gate is -70 LUFS and the relative gate -10 LU, as in BS.1770-4.
 */
export class LoudnessMeter {
  private readonly filters: [Biquad, Biquad];
  private readonly weights: number[];
  private readonly step: number;
  private readonly scratch: Float32Array[];
  /** Weighted mean-square energy of each 100 ms step. */
  private steps: number[] = [];
  private acc = 0;
  private accCount = 0;
  private peak = 0;
  private readonly tp: TruePeakMeter | null;

  /** `truePeak` adds the (slower) 4× oversampled peak estimate; otherwise the sample peak is used. */
  constructor(
    readonly sampleRate: number,
    readonly channels: number,
    opts: { truePeak?: boolean } = {},
  ) {
    this.filters = kWeighting(sampleRate, channels);
    this.weights = channelWeights(channels);
    this.step = Math.round(sampleRate * 0.1);
    this.scratch = Array.from({ length: channels }, () => new Float32Array(0));
    this.tp = opts.truePeak ? new TruePeakMeter(channels) : null;
  }

  push(input: Float32Array[]) {
    const n = input[0]?.length ?? 0;
    if (!n) return;
    for (let c = 0; c < this.channels; c++) {
      if (this.scratch[c].length < n) this.scratch[c] = new Float32Array(n);
      const buf = this.scratch[c].subarray(0, n);
      const src = input[c] ?? input[0];
      for (let i = 0; i < n; i++) {
        const v = Math.abs(src[i]);
        if (v > this.peak) this.peak = v;
      }
      this.filters[0].processChannel(src, c, buf);
      this.filters[1].processChannel(buf, c);
    }
    this.tp?.push(input);
    for (let i = 0; i < n; i++) {
      let e = 0;
      for (let c = 0; c < this.channels; c++) {
        const v = this.scratch[c][i];
        e += this.weights[c] * v * v;
      }
      this.acc += e;
      if (++this.accCount === this.step) {
        this.steps.push(this.acc / this.step);
        this.acc = 0;
        this.accCount = 0;
      }
    }
  }

  /** Duration of one loudness step in seconds. */
  static readonly STEP = 0.1;

  /**
   * Short-term loudness (3 s window, centred) for every 100 ms step, in LUFS (-Infinity when silent).
   * Used to even out loud and quiet passages.
   */
  shortTerm(): Float32Array {
    const n = this.steps.length;
    const prefix = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + this.steps[i];
    const out = new Float32Array(n);
    for (let k = 0; k < n; k++) {
      const a = Math.max(0, k - 15);
      const b = Math.min(n, k + 15);
      const e = (prefix[b] - prefix[a]) / Math.max(1, b - a);
      out[k] = e > 0 ? -0.691 + 10 * Math.log10(e) : -Infinity;
    }
    return out;
  }

  /** Mean energy of 400 ms blocks (4 steps), one per 100 ms. */
  private blocks(stepsPerBlock = 4): number[] {
    const out: number[] = [];
    for (let i = 0; i + stepsPerBlock <= this.steps.length; i++) {
      let s = 0;
      for (let j = 0; j < stepsPerBlock; j++) s += this.steps[i + j];
      out.push(s / stepsPerBlock);
    }
    return out;
  }

  /**
   * Integrated loudness if each 100 ms step were changed by `gainDb[step]` (e.g. a leveler's gain
   * curve), so the final gain can be chosen before the audio is rendered.
   */
  integratedWithGains(gainDb: Float32Array): number {
    const steps = this.steps.map((e, k) => e * Math.pow(10, (gainDb[Math.min(k, gainDb.length - 1)] ?? 0) / 10));
    const saved = this.steps;
    this.steps = steps;
    try {
      return this.result().integrated;
    } finally {
      this.steps = saved;
    }
  }

  result(): LoudnessResult {
    const loud = (e: number) => -0.691 + 10 * Math.log10(e);
    const gated = (blocks: number[]) => {
      const abs = blocks.filter((e) => e > 0 && loud(e) > -70);
      if (!abs.length) return { level: -Infinity, kept: [] as number[] };
      const mean = abs.reduce((a, b) => a + b, 0) / abs.length;
      const rel = loud(mean) - 10;
      const kept = abs.filter((e) => loud(e) > rel);
      return { level: kept.length ? loud(kept.reduce((a, b) => a + b, 0) / kept.length) : -Infinity, kept };
    };
    const integrated = gated(this.blocks(4)).level;

    // Loudness range: 3 s short-term blocks, relative gate -20 LU, 10th to 95th percentile.
    const short = this.blocks(30).filter((e) => e > 0 && loud(e) > -70);
    let range = 0;
    if (short.length > 1) {
      const mean = short.reduce((a, b) => a + b, 0) / short.length;
      const kept = short
        .filter((e) => loud(e) > loud(mean) - 20)
        .map(loud)
        .sort((a, b) => a - b);
      if (kept.length > 1) {
        const at = (p: number) => kept[Math.min(kept.length - 1, Math.max(0, Math.round(p * (kept.length - 1))))];
        range = at(0.95) - at(0.1);
      }
    }
    return { integrated, samplePeak: gainToDb(this.peak), truePeak: gainToDb(Math.max(this.peak, this.tp?.peak ?? 0)), range };
  }
}

/**
 * Inter-sample ("true") peak estimate: 4× oversampling with a windowed-sinc interpolator, the
 * method BS.1770 suggests.
 */
export class TruePeakMeter {
  private static readonly TAPS = 12;
  private static readonly PHASES = 4;
  private static kernel: Float32Array | null = null;
  private history: Float32Array[];
  peak = 0;

  constructor(channels: number) {
    this.history = Array.from({ length: channels }, () => new Float32Array(TruePeakMeter.TAPS));
    TruePeakMeter.kernel ??= TruePeakMeter.makeKernel();
  }

  private static makeKernel(): Float32Array {
    const { TAPS, PHASES } = TruePeakMeter;
    const k = new Float32Array(TAPS * PHASES);
    const half = TAPS / 2;
    for (let p = 0; p < PHASES; p++) {
      for (let t = 0; t < TAPS; t++) {
        const x = t - half + 1 - p / PHASES;
        const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
        const w = 0.5 + 0.5 * Math.cos((Math.PI * x) / (half + 1));
        k[p * TAPS + t] = sinc * w;
      }
    }
    return k;
  }

  push(channels: Float32Array[]) {
    const { TAPS, PHASES } = TruePeakMeter;
    const k = TruePeakMeter.kernel!;
    for (let c = 0; c < this.history.length; c++) {
      const h = this.history[c];
      const src = channels[c] ?? channels[0];
      for (let i = 0; i < src.length; i++) {
        h.copyWithin(0, 1);
        h[TAPS - 1] = src[i];
        for (let p = 1; p < PHASES; p++) {
          let s = 0;
          for (let t = 0; t < TAPS; t++) s += h[t] * k[p * TAPS + t];
          const v = Math.abs(s);
          if (v > this.peak) this.peak = v;
        }
      }
    }
  }
}

/** Gain in dB that moves `measured` LUFS to `target` LUFS. */
export function loudnessGainDb(measured: number, target: number, maxGainDb = 30): number {
  if (!isFinite(measured)) return 0;
  return Math.min(maxGainDb, target - measured);
}

// ---------------------------------------------------------------------------
// Limiter
// ---------------------------------------------------------------------------

/**
 * Look-ahead peak limiter. Gain drops smoothly before a peak arrives (so it never clips) and
 * recovers with the release time. Output is delayed by the look-ahead; call `flush()` at the end.
 */
export class Limiter {
  private readonly look: number;
  private readonly releaseCoef: number;
  private readonly ceiling: number;
  /** Delayed input samples, per channel (ring buffer). */
  private delay: Float32Array[];
  private size: number;
  private pos = 0;
  /**
   * Sliding minimum of the required gain: candidates (sample counter, gain) in a ring buffer, gains
   * rising from the front, which holds the minimum.
   */
  private dqIdx: Float64Array;
  private dqVal: Float64Array;
  private dqHead = 0;
  private dqLen = 0;
  /** Box filter over the smoothed minimum. */
  private box: Float32Array;
  private boxSum = 0;
  private boxPos = 0;
  private released = 1;
  private count = 0;
  /** Steps in a row that changed nothing but the clock (see `run`). */
  private still = 0;
  /** Lowest gain applied, for reporting. */
  minGain = 1;

  constructor(
    sampleRate: number,
    private readonly channels: number,
    ceilingDb = -1,
    lookahead = 0.005,
    release = 0.08,
  ) {
    this.look = Math.max(1, Math.round(sampleRate * lookahead));
    this.releaseCoef = 1 - Math.exp(-1 / (sampleRate * release));
    this.ceiling = dbToGain(ceilingDb);
    this.size = this.look * 2 + 2;
    this.delay = Array.from({ length: channels }, () => new Float32Array(this.size));
    this.box = new Float32Array(this.look).fill(1);
    this.boxSum = this.look;
    // The window holds look + 1 samples, plus the one being added.
    this.dqIdx = new Float64Array(this.look + 2);
    this.dqVal = new Float64Array(this.look + 2);
  }

  get latency(): number {
    return this.look;
  }

  /** Processes a chunk; returns as many samples as went in (delayed by `latency`). */
  process(input: Float32Array[]): Float32Array[] {
    const n = input[0]?.length ?? 0;
    const out = Array.from({ length: this.channels }, () => new Float32Array(n));
    if (n) this.run(Array.from({ length: this.channels }, (_, c) => input[c] ?? input[0]), n, out);
    return out;
  }

  /** Pushes out the samples still held for look-ahead. */
  flush(): Float32Array[] {
    const n = this.latency;
    const out = Array.from({ length: this.channels }, () => new Float32Array(n));
    this.run(null, n, out);
    return out;
  }

  /** Limits `n` samples of `input` (null: silence) into `out`. */
  private run(input: Float32Array[] | null, n: number, out: Float32Array[]) {
    const { channels, look, size, ceiling, releaseCoef, delay, box, dqIdx, dqVal } = this;
    const cap = dqIdx.length;
    let { pos, boxPos, boxSum, released, count, minGain, still } = this;
    let head = this.dqHead;
    let len = this.dqLen;
    // The gain belongs to the sample `look` steps back: the window below ends there.
    let readPos = pos - look;
    if (readPos < 0) readPos += size;
    let i = 0;
    while (i < n) {
      if (still >= look) {
        // Nothing has been limited for a while and the gain has settled (every step of the last
        // `look` left it, the release and the box exactly as they were): until a peak comes, the
        // output is the delayed input times that gain, as the steps below would give it.
        const gain = Math.min(1, boxSum / look);
        const from = i;
        for (; i < n; i++) {
          let peak = 0;
          if (input) {
            for (let c = 0; c < channels; c++) {
              const v = input[c][i];
              delay[c][pos] = v;
              const a = Math.abs(v);
              if (a > peak) peak = a;
            }
            if (peak > ceiling) break;
          } else for (let c = 0; c < channels; c++) delay[c][pos] = 0;
          for (let c = 0; c < channels; c++) out[c][i] = delay[c][readPos] * gain;
          if (++pos === size) pos = 0;
          if (++readPos === size) readPos = 0;
        }
        const k = i - from;
        if (k) {
          count += k;
          boxPos = (boxPos + k) % look;
          head = 0;
          len = 1;
          dqIdx[0] = count - 1;
          dqVal[0] = 1;
        }
        if (i === n) break;
      }

      let g = 1;
      if (input) {
        let peak = 0;
        for (let c = 0; c < channels; c++) {
          const v = input[c][i];
          delay[c][pos] = v;
          const a = Math.abs(v);
          if (a > peak) peak = a;
        }
        if (peak > ceiling) g = ceiling / peak;
      } else for (let c = 0; c < channels; c++) delay[c][pos] = 0;

      const idx = count++;
      // Sliding minimum of the required gain over the look-ahead window [idx - look, idx].
      while (len) {
        let back = head + len - 1;
        if (back >= cap) back -= cap;
        if (dqVal[back] < g) break;
        len--;
      }
      let tail = head + len;
      if (tail >= cap) tail -= cap;
      dqVal[tail] = g;
      dqIdx[tail] = idx;
      len++;
      while (dqIdx[head] < idx - look) {
        if (++head === cap) head = 0;
        len--;
      }
      const min = dqVal[head];
      // Instant attack, smooth release (never above the minimum, so peaks are always caught).
      const before = released;
      released = min < released ? min : released + (min - released) * releaseCoef;
      // Box filter over `look` samples turns steps into ramps that still reach the minimum in time.
      const old = box[boxPos];
      const sum = boxSum + (released - old);
      box[boxPos] = released;
      still = min === 1 && released === before && box[boxPos] === old && sum === boxSum ? still + 1 : 0;
      boxSum = sum;
      if (++boxPos === look) boxPos = 0;
      const gain = Math.min(1, boxSum / look);
      if (gain < minGain) minGain = gain;
      for (let c = 0; c < channels; c++) out[c][i] = delay[c][readPos] * gain;
      if (++pos === size) pos = 0;
      if (++readPos === size) readPos = 0;
      i++;
    }
    this.pos = pos;
    this.boxPos = boxPos;
    this.boxSum = boxSum;
    this.released = released;
    this.count = count;
    this.minGain = minGain;
    this.still = still;
    this.dqHead = head;
    this.dqLen = len;
  }
}

// ---------------------------------------------------------------------------
// Speed changes
// ---------------------------------------------------------------------------

/**
 * Changes the speed of audio without changing its pitch (WSOLA: overlapping windows are re-spaced,
 * each shifted a little to line up with the waveform before it). `speed` 2 = twice as fast.
 */
export function timeStretch(planes: Float32Array[], sampleRate: number, speed: number): Float32Array[] {
  const n = planes[0]?.length ?? 0;
  if (!n || Math.abs(speed - 1) < 1e-3) return planes.map((p) => p.slice());
  const N = Math.max(256, Math.round((sampleRate * 0.04) / 2) * 2);
  const Hs = N / 2;
  const Ha = Hs * speed;
  const delta = Math.round(sampleRate * 0.012);
  const outLen = Math.max(1, Math.round(n / speed));
  const out = planes.map(() => new Float32Array(outLen + N));
  const norm = new Float32Array(outLen + N);
  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
  // Mono mix for alignment search.
  const mono = new Float32Array(n);
  for (const p of planes) for (let i = 0; i < n; i++) mono[i] += p[i] / planes.length;
  const STEP = 4;
  let prev = 0;
  for (let k = 0; k * Hs < outLen; k++) {
    let pos = Math.round(k * Ha);
    if (k > 0) {
      const natural = prev + Hs;
      let best = -Infinity;
      const lo = Math.max(0, pos - delta);
      const hi = Math.min(n - N, pos + delta);
      for (let c = lo; c <= hi; c += STEP) {
        let s = 0;
        for (let i = 0; i < Hs; i += STEP) {
          const a = natural + i < n ? mono[natural + i] : 0;
          s += a * mono[c + i];
        }
        if (s > best) {
          best = s;
          pos = c;
        }
      }
      if (hi < lo) pos = Math.max(0, Math.min(n - 1, pos));
    }
    const o = k * Hs;
    for (let i = 0; i < N; i++) {
      const src = pos + i;
      if (src >= n) break;
      const w = win[i];
      for (let c = 0; c < planes.length; c++) out[c][o + i] += planes[c][src] * w;
      norm[o + i] += w;
    }
    prev = pos;
  }
  return out.map((p) => {
    const r = new Float32Array(outLen);
    for (let i = 0; i < outLen; i++) r[i] = norm[i] > 1e-3 ? p[i] / norm[i] : 0;
    return r;
  });
}

/** Plays audio faster or slower like a tape: duration and pitch change together. */
export function resampleSpeed(planes: Float32Array[], speed: number): Float32Array[] {
  const n = planes[0]?.length ?? 0;
  const outLen = Math.max(1, Math.round(n / speed));
  return planes.map((p) => {
    const out = new Float32Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const x = i * speed;
      const a = Math.floor(x);
      const f = x - a;
      const v0 = p[Math.min(n - 1, a)] ?? 0;
      const v1 = p[Math.min(n - 1, a + 1)] ?? 0;
      out[i] = v0 + (v1 - v0) * f;
    }
    return out;
  });
}

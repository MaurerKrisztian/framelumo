/**
 * Listens to a song once, as it streams in, and learns what the mixer needs: tempo and beat grid
 * (with the downbeats), key, loudness, where it starts and ends, how long its intro and outro are,
 * and a three-band waveform overview. Nothing of the song is kept but small summaries, so hour-long
 * files analyse in constant memory.
 *
 * Tempo: a spectral-flux onset curve on a 11 kHz copy, an autocorrelation comb with a gentle
 * preference for dance tempos, then a fine search where the onsets of the whole song line up best
 * (phase coherence), which also gives the beat phase. Downbeats: where the sound changes most from
 * one bar to the next, plus the first beat of the song. Key: chroma against Krumhansl–Kessler
 * profiles.
 */
import { LoudnessMeter } from '@framelumo/media/audio';
import { Biquad, type Planes } from './dsp';
import { RealFFT, hann } from './fft';
import type { Analysis } from './types';

export const ANALYSIS_VERSION = 1;

/** Waveform buckets per second. */
export const WAVE_RATE = 100;
const ONSET_FFT = 512;
const ONSET_HOP = 128;
const KEY_FFT = 4096;
const BANDS = 8;
const MIN_BPM = 70;
const MAX_BPM = 190;
/** Below this coherence there is no steady beat to mix on. */
const MIN_COHERENCE = 0.2;
/** Correction (seconds) for where in its window an onset shows up; measured on synthetic beats. */
export const ONSET_LATENCY = -0.003;

class Grow {
  data: Float32Array;
  length = 0;

  constructor(cap = 4096) {
    this.data = new Float32Array(cap);
  }

  push(v: number) {
    if (this.length === this.data.length) {
      const d = new Float32Array(this.data.length * 2);
      d.set(this.data);
      this.data = d;
    }
    this.data[this.length++] = v;
  }

  view(): Float32Array {
    return this.data.subarray(0, this.length);
  }
}

const KK_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KK_MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

function correlate(a: ArrayLike<number>, b: ArrayLike<number>, shift: number): number {
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < 12; i++) {
    ma += a[i];
    mb += b[i];
  }
  ma /= 12;
  mb /= 12;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < 12; i++) {
    const x = a[(i + shift) % 12] - ma;
    const y = b[i] - mb;
    num += x * y;
    da += x * x;
    db += y * y;
  }
  return da > 0 && db > 0 ? num / Math.sqrt(da * db) : 0;
}

/** Key from a pitch-class profile: 0..11 major, 12..23 minor, and how clearly it stands out. */
export function keyFromChroma(chroma: ArrayLike<number>): { key: number | null; confidence: number } {
  const scores: number[] = [];
  for (let k = 0; k < 24; k++) scores.push(correlate(chroma, k < 12 ? KK_MAJOR : KK_MINOR, k % 12));
  const order = scores.map((s, k) => [s, k]).sort((a, b) => b[0] - a[0]);
  const [best, key] = order[0];
  const second = order[1][0];
  if (!(best > 0.3)) return { key: null, confidence: 0 };
  return { key, confidence: Math.max(0, Math.min(1, (best - second) * 5 + (best - 0.3))) };
}

function mean(a: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i];
  return a.length ? s / a.length : 0;
}

function percentile(values: number[], p: number): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.round(p * (s.length - 1))))];
}

/** Onset strength: flux plus bass flux, minus its local average, never below zero. */
export function onsetStrength(flux: Float32Array, lowFlux: Float32Array, frameRate: number): Float32Array {
  const n = flux.length;
  const mf = mean(flux) || 1;
  const ml = mean(lowFlux) || 1;
  const o = new Float64Array(n);
  for (let i = 0; i < n; i++) o[i] = flux[i] / mf + lowFlux[i] / ml;
  const w = Math.max(1, Math.round(frameRate * 0.2));
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + o[i];
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - w);
    const b = Math.min(n, i + w + 1);
    out[i] = Math.max(0, o[i] - (prefix[b] - prefix[a]) / (b - a));
  }
  return out;
}

/** Candidate tempos from the onset curve's autocorrelation (a comb over beat, half bar and bar), best first. */
export function tempoCandidates(o: Float32Array, frameRate: number, count = 5): { bpm: number; score: number }[] {
  const n = o.length;
  const lagMax = Math.ceil(((frameRate * 60) / MIN_BPM) * 4) + 2;
  if (n < lagMax + frameRate * 6) return [];
  const acf = new Float64Array(lagMax + 2);
  for (let L = 1; L <= lagMax + 1; L++) {
    let s = 0;
    const m = n - L;
    for (let i = 0; i < m; i++) s += o[i] * o[i + L];
    acf[L] = s / m;
  }
  const at = (x: number) => {
    const i = Math.floor(x);
    const f = x - i;
    return acf[i] * (1 - f) + acf[i + 1] * f;
  };
  const bpms: number[] = [];
  const scores: number[] = [];
  for (let bpm = MIN_BPM; bpm <= MAX_BPM + 1e-9; bpm += 0.05) {
    const L = (frameRate * 60) / bpm;
    const comb = at(L) + 0.5 * at(2 * L) + 0.25 * at(4 * L);
    // A gentle preference for dance tempos decides between half and double.
    const prior = Math.exp(-0.5 * (Math.log2(bpm / 128) / 0.6) ** 2);
    bpms.push(bpm);
    scores.push(comb * prior);
  }
  const out: { bpm: number; score: number }[] = [];
  for (let i = 1; i < scores.length - 1; i++) if (scores[i] > 0 && scores[i] >= scores[i - 1] && scores[i] > scores[i + 1]) out.push({ bpm: bpms[i], score: scores[i] });
  return out.sort((a, b) => b.score - a.score).slice(0, count);
}

export interface Peak {
  /** Seconds. */
  t: number;
  /** Onset strength, and how much of it is bass (kicks). */
  w: number;
  low: number;
}

/** Onset peaks (local maxima) with their times in seconds. */
export function onsetPeaks(o: Float32Array, low: Float32Array, frameTime: (i: number) => number, max = 6000): Peak[] {
  const nz: number[] = [];
  for (let i = 0; i < o.length; i++) if (o[i] > 0) nz.push(o[i]);
  const floor = percentile(nz, 0.5) * 0.5;
  const peaks: Peak[] = [];
  for (let i = 1; i < o.length - 1; i++) {
    const v = o[i];
    if (v <= floor || v < o[i - 1] || v < o[i + 1]) continue;
    const a = o[i - 1];
    const c = o[i + 1];
    const den = a - 2 * v + c;
    const d = den < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / den)) : 0;
    peaks.push({ t: frameTime(i + d), w: v, low: Math.max(low[i - 1], low[i], low[i + 1]) });
  }
  if (peaks.length > max) {
    const keep = new Set([...peaks].sort((x, y) => y.w - x.w).slice(0, max));
    return peaks.filter((p) => keep.has(p));
  }
  return peaks;
}

function resultant(peaks: Peak[], period: number, kick = 0): { r: number; phase: number } {
  let c = 0;
  let s = 0;
  let w = 0;
  const k = (2 * Math.PI) / period;
  for (const p of peaks) {
    const a = k * p.t;
    const pw = p.w + kick * p.low;
    c += pw * Math.cos(a);
    s += pw * Math.sin(a);
    w += pw;
  }
  return { r: w > 0 ? Math.hypot(c, s) / w : 0, phase: Math.atan2(s, c) };
}

/** How well the onsets of the whole song line up with a tempo, on the beats and on the eighth notes (0..1). */
export function coherence(peaks: Peak[], bpm: number): number {
  const p = 60 / bpm;
  return (resultant(peaks, p).r + resultant(peaks, p / 2).r) / 2;
}

/** The tempo near `bpm` at which the onsets line up best, and the time of a beat (`offset`, under one beat). */
export function refineTempo(peaks: Peak[], bpm: number): { bpm: number; r: number; offset: number } {
  let best = { bpm, r: -1 };
  const search = (lo: number, hi: number, step: number) => {
    for (let b = lo; b <= hi + 1e-9; b += step) {
      const r = coherence(peaks, b);
      if (r > best.r) best = { bpm: b, r };
    }
  };
  search(bpm * 0.985, bpm * 1.015, 0.02);
  const c = best.bpm;
  search(c - 0.03, c + 0.03, 0.002);
  // Most dance music sits on a whole BPM: take it when it fits (almost) as well.
  const whole = Math.round(best.bpm);
  if (Math.abs(whole - best.bpm) < 0.06) {
    const r = coherence(peaks, whole);
    if (r >= best.r * 0.97) best = { bpm: whole, r };
  }
  // The beat (rather than the off-beat) is where the kicks are.
  const period = 60 / best.bpm;
  const { phase } = resultant(peaks, period, 3);
  let offset = ((phase / (2 * Math.PI)) * period) % period;
  if (offset < 0) offset += period;
  return { bpm: best.bpm, r: best.r, offset };
}

/** Tempo and beat phase of a song from its onset curves, or null when there is no steady beat. */
export function detectTempo(o: Float32Array, low: Float32Array, frameRate: number, frameTime: (i: number) => number): { bpm: number; r: number; offset: number } | null {
  const cands = tempoCandidates(o, frameRate);
  if (!cands.length) return null;
  const peaks = onsetPeaks(o, low, frameTime);
  if (peaks.length < 16) return null;
  let pick = refineTempo(peaks, cands[0].bpm);
  // A tempo off by 3:2 lines up badly with the onsets; its neighbours show it.
  for (const f of [1.5, 2 / 3]) {
    const b = pick.bpm * f;
    if (b < MIN_BPM || b > MAX_BPM) continue;
    const alt = refineTempo(peaks, b);
    if (alt.r > pick.r * 1.6) pick = alt;
  }
  return pick;
}

/**
 * Which beat of four starts the bar: the sound changes most from one bar to the next on a downbeat
 * (new parts come in, chords and bass lines move), and songs mostly begin on one.
 */
export function downbeatPhase(bands: Float32Array, frameTime: (i: number) => number, frames: number, beats: number[], firstBeat: number): number {
  const K = beats.length - 1;
  if (K < 12) return ((firstBeat % 4) + 4) % 4;
  const per = new Float64Array(K * BANDS);
  const cnt = new Float64Array(K);
  let f = 0;
  for (let k = 0; k < K; k++) {
    while (f < frames && frameTime(f) < beats[k]) f++;
    for (let g = f; g < frames && frameTime(g) < beats[k + 1]; g++) {
      for (let b = 0; b < BANDS; b++) per[k * BANDS + b] += bands[g * BANDS + b];
      cnt[k]++;
    }
    if (cnt[k]) for (let b = 0; b < BANDS; b++) per[k * BANDS + b] /= cnt[k];
  }
  const weight = [2, 2, 1.5, 1, 1, 1, 1, 0.5];
  const score = [0, 0, 0, 0];
  const n = [0, 0, 0, 0];
  for (let k = 4; k + 4 <= K; k++) {
    let d = 0;
    for (let b = 0; b < BANDS; b++) {
      let before = 0;
      let after = 0;
      for (let j = 0; j < 4; j++) {
        before += per[(k - 4 + j) * BANDS + b];
        after += per[(k + j) * BANDS + b];
      }
      d += weight[b] * Math.abs(after - before) / 4;
    }
    score[k % 4] += d;
    n[k % 4]++;
  }
  const s = score.map((v, i) => (n[i] ? v / n[i] : 0));
  const m = mean(s);
  const sd = Math.sqrt(mean(s.map((v) => (v - m) ** 2))) || 1;
  const z = s.map((v) => (v - m) / sd);
  z[((firstBeat % 4) + 4) % 4] += 0.9;
  let best = 0;
  for (let i = 1; i < 4; i++) if (z[i] > z[best]) best = i;
  return best;
}

export class Analyzer {
  readonly sampleRate: number;
  readonly channels: number;
  private readonly decim: number;
  readonly decRate: number;
  private frames = 0;
  private peak = 0;
  private readonly meter: LoudnessMeter;
  private readonly aa: Biquad[];
  private readonly lo: Biquad;
  private readonly hi: Biquad;
  private mono = new Float32Array(0);
  private bufAmp = new Float32Array(0);
  private bufAA = new Float32Array(0);
  private bufLo = new Float32Array(0);
  private bufHi = new Float32Array(0);
  // Waveform.
  private readonly wAmp = new Grow();
  private readonly wLow = new Grow();
  private readonly wMid = new Grow();
  private readonly wHigh = new Grow();
  private bucket = 0;
  private bAmp = 0;
  private bLow = 0;
  private bMid = 0;
  private bHigh = 0;
  // The 11 kHz copy, streamed through two analyses.
  private dec = new Float32Array(1 << 16);
  private decLen = 0;
  private decBase = 0;
  private decPhase = 0;
  private nextOnset = 0;
  private nextKey = 0;
  // Onsets.
  private readonly fft = new RealFFT(ONSET_FFT);
  private readonly win = hann(ONSET_FFT);
  private readonly mag = new Float64Array(ONSET_FFT / 2 + 1);
  private readonly prevLog = new Float64Array(ONSET_FFT / 2 + 1);
  private readonly lowBin: number;
  private readonly bandEdges: number[];
  private readonly flux = new Grow();
  private readonly lowFlux = new Grow();
  private readonly bandE = new Grow(4096 * BANDS);
  // Key.
  private readonly kfft = new RealFFT(KEY_FFT);
  private readonly kwin = hann(KEY_FFT);
  private readonly kmag = new Float64Array(KEY_FFT / 2 + 1);
  private readonly pcA: Int8Array;
  private readonly pcW: Float32Array;
  private readonly chroma = new Float64Array(12);

  constructor(sampleRate: number, channels: number) {
    this.sampleRate = sampleRate;
    this.channels = Math.max(1, channels);
    this.decim = Math.max(1, Math.round(sampleRate / 11025));
    this.decRate = sampleRate / this.decim;
    this.meter = new LoudnessMeter(sampleRate, this.channels);
    const aaCut = Math.min(0.45 * this.decRate, 0.45 * sampleRate);
    this.aa = [new Biquad(1).lowpass(sampleRate, aaCut), new Biquad(1).lowpass(sampleRate, aaCut)];
    this.lo = new Biquad(1).lowpass(sampleRate, 200);
    this.hi = new Biquad(1).highpass(sampleRate, 2500);
    const binHz = this.decRate / ONSET_FFT;
    this.lowBin = Math.max(1, Math.round(160 / binHz));
    const edgesHz = [40, 80, 160, 320, 640, 1280, 2560, 5120, Infinity];
    this.bandEdges = edgesHz.map((f) => Math.min(ONSET_FFT / 2 + 1, Math.max(1, Math.round(f / binHz))));
    const kHz = this.decRate / KEY_FFT;
    this.pcA = new Int8Array(KEY_FFT / 2 + 1).fill(-1);
    this.pcW = new Float32Array(KEY_FFT / 2 + 1);
    for (let k = 1; k <= KEY_FFT / 2; k++) {
      const f = k * kHz;
      if (f < 55 || f > 2100) continue;
      const midi = 69 + 12 * Math.log2(f / 440);
      const lo = Math.floor(midi);
      this.pcA[k] = ((lo % 12) + 12) % 12;
      this.pcW[k] = 1 - (midi - lo);
    }
  }

  /** Seconds of audio taken in so far. */
  get seconds(): number {
    return this.frames / this.sampleRate;
  }

  private ensure(n: number) {
    if (this.mono.length >= n) return;
    this.mono = new Float32Array(n);
    this.bufAmp = new Float32Array(n);
    this.bufAA = new Float32Array(n);
    this.bufLo = new Float32Array(n);
    this.bufHi = new Float32Array(n);
  }

  /** Takes the next chunk of the song (planar, any length). */
  push(planes: Planes) {
    const n = planes[0]?.length ?? 0;
    if (!n) return;
    this.ensure(n);
    this.meter.push(planes);
    const C = Math.min(planes.length, this.channels);
    const { mono, bufAmp, bufAA, bufLo, bufHi } = this;
    // The loudest channel goes to the waveform; the mix of the channels to the filters.
    for (let i = 0; i < n; i++) {
      let s = 0;
      let a = 0;
      for (let c = 0; c < C; c++) {
        const v = planes[c][i];
        s += v;
        const av = v < 0 ? -v : v;
        if (av > a) a = av;
      }
      mono[i] = s / C;
      bufAmp[i] = a;
    }
    this.aa[0].run(mono, bufAA, 0, 0, n);
    this.aa[1].run(bufAA, bufAA, 0, 0, n);
    this.lo.run(mono, bufLo, 0, 0, n);
    this.hi.run(mono, bufHi, 0, 0, n);
    const sr = this.sampleRate;
    let { bucket, bAmp, bLow, bMid, bHigh, peak } = this;
    for (let i = 0; i < n; i++) {
      const b = Math.floor(((this.frames + i) * WAVE_RATE) / sr);
      if (b !== bucket) {
        this.wAmp.push(bAmp);
        this.wLow.push(bLow);
        this.wMid.push(bMid);
        this.wHigh.push(bHigh);
        bAmp = bLow = bMid = bHigh = 0;
        bucket = b;
      }
      const a = bufAmp[i];
      const l = bufLo[i];
      const h = bufHi[i];
      const m = mono[i] - l - h;
      const al = l < 0 ? -l : l;
      const am = m < 0 ? -m : m;
      const ah = h < 0 ? -h : h;
      if (a > bAmp) bAmp = a;
      if (a > peak) peak = a;
      if (al > bLow) bLow = al;
      if (am > bMid) bMid = am;
      if (ah > bHigh) bHigh = ah;
    }
    Object.assign(this, { bucket, bAmp, bLow, bMid, bHigh, peak });
    // Every decim-th frame of the band-limited copy.
    for (let i = 0; i < n; i++) {
      if (this.decPhase === 0) {
        if (this.decLen === this.dec.length) {
          const d = new Float32Array(this.dec.length * 2);
          d.set(this.dec);
          this.dec = d;
        }
        this.dec[this.decLen++] = bufAA[i];
      }
      if (++this.decPhase === this.decim) this.decPhase = 0;
    }
    this.frames += n;
    this.analyseFrames();
  }

  private analyseFrames() {
    while (this.nextOnset + ONSET_FFT <= this.decBase + this.decLen) {
      this.onsetFrame(this.nextOnset - this.decBase);
      this.nextOnset += ONSET_HOP;
    }
    while (this.nextKey + KEY_FFT <= this.decBase + this.decLen) {
      this.keyFrame(this.nextKey - this.decBase);
      this.nextKey += KEY_FFT;
    }
    const drop = Math.min(this.nextOnset, this.nextKey) - this.decBase;
    if (drop > 1 << 15) {
      this.dec.copyWithin(0, drop, this.decLen);
      this.decLen -= drop;
      this.decBase += drop;
    }
  }

  private onsetFrame(off: number) {
    this.fft.magnitudes(this.dec, off, this.win, this.mag);
    const scale = 4 / ONSET_FFT;
    const first = this.flux.length === 0;
    let flux = 0;
    let low = 0;
    const half = ONSET_FFT / 2;
    for (let k = 1; k <= half; k++) {
      const v = Math.log1p(100 * this.mag[k] * scale);
      const d = v - this.prevLog[k];
      if (d > 0) {
        flux += d;
        if (k <= this.lowBin) low += d;
      }
      this.prevLog[k] = v;
    }
    this.flux.push(first ? 0 : flux);
    this.lowFlux.push(first ? 0 : low);
    const e = this.bandEdges;
    for (let b = 0; b < BANDS; b++) {
      let s = 0;
      for (let k = e[b]; k < e[b + 1]; k++) s += this.mag[k] * this.mag[k];
      this.bandE.push(Math.log(1e-10 + (s * scale * scale) / Math.max(1, e[b + 1] - e[b])));
    }
  }

  private keyFrame(off: number) {
    this.kfft.magnitudes(this.dec, off, this.kwin, this.kmag);
    for (let k = 1; k <= KEY_FFT / 2; k++) {
      const a = this.pcA[k];
      if (a < 0) continue;
      const v = this.kmag[k];
      const w = this.pcW[k];
      this.chroma[a] += v * w;
      this.chroma[(a + 1) % 12] += v * (1 - w);
    }
  }

  /** Time (seconds) of onset frame i: the middle of its window, less the detection delay. */
  private frameTime = (i: number): number => (i * ONSET_HOP + ONSET_FFT / 2) / this.decRate - ONSET_LATENCY;

  finish(): Analysis {
    if (this.frames && Math.floor((this.frames * WAVE_RATE) / this.sampleRate) === this.bucket) {
      this.wAmp.push(this.bAmp);
      this.wLow.push(this.bLow);
      this.wMid.push(this.bMid);
      this.wHigh.push(this.bHigh);
    }
    const duration = this.frames / this.sampleRate;
    const toBytes = (g: Grow) => {
      const v = g.view();
      const out = new Uint8Array(v.length);
      for (let i = 0; i < v.length; i++) out[i] = Math.min(255, Math.round(v[i] * 255));
      return out;
    };
    const wave = { rate: WAVE_RATE, amp: toBytes(this.wAmp), low: toBytes(this.wLow), mid: toBytes(this.wMid), high: toBytes(this.wHigh) };

    const loud = this.meter.result().integrated;
    const lufs = isFinite(loud) ? Math.round(loud * 100) / 100 : null;

    // Audible part: louder than -45 dBFS and than 40 dB under the peak.
    const amp = this.wAmp.view();
    const thr = Math.max(0.0056, this.peak * 0.01);
    let first = 0;
    while (first < amp.length && amp[first] < thr) first++;
    let last = amp.length - 1;
    while (last > first && amp[last] < thr) last--;
    const silent = first >= amp.length;
    const start = silent ? 0 : first / WAVE_RATE;
    const end = silent ? duration : Math.min(duration, (last + 1) / WAVE_RATE);

    // Tempo and beats.
    const frameRate = this.decRate / ONSET_HOP;
    const frames = this.flux.length;
    let bpm: number | null = null;
    let anchor = start;
    let beatConfidence = 0;
    if (!silent && end - start > 8) {
      const o = onsetStrength(this.flux.view(), this.lowFlux.view(), frameRate);
      const lowO = onsetStrength(this.lowFlux.view(), this.lowFlux.view(), frameRate);
      const fine = detectTempo(o, lowO, frameRate, this.frameTime);
      if (fine) {
        beatConfidence = Math.min(1, fine.r * 1.5);
        if (fine.r >= MIN_COHERENCE) {
          bpm = Math.round(fine.bpm * 1000) / 1000;
          const period = 60 / bpm;
          const beats: number[] = [];
          for (let t = fine.offset; t <= duration + period; t += period) beats.push(t);
          // The first beat with a real hit on it (bass onsets), for the downbeat guess.
          const low = this.lowFlux.view();
          const strength = beats.map((t) => {
            const i = Math.round((t + ONSET_LATENCY) * frameRate - ONSET_FFT / 2 / ONSET_HOP);
            let m = 0;
            for (let j = Math.max(0, i - 2); j <= Math.min(frames - 1, i + 2); j++) m = Math.max(m, low[j]);
            return m;
          });
          const typical = percentile(strength.filter((v) => v > 0), 0.5);
          let firstBeat = beats.findIndex((t, k) => t >= start - period / 2 && strength[k] >= typical * 0.3);
          if (firstBeat < 0) firstBeat = 0;
          const j = downbeatPhase(this.bandE.view(), this.frameTime, frames, beats, firstBeat);
          anchor = fine.offset + j * period;
        }
      }
    }

    // Key.
    const k = keyFromChroma(this.chroma);

    // Intro and outro: until the mids (chords, vocals, leads) come in, and from where they leave.
    const win = bpm ? 240 / bpm : 2;
    const mids = this.wMid.view();
    const level: number[] = [];
    const t0 = bpm ? anchor + Math.floor((start - anchor) / win) * win : start;
    for (let t = t0; t < end; t += win) {
      const a = Math.max(0, Math.floor(t * WAVE_RATE));
      const b = Math.min(mids.length, Math.floor((t + win) * WAVE_RATE));
      let s = 0;
      for (let i = a; i < b; i++) s += mids[i];
      level.push(b > a ? s / (b - a) : 0);
    }
    const body = percentile(level, 0.75) * 0.5;
    let introBars = level.findIndex((v) => v >= body);
    let outroBars = level.length - 1 - level.findLastIndex((v) => v >= body);
    if (introBars < 0) introBars = 0;
    if (outroBars >= level.length) outroBars = 0;
    const len = end - start;
    const intro = Math.max(0, Math.min(len / 2, t0 + introBars * win - start));
    const outro = Math.max(0, Math.min(len / 2, end - (t0 + (level.length - outroBars) * win)));

    return {
      v: ANALYSIS_VERSION,
      duration,
      sampleRate: this.sampleRate,
      channels: this.channels,
      lufs,
      peak: this.peak,
      bpm,
      anchor,
      beatConfidence,
      key: k.key,
      keyConfidence: k.confidence,
      start,
      end,
      intro,
      outro,
      wave,
    };
  }
}

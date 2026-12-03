/**
 * Synthetic songs for the tests: a four-on-the-floor groove with a known tempo, downbeats and key
 * (A minor: Am – F – C – G), an intro and outro of drums only, and silence around it.
 */
import type { Planes } from './dsp';
import type { Analysis, MixSettings, MixTrack, Project } from './types';

export interface GrooveOptions {
  bpm?: number;
  bars?: number;
  sampleRate?: number;
  /** Silence before the first downbeat, in seconds. */
  lead?: number;
  /** Bars of drums only at the start and end. */
  intro?: number;
  outro?: number;
  seed?: number;
  /** Frequency multiplier (transposes the bass and chords). */
  transpose?: number;
}

function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) % 1_000_000) / 1_000_000;
  };
}

const midi = (n: number) => 440 * Math.pow(2, (n - 69) / 12);

/** Am, F, C, G: root (for the bass, two octaves down) and chord notes. */
const CHORDS = [
  [57, 60, 64],
  [53, 57, 60],
  [48, 52, 55],
  [55, 59, 62],
];

export function groove(o: GrooveOptions = {}): { planes: Planes; sampleRate: number; downbeat: number; bpm: number } {
  const bpm = o.bpm ?? 124;
  const bars = o.bars ?? 32;
  const sr = o.sampleRate ?? 44100;
  const lead = o.lead ?? 0.5;
  const intro = o.intro ?? 4;
  const outro = o.outro ?? 4;
  const tr = o.transpose ?? 1;
  const beat = 60 / bpm;
  const bar = beat * 4;
  const total = Math.ceil((lead + bars * bar + 1) * sr);
  const L = new Float32Array(total);
  const R = new Float32Array(total);
  const rand = rng(o.seed ?? 7);
  const add = (t0: number, len: number, fn: (t: number) => number, pan = 0) => {
    const a = Math.max(0, Math.round(t0 * sr));
    const b = Math.min(total, Math.round((t0 + len) * sr));
    for (let i = a; i < b; i++) {
      const v = fn(i / sr - t0);
      L[i] += v * (1 - pan);
      R[i] += v * (1 + pan);
    }
  };
  for (let b = 0; b < bars; b++) {
    const t = lead + b * bar;
    const full = b >= intro && b < bars - outro;
    const chord = CHORDS[b % 4];
    for (let k = 0; k < 4; k++) {
      const tb = t + k * beat;
      // Kick: a falling sine with a fast decay.
      add(tb, 0.35, (x) => Math.sin(2 * Math.PI * (45 * x + (75 / 30) * (1 - Math.exp(-30 * x)))) * Math.exp(-9 * x) * 0.8);
      // Off-beat hat.
      add(tb + beat / 2, 0.06, (x) => (rand() * 2 - 1) * Math.exp(-70 * x) * 0.18, 0.3);
      // Snare on 2 and 4.
      if (k % 2 === 1) add(tb, 0.2, (x) => ((rand() * 2 - 1) * 0.5 + Math.sin(2 * Math.PI * 190 * x) * 0.5) * Math.exp(-18 * x) * 0.4, -0.1);
    }
    // A crash on every eighth bar's downbeat.
    if (b % 8 === 0) add(t, 1.5, (x) => (rand() * 2 - 1) * Math.exp(-3 * x) * 0.12, 0.2);
    if (!full) continue;
    // Bass: the chord's root, eighth notes, changing on the downbeat.
    const root = midi(chord[0] - 24) * tr;
    for (let e = 0; e < 8; e++) add(t + (e * beat) / 2, beat / 2, (x) => Math.sin(2 * Math.PI * root * x) * Math.min(1, x * 200) * Math.exp(-4 * x) * 0.35);
    // Pad: the chord for the whole bar.
    for (const n of chord) {
      const f = midi(n) * tr;
      add(t, bar, (x) => (Math.sin(2 * Math.PI * f * x) + 0.3 * Math.sin(4 * Math.PI * f * x)) * Math.min(1, x * 50, (bar - x) * 50) * 0.06, n % 2 ? 0.4 : -0.4);
    }
  }
  // Peaks at -3 dBFS.
  let peak = 0;
  for (let i = 0; i < total; i++) peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
  const k = peak > 0 ? 0.7 / peak : 1;
  for (let i = 0; i < total; i++) {
    L[i] *= k;
    R[i] *= k;
  }
  return { planes: [L, R], sampleRate: sr, downbeat: lead, bpm };
}

/** A steady sine (for resampling and stretching tests). */
export function sine(freq: number, seconds: number, sampleRate = 44100, amp = 0.5): Float32Array {
  const out = new Float32Array(Math.round(seconds * sampleRate));
  for (let i = 0; i < out.length; i++) out[i] = Math.sin((2 * Math.PI * freq * i) / sampleRate) * amp;
  return out;
}

/** Frequency of a (clean) tone from its zero crossings. */
export function zeroCrossingFreq(x: Float32Array, sampleRate: number, from = 0, to = x.length): number {
  let first = -1;
  let last = -1;
  let count = 0;
  for (let i = Math.max(1, from); i < to; i++) {
    if (x[i - 1] < 0 && x[i] >= 0) {
      const p = i - 1 + -x[i - 1] / (x[i] - x[i - 1]);
      if (first < 0) first = p;
      else count++;
      last = p;
    }
  }
  return count ? (count * sampleRate) / (last - first) : 0;
}

export const defaultSettings = (over: Partial<MixSettings> = {}): MixSettings => ({
  tempo: 'match',
  bpm: null,
  keyLock: false,
  level: false,
  target: -14,
  limiter: false,
  fadeIn: 0,
  fadeOut: 0,
  ...over,
});

export function track(id: string, over: Partial<MixTrack> = {}): MixTrack {
  return {
    id,
    name: `${id}.wav`,
    title: id,
    artist: '',
    fileKey: id,
    size: 0,
    in: null,
    out: null,
    gain: 0,
    eq: { low: 0, mid: 0, high: 0 },
    bpm: null,
    anchor: null,
    next: { kind: 'bass', bars: 16, seconds: 8, gap: 1, auto: true },
    ...over,
  };
}

/** A made-up analysis (no audio behind it) for planner tests. */
export function fakeAnalysis(over: Partial<Analysis> = {}): Analysis {
  const duration = over.duration ?? 240;
  return {
    v: 1,
    duration,
    sampleRate: 44100,
    channels: 2,
    lufs: -10,
    peak: 1,
    bpm: 124,
    anchor: 0.5,
    beatConfidence: 0.8,
    key: 21,
    keyConfidence: 0.5,
    start: 0.5,
    end: duration - 1,
    intro: 30,
    outro: 30,
    wave: { rate: 100, amp: new Uint8Array(0), low: new Uint8Array(0), mid: new Uint8Array(0), high: new Uint8Array(0) },
    ...over,
  };
}

export function project(tracks: MixTrack[], settings: Partial<MixSettings> = {}): Project {
  return { id: 'p', name: 'Test mix', tracks, settings: defaultSettings(settings), createdAt: 0, updatedAt: 0 };
}

/**
 * The effects: what each one is called, its settings and presets, and how it is made. Effects built
 * from Web Audio nodes ("graph") are heard live while their settings change and rendered with an
 * OfflineAudioContext; the others run as code in the effects worker ("fx") or make new audio.
 */
import {
  Activity,
  ArrowRightLeft,
  AudioLines,
  Bell,
  Blend,
  Combine,
  Eraser,
  FlipHorizontal2,
  Gauge,
  Merge,
  Mic,
  Music,
  Radio,
  Repeat,
  Scissors,
  SlidersHorizontal,
  SlidersVertical,
  Sparkles,
  Split,
  Timer,
  TrendingDown,
  TrendingUp,
  Volume2,
  VolumeX,
  Waves,
  type LucideIcon,
} from 'lucide-react';
import { dbToGain, type FadeCurve, type NoiseColor, type Waveform } from './engine/dsp';
import type { FxOp } from './engine/fx';
import type { LevelStats } from './engine/dsp';
import type { Chain } from './engine/player';

export type ParamValue = number | string | boolean;
export type Params = Record<string, ParamValue>;

export type Control =
  | { kind: 'slider'; key: string; label: string; min: number; max: number; step: number; format: (v: number) => string; log?: boolean; hint?: string; visible?: (p: Params) => boolean }
  | { kind: 'choice'; key: string; label: string; options: { value: string | number; label: string }[]; hint?: string; visible?: (p: Params) => boolean }
  | { kind: 'switch'; key: string; label: string; hint?: string; visible?: (p: Params) => boolean }
  | { kind: 'eq' };

export type EffectGroup = 'basics' | 'repair' | 'tone' | 'time' | 'space' | 'channels' | 'generate';

export const GROUPS: { id: EffectGroup; label: string }[] = [
  { id: 'basics', label: 'Basics' },
  { id: 'repair', label: 'Clean up' },
  { id: 'tone', label: 'Tone' },
  { id: 'time', label: 'Speed & pitch' },
  { id: 'space', label: 'Space' },
  { id: 'channels', label: 'Channels' },
  { id: 'generate', label: 'Generate' },
];

/** A chain that can change its settings while it plays. */
export interface LiveChain extends Chain {
  update(p: Params): void;
  /** Frequency response in dB at `freqs` (for filters), to draw the curve. */
  response?(freqs: Float32Array): Float32Array;
}

interface Base {
  id: string;
  name: string;
  group: EffectGroup;
  icon: LucideIcon;
  /** One line on what it does. */
  blurb: string;
  defaults: Params;
  controls: Control[];
  presets?: { label: string; params: Params }[];
  /** Only works on a selection. */
  needsSelection?: boolean;
  /** Applied straight away on click, no settings. */
  instant?: boolean;
  /** Shown only for documents with this many channels. */
  channels?: 1 | 2;
  /** Changes the length of what it is applied to. */
  changesLength?: boolean;
  /** A note shown under the settings. */
  note?: string;
}

export interface GraphEffect extends Base {
  kind: 'graph';
  build(ctx: BaseAudioContext, p: Params): LiveChain;
  /** Seconds the effect rings on after its input ends (reverb, echo). */
  tail?(p: Params): number;
}

export interface FxEffect extends Base {
  kind: 'fx';
  /** The worker job; `stats` are the measured levels when `measure` is set. */
  op(p: Params, stats: LevelStats | null): FxOp;
  /** Measure the levels first (normalize). */
  measure?: boolean;
}

export interface GenerateEffect extends Base {
  kind: 'generate';
  /** Kind of audio made. */
  sound: 'silence' | 'tone' | 'noise';
}

export interface SpecialEffect extends Base {
  kind: 'mute' | 'bleep' | 'pauses' | 'mono' | 'stereo';
}

export type Effect = GraphEffect | FxEffect | GenerateEffect | SpecialEffect;

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

const db = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(Math.abs(v) < 10 && v % 1 ? 1 : 0)} dB`;
const pct = (v: number) => `${Math.round(v)}%`;
const ms = (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(2)} s` : `${Math.round(v)} ms`);
const secs = (v: number) => (v < 10 ? `${v.toFixed(1)} s` : `${Math.round(v)} s`);
export const hz = (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(v >= 10000 ? 0 : 1)} kHz` : `${Math.round(v)} Hz`);
const num = (p: Params, k: string) => Number(p[k]);

/** Smoothly moves an AudioParam (live) or sets it (offline, before rendering). */
function setParam(param: AudioParam, value: number, ctx: BaseAudioContext) {
  if (ctx instanceof OfflineAudioContext) param.value = value;
  else param.setTargetAtTime(value, ctx.currentTime, 0.015);
}

/** Dry/wet mix: the dry signal stays strong, the wet one fades in (constant power). */
const mixGains = (mix: number) => {
  const m = Math.min(1, Math.max(0, mix / 100));
  return { dry: Math.cos((m * Math.PI) / 2) ** 0.5, wet: Math.sin((m * Math.PI) / 2) };
};

function responseOf(filters: BiquadFilterNode[], freqs: Float32Array): Float32Array {
  const total = new Float32Array(freqs.length);
  const mag = new Float32Array(freqs.length);
  const phase = new Float32Array(freqs.length);
  for (const f of filters) {
    f.getFrequencyResponse(freqs as Float32Array<ArrayBuffer>, mag as Float32Array<ArrayBuffer>, phase as Float32Array<ArrayBuffer>);
    for (let i = 0; i < freqs.length; i++) total[i] += 20 * Math.log10(Math.max(1e-6, mag[i]));
  }
  return total;
}

// ---------------------------------------------------------------------------
// Graph builders
// ---------------------------------------------------------------------------

export const EQ_BANDS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
export const EQ_KEYS = EQ_BANDS.map((_, i) => `b${i}`);

const eqParams = (gains: number[], out = 0): Params => Object.fromEntries([...EQ_KEYS.map((k, i) => [k, gains[i] ?? 0]), ['out', out]]);

function buildEq(ctx: BaseAudioContext, p: Params): LiveChain {
  const filters = EQ_BANDS.map((f, i) => {
    const b = ctx.createBiquadFilter();
    b.type = i === 0 ? 'lowshelf' : i === EQ_BANDS.length - 1 ? 'highshelf' : 'peaking';
    b.frequency.value = f;
    b.Q.value = 1.1;
    b.gain.value = num(p, EQ_KEYS[i]);
    return b;
  });
  const out = ctx.createGain();
  out.gain.value = dbToGain(num(p, 'out'));
  for (let i = 0; i + 1 < filters.length; i++) filters[i].connect(filters[i + 1]);
  filters[filters.length - 1].connect(out);
  return {
    input: filters[0],
    output: out,
    update(q) {
      filters.forEach((f, i) => setParam(f.gain, num(q, EQ_KEYS[i]), ctx));
      setParam(out.gain, dbToGain(num(q, 'out')), ctx);
    },
    response: (freqs) => {
      const r = responseOf(filters, freqs);
      const o = num(p, 'out');
      for (let i = 0; i < r.length; i++) r[i] += o;
      return r;
    },
  };
}

/** Low cut and high cut, 24 dB per octave each; "off" makes the filter a plain pass-through. */
function buildFilter(ctx: BaseAudioContext, p: Params): LiveChain {
  const hp = [ctx.createBiquadFilter(), ctx.createBiquadFilter()];
  const lp = [ctx.createBiquadFilter(), ctx.createBiquadFilter()];
  const all = [...hp, ...lp];
  for (let i = 0; i + 1 < all.length; i++) all[i].connect(all[i + 1]);
  const set = (q: Params) => {
    const low = num(q, 'low');
    const high = num(q, 'high');
    for (const f of hp) {
      if (low <= 20) {
        f.type = 'peaking';
        f.gain.value = 0;
      } else {
        f.type = 'highpass';
        setParam(f.frequency, low, ctx);
        f.Q.value = Math.SQRT1_2;
      }
    }
    for (const f of lp) {
      if (high >= 20000 || high >= ctx.sampleRate / 2) {
        f.type = 'peaking';
        f.gain.value = 0;
      } else {
        f.type = 'lowpass';
        setParam(f.frequency, high, ctx);
        f.Q.value = Math.SQRT1_2;
      }
    }
  };
  set(p);
  return { input: all[0], output: all[all.length - 1], update: set, response: (freqs) => responseOf(all, freqs) };
}

function buildHum(ctx: BaseAudioContext, p: Params): LiveChain {
  const MAX = 8;
  const filters = Array.from({ length: MAX }, () => ctx.createBiquadFilter());
  for (let i = 0; i + 1 < filters.length; i++) filters[i].connect(filters[i + 1]);
  const set = (q: Params) => {
    const base = num(q, 'mains');
    const count = num(q, 'harmonics');
    filters.forEach((f, i) => {
      const freq = base * (i + 1);
      if (i < count && freq < ctx.sampleRate / 2) {
        f.type = 'notch';
        f.frequency.value = freq;
        f.Q.value = 18 + i * 4;
      } else {
        f.type = 'peaking';
        f.gain.value = 0;
      }
    });
  };
  set(p);
  return { input: filters[0], output: filters[filters.length - 1], update: set, response: (freqs) => responseOf(filters, freqs) };
}

function buildGain(ctx: BaseAudioContext, p: Params): LiveChain {
  const g = ctx.createGain();
  g.gain.value = dbToGain(num(p, 'gain'));
  return { input: g, output: g, update: (q) => setParam(g.gain, dbToGain(num(q, 'gain')), ctx) };
}

function buildCompressor(ctx: BaseAudioContext, p: Params): LiveChain {
  const c = ctx.createDynamicsCompressor();
  const out = ctx.createGain();
  c.connect(out);
  const set = (q: Params) => {
    setParam(c.threshold, num(q, 'threshold'), ctx);
    setParam(c.ratio, num(q, 'ratio'), ctx);
    c.attack.value = num(q, 'attack') / 1000;
    c.release.value = num(q, 'release') / 1000;
    c.knee.value = 6;
    setParam(out.gain, dbToGain(num(q, 'makeup')), ctx);
  };
  set(p);
  return { input: c, output: out, update: set };
}

/** Small deterministic random generator, so a reverb sounds the same in preview and result. */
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

/** A room's echo pattern: decaying noise that gets darker as it fades, slightly different per ear. */
function impulse(ctx: BaseAudioContext, seconds: number, brightness: number): AudioBuffer {
  const rate = ctx.sampleRate;
  const n = Math.max(64, Math.round(seconds * rate));
  const buf = ctx.createBuffer(2, n, rate);
  const bright = Math.min(1, Math.max(0, brightness / 100));
  for (let c = 0; c < 2; c++) {
    const data = buf.getChannelData(c);
    const rnd = random(99 + c * 31);
    let lp = 0;
    for (let i = 0; i < n; i++) {
      const t = i / rate;
      const env = Math.exp((-6.9 * t) / seconds);
      // The tail loses its highs over time; brighter rooms keep more.
      const cutoff = (0.15 + 0.8 * bright) * (1 - 0.75 * (t / seconds));
      lp += cutoff * (rnd() * 2 - 1 - lp);
      data[i] = lp * env;
    }
    // A few early reflections.
    for (let k = 1; k <= 6; k++) {
      const at = Math.round((0.004 + k * 0.011 + rnd() * 0.006) * rate);
      if (at < n) data[at] += (rnd() > 0.5 ? 1 : -1) * 0.5 * Math.exp(-k * 0.35);
    }
  }
  return buf;
}

function buildReverb(ctx: BaseAudioContext, p: Params): LiveChain {
  const input = ctx.createGain();
  const out = ctx.createGain();
  const dry = ctx.createGain();
  const wet = ctx.createGain();
  const pre = ctx.createDelay(1);
  const conv = ctx.createConvolver();
  input.connect(dry).connect(out);
  input.connect(pre).connect(conv).connect(wet).connect(out);
  let key = '';
  const set = (q: Params) => {
    const k = `${num(q, 'size')}/${num(q, 'tone')}`;
    if (k !== key) {
      key = k;
      conv.buffer = impulse(ctx, num(q, 'size'), num(q, 'tone'));
    }
    const m = mixGains(num(q, 'mix'));
    setParam(dry.gain, m.dry, ctx);
    setParam(wet.gain, m.wet, ctx);
    pre.delayTime.value = num(q, 'predelay') / 1000;
  };
  set(p);
  return { input, output: out, update: set };
}

function buildEcho(ctx: BaseAudioContext, p: Params): LiveChain {
  const input = ctx.createGain();
  const out = ctx.createGain();
  const dry = ctx.createGain();
  const wet = ctx.createGain();
  const delay = ctx.createDelay(2);
  const fb = ctx.createGain();
  const tone = ctx.createBiquadFilter();
  tone.type = 'lowpass';
  tone.frequency.value = 6000;
  input.connect(dry).connect(out);
  input.connect(delay);
  delay.connect(tone).connect(wet).connect(out);
  tone.connect(fb).connect(delay);
  const set = (q: Params) => {
    setParam(delay.delayTime, num(q, 'delay') / 1000, ctx);
    setParam(fb.gain, Math.min(0.92, num(q, 'feedback') / 100), ctx);
    const m = mixGains(num(q, 'mix'));
    setParam(dry.gain, m.dry, ctx);
    setParam(wet.gain, m.wet, ctx);
  };
  set(p);
  return { input, output: out, update: set };
}

// ---------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------

const FADE_CURVES: { value: FadeCurve; label: string }[] = [
  { value: 'smooth', label: 'Smooth' },
  { value: 'linear', label: 'Linear' },
  { value: 'exponential', label: 'Natural' },
  { value: 'power', label: 'Fast' },
];

export const EFFECTS: Effect[] = [
  // ---- basics
  {
    id: 'fade-in',
    kind: 'fx',
    name: 'Fade in',
    group: 'basics',
    icon: TrendingUp,
    blurb: 'Rise from silence over the selection.',
    needsSelection: true,
    defaults: { curve: 'smooth' },
    controls: [{ kind: 'choice', key: 'curve', label: 'Curve', options: FADE_CURVES, hint: 'Natural sounds even to the ear; Smooth eases in and out.' }],
    op: (p) => ({ op: 'fade', dir: 'in', curve: p.curve as FadeCurve }),
  },
  {
    id: 'fade-out',
    kind: 'fx',
    name: 'Fade out',
    group: 'basics',
    icon: TrendingDown,
    blurb: 'Sink to silence over the selection.',
    needsSelection: true,
    defaults: { curve: 'smooth' },
    controls: [{ kind: 'choice', key: 'curve', label: 'Curve', options: FADE_CURVES, hint: 'Natural sounds even to the ear; Smooth eases in and out.' }],
    op: (p) => ({ op: 'fade', dir: 'out', curve: p.curve as FadeCurve }),
  },
  {
    id: 'volume',
    kind: 'graph',
    name: 'Volume',
    group: 'basics',
    icon: Volume2,
    blurb: 'Make it louder or quieter.',
    defaults: { gain: 3 },
    controls: [{ kind: 'slider', key: 'gain', label: 'Change', min: -24, max: 24, step: 0.5, format: db }],
    presets: [
      { label: 'Half as loud', params: { gain: -10 } },
      { label: 'Quieter', params: { gain: -6 } },
      { label: 'Louder', params: { gain: 6 } },
      { label: 'Twice as loud', params: { gain: 10 } },
    ],
    build: buildGain,
  },
  {
    id: 'normalize',
    kind: 'fx',
    name: 'Normalize',
    group: 'basics',
    icon: Gauge,
    blurb: 'Bring the level to a target: the loudest peak, or loudness for podcasts and streaming.',
    measure: true,
    defaults: { mode: 'loudness', peak: -1, lufs: -16 },
    controls: [
      {
        kind: 'choice',
        key: 'mode',
        label: 'Match',
        options: [
          { value: 'loudness', label: 'Loudness' },
          { value: 'peak', label: 'Peak' },
        ],
      },
      {
        kind: 'choice',
        key: 'lufs',
        label: 'Target',
        options: [
          { value: -14, label: 'Streaming −14' },
          { value: -16, label: 'Podcast −16' },
          { value: -19, label: 'Audiobook −19' },
          { value: -23, label: 'Broadcast −23' },
        ],
        hint: 'LUFS: how loud it sounds on average. Peaks are kept under −1 dB.',
        visible: (p) => p.mode === 'loudness',
      },
      { kind: 'slider', key: 'peak', label: 'Loudest peak', min: -12, max: 0, step: 0.1, format: db, visible: (p) => p.mode === 'peak' },
    ],
    op: (p, s) => {
      if (!s) return { op: 'gain', db: 0, ceilingDb: null };
      if (p.mode === 'peak') return { op: 'gain', db: isFinite(s.peakDb) ? num(p, 'peak') - s.peakDb : 0, ceilingDb: null };
      return { op: 'gain', db: isFinite(s.lufs) ? Math.min(30, num(p, 'lufs') - s.lufs) : 0, ceilingDb: -1 };
    },
  },
  {
    id: 'mute',
    kind: 'mute',
    name: 'Silence',
    group: 'basics',
    icon: VolumeX,
    blurb: 'Make the selection silent, keeping its length.',
    needsSelection: true,
    instant: true,
    defaults: {},
    controls: [],
  },
  {
    id: 'reverse',
    kind: 'fx',
    name: 'Reverse',
    group: 'basics',
    icon: FlipHorizontal2,
    blurb: 'Play it backwards.',
    instant: true,
    defaults: {},
    controls: [],
    op: () => ({ op: 'reverse' }),
  },

  // ---- clean up
  {
    id: 'denoise',
    kind: 'fx',
    name: 'Reduce noise',
    group: 'repair',
    icon: Sparkles,
    blurb: 'AI noise removal for voices: fans, hiss, traffic and keyboard clatter fade away.',
    defaults: { strength: 'strong' },
    controls: [
      {
        kind: 'choice',
        key: 'strength',
        label: 'Strength',
        options: [
          { value: 'gentle', label: 'Gentle' },
          { value: 'strong', label: 'Strong' },
        ],
      },
    ],
    note: 'Made for speech (RNNoise, on this device). Music and sound effects are reduced too.',
    op: (p) => ({ op: 'denoise', mix: p.strength === 'gentle' ? 0.75 : 1 }),
  },
  {
    id: 'pauses',
    kind: 'pauses',
    name: 'Shorten pauses',
    group: 'repair',
    icon: Scissors,
    blurb: 'Find long silences and cut them down, for tighter talks and voice notes.',
    changesLength: true,
    defaults: { threshold: -45, minPause: 0.8, keep: 0.4 },
    controls: [
      { kind: 'slider', key: 'threshold', label: 'Quieter than', min: -70, max: -20, step: 1, format: (v) => `${v} dB`, hint: 'Sound below this level counts as a pause.' },
      { kind: 'slider', key: 'minPause', label: 'Pauses longer than', min: 0.2, max: 4, step: 0.1, format: secs },
      { kind: 'slider', key: 'keep', label: 'Shorten each to', min: 0, max: 1.5, step: 0.05, format: (v) => (v === 0 ? 'remove' : secs(v)) },
    ],
  },
  {
    id: 'filter',
    kind: 'graph',
    name: 'Low & high cut',
    group: 'repair',
    icon: SlidersVertical,
    blurb: 'Cut rumble below or hiss above a frequency.',
    defaults: { low: 80, high: 20000 },
    controls: [
      { kind: 'slider', key: 'low', label: 'Cut below', min: 20, max: 1000, step: 1, log: true, format: (v) => (v <= 20 ? 'off' : hz(v)) },
      { kind: 'slider', key: 'high', label: 'Cut above', min: 1000, max: 20000, step: 10, log: true, format: (v) => (v >= 20000 ? 'off' : hz(v)) },
    ],
    presets: [
      { label: 'Remove rumble', params: { low: 80, high: 20000 } },
      { label: 'Tame hiss', params: { low: 20, high: 9000 } },
      { label: 'Telephone', params: { low: 300, high: 3400 } },
      { label: 'Old radio', params: { low: 500, high: 4500 } },
      { label: 'Next room', params: { low: 20, high: 1200 } },
    ],
    build: buildFilter,
  },
  {
    id: 'hum',
    kind: 'graph',
    name: 'Remove hum',
    group: 'repair',
    icon: Activity,
    blurb: 'Notch out mains hum and its overtones.',
    defaults: { mains: 50, harmonics: 4 },
    controls: [
      {
        kind: 'choice',
        key: 'mains',
        label: 'Mains frequency',
        options: [
          { value: 50, label: '50 Hz' },
          { value: 60, label: '60 Hz' },
        ],
        hint: '50 Hz in Europe, Asia, Africa and Australia; 60 Hz in the Americas.',
      },
      { kind: 'slider', key: 'harmonics', label: 'Overtones removed', min: 1, max: 8, step: 1, format: (v) => String(v) },
    ],
    build: buildHum,
  },

  // ---- tone
  {
    id: 'eq',
    kind: 'graph',
    name: 'Equalizer',
    group: 'tone',
    icon: SlidersHorizontal,
    blurb: 'Shape bass, middle and treble across ten bands.',
    defaults: eqParams([]),
    controls: [{ kind: 'eq' }, { kind: 'slider', key: 'out', label: 'Output', min: -12, max: 12, step: 0.5, format: db }],
    presets: [
      { label: 'Flat', params: eqParams([]) },
      { label: 'Bass boost', params: eqParams([6, 5, 3.5, 1.5, 0, 0, 0, 0, 0, 0], -2) },
      { label: 'Voice clarity', params: eqParams([-6, -4, -2, -1, 0, 1, 3, 3.5, 2, 1]) },
      { label: 'Warm', params: eqParams([2, 2.5, 2, 1, 0, 0, -1, -2, -3, -4]) },
      { label: 'Bright', params: eqParams([0, 0, 0, -1, -1, 0, 1.5, 3, 4.5, 5], -1) },
      { label: 'Less boomy', params: eqParams([-2, -3, -4, -3, -1, 0, 0, 0, 0, 0]) },
      { label: 'Smile', params: eqParams([5, 4, 2, 0, -2, -2, 0, 2, 4, 5], -2) },
    ],
    build: buildEq,
  },
  {
    id: 'compressor',
    kind: 'graph',
    name: 'Compressor',
    group: 'tone',
    icon: Combine,
    blurb: 'Even out loud and quiet moments, for a fuller, steadier sound.',
    defaults: { threshold: -24, ratio: 4, attack: 5, release: 150, makeup: 0 },
    controls: [
      { kind: 'slider', key: 'threshold', label: 'Threshold', min: -60, max: 0, step: 1, format: db, hint: 'Sound louder than this is turned down.' },
      { kind: 'slider', key: 'ratio', label: 'Ratio', min: 1, max: 20, step: 0.5, format: (v) => `${v}:1` },
      { kind: 'slider', key: 'attack', label: 'Attack', min: 0, max: 200, step: 1, format: ms },
      { kind: 'slider', key: 'release', label: 'Release', min: 10, max: 1000, step: 5, format: ms },
      { kind: 'slider', key: 'makeup', label: 'Output', min: -12, max: 12, step: 0.5, format: db },
    ],
    presets: [
      { label: 'Gentle', params: { threshold: -18, ratio: 2, attack: 20, release: 250, makeup: 0 } },
      { label: 'Voice', params: { threshold: -24, ratio: 4, attack: 5, release: 150, makeup: 0 } },
      { label: 'Punchy', params: { threshold: -20, ratio: 6, attack: 25, release: 100, makeup: 0 } },
      { label: 'Heavy', params: { threshold: -35, ratio: 10, attack: 2, release: 80, makeup: -3 } },
    ],
    build: buildCompressor,
  },

  // ---- speed & pitch
  {
    id: 'speed',
    kind: 'fx',
    name: 'Speed',
    group: 'time',
    icon: Timer,
    blurb: 'Play faster or slower.',
    changesLength: true,
    defaults: { speed: 1.25, keepPitch: true },
    controls: [
      { kind: 'slider', key: 'speed', label: 'Speed', min: 0.5, max: 2, step: 0.01, format: (v) => `${v.toFixed(2)}×` },
      { kind: 'switch', key: 'keepPitch', label: 'Keep the pitch', hint: 'Off: faster sounds higher, like a tape.' },
    ],
    presets: [
      { label: '0.75×', params: { speed: 0.75 } },
      { label: '1.1×', params: { speed: 1.1 } },
      { label: '1.25×', params: { speed: 1.25 } },
      { label: '1.5×', params: { speed: 1.5 } },
      { label: '2×', params: { speed: 2 } },
    ],
    op: (p) => ({ op: 'speed', speed: num(p, 'speed'), keepPitch: !!p.keepPitch }),
  },
  {
    id: 'pitch',
    kind: 'fx',
    name: 'Pitch',
    group: 'time',
    icon: Music,
    blurb: 'Higher or lower, at the same speed.',
    defaults: { semitones: 2 },
    controls: [{ kind: 'slider', key: 'semitones', label: 'Shift', min: -12, max: 12, step: 0.5, format: (v) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v)} semitone${Math.abs(v) === 1 ? '' : 's'}` }],
    presets: [
      { label: 'Octave down', params: { semitones: -12 } },
      { label: 'Deeper', params: { semitones: -3 } },
      { label: 'Higher', params: { semitones: 3 } },
      { label: 'Octave up', params: { semitones: 12 } },
    ],
    op: (p) => ({ op: 'pitch', semitones: num(p, 'semitones') }),
  },

  // ---- space
  {
    id: 'reverb',
    kind: 'graph',
    name: 'Reverb',
    group: 'space',
    icon: Waves,
    blurb: 'Put the sound in a room, a hall or a church.',
    defaults: { size: 1.2, mix: 22, predelay: 10, tone: 55 },
    controls: [
      { kind: 'slider', key: 'size', label: 'Decay', min: 0.2, max: 8, step: 0.1, format: secs },
      { kind: 'slider', key: 'mix', label: 'Amount', min: 0, max: 100, step: 1, format: pct },
      { kind: 'slider', key: 'predelay', label: 'Pre-delay', min: 0, max: 200, step: 1, format: ms },
      { kind: 'slider', key: 'tone', label: 'Brightness', min: 0, max: 100, step: 1, format: pct },
    ],
    presets: [
      { label: 'Small room', params: { size: 0.5, mix: 16, predelay: 4, tone: 50 } },
      { label: 'Studio', params: { size: 1.2, mix: 22, predelay: 10, tone: 55 } },
      { label: 'Hall', params: { size: 2.6, mix: 30, predelay: 24, tone: 50 } },
      { label: 'Church', params: { size: 5.5, mix: 38, predelay: 40, tone: 40 } },
      { label: 'Plate', params: { size: 1.8, mix: 28, predelay: 0, tone: 85 } },
    ],
    build: buildReverb,
    tail: (p) => num(p, 'size') + num(p, 'predelay') / 1000,
  },
  {
    id: 'echo',
    kind: 'graph',
    name: 'Echo',
    group: 'space',
    icon: Repeat,
    blurb: 'Repeats that fade away.',
    defaults: { delay: 300, feedback: 35, mix: 35 },
    controls: [
      { kind: 'slider', key: 'delay', label: 'Delay', min: 30, max: 1500, step: 5, format: ms },
      { kind: 'slider', key: 'feedback', label: 'Repeats', min: 0, max: 90, step: 1, format: pct },
      { kind: 'slider', key: 'mix', label: 'Amount', min: 0, max: 100, step: 1, format: pct },
    ],
    presets: [
      { label: 'Slapback', params: { delay: 110, feedback: 8, mix: 30 } },
      { label: 'Echo', params: { delay: 300, feedback: 35, mix: 35 } },
      { label: 'Canyon', params: { delay: 650, feedback: 55, mix: 40 } },
      { label: 'Robot', params: { delay: 30, feedback: 80, mix: 45 } },
    ],
    build: buildEcho,
    tail: (p) => {
      const d = num(p, 'delay') / 1000;
      const fb = Math.min(0.92, num(p, 'feedback') / 100);
      return fb > 0.01 ? Math.min(20, d * (Math.log(0.001) / Math.log(fb) + 1)) : d;
    },
  },

  // ---- channels
  {
    id: 'mono',
    kind: 'mono',
    name: 'Make mono',
    group: 'channels',
    icon: Merge,
    blurb: 'Mix left and right into one channel (whole file).',
    instant: true,
    channels: 2,
    defaults: {},
    controls: [],
  },
  {
    id: 'stereo',
    kind: 'stereo',
    name: 'Make stereo',
    group: 'channels',
    icon: Split,
    blurb: 'Copy the sound to left and right (whole file).',
    instant: true,
    channels: 1,
    defaults: {},
    controls: [],
  },
  {
    id: 'swap',
    kind: 'fx',
    name: 'Swap left & right',
    group: 'channels',
    icon: ArrowRightLeft,
    blurb: 'Exchange the two channels.',
    instant: true,
    channels: 2,
    defaults: {},
    controls: [],
    op: () => ({ op: 'swap' }),
  },
  {
    id: 'invert',
    kind: 'fx',
    name: 'Invert',
    group: 'channels',
    icon: Blend,
    blurb: 'Flip the waveform upside down (polarity).',
    instant: true,
    defaults: {},
    controls: [],
    op: () => ({ op: 'invert' }),
  },

  // ---- generate
  {
    id: 'silence',
    kind: 'generate',
    sound: 'silence',
    name: 'Insert silence',
    group: 'generate',
    icon: Eraser,
    blurb: 'Add a pause at the cursor.',
    changesLength: true,
    defaults: { seconds: 1 },
    controls: [{ kind: 'slider', key: 'seconds', label: 'Length', min: 0.1, max: 30, step: 0.1, format: secs }],
  },
  {
    id: 'tone',
    kind: 'generate',
    sound: 'tone',
    name: 'Tone',
    group: 'generate',
    icon: AudioLines,
    blurb: 'A test tone, beep or hum.',
    changesLength: true,
    defaults: { freq: 440, wave: 'sine', level: -12, seconds: 2 },
    controls: [
      { kind: 'slider', key: 'freq', label: 'Frequency', min: 20, max: 20000, step: 1, log: true, format: hz },
      {
        kind: 'choice',
        key: 'wave',
        label: 'Waveform',
        options: [
          { value: 'sine', label: 'Sine' },
          { value: 'square', label: 'Square' },
          { value: 'sawtooth', label: 'Saw' },
          { value: 'triangle', label: 'Triangle' },
        ],
      },
      { kind: 'slider', key: 'level', label: 'Level', min: -48, max: 0, step: 1, format: db },
      { kind: 'slider', key: 'seconds', label: 'Length', min: 0.1, max: 60, step: 0.1, format: secs },
    ],
  },
  {
    id: 'noise',
    kind: 'generate',
    sound: 'noise',
    name: 'Noise',
    group: 'generate',
    icon: Radio,
    blurb: 'White, pink or brown noise, e.g. room tone or sleep sounds.',
    changesLength: true,
    defaults: { color: 'pink', level: -24, seconds: 5 },
    controls: [
      {
        kind: 'choice',
        key: 'color',
        label: 'Color',
        options: [
          { value: 'white', label: 'White' },
          { value: 'pink', label: 'Pink' },
          { value: 'brown', label: 'Brown' },
        ],
      },
      { kind: 'slider', key: 'level', label: 'Level', min: -60, max: -6, step: 1, format: db },
      { kind: 'slider', key: 'seconds', label: 'Length', min: 0.1, max: 600, step: 0.1, log: true, format: secs },
    ],
  },
  {
    id: 'bleep',
    kind: 'bleep',
    name: 'Bleep',
    group: 'generate',
    icon: Bell,
    blurb: 'Censor the selection with a beep.',
    needsSelection: true,
    instant: true,
    defaults: {},
    controls: [],
  },
];

// Icons only used in other parts of the app, re-exported so they come from one place.
export { Mic };

export const EFFECT_MAP: Record<string, Effect> = Object.fromEntries(EFFECTS.map((e) => [e.id, e]));

export const effectAvailable = (e: Effect, channels: number) => !e.channels || e.channels === channels;

export type { FadeCurve, NoiseColor, Waveform };

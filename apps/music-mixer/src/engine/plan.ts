/**
 * Plans the mix from the project and the songs' analyses: where every song plays on the mix
 * timeline, how fast (a curve of playback rates, so beats line up during transitions and songs
 * glide back to their own tempo afterwards), and how volume, EQ, filter and echo move in each
 * transition. Pure and fast (well under a millisecond per song), so it runs again on every edit.
 */
import { dbToGain } from './dsp';
import { EnvBuilder, RateBuilder, constant, envAt, rateAt, scaledSegs, sourceAt, timeAt } from './timeline';
import {
  type Analysis,
  type Echo,
  type Env,
  type MixSettings,
  type MixTrack,
  type Placement,
  type Plan,
  type PlannedTransition,
  type Project,
  type RateSeg,
  type TransitionKind,
} from './types';

/** In 'match' mode the incoming song is beat-matched when its tempo is within ±12 % of the outgoing one. */
export const MATCH_RANGE = 0.12;
/** In 'fixed' mode songs within ±25 % of the mix tempo play at it. */
export const FIXED_RANGE = 0.25;
/** At most this change of rate per bar while a song glides back to its own tempo (0.5 %). */
const RAMP_PER_BAR = 0.005;
const MAX_RAMP_BARS = 32;
/** A transition takes at most this share of either song, so a song's two transitions never meet. */
const MAX_SHARE = 0.45;
/** Level a killed band is drawn at (anything at or below EQ_KILL is silent). */
const KILL_DB = -60;
/** Length of the tiny fades of a cut, in seconds. */
const CUT = 0.004;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const OVERLAPS: TransitionKind[] = ['blend', 'bass', 'filter'];

// ---------------------------------------------------------------------------
// Beats and tempo
// ---------------------------------------------------------------------------

/**
 * How to line up two tempos: B plays k times as fast as A, with B's beats on A's (m = 1), on every
 * other one of A's (m = 2, B at half the tempo), or two per beat of A (m = 0.5, double tempo). The
 * multiplier closest to 1 wins.
 */
export function tempoRatio(fromBpm: number, toBpm: number): { k: number; m: number } {
  let best = { k: fromBpm / toBpm, m: 1 };
  for (const m of [0.5, 2]) {
    const k = fromBpm / (toBpm * m);
    if (Math.abs(Math.log(k)) < Math.abs(Math.log(best.k)) - 1e-9) best = { k, m };
  }
  return best;
}

/** True when two tempos are close enough to beat-match (half and double tempo count). */
export function tempoCompatible(a: number | null, b: number | null, range = MATCH_RANGE): boolean {
  if (!a || !b) return false;
  return Math.abs(Math.log(tempoRatio(a, b).k)) <= Math.log(1 + range) + 1e-9;
}

/** The downbeat (first beat of a bar) nearest to `t`, at or after it, or at or before it. */
export function downbeat(t: number, bpm: number, anchor: number, dir: 'near' | 'after' | 'before' = 'near'): number {
  const bar = 240 / bpm;
  const x = (t - anchor) / bar;
  const i = dir === 'after' ? Math.ceil(x - 1e-6) : dir === 'before' ? Math.floor(x + 1e-6) : Math.round(x);
  return anchor + i * bar;
}

/** The beat nearest to `t`. */
export function nearestBeat(t: number, bpm: number, anchor: number): number {
  const beat = 60 / bpm;
  return anchor + Math.round((t - anchor) / beat) * beat;
}

/** Where the mixer starts and ends a song by itself: the first and last downbeat of its audible part. */
export function autoCues(a: Analysis, bpm: number | null, anchor: number): { in: number; out: number } {
  if (!bpm) return { in: a.start, out: a.end };
  const bar = 240 / bpm;
  const i = anchor + Math.ceil((a.start - anchor) / bar - 0.03) * bar;
  const o = anchor + Math.floor((a.end - anchor) / bar + 0.03) * bar;
  if (o - i < 4 * bar) return { in: a.start, out: a.end };
  return { in: Math.max(0, i), out: Math.min(a.duration, o) };
}

/** Median tempo of a set of songs, folded into 88–176 BPM (so half-tempo songs count right). */
export function medianBpm(bpms: (number | null)[]): number | null {
  const folded = bpms
    .filter((b): b is number => !!b && b > 0)
    .map((b) => {
      let x = b;
      while (x < 88) x *= 2;
      while (x >= 176) x /= 2;
      return x;
    })
    .sort((a, b) => a - b);
  if (!folded.length) return null;
  const mid = folded.length >> 1;
  const m = folded.length % 2 ? folded[mid] : (folded[mid - 1] + folded[mid]) / 2;
  return Math.round(m * 10) / 10;
}

// ---------------------------------------------------------------------------
// Curves
// ---------------------------------------------------------------------------

type Shape = (x: number) => number;
/** Equal-power fades (for crossfades of unrelated sounds). */
const fadeIn: Shape = (x) => Math.sin((x * Math.PI) / 2);
const fadeOut: Shape = (x) => Math.cos((x * Math.PI) / 2);
/** Raised cosine: gentle at both ends (fades of the whole mix). */
const smoothIn: Shape = (x) => (1 - Math.cos(Math.PI * x)) / 2;
const smoothOut: Shape = (x) => (1 + Math.cos(Math.PI * x)) / 2;
const line =
  (a: number, b: number): Shape =>
  (x) =>
    a + (b - a) * x;

/** A curve that follows `fn` (x from 0 to 1) from t0 to t1 and holds its end values outside. */
function curve(t0: number, t1: number, fn: Shape, steps = 12): Env {
  const b = new EnvBuilder();
  if (t1 - t0 < 1e-6) return b.add(t0, fn(0)).add(t0, fn(1)).build();
  return b.curve(t0, t1, fn, steps).build();
}

const toDb = (g: number) => (g <= 0.001 ? KILL_DB : 20 * Math.log10(g));

/** An EQ band's gain following `fn`, in dB. */
const bandCurve = (t0: number, t1: number, fn: Shape): Env => curve(t0, t1, (x) => toDb(fn(x)), 8);

/** Combines curves point by point (product of volumes, sum of dB…). */
function combine(envs: Env[], op: (acc: number, v: number) => number, init: number): Env {
  if (!envs.length) return constant(init);
  if (envs.length === 1) return envs[0];
  const ts = [...new Set(envs.flatMap((e) => e.t))].sort((a, b) => a - b);
  const out: Env = { t: [], v: [] };
  for (const t of ts) {
    const v = envs.reduce((acc, e) => op(acc, envAt(e, t)), init);
    const n = out.t.length;
    // Drop points in the middle of a straight line.
    if (n >= 2) {
      const t0 = out.t[n - 2];
      const v0 = out.v[n - 2];
      const span = t - t0;
      const mid = span > 0 ? v0 + ((v - v0) * (out.t[n - 1] - t0)) / span : v;
      if (Math.abs(mid - out.v[n - 1]) < 1e-9) {
        out.t[n - 1] = t;
        out.v[n - 1] = v;
        continue;
      }
    }
    out.t.push(t);
    out.v.push(v);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Plan
// ---------------------------------------------------------------------------

interface Song {
  index: number;
  track: MixTrack;
  a: Analysis;
  bpm: number | null;
  anchor: number;
  srcIn: number;
  srcOut: number;
  gain: number;
  /** Playback rate when no transition is going on. */
  rate: number;
  /** Can be beat-matched (has a tempo, and it fits the mode). */
  grid: boolean;
}

interface Pair {
  kind: TransitionKind;
  synced: boolean;
  bars: number;
  seconds: number;
  gap: number;
  /** Rate of B ÷ rate of A while they overlap (when synced). */
  k: number;
  /** Seconds of A's file the transition takes before its cue out, and of B's after its cue in. */
  tail: number;
  head: number;
}

interface Laid {
  song: Song;
  segs: RateSeg[];
  inAt: number;
  outAt: number;
  start: number;
  end: number;
  vols: Env[];
  lows: Env[];
  filters: Env[];
  echo: Echo | null;
}

/** Song-level settings the plan uses (tempo, cue points, level), resolved from the track and its analysis. */
function songOf(track: MixTrack, a: Analysis, index: number, s: MixSettings, mixBpm: number | null): Song {
  const bpm = track.bpm ?? a.bpm;
  const anchor = track.anchor ?? a.anchor;
  const auto = autoCues(a, bpm, anchor);
  let srcIn = clamp(track.in ?? auto.in, 0, Math.max(0, a.duration - 1));
  let srcOut = clamp(track.out ?? auto.out, 0, a.duration);
  if (srcOut - srcIn < 1) {
    srcIn = clamp(auto.in, 0, Math.max(0, a.duration - 1));
    srcOut = Math.max(srcIn + Math.min(1, a.duration - srcIn), auto.out);
  }
  const level = s.level && a.lufs !== null && isFinite(a.lufs) ? clamp(s.target - a.lufs, -24, 12) : 0;
  let rate = 1;
  let grid = !!bpm && s.tempo !== 'original';
  if (s.tempo === 'fixed' && bpm && mixBpm) {
    const { k } = tempoRatio(mixBpm, bpm);
    if (Math.abs(Math.log(k)) <= Math.log(1 + FIXED_RANGE)) rate = k;
    else grid = false;
  }
  return { index, track, a, bpm, anchor, srcIn, srcOut, gain: dbToGain(level + track.gain), rate, grid };
}

/** Pass 1: what each transition is and how long, from the two songs alone. */
function pairOf(A: Song, B: Song, s: MixSettings): Pair {
  const t = A.track.next;
  let synced = false;
  let k = 1;
  if (A.grid && B.grid) {
    if (s.tempo === 'match') {
      const r = tempoRatio(A.bpm!, B.bpm!);
      if (Math.abs(Math.log(r.k)) <= Math.log(1 + MATCH_RANGE) + 1e-9) {
        synced = true;
        k = r.k;
      }
    } else {
      synced = true;
      k = B.rate / A.rate;
    }
  }
  let { kind, bars, seconds } = t;
  if (t.auto) {
    if (synced) {
      const bar = 240 / A.bpm!;
      // Intros and outros are whole phrases (8, 16, 32 bars); allow a beat for where they were measured to start.
      const room = Math.min(A.a.outro, B.a.intro / k) / bar + 0.25;
      bars = room >= 8 ? 2 ** Math.floor(Math.log2(Math.min(room, 32))) : 4;
      kind = bars >= 8 ? 'bass' : 'blend';
    } else if (A.bpm && B.bpm && s.tempo !== 'original') {
      kind = 'echo';
    } else {
      kind = 'blend';
      seconds = clamp(Math.min(A.a.outro, B.a.intro), 3, 12);
    }
  }
  const lenA = A.srcOut - A.srcIn;
  const lenB = B.srcOut - B.srcIn;
  const maxTail = lenA * MAX_SHARE;
  const maxHead = lenB * MAX_SHARE;
  let tail = 0;
  let head = 0;
  let gap = 0;
  if (OVERLAPS.includes(kind)) {
    if (synced) {
      const bar = 240 / A.bpm!;
      bars = Math.max(1, Math.round(bars));
      // Keep whole phrases: halve until it fits both songs (half a bar is left for lining up).
      while (bars > 1 && ((bars + 0.5) * bar > maxTail || (bars + 0.5) * bar * k > maxHead)) bars = Math.ceil(bars / 2);
      if ((bars + 0.5) * bar > maxTail || (bars + 0.5) * bar * k > maxHead) synced = false;
      else {
        tail = bars * bar;
        head = tail * k;
      }
    }
    if (!synced) {
      const rateB = s.tempo === 'fixed' ? B.rate : 1;
      seconds = Math.max(0.05, Math.min(seconds, maxTail / A.rate, maxHead / rateB));
      tail = seconds * A.rate;
      head = seconds * rateB;
    }
  } else if (kind === 'echo') {
    tail = Math.min(A.bpm ? 60 / A.bpm : 0.5, maxTail);
  } else if (kind === 'gap') {
    seconds = Math.max(0, Math.min(seconds, maxTail / A.rate));
    tail = seconds * A.rate;
    gap = Math.max(0, t.gap);
  }
  return { kind, synced, bars, seconds, gap, k, tail, head };
}

/** Moves a song by under half a sample so that, at its own speed, it lines up with the mix's frames (a straight copy then). */
function alignToFrames(segs: RateSeg[], fileRate: number, mixRate: number): RateSeg[] {
  if (fileRate !== mixRate) return segs;
  const last = segs[segs.length - 1];
  if (last.r0 !== 1 || last.r1 !== 1) return segs;
  const d = (last.s0 - last.t0) * mixRate;
  const delta = (Math.round(d) - d) / mixRate;
  if (delta === 0) return segs;
  return segs.map((s) => ({ ...s, s0: s.s0 + delta }));
}

/**
 * Builds the plan. Songs without an analysis yet are left out; `analysisOf` returns null for them.
 */
export function buildPlan(project: Project, analysisOf: (t: MixTrack) => Analysis | null, sampleRate: number): Plan {
  const s = project.settings;
  const ready = project.tracks.map((t, i) => ({ t, i, a: analysisOf(t) })).filter((x): x is { t: MixTrack; i: number; a: Analysis } => !!x.a);
  const mixBpm = s.tempo === 'fixed' ? (s.bpm ?? medianBpm(ready.map((x) => x.t.bpm ?? x.a.bpm))) : null;
  const songs = ready.map((x) => songOf(x.t, x.a, x.i, s, mixBpm));
  const pairs = songs.slice(1).map((B, n) => pairOf(songs[n], B, s));

  // Pass 2: lay the songs out one after the other.
  const laid: Laid[] = [];
  for (let n = 0; n < songs.length; n++) {
    const B = songs[n];
    const nextTail = n < pairs.length ? pairs[n].tail : 0;
    let rb: RateBuilder;
    let inAt: number;
    let start: number;
    if (n === 0) {
      inAt = start = 0;
      rb = new RateBuilder(0, B.srcIn, B.rate);
    } else {
      const A = laid[n - 1];
      const p = pairs[n - 1];
      const EA = A.outAt;
      const own = s.tempo === 'fixed' ? B.rate : 1;
      if (OVERLAPS.includes(p.kind)) {
        if (p.synced) {
          const As = A.song;
          const barB = 240 / B.bpm!;
          // B follows A's position: s_B = c + k·s_A, with c chosen so downbeats meet downbeats.
          const oa = As.srcOut - p.tail;
          const base = B.anchor - p.k * As.anchor;
          const c = base + Math.round((B.srcIn - p.k * oa - base) / barB) * barB;
          inAt = timeAt(A.segs, (B.srcIn - c) / p.k);
          rb = new RateBuilder(inAt, B.srcIn, p.k * rateAt(A.segs, inAt));
          for (const piece of scaledSegs(A.segs, inAt, EA, p.k)) rb.to(piece.t1, piece.r1);
        } else {
          inAt = EA - p.seconds;
          rb = new RateBuilder(inAt, B.srcIn, own);
        }
        start = inAt;
        // Glide back to the song's own tempo, at most 0.5 % per bar, before its next transition.
        const r0 = rb.rate;
        if (Math.abs(r0 - own) > 1e-9) {
          const room = B.srcOut - nextTail - rb.position;
          const bars = clamp(Math.ceil(Math.abs(r0 - own) / RAMP_PER_BAR), 2, MAX_RAMP_BARS);
          const src = Math.min(bars * (B.bpm ? 240 / B.bpm : 2), room);
          if (src > 0.25) rb.to(rb.time + (2 * src) / (r0 + own), own);
        }
      } else if (p.kind === 'gap') {
        inAt = start = EA + p.gap;
        rb = new RateBuilder(inAt, B.srcIn, own);
      } else {
        inAt = EA;
        start = p.kind === 'cut' ? EA - CUT : EA;
        rb = new RateBuilder(inAt, B.srcIn, own);
      }
    }
    const segs = alignToFrames(rb.build(), B.a.sampleRate, sampleRate);
    const outAt = timeAt(segs, B.srcOut);
    laid.push({ song: B, segs, inAt, outAt, start, end: outAt, vols: [], lows: [], filters: [], echo: null });
  }

  // Pass 3: the transitions' curves.
  const transitions: PlannedTransition[] = [];
  for (let n = 1; n < laid.length; n++) {
    const A = laid[n - 1];
    const B = laid[n];
    const p = pairs[n - 1];
    const As = A.song;
    const Bs = B.song;
    const EA = A.outAt;
    const beatA = As.bpm ? 60 / As.bpm / rateAt(A.segs, EA) : null;
    let t0 = B.inAt;
    let t1 = EA;
    switch (p.kind) {
      case 'blend':
        A.vols.push(curve(t0, t1, fadeOut));
        B.vols.push(curve(t0, t1, fadeIn));
        break;
      case 'bass': {
        let mid = (t0 + t1) / 2;
        let swap = 0.12;
        if (p.synced && As.bpm) {
          const grid = (p.bars >= 2 ? 240 : 60) / As.bpm;
          const snapped = As.anchor + Math.round((sourceAt(A.segs, mid) - As.anchor) / grid) * grid;
          const m = timeAt(A.segs, snapped);
          if (m > t0 + 0.2 * (t1 - t0) && m < t1 - 0.2 * (t1 - t0)) mid = m;
          swap = Math.min(0.25, (beatA ?? 0.5) / 2);
        }
        A.vols.push(curve(mid, t1, fadeOut));
        B.vols.push(curve(t0, mid, fadeIn));
        A.lows.push(bandCurve(mid - swap, mid, fadeOut));
        B.lows.push(bandCurve(mid - swap, mid, fadeIn));
        break;
      }
      case 'filter': {
        const mid = (t0 + t1) / 2;
        A.filters.push(curve(t0, t1, line(0, 0.6), 1));
        A.vols.push(curve(mid, t1, fadeOut));
        B.filters.push(curve(t0, t0 + 0.75 * (t1 - t0), line(-0.6, 0), 1));
        B.vols.push(curve(t0, mid, fadeIn));
        break;
      }
      case 'echo': {
        // The last beat goes into an echo in time with the next song, which comes in on the downbeat.
        const beat = beatA ?? 0.5;
        const delay = Bs.bpm ? 60 / Bs.bpm / rateAt(B.segs, B.inAt) : beat;
        const repeats = 8;
        t0 = EA - beat;
        t1 = EA + delay * repeats;
        A.vols.push(curve(EA - 0.005, EA, line(1, 0), 1));
        A.echo = { send: new EnvBuilder().add(t0 - 0.005, 0).add(t0, 1).add(EA, 1).add(EA + 0.005, 0).build(), delay, feedback: 0.5 };
        A.end = t1;
        B.vols.push(curve(EA, EA + 0.005, fadeIn, 4));
        break;
      }
      case 'cut':
        t0 = EA - CUT;
        t1 = EA + CUT;
        A.vols.push(curve(t0, t1, fadeOut, 4));
        A.end = t1;
        B.vols.push(curve(t0, t1, fadeIn, 4));
        break;
      case 'gap':
        t0 = EA - Math.max(p.seconds, 0.005);
        t1 = B.inAt;
        A.vols.push(curve(t0, EA, p.seconds > 0.5 ? smoothOut : fadeOut));
        B.vols.push(curve(B.inAt, B.inAt + 0.01, fadeIn, 4));
        break;
    }
    transitions.push({
      from: n - 1,
      to: n,
      kind: p.kind,
      start: t0,
      end: t1,
      synced: p.synced && OVERLAPS.includes(p.kind),
      bars: p.bars,
      seconds: OVERLAPS.includes(p.kind) ? EA - B.inAt : p.seconds,
      fromBpm: As.bpm ? As.bpm * rateAt(A.segs, B.inAt) : null,
      toBpm: Bs.bpm,
      ratio: p.synced ? p.k : 1,
    });
  }

  // Fades of the whole mix.
  if (laid.length) {
    const first = laid[0];
    const last = laid[laid.length - 1];
    if (s.fadeIn > 0) first.vols.push(curve(first.start, first.start + Math.min(s.fadeIn, (first.end - first.start) / 2), smoothIn));
    if (s.fadeOut > 0) last.vols.push(curve(last.end - Math.min(s.fadeOut, (last.end - last.start) / 2), last.end, smoothOut));
  }

  const placements: Placement[] = laid.map((L) => {
    const g = L.song;
    const eq = g.track.eq;
    const band = (base: number, extra: Env[]) => {
      const env = combine([constant(base), ...extra], (acc, v) => acc + v, 0);
      return { t: env.t, v: env.v.map((v) => Math.max(KILL_DB, Math.min(12, v))) };
    };
    const low = band(eq.low, L.lows);
    const mid = band(eq.mid, []);
    const high = band(eq.high, []);
    const flat = (e: Env) => e.v.every((v) => v === 0);
    const filter = L.filters.length ? combine(L.filters, (acc, v) => acc + v, 0) : null;
    return {
      id: g.track.id,
      index: g.index,
      start: L.start,
      end: L.end,
      inAt: L.inAt,
      outAt: L.outAt,
      srcIn: g.srcIn,
      srcOut: g.srcOut,
      segs: L.segs,
      gain: g.gain,
      volume: combine(L.vols, (acc, v) => acc * v, 1),
      low,
      mid,
      high,
      eq: !(flat(low) && flat(mid) && flat(high)),
      filter,
      echo: L.echo,
      stretch: s.keyLock && L.segs.some((x) => x.r0 !== 1 || x.r1 !== 1),
      bpm: g.bpm,
      anchor: g.anchor,
    };
  });

  return {
    sampleRate,
    duration: placements.reduce((m, p) => Math.max(m, p.end), 0),
    placements,
    transitions,
    bpm: mixBpm,
  };
}

/** Tempo a placement plays at, at mix time t (null without a beat). */
export function playedBpm(p: Placement, t: number): number | null {
  return p.bpm ? p.bpm * rateAt(p.segs, t) : null;
}

/** Mix times of the downbeats of a placement between t0 and t1. */
export function downbeatsIn(p: Placement, t0: number, t1: number): number[] {
  if (!p.bpm) return [];
  const bar = 240 / p.bpm;
  const a = Math.max(t0, p.start);
  const b = Math.min(t1, p.end);
  if (b <= a) return [];
  const s0 = sourceAt(p.segs, a);
  const s1 = sourceAt(p.segs, b);
  const out: number[] = [];
  for (let i = Math.ceil((s0 - p.anchor) / bar - 1e-6); p.anchor + i * bar <= s1 + 1e-6 && out.length < 10000; i++) out.push(timeAt(p.segs, p.anchor + i * bar));
  return out;
}

/** Sample rate for the mix: the most common one among the songs (fewest resampled), 44.1 kHz if none. */
export function mixSampleRate(rates: number[]): number {
  const count = new Map<number, number>();
  for (const r of rates) count.set(r, (count.get(r) ?? 0) + 1);
  let best = 44100;
  let most = 0;
  for (const [r, c] of count) if (c > most || (c === most && r === 44100)) [best, most] = [r, c];
  return clamp(best, 22050, 96000);
}

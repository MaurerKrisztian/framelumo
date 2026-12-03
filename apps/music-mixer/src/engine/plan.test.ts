import { describe, expect, it } from 'vitest';
import { buildPlan, downbeatsIn, medianBpm, mixSampleRate, tempoRatio } from './plan';
import { envAt, rateAt, sourceAt } from './timeline';
import { fakeAnalysis, project, track } from './testing';
import type { Analysis, MixSettings, MixTrack } from './types';

const SR = 44100;

function plan(tracks: MixTrack[], analyses: Record<string, Analysis>, settings: Partial<MixSettings> = {}) {
  return buildPlan(project(tracks, settings), (t) => analyses[t.id] ?? null, SR);
}

describe('tempo helpers', () => {
  it('matches half and double tempo', () => {
    expect(tempoRatio(128, 64)).toEqual({ k: 1, m: 2 });
    expect(tempoRatio(87, 174)).toEqual({ k: 1, m: 0.5 });
    expect(tempoRatio(124, 126).m).toBe(1);
    expect(medianBpm([124, 62, 130, null])).toBe(124);
    expect(mixSampleRate([48000, 44100, 48000])).toBe(48000);
    expect(mixSampleRate([])).toBe(44100);
  });
});

describe('buildPlan: match mode', () => {
  const A = fakeAnalysis({ bpm: 124, anchor: 0.5 });
  const B = fakeAnalysis({ bpm: 126, anchor: 0.75, duration: 200, end: 199 });
  const p = plan([track('a'), track('b')], { a: A, b: B });
  const [pa, pb] = p.placements;
  const tr = p.transitions[0];

  it('chooses a beat-matched bass swap from the intro and outro', () => {
    expect(tr.synced).toBe(true);
    expect(tr.kind).toBe('bass');
    expect(tr.bars).toBe(8);
    expect(tr.ratio).toBeCloseTo(124 / 126, 9);
    expect(tr.end).toBeCloseTo(pa.outAt, 9);
    expect(tr.start).toBeCloseTo(pb.inAt, 9);
    expect(tr.end - tr.start).toBeCloseTo(8 * (240 / 124), 6);
  });

  it('starts and ends songs on downbeats', () => {
    const bar = 240 / 124;
    expect(((pa.srcIn - 0.5) / bar) % 1).toBeCloseTo(0, 9);
    expect(((pa.srcOut - 0.5) / bar) % 1).toBeCloseTo(0, 9);
    expect(pa.inAt).toBe(0);
  });

  it('lines up the downbeats of both songs through the transition', () => {
    const da = downbeatsIn(pa, tr.start + 0.01, tr.end - 0.01);
    const db = downbeatsIn(pb, tr.start - 0.01, tr.end + 0.01);
    expect(da.length).toBeGreaterThanOrEqual(7);
    for (const t of da) expect(Math.min(...db.map((x) => Math.abs(x - t)))).toBeLessThan(2 / SR);
  });

  it('plays the incoming song at the outgoing tempo, then glides back to its own', () => {
    expect(rateAt(pb.segs, tr.start + 1)).toBeCloseTo(124 / 126, 9);
    expect(rateAt(pb.segs, tr.end + 120)).toBe(1);
    expect(rateAt(pa.segs, 10)).toBe(1);
  });

  it('crossfades and swaps the bass', () => {
    expect(envAt(pa.volume, tr.start)).toBeCloseTo(1, 6);
    expect(envAt(pb.volume, tr.start)).toBeCloseTo(0, 6);
    expect(envAt(pa.volume, tr.end)).toBeCloseTo(0, 6);
    expect(envAt(pb.volume, tr.end)).toBeCloseTo(1, 6);
    expect(envAt(pb.low, tr.start + 1)).toBeLessThanOrEqual(-40);
    expect(envAt(pa.low, tr.start + 1)).toBe(0);
    expect(envAt(pa.low, tr.end - 0.1)).toBeLessThanOrEqual(-40);
    expect(envAt(pb.low, tr.end)).toBe(0);
    expect(pa.eq && pb.eq).toBe(true);
  });

  it('lines songs that play at their own speed up with the mix frames', () => {
    for (const pl of p.placements) {
      const last = pl.segs[pl.segs.length - 1];
      const d = (last.s0 - last.t0) * SR;
      expect(Math.abs(d - Math.round(d))).toBeLessThan(1e-6);
    }
  });

  it('ends the mix with the last song', () => {
    expect(p.duration).toBeCloseTo(pb.outAt, 9);
  });
});

describe('buildPlan: other modes and transitions', () => {
  const songs = { a: fakeAnalysis({ bpm: 120 }), b: fakeAnalysis({ bpm: 128, anchor: 0.2 }), c: fakeAnalysis({ bpm: null, intro: 4, outro: 6 }) };

  it('takes an intro measured a little short as the whole phrase it is', () => {
    const bar = 240 / 120;
    const a = fakeAnalysis({ bpm: 120, outro: 70 });
    const tr = (intro: number) => plan([track('a'), track('b')], { a, b: { ...fakeAnalysis({ bpm: 120 }), intro } }).transitions[0];
    expect(tr(8 * bar - 0.1)).toMatchObject({ kind: 'bass', bars: 8 });
    expect(tr(16 * bar - 0.2)).toMatchObject({ kind: 'bass', bars: 16 });
    expect(tr(7 * bar)).toMatchObject({ kind: 'blend', bars: 4 });
  });

  it('plays everything at one tempo in fixed mode', () => {
    const p = plan([track('a'), track('b')], songs, { tempo: 'fixed', bpm: 125 });
    expect(p.bpm).toBe(125);
    expect(rateAt(p.placements[0].segs, 10)).toBeCloseTo(125 / 120, 9);
    expect(rateAt(p.placements[1].segs, p.placements[1].outAt - 5)).toBeCloseTo(125 / 128, 9);
    expect(p.transitions[0].synced).toBe(true);
  });

  it('never changes speed in original mode', () => {
    const p = plan([track('a'), track('b', { next: { kind: 'blend', bars: 8, seconds: 6, gap: 0, auto: false } })], songs, { tempo: 'original' });
    for (const pl of p.placements) for (const s of pl.segs) expect([s.r0, s.r1]).toEqual([1, 1]);
    expect(p.transitions[0].synced).toBe(false);
    expect(p.transitions[0].kind).toBe('blend');
  });

  it('echoes out when tempos are too far apart', () => {
    const p = plan([track('a'), track('b')], { a: fakeAnalysis({ bpm: 100 }), b: fakeAnalysis({ bpm: 128 }) });
    const tr = p.transitions[0];
    expect(tr.kind).toBe('echo');
    const [pa, pb] = p.placements;
    expect(pa.echo).not.toBeNull();
    expect(pb.inAt).toBeCloseTo(pa.outAt, 9);
    expect(pa.end).toBeGreaterThan(pa.outAt + 2);
    expect(pa.echo!.delay).toBeCloseTo(60 / 128, 6);
  });

  it('blends by seconds when a song has no beat', () => {
    const p = plan([track('a'), track('c')], songs);
    const tr = p.transitions[0];
    expect(tr.kind).toBe('blend');
    expect(tr.synced).toBe(false);
    expect(tr.end - tr.start).toBeCloseTo(4, 6);
  });

  it('cuts and leaves gaps', () => {
    const cut = plan([track('a', { next: { kind: 'cut', bars: 8, seconds: 6, gap: 0, auto: false } }), track('b')], songs);
    expect(cut.placements[1].inAt).toBeCloseTo(cut.placements[0].outAt, 9);
    const gap = plan([track('a', { next: { kind: 'gap', bars: 8, seconds: 3, gap: 2, auto: false } }), track('b')], songs);
    expect(gap.placements[1].inAt).toBeCloseTo(gap.placements[0].outAt + 2, 9);
    expect(envAt(gap.placements[0].volume, gap.placements[0].outAt - 3)).toBeCloseTo(1, 6);
    expect(envAt(gap.placements[0].volume, gap.placements[0].outAt)).toBeCloseTo(0, 6);
  });

  it('respects cue points and shortens transitions that do not fit', () => {
    const p = plan([track('a', { out: 60, next: { kind: 'blend', bars: 64, seconds: 6, gap: 0, auto: false } }), track('b', { in: 30.2 })], songs);
    const [pa, pb] = p.placements;
    expect(pa.srcOut).toBe(60);
    expect(pb.srcIn).toBe(30.2);
    expect(p.transitions[0].bars).toBeLessThan(64);
    expect(p.transitions[0].end - p.transitions[0].start).toBeLessThan(0.45 * (60 - pa.srcIn) + 2);
    // Started off the beat grid, the song still lands its downbeats on the other's.
    const tr = p.transitions[0];
    const da = downbeatsIn(pa, tr.start + 0.01, tr.end - 0.01);
    const db = downbeatsIn(pb, tr.start - 0.01, tr.end + 0.01);
    for (const t of da) expect(Math.min(...db.map((x) => Math.abs(x - t)))).toBeLessThan(2 / SR);
    expect(sourceAt(pb.segs, pb.inAt)).toBeCloseTo(30.2, 4);
  });

  it('levels loudness, fades the mix and leaves out songs still being analysed', () => {
    const p = plan([track('a'), track('x'), track('b', { gain: -3 })], { a: fakeAnalysis({ lufs: -8 }), b: fakeAnalysis({ lufs: -20 }) }, { level: true, target: -14, fadeIn: 2, fadeOut: 5 });
    expect(p.placements.map((x) => x.id)).toEqual(['a', 'b']);
    expect(p.placements[0].gain).toBeCloseTo(Math.pow(10, -6 / 20), 9);
    expect(p.placements[1].gain).toBeCloseTo(Math.pow(10, 3 / 20), 9);
    expect(envAt(p.placements[0].volume, 0)).toBeCloseTo(0, 6);
    expect(envAt(p.placements[0].volume, 2)).toBeCloseTo(1, 6);
    expect(envAt(p.placements[1].volume, p.duration)).toBeCloseTo(0, 6);
  });

  it('turns on time-stretching only where the speed changes', () => {
    const p = plan([track('a'), track('b')], { a: fakeAnalysis({ bpm: 124 }), b: fakeAnalysis({ bpm: 126 }) }, { keyLock: true });
    expect(p.placements[0].stretch).toBe(false);
    expect(p.placements[1].stretch).toBe(true);
  });

  it('chains many songs without overlapping transitions', () => {
    const tracks = Array.from({ length: 30 }, (_, i) => track(`t${i}`));
    const an: Record<string, Analysis> = {};
    tracks.forEach((t, i) => (an[t.id] = fakeAnalysis({ bpm: 118 + (i % 7) * 2, anchor: (i * 0.13) % 1, duration: 150 + (i % 5) * 40, end: 149 + (i % 5) * 40 })));
    const p = plan(tracks, an);
    expect(p.placements).toHaveLength(30);
    for (let i = 1; i < p.transitions.length; i++) expect(p.transitions[i].start).toBeGreaterThan(p.transitions[i - 1].end);
    expect(p.duration).toBeGreaterThan(60 * 60);
  });
});

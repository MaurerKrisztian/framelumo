import { describe, expect, it } from 'vitest';
import { INTERP_MARGIN, resampleRun, sincTable, type Planes } from './dsp';
import { buildPlan } from './plan';
import { Renderer, Resampled, type Source } from './render';
import { fakeAnalysis, groove, project, sine, track, zeroCrossingFreq } from './testing';
import type { Analysis, MixSettings, MixTrack, Plan } from './types';

const SR = 44100;

function arraySource(planes: Planes, sampleRate = SR): Source {
  return {
    sampleRate,
    channels: planes.length,
    read(start, n) {
      return planes.map((p) => {
        const out = new Float32Array(n);
        const a = Math.max(0, -start);
        const b = Math.min(n, p.length - start);
        if (b > a) out.set(p.subarray(start + a, start + b), a);
        return out;
      });
    },
  };
}

function renderAll(plan: Plan, sources: Record<string, Source>, block = 4096, limiter = false, from = 0, to?: number): Planes {
  const r = new Renderer(plan, (id) => sources[id] ?? null, { limiter });
  if (from) r.seek(from);
  const end = to ?? r.length;
  const L = new Float32Array(end - from);
  const R = new Float32Array(end - from);
  for (let f = from; f < end; f += block) {
    const n = Math.min(block, end - f);
    const out = r.render(n);
    L.set(out[0], f - from);
    R.set(out[1], f - from);
  }
  return [L, R];
}

const settings = (over: Partial<MixSettings> = {}): Partial<MixSettings> => ({ ...over });

describe('Renderer', () => {
  const g1 = groove({ bpm: 124, bars: 24, lead: 0.5, seed: 1 });
  const g2 = groove({ bpm: 126, bars: 24, lead: 0.5, seed: 2, transpose: 1.12 });
  const an = (g: ReturnType<typeof groove>): Analysis =>
    fakeAnalysis({ bpm: g.bpm, anchor: g.downbeat, duration: g.planes[0].length / SR, start: g.downbeat, end: g.planes[0].length / SR - 1, intro: 4 * (240 / g.bpm), outro: 4 * (240 / g.bpm) });
  const tracks: MixTrack[] = [track('a'), track('b')];
  const analyses: Record<string, Analysis> = { a: an(g1), b: an(g2) };
  const sources = { a: arraySource(g1.planes), b: arraySource(g2.planes) };
  const plan = (over: Partial<MixSettings> = {}, t = tracks) => buildPlan(project(t, settings(over)), (x) => analyses[x.id] ?? null, SR);

  it('copies a song bit for bit when nothing changes it', () => {
    const p = plan({}, [track('a')]);
    const out = renderAll(p, sources);
    const start = Math.round(p.placements[0].srcIn * SR);
    let max = 0;
    for (let i = 0; i < out[0].length - 10; i++) max = Math.max(max, Math.abs(out[0][i] - g1.planes[0][start + i]));
    expect(max).toBe(0);
  });

  it('renders the same in any block size', () => {
    const p = plan();
    const a = renderAll(p, sources, 4096);
    const b = renderAll(p, sources, 333);
    let max = 0;
    for (let i = 0; i < a[0].length; i++) max = Math.max(max, Math.abs(a[0][i] - b[0][i]), Math.abs(a[1][i] - b[1][i]));
    expect(max).toBeLessThan(2e-3);
  });

  it('seeks to the same sound', () => {
    const p = plan();
    const whole = renderAll(p, sources);
    const at = Math.round(p.transitions[0].start * SR) + 20000;
    const part = renderAll(p, sources, 4096, false, at, at + 30000);
    let max = 0;
    // After the filters have settled the two agree.
    for (let i = 4096; i < 30000; i++) max = Math.max(max, Math.abs(part[0][i] - whole[0][at + i]));
    expect(max).toBeLessThan(2e-3);
  });

  it('crossfades without clicks and keeps the level even', () => {
    const p = plan();
    const out = renderAll(p, sources);
    const tr = p.transitions[0];
    const rmsAt = (t: number) => {
      const a = Math.round(t * SR);
      let s = 0;
      for (let i = a; i < a + SR; i++) s += out[0][i] ** 2;
      return Math.sqrt(s / SR);
    };
    const before = rmsAt(tr.start - 3);
    const during = rmsAt((tr.start + tr.end) / 2);
    const after = rmsAt(tr.end + 2);
    expect(Math.abs(20 * Math.log10(during / before))).toBeLessThan(4);
    expect(Math.abs(20 * Math.log10(after / before))).toBeLessThan(4);
    // No sample-to-sample jump bigger than the music itself makes.
    let jump = 0;
    for (let i = 1; i < out[0].length; i++) jump = Math.max(jump, Math.abs(out[0][i] - out[0][i - 1]));
    let srcJump = 0;
    for (let i = 1; i < g1.planes[0].length; i++) srcJump = Math.max(srcJump, Math.abs(g1.planes[0][i] - g1.planes[0][i - 1]));
    expect(jump).toBeLessThan(srcJump * 1.5);
  });

  it('keeps peaks under -1 dBFS with the limiter', () => {
    const loud: Record<string, Analysis> = { a: { ...analyses.a }, b: { ...analyses.b } };
    const p = buildPlan(project(tracks.map((t) => ({ ...t, gain: 12 }))), (x) => loud[x.id] ?? null, SR);
    const out = renderAll(p, sources, 4096, true);
    let peak = 0;
    for (const ch of out) for (const v of ch) peak = Math.max(peak, Math.abs(v));
    expect(peak).toBeLessThanOrEqual(Math.pow(10, -1 / 20) + 1e-6);
    expect(peak).toBeGreaterThan(0.8);
  });

  it('keeps the key when time-stretching', () => {
    const tone = { a: arraySource([sine(440, 60), sine(440, 60)]), b: arraySource([sine(660, 60), sine(660, 60)]) };
    const ta: Record<string, Analysis> = { a: fakeAnalysis({ bpm: 120, anchor: 0, duration: 60, start: 0, end: 60 }), b: fakeAnalysis({ bpm: 128, anchor: 0, duration: 60, start: 0, end: 60 }) };
    for (const keyLock of [true, false]) {
      const p = buildPlan(project(tracks, { keyLock }), (x) => ta[x.id] ?? null, SR);
      const tr = p.transitions[0];
      const r = new Renderer(p, (id) => tone[id as 'a' | 'b'], { limiter: false });
      // Solo the incoming song while it plays sped down to 120 BPM.
      const pb = p.placements[1];
      const at = Math.round((tr.end + 0.5) * SR);
      r.seek(at);
      const out = r.render(8192)[0];
      const rate = 120 / 128;
      expect(pb.segs.some((s) => s.r0 !== 1)).toBe(true);
      const f = zeroCrossingFreq(out, SR, 100, 8000);
      if (keyLock) expect(f).toBeCloseTo(660, -1);
      else expect(f).toBeLessThan(660 * (rate + 0.01) + 5);
    }
  });

  it('swaps in an edited plan while playing, smoothly', () => {
    const p1 = plan();
    const p2 = buildPlan(project(tracks.map((t, i) => (i === 0 ? { ...t, gain: -6 } : t))), (x) => analyses[x.id] ?? null, SR);
    const p3 = buildPlan(project(tracks, { tempo: 'original' }), (x) => analyses[x.id] ?? null, SR);
    const r = new Renderer(p1, (id) => sources[id as 'a' | 'b'], { limiter: false });
    const at = Math.round(p1.transitions[0].start * SR) - SR;
    r.seek(at);
    const chunks: Float32Array[] = [];
    for (let i = 0; i < 20; i++) {
      if (i === 5) r.setPlan(p2);
      if (i === 10) r.setPlan(p3);
      chunks.push(r.render(4096)[0]);
    }
    const out = new Float32Array(20 * 4096);
    chunks.forEach((c, i) => out.set(c, i * 4096));
    let jump = 0;
    for (let i = 1; i < out.length; i++) jump = Math.max(jump, Math.abs(out[i] - out[i - 1]));
    let srcJump = 0;
    for (let i = 1; i < g1.planes[0].length; i++) srcJump = Math.max(srcJump, Math.abs(g1.planes[0][i] - g1.planes[0][i - 1]));
    expect(jump).toBeLessThan(srcJump * 1.5);
  });

  it('resamples a file once for the stretcher, reading back and ahead as it likes', () => {
    const src = arraySource(g1.planes);
    const r = new Resampled(src, 48000);
    const ratio = SR / 48000;
    const direct = (start: number, n: number) => {
      const lo = Math.floor(start * ratio) - INTERP_MARGIN;
      const hi = Math.ceil((start + n) * ratio) + INTERP_MARGIN;
      const data = src.read(lo, hi - lo);
      const out = data.map(() => new Float32Array(n));
      resampleRun(data, lo, start * ratio, ratio, n, sincTable(ratio), out, 0);
      return out;
    };
    // The stretcher's pattern: a window, then a search a little behind it, moving on by a hop.
    let max = 0;
    for (let pos = -3000, k = 0; pos < 400_000; pos += 1104, k++) {
      for (const [s, n] of [
        [pos - 480, 2064],
        [pos - 1104, 1104],
        [pos + (k % 7) * 50 - 150, 2208],
        [pos + 90_000 * (k % 97 === 96 ? 1 : 0), 512],
      ] as const) {
        const a = r.read(s, n);
        const b = direct(s, n);
        for (let c = 0; c < 2; c++) for (let i = 0; i < n; i++) max = Math.max(max, Math.abs(a[c][i] - b[c][i]));
      }
    }
    expect(max).toBeLessThan(1e-6);
  });

  it('resamples songs recorded at another sample rate', () => {
    const g48 = groove({ bpm: 124, bars: 8, sampleRate: 48000 });
    const a48 = fakeAnalysis({ bpm: 124, anchor: g48.downbeat, duration: g48.planes[0].length / 48000, sampleRate: 48000, start: g48.downbeat, end: 15 });
    const p = buildPlan(project([track('x')]), () => a48, SR);
    const out = renderAll(p, { x: arraySource(g48.planes, 48000) });
    expect(out[0].length).toBe(Math.ceil(p.duration * SR));
    expect(p.duration).toBeCloseTo(p.placements[0].srcOut - p.placements[0].srcIn, 6);
    let e = 0;
    for (const v of out[0]) e += v * v;
    expect(e).toBeGreaterThan(100);
  });
});

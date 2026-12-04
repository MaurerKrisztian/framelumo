import { describe, expect, it } from 'vitest';
import type { Planes } from './dsp';
import { buildPlan } from './plan';
import { Renderer, type Source } from './render';
import { FileSource, ensureRanges } from './source';
import { fakeAnalysis, groove, project, track } from './testing';
import type { Analysis } from './types';

const SR = 44100;

function wav(planes: Planes, sampleRate: number): Blob {
  const ch = planes.length;
  const n = planes[0].length;
  const v = new DataView(new ArrayBuffer(44 + n * ch * 2));
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF');
  v.setUint32(4, 36 + n * ch * 2, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, ch, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * ch * 2, true);
  v.setUint16(32, ch * 2, true);
  v.setUint16(34, 16, true);
  str(36, 'data');
  v.setUint32(40, n * ch * 2, true);
  for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) v.setInt16(44 + (i * ch + c) * 2, Math.round(planes[c][i] * 32767), true);
  return new Blob([v.buffer], { type: 'audio/wav' });
}

const quantize = (planes: Planes): Planes => planes.map((p) => p.map((x) => Math.round(x * 32767) / 32768));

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

describe('streaming a mix from files', () => {
  it('sounds the same as rendering from memory', async () => {
    const g1 = groove({ bpm: 124, bars: 20, seed: 3 });
    const g2 = groove({ bpm: 127, bars: 20, seed: 4, transpose: 0.89, sampleRate: 48000 });
    const an = (g: ReturnType<typeof groove>): Analysis =>
      fakeAnalysis({ bpm: g.bpm, anchor: g.downbeat, sampleRate: g.sampleRate, duration: g.planes[0].length / g.sampleRate, start: g.downbeat, end: g.planes[0].length / g.sampleRate - 1, intro: 8, outro: 8 });
    const analyses: Record<string, Analysis> = { a: an(g1), b: an(g2) };
    const plan = buildPlan(project([track('a'), track('b')], { keyLock: true, limiter: true }), (t) => analyses[t.id] ?? null, SR);
    expect(plan.placements[1].stretch).toBe(true);

    const files: Record<string, FileSource> = { a: await FileSource.open(wav(g1.planes, SR)), b: await FileSource.open(wav(g2.planes, 48000)) };
    const mem: Record<string, Source> = { a: arraySource(quantize(g1.planes)), b: arraySource(quantize(g2.planes), 48000) };
    const streamed = new Renderer(plan, (id) => files[id] ?? null, { limiter: true });
    const reference = new Renderer(plan, (id) => mem[id] ?? null, { limiter: true });
    const block = 8192;
    let max = 0;
    for (let f = 0; f < reference.length; f += block) {
      const n = Math.min(block, reference.length - f);
      await ensureRanges(streamed.needs(n), (id) => files[id] ?? null);
      const a = streamed.render(n);
      const b = reference.render(n);
      for (let c = 0; c < 2; c++) for (let i = 0; i < n; i++) max = Math.max(max, Math.abs(a[c][i] - b[c][i]));
    }
    expect(max).toBeLessThan(1e-6);
    await Promise.all(Object.values(files).map((s) => s.close()));
    // Renders two 40-second songs; CI machines need more than the default 5 s.
  }, 30_000);
});

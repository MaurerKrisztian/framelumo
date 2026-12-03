import { describe, expect, it } from 'vitest';
import { DjEq, Echo, INTERP_MARGIN, Stretcher, interpolate, sincTable, type Planes } from './dsp';
import { sine, zeroCrossingFreq } from './testing';

const SR = 44100;
const rms = (x: Float32Array, from = 0, to = x.length) => {
  let s = 0;
  for (let i = from; i < to; i++) s += x[i] * x[i];
  return Math.sqrt(s / (to - from));
};
const db = (a: number, b: number) => 20 * Math.log10(a / b);

describe('DjEq', () => {
  function through(freq: number, gains: [number, number, number]): number {
    const x = sine(freq, 1, SR);
    const eq = new DjEq(SR, 1);
    const y = x.slice();
    for (let i = 0; i < y.length; i += 512) eq.process([y.subarray(i, i + 512)], Math.min(512, y.length - i), gains, gains);
    return db(rms(y, SR / 2), rms(x, SR / 2));
  }

  it('is flat with every band at 0 dB', () => {
    for (const f of [40, 120, 200, 600, 2500, 6000, 15000]) expect(Math.abs(through(f, [1, 1, 1])), `${f} Hz`).toBeLessThan(0.1);
  });

  it('kills a band completely', () => {
    expect(through(50, [0, 1, 1])).toBeLessThan(-30);
    expect(Math.abs(through(6000, [0, 1, 1]))).toBeLessThan(0.3);
    expect(through(10000, [1, 1, 0])).toBeLessThan(-30);
    expect(through(800, [1, 0, 1])).toBeLessThan(-24);
  });
});

describe('interpolation', () => {
  it('reads whole positions exactly', () => {
    const x = sine(1000, 0.05, SR);
    const t = sincTable(1);
    for (let i = 20; i < x.length - 20; i += 7) expect(interpolate(x, 0, i, t)).toBeCloseTo(x[i], 6);
  });

  it('resamples a tone to the right frequency', () => {
    const x = sine(1000, 1, SR);
    const step = 1.05;
    const t = sincTable(step);
    const out = new Float32Array(30000);
    for (let i = 0; i < out.length; i++) out[i] = interpolate(x, 0, INTERP_MARGIN + i * step, t);
    expect(zeroCrossingFreq(out, SR, 100, 29000)).toBeCloseTo(1050, 0);
  });
});

describe('Stretcher', () => {
  const src = sine(440, 6, SR);
  const read = (start: number, n: number): Planes => {
    const out = new Float32Array(n);
    const a = Math.max(0, -start);
    const b = Math.min(n, src.length - start);
    if (b > a) out.set(src.subarray(start + a, start + b), a);
    return [out, out.slice()];
  };

  it('copies exactly at rate 1', () => {
    const s = new Stretcher(SR, 2, 1000, (f) => ({ pos: f + 123, rate: 1 }), read);
    const out = s.pull(20000);
    let max = 0;
    for (let i = 0; i < out[0].length; i++) max = Math.max(max, Math.abs(out[0][i] - src[1000 + 123 + i]));
    expect(max).toBeLessThan(1e-6);
  });

  it('changes tempo but not pitch, and stays on time', () => {
    const rate = 1.06;
    const s = new Stretcher(SR, 2, 0, (f) => ({ pos: f * rate, rate }), read);
    const parts: Float32Array[] = [];
    for (let i = 0; i < 40; i++) parts.push(s.pull(2048)[0]);
    const out = new Float32Array(40 * 2048);
    parts.forEach((p, i) => out.set(p, i * 2048));
    expect(zeroCrossingFreq(out, SR, 4096, 70000)).toBeCloseTo(440, 0);
    // No dropouts: the level stays even.
    for (let i = 4096; i < 76000; i += 4096) expect(Math.abs(db(rms(out, i, i + 4096), rms(src, 0, SR)))).toBeLessThan(1.5);
  });
});

describe('Echo', () => {
  it('repeats in time and fades away', () => {
    const delay = 0.25;
    const e = new Echo(SR, 1, delay, 0.5);
    const n = SR * 2;
    const input = new Float32Array(n);
    input[0] = 1;
    const out = new Float32Array(n);
    e.process([input], [out], n, 1, 1);
    const at = (i: number) => Math.max(...Array.from(out.subarray(i - 50, i + 50), Math.abs));
    const d = Math.round(delay * SR);
    expect(at(d)).toBeGreaterThan(0.5);
    expect(at(2 * d)).toBeLessThan(at(d));
    expect(at(2 * d)).toBeGreaterThan(0.01);
    expect(at(6 * d)).toBeLessThan(0.05);
    expect(Math.max(...Array.from(out.subarray(10, d - 100), Math.abs))).toBe(0);
  });
});

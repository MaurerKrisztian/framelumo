import { describe, expect, it } from 'vitest';
import { byteToDb, SpectrumAnalyzer } from './fft';

/** Straightforward DFT of the windowed input, as dB bytes (the reference). */
function naive(input: Float32Array, size: number): Uint8Array {
  const out = new Uint8Array(size / 2);
  const ref2 = (size / 4) ** 2;
  for (let k = 0; k < size / 2; k++) {
    let xr = 0;
    let xi = 0;
    for (let n = 0; n < size; n++) {
      const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / size);
      const v = (input[n] ?? 0) * w;
      xr += v * Math.cos((2 * Math.PI * k * n) / size);
      xi -= v * Math.sin((2 * Math.PI * k * n) / size);
    }
    const p2 = (xr * xr + xi * xi) / ref2;
    const db = p2 > 1e-14 ? 10 * Math.log10(p2) : -1000;
    out[k] = Math.max(0, Math.min(255, Math.round((db + 127.5) * 2)));
  }
  return out;
}

describe('spectrum analyzer', () => {
  it('matches a plain DFT', () => {
    let seed = 9;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296) * 2 - 1;
    for (const size of [64, 512]) {
      const input = Float32Array.from({ length: size }, () => rnd() * 0.5);
      const a = new SpectrumAnalyzer(size);
      const out = new Uint8Array(size / 2);
      a.analyze(input, 0, out, 0);
      const ref = naive(input, size);
      for (let k = 0; k < size / 2; k++) expect(Math.abs(out[k] - ref[k])).toBeLessThanOrEqual(1);
    }
  });

  it('puts a full-scale sine at 0 dB in its bin and little elsewhere', () => {
    const size = 2048;
    const rate = 48000;
    const bin = 100; // 2343.75 Hz
    const input = Float32Array.from({ length: size }, (_, i) => Math.sin((2 * Math.PI * bin * i) / size));
    const out = new Uint8Array(size / 2);
    new SpectrumAnalyzer(size).analyze(input, 0, out, 0);
    expect(byteToDb(out[bin])).toBeCloseTo(0, 0);
    expect(byteToDb(out[bin + 10])).toBeLessThan(-80);
    expect((bin * rate) / size).toBeCloseTo(2343.75, 2);
  });

  it('treats samples outside the input as silence', () => {
    const size = 256;
    const input = new Float32Array(100).fill(0.25);
    const a = new SpectrumAnalyzer(size);
    const out = new Uint8Array(size / 2);
    a.analyze(input, -200, out, 0); // only 56 real samples, at the window's end
    const padded = new Float32Array(size);
    padded.set(input.subarray(0, 56), 200);
    const ref = naive(padded, size);
    for (let k = 0; k < size / 2; k++) expect(Math.abs(out[k] - ref[k])).toBeLessThanOrEqual(1);
  });
});

import { describe, expect, it } from 'vitest';
import { CHUNK, FileSource } from './source';
import type { Planes } from './dsp';

/** A 16-bit WAV file of the planes. */
function wav(planes: Planes, sampleRate: number): Blob {
  const ch = planes.length;
  const n = planes[0].length;
  const buf = new ArrayBuffer(44 + n * ch * 2);
  const v = new DataView(buf);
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
  return new Blob([buf], { type: 'audio/wav' });
}

/** A ramp that tells every frame apart (so a frame read from the wrong place shows). */
function ramp(n: number, sampleRate = 44100): Planes {
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    L[i] = ((i % 20000) - 10000) / 10001;
    R[i] = Math.sin(i / 50) * 0.5;
  }
  void sampleRate;
  return [L, R];
}

const q = (x: number) => Math.round(x * 32767) / 32768;

describe('FileSource', () => {
  const SR = 44100;
  const n = SR * 12 + 123;
  const planes = ramp(n);
  const file = wav(planes, SR);

  it('reads the file frame for frame, in order and after seeking anywhere', async () => {
    const src = await FileSource.open(file);
    expect(src.sampleRate).toBe(SR);
    expect(src.channels).toBe(2);
    expect(src.frames).toBe(n);
    const check = async (start: number, len: number) => {
      await src.ensure(start, start + len);
      const out = src.read(start, len);
      for (let i = 0; i < len; i++) {
        const f = start + i;
        const want = f < 0 || f >= n ? [0, 0] : [q(planes[0][f]), q(planes[1][f])];
        if (Math.abs(out[0][i] - want[0]) > 1e-4 || Math.abs(out[1][i] - want[1]) > 1e-4) throw new Error(`frame ${f}: ${out[0][i]} ≠ ${want[0]}`);
      }
    };
    // In order, across chunk boundaries.
    for (let f = 0; f < 3 * CHUNK; f += 4096) await check(f, 4096);
    // Back and forth, partly outside the file.
    await check(-500, 1000);
    await check(n - 700, 1400);
    await check(5 * CHUNK + 77, 20000);
    await check(CHUNK - 3, 10);
    await check(2 * CHUNK + 5, CHUNK);
    await src.close();
  });

  it('hands out copies that the renderer may change', async () => {
    const src = await FileSource.open(file);
    await src.ensure(0, 1000);
    const a = src.read(100, 10);
    a[0].fill(9);
    expect(src.read(100, 10)[0][0]).toBeCloseTo(q(planes[0][100]), 4);
    await src.close();
  });

  it('serves concurrent requests', async () => {
    const src = await FileSource.open(file);
    await Promise.all([src.ensure(0, CHUNK * 2), src.ensure(CHUNK * 4, CHUNK * 5), src.ensure(100, 200)]);
    expect(src.has(0, CHUNK * 2)).toBe(true);
    expect(src.has(CHUNK * 4, CHUNK * 5)).toBe(true);
    // On the way from chunk 2 to 4 it decoded on; nothing past what was asked for.
    expect(src.has(CHUNK * 2, CHUNK * 3)).toBe(true);
    expect(src.has(CHUNK * 7, CHUNK * 8)).toBe(false);
    await src.close();
  });

  it('opens mono files as one channel', async () => {
    const mono = wav([planes[0].subarray(0, SR)], 22050);
    const src = await FileSource.open(mono);
    expect(src.channels).toBe(1);
    expect(src.sampleRate).toBe(22050);
    await src.ensure(0, 100);
    expect(src.read(10, 1)[0][0]).toBeCloseTo(q(planes[0][10]), 4);
    await src.close();
  });
});

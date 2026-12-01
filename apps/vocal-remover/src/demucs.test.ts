import { describe, expect, it } from 'vitest';
import { addInverse, BINS, BLEND, FRAMES, NFFT, pieceCount, SAMPLE_RATE, SEGMENT, spectrogram, STRIDE } from './demucs';

/**
 * Noise without energy at the very top (1-2-1 smoothing has a zero at half the sample rate):
 * HT-Demucs drops the Nyquist bin, so that part couldn't come back.
 */
function noise(seed: number): Float32Array {
  const raw = new Float32Array(SEGMENT + 2);
  let a = seed;
  for (let i = 0; i < raw.length; i++) {
    a = (a * 1664525 + 1013904223) >>> 0;
    raw[i] = (a / 2 ** 32) * 2 - 1;
  }
  const out = new Float32Array(SEGMENT);
  for (let i = 0; i < SEGMENT; i++) out[i] = (raw[i] + 2 * raw[i + 1] + raw[i + 2]) / 4;
  return out;
}

describe('HT-Demucs transforms', () => {
  it('turns its own spectrogram back into the same sound', () => {
    const l = noise(1);
    const r = noise(2);
    const spec = spectrogram(l, r);
    expect(spec.length).toBe(4 * BINS * FRAMES);
    const outL = new Float32Array(SEGMENT);
    const outR = new Float32Array(SEGMENT);
    addInverse(spec, outL, outR);
    // Away from the ends (where HT-Demucs's zero frames fade the signal) it is exact.
    let worst = 0;
    for (let i = NFFT * 2; i < SEGMENT - NFFT * 2; i++) worst = Math.max(worst, Math.abs(outL[i] - l[i]), Math.abs(outR[i] - r[i]));
    expect(worst).toBeLessThan(1e-4);
  });

  it('keeps the channels apart and scales like torch.stft(normalized=True)', () => {
    // A 1 kHz sine on the left only, amplitude 0.5: its bin holds A·Σw/2/√N.
    const l = new Float32Array(SEGMENT);
    const r = new Float32Array(SEGMENT);
    const k = 93; // a bin centre: 93 · 44100 / 4096 ≈ 1001 Hz
    for (let i = 0; i < SEGMENT; i++) l[i] = 0.5 * Math.cos((2 * Math.PI * k * i) / NFFT);
    const spec = spectrogram(l, r);
    const plane = BINS * FRAMES;
    const f = 100;
    const mag = Math.hypot(spec[k * FRAMES + f], spec[plane + k * FRAMES + f]);
    expect(mag).toBeCloseTo((0.5 * (NFFT / 2)) / 2 / Math.sqrt(NFFT), 2);
    const right = Math.hypot(spec[2 * plane + k * FRAMES + f], spec[3 * plane + k * FRAMES + f]);
    expect(right).toBeLessThan(1e-6);
  });

  it('cuts a track into overlapping pieces like demucs.apply', () => {
    expect(STRIDE).toBe(Math.round(SEGMENT * 0.75));
    expect(pieceCount(SAMPLE_RATE * 3)).toBe(1);
    expect(pieceCount(SEGMENT)).toBe(1);
    expect(pieceCount(SEGMENT + 1)).toBe(2);
    // Every sample of a 3-minute song is covered, the last piece reaching the end.
    const frames = SAMPLE_RATE * 180;
    const n = pieceCount(frames);
    expect((n - 1) * STRIDE + SEGMENT).toBeGreaterThanOrEqual(frames);
    expect((n - 2) * STRIDE + SEGMENT).toBeLessThan(frames);
    expect(BLEND[0]).toBeGreaterThan(0);
    expect(Math.max(...BLEND.subarray(SEGMENT / 2 - 2, SEGMENT / 2 + 2))).toBeCloseTo(1, 5);
  });
});

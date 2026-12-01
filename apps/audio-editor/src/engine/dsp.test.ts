import { describe, expect, it } from 'vitest';
import { changeSpeed, crossfade, fade, fadeGain, gainLimited, measure, pauseCuts, peak, resample, Resampler, shiftPitch, toMono, tone } from './dsp';

const sine = (n: number, rate: number, freq: number, amp = 0.5) => Float32Array.from({ length: n }, (_, i) => amp * Math.sin((2 * Math.PI * freq * i) / rate));

/** Frequency of a clean tone from its upward zero crossings (skipping the edges). */
function frequencyOf(p: Float32Array, rate: number): number {
  const a = Math.floor(p.length * 0.1);
  const b = Math.floor(p.length * 0.9);
  const crossings: number[] = [];
  for (let i = a + 1; i < b; i++) if (p[i - 1] < 0 && p[i] >= 0) crossings.push(i - p[i] / (p[i] - p[i - 1]));
  return ((crossings.length - 1) * rate) / (crossings[crossings.length - 1] - crossings[0]);
}

describe('fades', () => {
  it('start at silence and end at full level', () => {
    for (const curve of ['linear', 'smooth', 'power', 'exponential'] as const) {
      expect(fadeGain(curve, 0)).toBeCloseTo(0, 6);
      expect(fadeGain(curve, 1)).toBeCloseTo(1, 6);
    }
    const p = [Float32Array.from({ length: 100 }, () => 1)];
    fade(p, 'out', 'linear');
    expect(p[0][0]).toBeCloseTo(1, 6);
    expect(p[0][99]).toBeCloseTo(0, 6);
  });

  it('crossfade keeps the length', () => {
    const a = [Float32Array.from({ length: 64 }, () => 1)];
    const b = [Float32Array.from({ length: 64 }, () => -1)];
    const x = crossfade(a, b);
    expect(x[0]).toHaveLength(64);
    expect(x[0][0]).toBeGreaterThan(0.9);
    expect(x[0][63]).toBeLessThan(-0.9);
  });
});

describe('resampler', () => {
  it('converts 44.1 to 48 kHz keeping pitch, length and level', () => {
    const n = 44100;
    const out = resample([sine(n, 44100, 1000)], 44100, 48000)[0];
    expect(out.length).toBe(48000);
    expect(frequencyOf(out, 48000)).toBeCloseTo(1000, 0);
    expect(peak([out.subarray(4000, 44000)])).toBeCloseTo(0.5, 2);
  });

  it('gives the same result in chunks as in one go', () => {
    const src = sine(30000, 48000, 440);
    const whole = resample([src], 48000, 22050)[0];
    const r = new Resampler(48000, 22050, 1);
    const parts: Float32Array[] = [];
    for (let at = 0; at < src.length; at += 1777) parts.push(r.process([src.subarray(at, at + 1777)])[0]);
    parts.push(r.flush()[0]);
    const joined = new Float32Array(parts.reduce((s, p) => s + p.length, 0));
    let o = 0;
    for (const p of parts) {
      joined.set(p, o);
      o += p.length;
    }
    expect(joined.length).toBe(whole.length);
    let maxDiff = 0;
    for (let i = 0; i < whole.length; i++) maxDiff = Math.max(maxDiff, Math.abs(whole[i] - joined[i]));
    expect(maxDiff).toBeLessThan(1e-5);
  });

  it('removes what would alias when lowering the rate', () => {
    // 15 kHz can't exist at 16 kHz: it must be filtered out, not folded to 1 kHz.
    const out = resample([sine(48000, 48000, 15000)], 48000, 16000)[0];
    expect(peak([out.subarray(1000, out.length - 1000)])).toBeLessThan(0.01);
  });
});

describe('level', () => {
  it('limits peaks to the ceiling and keeps the length', () => {
    const p = [sine(48000, 48000, 200, 0.9)];
    const out = gainLimited(p, 2, 48000, -1);
    expect(out[0]).toHaveLength(48000);
    expect(peak(out)).toBeLessThanOrEqual(Math.pow(10, -1 / 20) + 1e-3);
  });

  it('measures the loudness of a full-scale sine near -3 LUFS', () => {
    const s = measure([sine(48000 * 3, 48000, 1000, 1)], 48000);
    expect(s.lufs).toBeGreaterThan(-3.8);
    expect(s.lufs).toBeLessThan(-2.2);
    expect(s.peakDb).toBeCloseTo(0, 1);
  });

  it('mixes stereo to mono', () => {
    const m = toMono([Float32Array.of(1, 0), Float32Array.of(0, 1)]);
    expect(Array.from(m[0])).toEqual([0.5, 0.5]);
  });
});

describe('speed and pitch', () => {
  it('changes the length by the speed', () => {
    const p = [sine(48000, 48000, 300)];
    expect(changeSpeed(p, 48000, 2, true)[0].length).toBe(24000);
    const tape = changeSpeed([sine(48000, 48000, 300)], 48000, 2, false)[0];
    expect(tape.length).toBe(24000);
    expect(frequencyOf(tape, 48000)).toBeCloseTo(600, -1);
  });

  it('shifts the pitch and keeps the length', () => {
    const out = shiftPitch([sine(48000, 48000, 400)], 48000, 12)[0];
    expect(out.length).toBe(48000);
    expect(frequencyOf(out, 48000)).toBeGreaterThan(760);
    expect(frequencyOf(out, 48000)).toBeLessThan(840);
  });

  it('makes tones at the given frequency', () => {
    const t = tone(48000, 48000, 2, 440, 'sine', -6);
    expect(t).toHaveLength(2);
    expect(frequencyOf(t[0], 48000)).toBeCloseTo(440, 0);
    expect(peak(t)).toBeCloseTo(0.501, 2);
  });
});

describe('pauses', () => {
  it('cuts long quiet stretches down to the kept length', () => {
    // 100 windows of 10 frames at 1000 Hz: loud, 50 quiet windows (0.5 s), loud.
    const env = new Float32Array(100).fill(0.5);
    env.fill(0.001, 20, 70);
    const cuts = pauseCuts(env, 10, 1000, -40, 0.3, 0.2);
    expect(cuts).toHaveLength(1);
    // 0.5 s pause kept at 0.2 s: 0.3 s (300 frames) cut, centred.
    expect(cuts[0].end - cuts[0].start).toBe(300);
    expect(cuts[0].start).toBe(300);
    // Short pauses stay.
    expect(pauseCuts(env, 10, 1000, -40, 0.8, 0.2)).toHaveLength(0);
  });
});

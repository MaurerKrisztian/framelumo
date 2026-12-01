import { describe, expect, it, vi } from 'vitest';
import { denoiserFrom, RNNOISE_DELAY, type Denoiser, type RnnoiseLike } from './denoise';

/** Runs `input` through a denoiser in uneven chunks, as decoded audio arrives. */
function runAll(d: Denoiser, input: Float32Array): Float32Array {
  const parts: Float32Array[] = [];
  const sizes = [1000, 333, 4800, 7, 2048];
  for (let at = 0, k = 0; at < input.length; k++) {
    const n = Math.min(sizes[k % sizes.length], input.length - at);
    parts.push(d.process([input.subarray(at, at + n)])[0]);
    at += n;
  }
  parts.push(d.flush()[0]);
  const out = new Float32Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** A stand-in for RNNoise that changes nothing but, like RNNoise, answers two frames late. */
const lateEcho: RnnoiseLike = {
  frameSize: 480,
  createDenoiseState() {
    const queue: Float32Array[] = [new Float32Array(480), new Float32Array(480)];
    return {
      processFrame(frame: Float32Array) {
        queue.push(frame.slice());
        frame.set(queue.shift()!);
        return 0;
      },
      destroy() {},
    };
  },
};

/** A voice-like signal that never repeats exactly (the pitch moves), so delays are unambiguous. */
function voice(seconds: number, rate = 48000): Float32Array {
  const out = new Float32Array(Math.round(seconds * rate));
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296;
  let f0 = 140;
  let ph = 0;
  for (let i = 0; i < out.length; i++) {
    if (i % 2400 === 0) f0 = 100 + rnd() * 200;
    ph += f0 / rate;
    let v = 0;
    for (let h = 1; h <= 8; h++) v += Math.sin(2 * Math.PI * h * ph) / h;
    out[i] = v * 0.2 * (0.5 + 0.5 * Math.sin((2 * Math.PI * 3.3 * i) / rate));
  }
  return out;
}

/** The lag (in samples, output later = positive) where output and input match best. */
function bestLag(input: Float32Array, output: Float32Array, range: number): number {
  let best = -Infinity;
  let lag = 0;
  const a = range;
  const b = input.length - range;
  for (let d = -range; d <= range; d++) {
    let s = 0;
    let nx = 0;
    let ny = 0;
    for (let i = a; i < b; i += 2) {
      s += input[i] * output[i + d];
      nx += input[i] * input[i];
      ny += output[i + d] * output[i + d];
    }
    const score = s / Math.sqrt(nx * ny || 1);
    if (score > best) {
      best = score;
      lag = d;
    }
  }
  return lag;
}

describe('denoiser timing', () => {
  it('takes the delay back out: same length, sample for sample', () => {
    const input = voice(0.5);
    for (const mix of [1, 0.7]) {
      const out = runAll(denoiserFrom(lateEcho, 1, mix), input);
      expect(out.length).toBe(input.length);
      let maxDiff = 0;
      for (let i = 0; i < input.length; i++) maxDiff = Math.max(maxDiff, Math.abs(out[i] - input[i]));
      // The stand-in changes nothing, so lined up, the result is the input (and no echo when mixed).
      expect(maxDiff).toBeLessThan(1e-6);
    }
  });

  it('keeps short inputs whole', () => {
    for (const n of [0, 1, 479, 480, 961]) {
      const input = Float32Array.from({ length: n }, (_, i) => Math.sin(i));
      const out = runAll(denoiserFrom(lateEcho, 1, 1), input);
      expect(out.length).toBe(n);
      if (n) expect(out[n - 1]).toBeCloseTo(input[n - 1], 5);
    }
  });

  it('lines up with the input using the real RNNoise', async () => {
    // The WebAssembly build checks that it runs in a browser.
    vi.stubGlobal('window', globalThis);
    const { Rnnoise } = await import('@shiguredo/rnnoise-wasm');
    const rn = await Rnnoise.load();
    vi.unstubAllGlobals();
    expect(rn.frameSize * 2).toBe(RNNOISE_DELAY);
    const input = voice(2);
    for (const mix of [1, 0.7]) {
      const out = runAll(denoiserFrom(rn, 1, mix), input);
      expect(out.length).toBe(input.length);
      expect(Math.abs(bestLag(input, out, 1500))).toBeLessThanOrEqual(2);
    }
  }, 30_000);
});

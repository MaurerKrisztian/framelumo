import { describe, expect, it } from 'vitest';
import { Limiter, dbToGain } from './audio';

/** The limiter as it was first written (one step per sample, plain arrays): the reference. */
class ReferenceLimiter {
  private readonly look: number;
  private readonly releaseCoef: number;
  private readonly ceiling: number;
  private delay: Float32Array[];
  private size: number;
  private pos = 0;
  private dequeIdx: number[] = [];
  private dequeVal: number[] = [];
  private box: Float32Array;
  private boxSum = 0;
  private boxPos = 0;
  private released = 1;
  private count = 0;
  minGain = 1;

  constructor(
    sampleRate: number,
    private readonly channels: number,
    ceilingDb = -1,
    lookahead = 0.005,
    release = 0.08,
  ) {
    this.look = Math.max(1, Math.round(sampleRate * lookahead));
    this.releaseCoef = 1 - Math.exp(-1 / (sampleRate * release));
    this.ceiling = dbToGain(ceilingDb);
    this.size = this.look * 2 + 2;
    this.delay = Array.from({ length: channels }, () => new Float32Array(this.size));
    this.box = new Float32Array(this.look).fill(1);
    this.boxSum = this.look;
  }

  process(input: Float32Array[]): Float32Array[] {
    const n = input[0]?.length ?? 0;
    const out = Array.from({ length: this.channels }, () => new Float32Array(n));
    for (let i = 0; i < n; i++) {
      let peak = 0;
      for (let c = 0; c < this.channels; c++) {
        const v = (input[c] ?? input[0])[i];
        this.delay[c][this.pos] = v;
        const a = Math.abs(v);
        if (a > peak) peak = a;
      }
      this.step(peak > this.ceiling ? this.ceiling / peak : 1, out, i);
    }
    return out;
  }

  flush(): Float32Array[] {
    const n = this.look;
    const out = Array.from({ length: this.channels }, () => new Float32Array(n));
    for (let i = 0; i < n; i++) {
      for (let c = 0; c < this.channels; c++) this.delay[c][this.pos] = 0;
      this.step(1, out, i);
    }
    return out;
  }

  private step(g: number, out: Float32Array[], i: number) {
    const idx = this.count++;
    while (this.dequeVal.length && this.dequeVal[this.dequeVal.length - 1] >= g) {
      this.dequeVal.pop();
      this.dequeIdx.pop();
    }
    this.dequeVal.push(g);
    this.dequeIdx.push(idx);
    while (this.dequeIdx[0] < idx - this.look) {
      this.dequeIdx.shift();
      this.dequeVal.shift();
    }
    const min = this.dequeVal[0];
    this.released = min < this.released ? min : this.released + (min - this.released) * this.releaseCoef;
    this.boxSum += this.released - this.box[this.boxPos];
    this.box[this.boxPos] = this.released;
    this.boxPos = (this.boxPos + 1) % this.look;
    const gain = Math.min(1, this.boxSum / this.look);
    if (gain < this.minGain) this.minGain = gain;
    const readPos = (this.pos - this.look + this.size * 2) % this.size;
    for (let c = 0; c < this.channels; c++) out[c][i] = this.delay[c][readPos] * gain;
    this.pos = (this.pos + 1) % this.size;
  }
}

function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

/** Quiet music with loud bursts now and then, long enough apart for the limiter to settle in between. */
function signal(channels: number, seconds: number, sampleRate: number, seed: number, loud: number): Float32Array[] {
  const rand = rng(seed);
  const n = Math.round(seconds * sampleRate);
  const planes = Array.from({ length: channels }, () => new Float32Array(n));
  let burst = 0;
  for (let i = 0; i < n; i++) {
    if (burst <= 0 && rand() < 1 / (sampleRate * 3)) burst = Math.round(sampleRate * (0.05 + rand() * 0.5));
    const level = burst-- > 0 ? loud : 0.4;
    const tone = Math.sin((2 * Math.PI * 110 * i) / sampleRate);
    for (let c = 0; c < channels; c++) planes[c][i] = (tone * 0.6 + (rand() * 2 - 1) * 0.4) * level * (c ? 0.9 : 1);
  }
  return planes;
}

describe('Limiter', () => {
  const cases: { name: string; sr: number; ch: number; inputs?: number; ceiling: number; look: number; release: number; loud: number }[] = [
    { name: 'stereo, bursts', sr: 44100, ch: 2, ceiling: -1, look: 0.005, release: 0.1, loud: 2.5 },
    { name: 'stereo, never over', sr: 48000, ch: 2, ceiling: -1, look: 0.005, release: 0.08, loud: 0.5 },
    { name: 'stereo, very loud bursts', sr: 48000, ch: 2, ceiling: -1, look: 0.005, release: 0.08, loud: 3 },
    { name: 'mono', sr: 22050, ch: 1, ceiling: -0.01, look: 0.003, release: 0.06, loud: 4 },
    { name: 'three channels', sr: 44100, ch: 3, ceiling: -3, look: 0.004, release: 0.2, loud: 2 },
    { name: 'stereo out of a mono input', sr: 44100, ch: 2, inputs: 1, ceiling: -1, look: 0.005, release: 0.1, loud: 2 },
  ];
  for (const t of cases) {
    it(`gives exactly the same samples as the reference: ${t.name}`, () => {
      const input = signal(t.inputs ?? t.ch, 14, t.sr, t.sr + t.ch, t.loud);
      const a = new Limiter(t.sr, t.ch, t.ceiling, t.look, t.release);
      const b = new ReferenceLimiter(t.sr, t.ch, t.ceiling, t.look, t.release);
      const rand = rng(99);
      let diffs = 0;
      let checked = 0;
      const compare = (x: Float32Array[], y: Float32Array[]) => {
        for (let c = 0; c < t.ch; c++)
          for (let i = 0; i < y[c].length; i++) {
            if (!Object.is(x[c][i], y[c][i])) diffs++;
            checked++;
          }
      };
      for (let f = 0; f < input[0].length; ) {
        // Chunks of any size, down to single samples.
        const n = Math.min(input[0].length - f, rand() < 0.1 ? 1 + Math.floor(rand() * 4) : Math.floor(rand() * 9000));
        const part = input.map((p) => p.subarray(f, f + n));
        compare(a.process(part), b.process(part));
        f += n;
      }
      compare(a.flush(), b.flush());
      expect(checked).toBeGreaterThan(t.sr * 14 * t.ch);
      expect(diffs).toBe(0);
      expect(a.minGain).toBe(b.minGain);
      if (t.loud > 1) expect(a.minGain).toBeLessThan(1);
    });
  }

  it('keeps every peak under the ceiling', () => {
    const sr = 48000;
    const input = signal(2, 10, sr, 5, 3);
    const lim = new Limiter(sr, 2, -1, 0.005, 0.08);
    const ceiling = dbToGain(-1);
    let peak = 0;
    for (let f = 0; f < input[0].length; f += 4096) {
      for (const p of lim.process(input.map((x) => x.subarray(f, f + 4096)))) for (const v of p) peak = Math.max(peak, Math.abs(v));
    }
    expect(peak).toBeLessThanOrEqual(ceiling + 1e-6);
    expect(peak).toBeGreaterThan(ceiling * 0.95);
  });
});

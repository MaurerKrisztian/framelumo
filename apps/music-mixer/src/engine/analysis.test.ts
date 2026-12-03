import { describe, expect, it } from 'vitest';
import { Analyzer, keyFromChroma } from './analysis';
import { camelot } from './keys';
import { groove } from './testing';
import type { Planes } from './dsp';

function analyse(planes: Planes, sampleRate: number, chunk = 4096) {
  const a = new Analyzer(sampleRate, planes.length);
  for (let i = 0; i < planes[0].length; i += chunk) a.push(planes.map((p) => p.subarray(i, Math.min(p.length, i + chunk))));
  return a.finish();
}

/** Distance (seconds) from t to the nearest point of a grid. */
function gridError(t: number, origin: number, period: number): number {
  const x = (((t - origin) % period) + period) % period;
  return Math.min(x, period - x);
}

describe('Analyzer', () => {
  for (const bpm of [124, 128, 140, 100, 174]) {
    it(`finds tempo, beats and downbeats at ${bpm} BPM`, () => {
      const g = groove({ bpm, bars: 32, lead: 0.73 });
      const r = analyse(g.planes, g.sampleRate);
      expect(r.bpm).not.toBeNull();
      const found = r.bpm!;
      // Double or half tempo is acceptable for the mixer, but it has to be exact.
      const ratio = found / bpm;
      const octave = Math.abs(ratio - 1) < 0.01 ? 1 : Math.abs(ratio - 2) < 0.02 ? 2 : Math.abs(ratio - 0.5) < 0.01 ? 0.5 : 0;
      expect(octave, `found ${found}`).not.toBe(0);
      expect(Math.abs(found - bpm * octave)).toBeLessThan(0.05);
      if (octave === 1) {
        expect(gridError(r.anchor, g.downbeat, 60 / bpm), 'beat phase').toBeLessThan(0.015);
        expect(gridError(r.anchor, g.downbeat, 240 / bpm), 'downbeat').toBeLessThan(0.015);
      }
      expect(r.beatConfidence).toBeGreaterThan(0.3);
    });
  }

  it('finds the key (A minor or its relative, C major)', () => {
    const g = groove({ bpm: 124, bars: 32 });
    const r = analyse(g.planes, g.sampleRate);
    expect(r.key).not.toBeNull();
    expect(camelot(r.key!).n).toBe(8);
  });

  it('finds the start, end, intro and outro', () => {
    const g = groove({ bpm: 124, bars: 40, lead: 2, intro: 8, outro: 8 });
    const r = analyse(g.planes, g.sampleRate);
    const bar = 240 / 124;
    expect(Math.abs(r.start - 2)).toBeLessThan(0.05);
    expect(Math.abs(r.end - (2 + 40 * bar))).toBeLessThan(1.2);
    expect(Math.abs(r.intro - 8 * bar)).toBeLessThan(bar * 1.01);
    expect(Math.abs(r.outro - 8 * bar)).toBeLessThan(bar * 2.01);
    expect(r.lufs).not.toBeNull();
    expect(r.lufs!).toBeLessThan(0);
    expect(r.wave.amp.length).toBeGreaterThan(r.duration * 99);
  });

  it('is the same whatever the chunk size', () => {
    const g = groove({ bpm: 126, bars: 16 });
    const a = analyse(g.planes, g.sampleRate, 1000);
    const b = analyse(g.planes, g.sampleRate, 44100);
    expect(a.bpm).toBe(b.bpm);
    expect(a.anchor).toBeCloseTo(b.anchor, 6);
    expect(a.lufs).toBeCloseTo(b.lufs!, 6);
    expect(a.wave.amp).toEqual(b.wave.amp);
  });

  it('works at 48 kHz and in mono', () => {
    const g = groove({ bpm: 122, bars: 24, sampleRate: 48000 });
    const r = analyse([g.planes[0]], g.sampleRate);
    expect(r.bpm).toBeCloseTo(122, 1);
    expect(r.channels).toBe(1);
  });

  it('gives no tempo for noise or silence', () => {
    const sr = 44100;
    const noise = new Float32Array(sr * 30);
    let s = 1;
    for (let i = 0; i < noise.length; i++) {
      s = (s * 16807) % 2147483647;
      noise[i] = (s / 2147483647 - 0.5) * 0.5;
    }
    expect(analyse([noise], sr).bpm).toBeNull();
    const silence = analyse([new Float32Array(sr * 20)], sr);
    expect(silence.bpm).toBeNull();
    expect(silence.lufs).toBeNull();
  });
});

describe('keyFromChroma', () => {
  it('reads a C major scale as C major (or A minor)', () => {
    const chroma = [6, 0, 3, 0, 4, 3, 0, 5, 0, 3, 0, 2];
    const k = keyFromChroma(chroma);
    expect(k.key).toBe(0);
  });
});

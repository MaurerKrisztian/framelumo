import { describe, expect, it } from 'vitest';
import { blocksFromPlanes, BlockWriter, silenceSegments } from './blocks';
import { blockSegments, insertAt, makeDoc, read, remove, replace, shiftMarkers, slice, type Doc } from './doc';
import { columns, envelope, makeColumns, peakOf } from './peaks';

const RATE = 1000;

/** A mono document whose samples are their own index / 1e6, so content is easy to check. */
function ramp(n: number, blockSize = n): Doc {
  const planes = [Float32Array.from({ length: n }, (_, i) => i / 1e6)];
  const blocks = [];
  for (let at = 0; at < n; at += blockSize) blocks.push(...blocksFromPlanes([planes[0].subarray(at, Math.min(n, at + blockSize))], RATE));
  return makeDoc(RATE, 1, blockSegments(blocks));
}

const values = (doc: Doc, a = 0, b = doc.length) => Array.from(read(doc, a, b)[0], (v) => Math.round(v * 1e6));

describe('piece table', () => {
  it('merges segments that continue each other', () => {
    const doc = ramp(100);
    const again = makeDoc(RATE, 1, [...slice(doc, 0, 40), ...slice(doc, 40, 100)]);
    expect(again.segments).toHaveLength(1);
    expect(again.length).toBe(100);
  });

  it('removes, inserts and replaces without copying samples', () => {
    const doc = ramp(100, 30);
    const cut = remove(doc, 20, 50);
    expect(cut.length).toBe(70);
    expect(values(cut, 18, 22)).toEqual([18, 19, 50, 51]);
    const pasted = insertAt(cut, 5, slice(doc, 90, 93));
    expect(values(pasted, 3, 10)).toEqual([3, 4, 90, 91, 92, 5, 6]);
    const replaced = replace(doc, 10, 20, slice(doc, 0, 2));
    expect(replaced.length).toBe(92);
    expect(values(replaced, 9, 13)).toEqual([9, 0, 1, 20]);
    // The original is untouched (undo keeps it).
    expect(values(doc, 18, 22)).toEqual([18, 19, 20, 21]);
  });

  it('reads across blocks and adapts the channel count', () => {
    const left = Float32Array.from({ length: 10 }, () => 0.5);
    const right = Float32Array.from({ length: 10 }, () => -0.1);
    const stereo = makeDoc(RATE, 2, blockSegments(blocksFromPlanes([left, right], RATE)));
    const mono = read(stereo, 0, 10, 1);
    expect(mono).toHaveLength(1);
    expect(mono[0][3]).toBeCloseTo(0.2, 6);
    const back = read(makeDoc(RATE, 1, blockSegments(blocksFromPlanes([left], RATE))), 0, 10, 2);
    expect(back).toHaveLength(2);
    expect(back[1][9]).toBeCloseTo(0.5, 6);
  });

  it('collects streamed audio into blocks', () => {
    const w = new BlockWriter(1, RATE, 50);
    for (let i = 0; i < 7; i++) w.write([Float32Array.from({ length: 13 }, (_, k) => (i * 13 + k) / 1e6)]);
    const doc = makeDoc(RATE, 1, blockSegments(w.finish()));
    expect(doc.length).toBe(91);
    expect(values(doc, 88, 91)).toEqual([88, 89, 90]);
  });

  it('makes long silence from one shared block', () => {
    const segs = silenceSegments(RATE * 25, RATE, 2);
    expect(new Set(segs.map((s) => s.block)).size).toBe(1);
    expect(segs.reduce((n, s) => n + s.length, 0)).toBe(RATE * 25);
  });

  it('moves markers with an edit', () => {
    const m = [
      { id: 1, frame: 5, label: 'a' },
      { id: 2, frame: 15, label: 'b' },
      { id: 3, frame: 40, label: 'c' },
    ];
    expect(shiftMarkers(m, 10, 20, 0).map((x) => x.frame)).toEqual([5, 10, 30]);
    expect(shiftMarkers(m, 10, 10, 7).map((x) => x.frame)).toEqual([5, 22, 47]);
  });
});

describe('waveform peaks', () => {
  it('matches the samples at every zoom', () => {
    let seed = 3;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296) * 2 - 1;
    const data = Float32Array.from({ length: 50_000 }, rnd);
    const blocks = blocksFromPlanes([data], RATE);
    // Cut and splice so columns cross segment edges.
    let doc = makeDoc(RATE, 1, blockSegments(blocks));
    doc = remove(doc, 1234, 4321);
    doc = insertAt(doc, 777, slice(doc, 20_000, 25_000));
    const flat = read(doc, 0, doc.length)[0];
    for (const fpp of [1, 3.5, 64, 300, 2048, 9000]) {
      const n = Math.ceil(doc.length / fpp);
      const cols = makeColumns(n);
      columns(doc, 0, 0, fpp, n, cols);
      for (let i = 0; i < n; i += Math.max(1, Math.floor(n / 40))) {
        const a = Math.floor(i * fpp);
        const b = Math.min(doc.length, Math.floor((i + 1) * fpp));
        if (b <= a) continue;
        let lo = Infinity;
        let hi = -Infinity;
        for (let k = a; k < b; k++) {
          lo = Math.min(lo, flat[k]);
          hi = Math.max(hi, flat[k]);
        }
        // Coarse levels may include a little of the neighbouring audio, never less.
        expect(cols.max[i]).toBeGreaterThanOrEqual(hi - 1e-6);
        expect(cols.min[i]).toBeLessThanOrEqual(lo + 1e-6);
        if (fpp < 256) {
          expect(cols.max[i]).toBeCloseTo(hi, 6);
          expect(cols.min[i]).toBeCloseTo(lo, 6);
        }
      }
    }
  });

  it('finds the loudest peak and a level envelope', () => {
    const data = new Float32Array(10_000);
    data[6000] = -0.75;
    const doc = makeDoc(RATE, 1, blockSegments(blocksFromPlanes([data], RATE)));
    expect(peakOf(doc, 0, doc.length)).toBeCloseTo(0.75, 6);
    expect(peakOf(doc, 0, 5000)).toBe(0);
    const env = envelope(doc, 0, doc.length, 100);
    expect(env).toHaveLength(100);
    expect(env[60]).toBeCloseTo(0.75, 6);
    expect(env[59]).toBe(0);
  });
});

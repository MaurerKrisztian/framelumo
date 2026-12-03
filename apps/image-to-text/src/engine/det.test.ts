import { describe, expect, it } from 'vitest';
import { components, dbBoxes, detSize } from './det';
import { quadBounds } from './geometry';

/** A probability map w×h with the given rectangles at `p`. */
function map(w: number, h: number, rects: [number, number, number, number][], p = 0.9) {
  const m = new Float32Array(w * h);
  for (const [x0, y0, x1, y1] of rects) for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) m[y * w + x] = p;
  return m;
}

describe('detSize', () => {
  it('keeps sides multiples of 32 within the limits', () => {
    expect(detSize(1000, 700, 2560)).toEqual({ w: 992, h: 704 });
    expect(detSize(5000, 2500, 2560)).toEqual({ w: 2560, h: 1280 });
    // Tiny pictures are enlarged.
    expect(detSize(200, 20, 2560)).toEqual({ w: 640, h: 64 });
    const big = detSize(9000, 9000, 9000, 4_000_000);
    expect(big.w * big.h).toBeLessThanOrEqual(4_100_000);
  });
});

describe('components', () => {
  it('finds separate regions', () => {
    const m = map(100, 50, [
      [5, 5, 40, 15],
      [50, 5, 95, 15],
      [5, 30, 95, 40],
    ]);
    expect(components(m, 100, 50, 0.3)).toHaveLength(3);
  });

  it('joins diagonal neighbours', () => {
    const m = map(10, 10, [
      [0, 0, 2, 2],
      [2, 2, 4, 4],
    ]);
    expect(components(m, 10, 10, 0.3)).toHaveLength(1);
  });
});

describe('dbBoxes', () => {
  it('grows the shrunken text regions back and scales them to the picture', () => {
    const m = map(200, 100, [
      [20, 20, 180, 30],
      [20, 60, 100, 70],
    ]);
    const boxes = dbBoxes(m, 200, 100, 400, 200, { thresh: 0.3, boxThresh: 0.5, unclipRatio: 1.5 });
    expect(boxes).toHaveLength(2);
    const b = quadBounds(boxes[0].quad);
    // Grown by area × ratio / perimeter on each side (about 6.8 map pixels here), then doubled.
    expect(b.x0).toBeLessThan(40);
    expect(b.x1).toBeGreaterThan(358);
    expect(b.y0).toBeLessThan(40);
    expect(b.y1).toBeGreaterThan(58);
    expect(boxes[0].score).toBeCloseTo(0.9);
  });

  it('drops faint and tiny regions', () => {
    const faint = map(100, 50, [[10, 10, 90, 20]], 0.35);
    expect(dbBoxes(faint, 100, 50, 100, 50, { thresh: 0.3, boxThresh: 0.5, unclipRatio: 1.5 })).toHaveLength(0);
    const tiny = map(100, 50, [[10, 10, 12, 12]]);
    expect(dbBoxes(tiny, 100, 50, 100, 50, { thresh: 0.3, boxThresh: 0.5, unclipRatio: 1.5 })).toHaveLength(0);
  });
});

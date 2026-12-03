import { describe, expect, it } from 'vitest';
import { convexHull, flipQuad, minAreaRect, orderCorners, quadAngle, quadSize, quarterQuad, rectCorners, rotatePoint, squareToQuad, turnPoint, unturnPoint, type Point, type Quad, type Turn } from './geometry';

const close = (a: Point, b: Point, eps = 1e-6) => {
  expect(a[0]).toBeCloseTo(b[0], -Math.log10(eps));
  expect(a[1]).toBeCloseTo(b[1], -Math.log10(eps));
};

describe('convexHull', () => {
  it('drops inner points', () => {
    const hull = convexHull([
      [0, 0],
      [4, 0],
      [4, 3],
      [0, 3],
      [2, 1],
      [1, 2],
    ]);
    expect(hull).toHaveLength(4);
    expect(hull).not.toContainEqual([2, 1]);
  });
});

describe('minAreaRect', () => {
  it('fits an upright box', () => {
    const r = minAreaRect([
      [10, 20],
      [110, 20],
      [110, 50],
      [10, 50],
      [60, 35],
    ]);
    expect(r.cx).toBeCloseTo(60);
    expect(r.cy).toBeCloseTo(35);
    expect(Math.max(r.w, r.h)).toBeCloseTo(100);
    expect(Math.min(r.w, r.h)).toBeCloseTo(30);
  });

  it('fits a slanted box', () => {
    // A 100×20 box turned by 30°.
    const a = Math.PI / 6;
    const corners: Point[] = [
      [0, 0],
      [100, 0],
      [100, 20],
      [0, 20],
    ].map(([x, y]) => rotatePoint([x, y], a));
    const r = minAreaRect(corners);
    expect(Math.max(r.w, r.h)).toBeCloseTo(100);
    expect(Math.min(r.w, r.h)).toBeCloseTo(20);
    const q = orderCorners(rectCorners(r));
    expect(quadSize(q).w).toBeCloseTo(100);
    expect(quadSize(q).h).toBeCloseTo(20);
    expect(quadAngle(q)).toBeCloseTo(a);
  });
});

describe('orderCorners', () => {
  it('orders top-left, top-right, bottom-right, bottom-left', () => {
    expect(
      orderCorners([
        [10, 50],
        [110, 20],
        [10, 20],
        [110, 50],
      ]),
    ).toEqual([
      [10, 20],
      [110, 20],
      [110, 50],
      [10, 50],
    ]);
  });
});

describe('quads', () => {
  const q: Quad = [
    [0, 0],
    [100, 0],
    [100, 20],
    [0, 20],
  ];

  it('flips and turns a quarter', () => {
    expect(flipQuad(q)[0]).toEqual([100, 20]);
    expect(quadAngle(flipQuad(q))).toBeCloseTo(Math.PI);
    const t = quarterQuad(q);
    expect(t[0]).toEqual([100, 0]);
    expect(quadAngle(t)).toBeCloseTo(Math.PI / 2);
    expect(quadSize(t)).toEqual({ w: 20, h: 100 });
  });

  it('maps the unit square onto the quad', () => {
    const f = squareToQuad([
      [10, 10],
      [110, 20],
      [100, 60],
      [0, 50],
    ]);
    close(f(0, 0), [10, 10]);
    close(f(1, 0), [110, 20]);
    close(f(1, 1), [100, 60]);
    close(f(0, 1), [0, 50]);
    close(f(0.5, 0.5), [55, 35]);
  });
});

describe('turns', () => {
  const W = 300;
  const H = 200;
  it.each([0, 90, 180, 270] as Turn[])('undoes a %i° turn', (turn) => {
    for (const p of [
      [0, 0],
      [300, 0],
      [12.5, 170],
      [299, 199],
    ] as Point[]) {
      close(unturnPoint(turnPoint(p, turn, W, H), turn, W, H), p);
    }
  });

  it('turns clockwise', () => {
    // The top-left corner goes to the top-right; the turned picture is H wide.
    expect(turnPoint([0, 0], 90, W, H)).toEqual([200, 0]);
    expect(turnPoint([0, 0], 180, W, H)).toEqual([300, 200]);
    expect(turnPoint([0, 0], 270, W, H)).toEqual([0, 300]);
  });
});

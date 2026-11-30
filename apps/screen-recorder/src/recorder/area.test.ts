import { describe, expect, it } from 'vitest';
import { areaFromPoints, areaPixels, clampArea, dragArea, fitAspect, isRect, nudgeArea, MIN_SIZE, type Rect } from './area';

const screen = { width: 1920, height: 1080 };
const px = (r: Rect) => ({ x: r.x * 1920, y: r.y * 1080, w: r.w * 1920, h: r.h * 1080 });
const ratio = (r: Rect) => (r.w * 1920) / (r.h * 1080);

describe('drawing an area', () => {
  it('spans the two points in either direction', () => {
    const a = areaFromPoints({ x: 0.5, y: 0.5 }, { x: 0.25, y: 0.1 }, screen, null)!;
    expect(a.x).toBeCloseTo(0.25);
    expect(a.y).toBeCloseTo(0.1);
    expect(a.w).toBeCloseTo(0.25);
    expect(a.h).toBeCloseTo(0.4);
  });

  it('treats a tiny drag as a click', () => {
    expect(areaFromPoints({ x: 0.5, y: 0.5 }, { x: 0.501, y: 0.502 }, screen, null)).toBeNull();
  });

  it('keeps a fixed shape and stays inside the frame', () => {
    const a = areaFromPoints({ x: 0.6, y: 0.2 }, { x: 1, y: 0.3 }, screen, 9 / 16)!;
    expect(ratio(a)).toBeCloseTo(9 / 16);
    expect(a.y + a.h).toBeLessThanOrEqual(1.000001);
    expect(a.x + a.w).toBeLessThanOrEqual(1.000001);
  });
});

describe('moving and resizing', () => {
  const start: Rect = { x: 0.25, y: 0.25, w: 0.5, h: 0.5 };

  it('moves without leaving the frame', () => {
    expect(dragArea(start, 'move', 0.9, -0.9, screen, null)).toEqual({ x: 0.5, y: 0, w: 0.5, h: 0.5 });
  });

  it('resizes from an edge and enforces a minimum size', () => {
    const wider = dragArea(start, 'e', 0.1, 0, screen, null);
    expect(wider.w).toBeCloseTo(0.6);
    expect(wider.x).toBeCloseTo(0.25);
    const tiny = dragArea(start, 'w', 0.9, 0, screen, null);
    expect(px(tiny).w).toBeCloseTo(MIN_SIZE);
  });

  it('keeps the aspect ratio when dragging a corner or an edge', () => {
    const r1 = dragArea(start, 'se', 0.1, 0.02, screen, 16 / 9);
    expect(ratio(r1)).toBeCloseTo(16 / 9);
    expect(r1.x).toBeCloseTo(0.25);
    expect(r1.y).toBeCloseTo(0.25);
    const r2 = dragArea(start, 'n', 0, -0.1, screen, 1);
    expect(ratio(r2)).toBeCloseTo(1);
    expect(r2.y + r2.h).toBeCloseTo(0.75);
  });

  it('never grows past the frame with a fixed shape', () => {
    const r = dragArea({ x: 0, y: 0, w: 0.5, h: 0.5 }, 'se', 2, 2, screen, 16 / 9);
    expect(r.w).toBeLessThanOrEqual(1.000001);
    expect(r.h).toBeLessThanOrEqual(1.000001);
    expect(ratio(r)).toBeCloseTo(16 / 9);
  });
});

describe('helpers', () => {
  it('reshapes to an aspect ratio around the same centre', () => {
    const start: Rect = { x: 0.2, y: 0.2, w: 0.4, h: 0.4 };
    const r = fitAspect(start, 9 / 16, screen);
    expect(ratio(r)).toBeCloseTo(9 / 16);
    expect(r.x + r.w / 2).toBeCloseTo(0.4);
    expect(r.y + r.h / 2).toBeCloseTo(0.4);
  });

  it('clamps, measures and validates areas', () => {
    expect(clampArea({ x: 0.9, y: 0.9, w: 0.5, h: 0.5 }, screen)).toEqual({ x: 0.5, y: 0.5, w: 0.5, h: 0.5 });
    expect(areaPixels({ x: 0, y: 0, w: 0.5, h: 0.5 }, { width: 1365, height: 767 })).toEqual({ width: 682, height: 384 });
    expect(nudgeArea({ x: 0.9, y: 0, w: 0.2, h: 0.2 }, 0.1, -0.1)).toEqual({ x: 0.8, y: 0, w: 0.2, h: 0.2 });
    expect(isRect({ x: 0, y: 0, w: 1, h: 1 })).toBe(true);
    expect(isRect({ x: 0.5, y: 0, w: 0.6, h: 1 })).toBe(false);
    expect(isRect(null)).toBe(false);
  });
});

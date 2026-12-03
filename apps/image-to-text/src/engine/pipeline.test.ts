import { describe, expect, it } from 'vitest';
import { quadBounds } from './geometry';
import { readPage, type Models } from './pipeline';
import type { Raster } from './raster';
import { ctcLabels } from './rec';

/** A white picture with dark bars standing in for lines of text. */
function picture(width: number, height: number, bars: [number, number, number, number][]): Raster {
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (const [x0, y0, x1, y1] of bars) {
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * width + x) * 4;
        data[i] = data[i + 1] = data[i + 2] = 0;
      }
    }
  }
  return { width, height, data };
}

/**
 * Stand-ins for the models: "text" is wherever the picture is dark, and every dark stretch along a
 * line reads as an "a". Enough to check the steps between the models and the geometry.
 */
const models = (orientation?: number[]): Models => ({
  async det(input, w, h) {
    const out = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) out[i] = input[i] < 0 ? 0.95 : 0;
    return out;
  },
  async rec(input, n, w) {
    const steps = Math.floor(w / 8);
    const classes = 3;
    const data = new Float32Array(n * steps * classes);
    const plane = 48 * w;
    for (let k = 0; k < n; k++) {
      for (let t = 0; t < steps; t++) {
        let dark = false;
        for (let y = 0; y < 48 && !dark; y++) for (let x = t * 8; x < t * 8 + 8; x++) if (input[k * 3 * plane + y * w + x] < -0.5) dark = true;
        const o = (k * steps + t) * classes;
        if (dark) data[o + 1] = 0.95;
        else data[o] = 1;
      }
    }
    return { data, steps, classes };
  },
  docOrientation: orientation ? async () => Float32Array.from(orientation) : undefined,
});

const options = { det: { thresh: 0.3, boxThresh: 0.5, unclipRatio: 1.5 }, maxSide: 2560, labels: ctcLabels(['a']) };

describe('readPage', () => {
  it('finds and reads the lines in order', async () => {
    const r = picture(200, 100, [
      [20, 60, 100, 70],
      [20, 20, 180, 30],
    ]);
    const steps: string[] = [];
    const page = await readPage(r, models(), { ...options, onProgress: (p) => steps.push(p.step) });
    expect(page.turn).toBe(0);
    expect(page.lines.map((l) => l.text)).toEqual(['a', 'a']);
    const first = quadBounds(page.lines[0].quad);
    expect(first.x0).toBeLessThanOrEqual(20);
    expect(first.x1).toBeGreaterThanOrEqual(180);
    expect(first.y0).toBeLessThanOrEqual(20);
    expect(first.y1).toBeLessThan(45);
    expect(quadBounds(page.lines[1].quad).y0).toBeGreaterThan(45);
    expect(page.paragraphs.flatMap((p) => p.rows.flatMap((row) => row.lines))).toEqual([0, 1]);
    expect(steps).toEqual(['detect', 'read', 'read']);
  });

  it('turns a sideways page upright to read it, and gives boxes on the page as it is', async () => {
    // The page above, turned a quarter clockwise: its lines run top to bottom, the first on the right.
    const r = picture(100, 200, [
      [70, 20, 80, 180],
      [30, 20, 40, 100],
    ]);
    const page = await readPage(r, models([0.02, 0.9, 0.04, 0.04]), options);
    expect(page.turn).toBe(270);
    expect(page.lines).toHaveLength(2);
    const first = quadBounds(page.lines[0].quad);
    expect(first.x0).toBeGreaterThan(55);
    expect(first.y1).toBeGreaterThanOrEqual(180);
    const second = quadBounds(page.lines[1].quad);
    expect(second.x1).toBeLessThan(55);
    expect(second.y1).toBeLessThan(130);
    // The boxes still run along the text: down the page.
    const [a, b] = page.lines[0].quad;
    expect(b[1] - a[1]).toBeGreaterThan(100);
  });

  it('stops when asked', async () => {
    const c = new AbortController();
    c.abort();
    await expect(readPage(picture(100, 50, [[10, 10, 90, 20]]), models(), { ...options, signal: c.signal })).rejects.toThrow(/Stopped/);
  });
});

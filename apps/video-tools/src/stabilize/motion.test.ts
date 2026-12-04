import { describe, expect, it } from 'vitest';
import { fitSimilarity, MotionEstimator, ransacSimilarity } from './motion';

const W = 480;
const H = 270;

/** Small deterministic random generator, so every run sees the same pictures. */
function random(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A big "scene" full of edges and corners (overlapping boxes on a soft gradient). */
function scene(w: number, h: number, seed = 7): Float32Array {
  const rng = random(seed);
  const img = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) img[y * w + x] = 60 + 60 * Math.sin(x / 37) * Math.cos(y / 29);
  for (let k = 0; k < 900; k++) {
    const bw = 4 + rng() * 40;
    const bh = 4 + rng() * 40;
    const x0 = Math.floor(rng() * (w - bw));
    const y0 = Math.floor(rng() * (h - bh));
    const v = rng() * 255;
    for (let y = y0; y < y0 + bh; y++) for (let x = x0; x < x0 + bw; x++) img[y * w + x] = v;
  }
  return img;
}

const SW = 1000;
const SH = 700;
const SCENE = scene(SW, SH);

function sample(img: Float32Array, w: number, h: number, x: number, y: number): number {
  const ix = Math.max(0, Math.min(w - 2, Math.floor(x)));
  const iy = Math.max(0, Math.min(h - 2, Math.floor(y)));
  const fx = Math.min(1, Math.max(0, x - ix));
  const fy = Math.min(1, Math.max(0, y - iy));
  const i = iy * w + ix;
  return (1 - fx) * (1 - fy) * img[i] + fx * (1 - fy) * img[i + 1] + (1 - fx) * fy * img[i + w] + fx * fy * img[i + w + 1];
}

interface Move {
  x: number;
  y: number;
  angle: number;
  scale: number;
}

/**
 * A W×H frame of the scene seen by a camera whose picture has moved by `m` (about the frame's
 * centre) since the reference view. Optionally a box of another texture moves on its own.
 */
function frame(m: Move, object?: { x: number; y: number; size: number }): Float32Array {
  const out = new Float32Array(W * H);
  const c = Math.cos(m.angle);
  const s = Math.sin(m.angle);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      // Undo the move: q = s·R·p + t  →  p = R⁻¹(q − t)/s.
      const qx = x - W / 2 - m.x;
      const qy = y - H / 2 - m.y;
      const px = (c * qx + s * qy) / m.scale;
      const py = (-s * qx + c * qy) / m.scale;
      let v = sample(SCENE, SW, SH, px + SW / 2, py + SH / 2);
      if (object && x >= object.x && x < object.x + object.size && y >= object.y && y < object.y + object.size) {
        v = sample(SCENE, SW, SH, x - object.x + 20, y - object.y + 20);
      }
      out[y * W + x] = v;
    }
  }
  return out;
}

const still: Move = { x: 0, y: 0, angle: 0, scale: 1 };

function measure(a: Float32Array, b: Float32Array) {
  const est = new MotionEstimator(W, H);
  expect(est.push(a)).toBeNull();
  const m = est.push(b)!;
  expect(m).not.toBeNull();
  return m;
}

describe('MotionEstimator', () => {
  it('measures a shift to a fraction of a pixel', () => {
    const m = measure(frame(still), frame({ ...still, x: 5.3, y: -2.7 }));
    expect(m.ok).toBe(true);
    expect(m.dx * W).toBeCloseTo(5.3, 1);
    expect(m.dy * W).toBeCloseTo(-2.7, 1);
    expect(Math.abs(m.da)).toBeLessThan(0.001);
    expect(Math.abs(m.ds)).toBeLessThan(0.002);
    expect(m.inliers).toBeGreaterThan(60);
  });

  it('measures a turn and a zoom', () => {
    const m = measure(frame(still), frame({ x: 3, y: 1.5, angle: 0.02, scale: 1.015 }));
    expect(m.ok).toBe(true);
    expect(m.da).toBeCloseTo(0.02, 3);
    expect(Math.exp(m.ds)).toBeCloseTo(1.015, 3);
    expect(m.dx * W).toBeCloseTo(3, 0);
    expect(m.dy * W).toBeCloseTo(1.5, 0);
  });

  it('follows big jumps (the image pyramid)', () => {
    const m = measure(frame(still), frame({ ...still, x: -38, y: 21 }));
    expect(m.ok).toBe(true);
    expect(m.dx * W).toBeCloseTo(-38, 0);
    expect(m.dy * W).toBeCloseTo(21, 0);
  });

  it('ignores something moving through the shot', () => {
    // A box covering about a fifth of the picture moves 25 px while the camera moves 4 px.
    const m = measure(frame(still, { x: 150, y: 60, size: 130 }), frame({ ...still, x: 4, y: 0 }, { x: 175, y: 60, size: 130 }));
    expect(m.ok).toBe(true);
    expect(m.dx * W).toBeCloseTo(4, 0);
    expect(Math.abs(m.dy * W)).toBeLessThan(0.3);
  });

  it('reports frames it cannot measure', () => {
    const flat = new Float32Array(W * H).fill(128);
    const m = measure(flat, flat);
    expect(m.ok).toBe(false);
    expect(m.dx).toBe(0);
  });

  it('keeps measuring frame after frame', () => {
    const est = new MotionEstimator(W, H);
    const moves = [0, 2, 5, 3, -1].map((x, i) => ({ ...still, x, y: i }));
    est.push(frame(moves[0]));
    for (let i = 1; i < moves.length; i++) {
      const m = est.push(frame(moves[i]))!;
      expect(m.dx * W).toBeCloseTo(moves[i].x - moves[i - 1].x, 1);
      expect(m.dy * W).toBeCloseTo(1, 1);
    }
  });
});

describe('similarity fitting', () => {
  it('recovers an exact similarity by least squares', () => {
    const n = 20;
    const rng = random(3);
    const p = new Float32Array(2 * n);
    const q = new Float32Array(2 * n);
    const [a, b, tx, ty] = [0.99, 0.03, 4, -7];
    for (let i = 0; i < n; i++) {
      p[2 * i] = rng() * 400 - 200;
      p[2 * i + 1] = rng() * 200 - 100;
      q[2 * i] = a * p[2 * i] - b * p[2 * i + 1] + tx;
      q[2 * i + 1] = b * p[2 * i] + a * p[2 * i + 1] + ty;
    }
    const m = fitSimilarity(p, q, n)!;
    expect(m.a).toBeCloseTo(a, 4);
    expect(m.b).toBeCloseTo(b, 4);
    expect(m.tx).toBeCloseTo(tx, 2);
    expect(m.ty).toBeCloseTo(ty, 2);
  });

  it('RANSAC ignores the outliers', () => {
    const n = 100;
    const rng = random(5);
    const p = new Float32Array(2 * n);
    const q = new Float32Array(2 * n);
    for (let i = 0; i < n; i++) {
      p[2 * i] = rng() * 400 - 200;
      p[2 * i + 1] = rng() * 200 - 100;
      const outlier = i % 3 === 0;
      q[2 * i] = p[2 * i] + 6 + (outlier ? 30 + rng() * 20 : (rng() - 0.5) * 0.4);
      q[2 * i + 1] = p[2 * i + 1] - 2 + (outlier ? -20 : (rng() - 0.5) * 0.4);
    }
    const r = ransacSimilarity(p, q, n, 1.5)!;
    expect(r.inliers).toBeGreaterThanOrEqual(66);
    expect(r.model.tx).toBeCloseTo(6, 0);
    expect(r.model.ty).toBeCloseTo(-2, 0);
  });
});

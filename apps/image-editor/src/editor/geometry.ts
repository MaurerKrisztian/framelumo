/**
 * Geometry of an edit. Three coordinate spaces:
 *
 * - source: pixels of the opened image (already turned upright from its EXIF orientation),
 * - image: the source after quarter turns, flips and straightening (same size as the turned
 *   source; straightening rotates the picture inside it about the centre). Layers and the crop
 *   rectangle live here, so they stay on the same content when the crop changes,
 * - output: the crop rectangle, scaled to the export size.
 *
 * Affine transforms use the canvas convention: [a, b, c, d, e, f] maps (x, y) to
 * (a·x + c·y + e, b·x + d·y + f).
 */

export type Affine = [number, number, number, number, number, number];
export type Turns = 0 | 1 | 2 | 3;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Geometry {
  /** Quarter turns clockwise. */
  turns: Turns;
  flipX: boolean;
  flipY: boolean;
  /** Straightening, in degrees (−45…45), clockwise. */
  angle: number;
  /** The visible part, in image space. */
  crop: Rect;
}

export const IDENTITY: Affine = [1, 0, 0, 1, 0, 0];

/** `m` after `n`: the transform that applies `n` first, then `m`. */
export function multiply(m: Affine, n: Affine): Affine {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

export function invert(m: Affine): Affine {
  const det = m[0] * m[3] - m[1] * m[2];
  if (Math.abs(det) < 1e-12) return [...IDENTITY];
  const id = 1 / det;
  return [m[3] * id, -m[1] * id, -m[2] * id, m[0] * id, (m[2] * m[5] - m[3] * m[4]) * id, (m[1] * m[4] - m[0] * m[5]) * id];
}

export function apply(m: Affine, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

export const translate = (x: number, y: number): Affine => [1, 0, 0, 1, x, y];
export const scale = (sx: number, sy = sx): Affine => [sx, 0, 0, sy, 0, 0];
export function rotate(rad: number): Affine {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [c, s, -s, c, 0, 0];
}

/** Composes transforms, applied right to left: `chain(a, b, c)` applies c, then b, then a. */
export function chain(...ms: Affine[]): Affine {
  return ms.reduce((acc, m) => multiply(acc, m), [...IDENTITY] as Affine);
}

export const DEG = Math.PI / 180;

/** Size of the image space (the source after quarter turns). */
export function orientedSize(srcW: number, srcH: number, turns: Turns): { w: number; h: number } {
  return turns % 2 ? { w: srcH, h: srcW } : { w: srcW, h: srcH };
}

/** Source pixels → image space. */
export function sourceToImage(srcW: number, srcH: number, g: Pick<Geometry, 'turns' | 'flipX' | 'flipY' | 'angle'>): Affine {
  const turn: Affine = g.turns === 1 ? [0, 1, -1, 0, srcH, 0] : g.turns === 2 ? [-1, 0, 0, -1, srcW, srcH] : g.turns === 3 ? [0, -1, 1, 0, 0, srcW] : [...IDENTITY];
  const { w, h } = orientedSize(srcW, srcH, g.turns);
  const flip: Affine = [g.flipX ? -1 : 1, 0, 0, g.flipY ? -1 : 1, g.flipX ? w : 0, g.flipY ? h : 0];
  const straighten = chain(translate(w / 2, h / 2), rotate(g.angle * DEG), translate(-w / 2, -h / 2));
  return chain(straighten, flip, turn);
}

/** Image space → source pixels. */
export const imageToSource = (srcW: number, srcH: number, g: Pick<Geometry, 'turns' | 'flipX' | 'flipY' | 'angle'>): Affine => invert(sourceToImage(srcW, srcH, g));

/** Image space → output pixels, for an output of `outW`×`outH` showing `crop`. */
export function imageToOutput(crop: Rect, outW: number, outH: number): Affine {
  return chain(scale(outW / crop.w, outH / crop.h), translate(-crop.x, -crop.y));
}

// ---------------------------------------------------------------------------
// Keeping the crop on the picture
// ---------------------------------------------------------------------------

const EPS = 0.01;

/** True when the rectangle (image space) shows only the picture, no empty corners from straightening. */
export function rectInside(r: Rect, w: number, h: number, angle: number): boolean {
  if (r.w <= 0 || r.h <= 0) return false;
  const back = chain(translate(w / 2, h / 2), rotate(-angle * DEG), translate(-w / 2, -h / 2));
  for (const [x, y] of [
    [r.x, r.y],
    [r.x + r.w, r.y],
    [r.x, r.y + r.h],
    [r.x + r.w, r.y + r.h],
  ]) {
    const [u, v] = apply(back, x, y);
    if (u < -EPS || v < -EPS || u > w + EPS || v > h + EPS) return false;
  }
  return true;
}

/**
 * The largest rectangle with the aspect `aspect` (w/h) centred on (cx, cy) that fits on the
 * straightened picture. The centre is moved towards the middle if needed.
 */
export function largestRect(w: number, h: number, angle: number, aspect: number, cx = w / 2, cy = h / 2): Rect {
  const fits = (s: number, x: number, y: number) => rectInside({ x: x - (s * aspect) / 2, y: y - s / 2, w: s * aspect, h: s }, w, h, angle);
  const maxH = Math.min(h, w / aspect);
  // Pull the centre towards the middle until a tiny rectangle fits there.
  let x = cx;
  let y = cy;
  for (let i = 0; i < 20 && !fits(Math.max(1, maxH * 0.01), x, y); i++) {
    x = (x + w / 2) / 2;
    y = (y + h / 2) / 2;
  }
  if (!fits(Math.max(1, maxH * 0.01), x, y)) {
    x = w / 2;
    y = h / 2;
  }
  let lo = 0;
  let hi = maxH;
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    if (fits(mid, x, y)) lo = mid;
    else hi = mid;
  }
  const s = Math.max(1, lo);
  return { x: x - (s * aspect) / 2, y: y - s / 2, w: s * aspect, h: s };
}

/**
 * Moves from a valid rectangle towards `next` as far as the picture allows (for dragging crop
 * handles: the rectangle stops at the edge instead of jumping).
 */
export function constrainRect(prev: Rect, next: Rect, w: number, h: number, angle: number): Rect {
  if (rectInside(next, w, h, angle)) return next;
  if (!rectInside(prev, w, h, angle)) return prev;
  const lerp = (t: number): Rect => ({ x: prev.x + (next.x - prev.x) * t, y: prev.y + (next.y - prev.y) * t, w: prev.w + (next.w - prev.w) * t, h: prev.h + (next.h - prev.h) * t });
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (rectInside(lerp(mid), w, h, angle)) lo = mid;
    else hi = mid;
  }
  return lerp(lo);
}

/** Scales a crop down about its centre until it fits on the straightened picture. */
export function fitCrop(r: Rect, w: number, h: number, angle: number): Rect {
  if (rectInside(r, w, h, angle)) return r;
  const best = largestRect(w, h, angle, r.w / r.h, r.x + r.w / 2, r.y + r.h / 2);
  return best.w < r.w ? best : r;
}

export const roundRect = (r: Rect): Rect => {
  const x = Math.round(r.x);
  const y = Math.round(r.y);
  return { x, y, w: Math.max(1, Math.round(r.x + r.w) - x), h: Math.max(1, Math.round(r.y + r.h) - y) };
};

// ---------------------------------------------------------------------------
// Rotated boxes (layers)
// ---------------------------------------------------------------------------

/** Corners of a box of `w`×`h` centred at (x, y) and rotated by `rotation` degrees. */
export function boxCorners(x: number, y: number, w: number, h: number, rotation: number): [number, number][] {
  const m = chain(translate(x, y), rotate(rotation * DEG));
  return [
    apply(m, -w / 2, -h / 2),
    apply(m, w / 2, -h / 2),
    apply(m, w / 2, h / 2),
    apply(m, -w / 2, h / 2),
  ];
}

/** True when (px, py) is inside the rotated box (with `pad` extra on every side). */
export function inBox(px: number, py: number, x: number, y: number, w: number, h: number, rotation: number, pad = 0): boolean {
  const [u, v] = apply(rotate(-rotation * DEG), px - x, py - y);
  return Math.abs(u) <= w / 2 + pad && Math.abs(v) <= h / 2 + pad;
}

/** Axis-aligned bounds of points. */
export function bounds(points: [number, number][]): Rect {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const [x, y] of points) {
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

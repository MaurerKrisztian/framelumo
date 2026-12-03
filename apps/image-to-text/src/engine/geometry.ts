/**
 * Geometry for the OCR engine: convex hulls, minimum-area rectangles (what OpenCV's minAreaRect
 * gives PaddleOCR), quadrilaterals and the turns between a picture and its upright copy. Plain
 * functions on numbers, so they run in the worker and in tests alike.
 */

export type Point = [number, number];

/**
 * A text line's box: top-left, top-right, bottom-right, bottom-left as the text is read (the
 * first edge runs along the text, the last one down from its start). On a photo of a page these
 * are the corners of a turned rectangle; they may slant a little after clipping at the edges.
 */
export type Quad = [Point, Point, Point, Point];

export interface Rect {
  cx: number;
  cy: number;
  /** Side lengths: `w` runs along `angle`, `h` across it. */
  w: number;
  h: number;
  /** Direction of the `w` side, in radians. */
  angle: number;
}

const cross = (o: Point, a: Point, b: Point) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

/** Convex hull (Andrew's monotone chain), counter-clockwise in y-down coordinates' terms of the math. */
export function convexHull(points: Point[]): Point[] {
  if (points.length < 3) return points.slice();
  const p = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const lower: Point[] = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper: Point[] = [];
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

/** The smallest rectangle around the points (rotating calipers over the hull's edges). */
export function minAreaRect(points: Point[]): Rect {
  const hull = convexHull(points);
  if (hull.length === 0) return { cx: 0, cy: 0, w: 0, h: 0, angle: 0 };
  if (hull.length === 1) return { cx: hull[0][0], cy: hull[0][1], w: 0, h: 0, angle: 0 };
  let best: Rect | null = null;
  let bestArea = Infinity;
  const n = hull.length;
  for (let i = 0; i < n; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % n];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len === 0) continue;
    const ux = (b[0] - a[0]) / len;
    const uy = (b[1] - a[1]) / len;
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (const q of hull) {
      const u = q[0] * ux + q[1] * uy;
      const v = -q[0] * uy + q[1] * ux;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    const area = (maxU - minU) * (maxV - minV);
    if (area < bestArea - 1e-9) {
      bestArea = area;
      const mu = (minU + maxU) / 2;
      const mv = (minV + maxV) / 2;
      best = { cx: mu * ux - mv * uy, cy: mu * uy + mv * ux, w: maxU - minU, h: maxV - minV, angle: Math.atan2(uy, ux) };
    }
  }
  return best ?? { cx: hull[0][0], cy: hull[0][1], w: 0, h: 0, angle: 0 };
}

/** The four corners of a rectangle, in no particular order. */
export function rectCorners(r: Rect): Point[] {
  const ux = Math.cos(r.angle);
  const uy = Math.sin(r.angle);
  const hw = r.w / 2;
  const hh = r.h / 2;
  return [
    [r.cx - ux * hw + uy * hh, r.cy - uy * hw - ux * hh],
    [r.cx + ux * hw + uy * hh, r.cy + uy * hw - ux * hh],
    [r.cx + ux * hw - uy * hh, r.cy + uy * hw + ux * hh],
    [r.cx - ux * hw - uy * hh, r.cy - uy * hw + ux * hh],
  ];
}

/**
 * Orders four corners as PaddleOCR does (`get_mini_boxes`): of the two leftmost, the higher one
 * is top-left; of the two rightmost, the higher one is top-right.
 */
export function orderCorners(pts: Point[]): Quad {
  const p = pts.slice().sort((a, b) => a[0] - b[0]);
  const [tl, bl] = p[1][1] > p[0][1] ? [p[0], p[1]] : [p[1], p[0]];
  const [tr, br] = p[3][1] > p[2][1] ? [p[2], p[3]] : [p[3], p[2]];
  return [tl, tr, br, bl];
}

export const dist = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Width (along the text) and height of a box, as PaddleOCR measures a crop. */
export function quadSize(q: Quad): { w: number; h: number } {
  return { w: Math.max(dist(q[0], q[1]), dist(q[3], q[2])), h: Math.max(dist(q[0], q[3]), dist(q[1], q[2])) };
}

/** Axis-aligned bounds of a box. */
export function quadBounds(q: Quad): { x0: number; y0: number; x1: number; y1: number } {
  const xs = q.map((p) => p[0]);
  const ys = q.map((p) => p[1]);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

/** The same box read the other way round (the text was upside down). */
export const flipQuad = (q: Quad): Quad => [q[2], q[3], q[0], q[1]];

/** The box turned a quarter so its long side runs along the text (tall crops are read sideways). */
export const quarterQuad = (q: Quad): Quad => [q[1], q[2], q[3], q[0]];

/** Direction of the text in a box, in radians (0 = left to right). */
export const quadAngle = (q: Quad) => Math.atan2(q[1][1] - q[0][1] + (q[2][1] - q[3][1]), q[1][0] - q[0][0] + (q[2][0] - q[3][0]));

/**
 * Maps (u, v) in the unit square to the quad (u along the text, v down), as a projective map,
 * so boxes that slant after clipping are still followed exactly.
 */
export function squareToQuad(q: Quad): (u: number, v: number) => Point {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = q;
  const dx1 = x1 - x2;
  const dx2 = x3 - x2;
  const dx3 = x0 - x1 + x2 - x3;
  const dy1 = y1 - y2;
  const dy2 = y3 - y2;
  const dy3 = y0 - y1 + y2 - y3;
  let a13 = 0;
  let a23 = 0;
  if (Math.abs(dx3) > 1e-9 || Math.abs(dy3) > 1e-9) {
    const den = dx1 * dy2 - dx2 * dy1;
    if (Math.abs(den) > 1e-12) {
      a13 = (dx3 * dy2 - dx2 * dy3) / den;
      a23 = (dx1 * dy3 - dx3 * dy1) / den;
    }
  }
  const a11 = x1 - x0 + a13 * x1;
  const a21 = x3 - x0 + a23 * x3;
  const a12 = y1 - y0 + a13 * y1;
  const a22 = y3 - y0 + a23 * y3;
  return (u, v) => {
    const w = a13 * u + a23 * v + 1;
    return [(a11 * u + a21 * v + x0) / w, (a12 * u + a22 * v + y0) / w];
  };
}

/** Turns of a picture, clockwise: what `rotateRaster` applies. */
export type Turn = 0 | 90 | 180 | 270;

/**
 * Where a point of a picture `w`×`h` lands once the picture is turned `turn` degrees clockwise.
 */
export function turnPoint(p: Point, turn: Turn, w: number, h: number): Point {
  const [x, y] = p;
  switch (turn) {
    case 90:
      return [h - y, x];
    case 180:
      return [w - x, h - y];
    case 270:
      return [y, w - x];
    default:
      return [x, y];
  }
}

/** Where a point of the turned picture came from in the original (`w`×`h` is the original's size). */
export function unturnPoint(p: Point, turn: Turn, w: number, h: number): Point {
  const [x, y] = p;
  switch (turn) {
    case 90:
      return [y, h - x];
    case 180:
      return [w - x, h - y];
    case 270:
      return [w - y, x];
    default:
      return [x, y];
  }
}

export const turnQuad = (q: Quad, turn: Turn, w: number, h: number): Quad => q.map((p) => turnPoint(p, turn, w, h)) as Quad;
export const unturnQuad = (q: Quad, turn: Turn, w: number, h: number): Quad => q.map((p) => unturnPoint(p, turn, w, h)) as Quad;

/** Rotates a point around the origin by `angle` radians. */
export function rotatePoint(p: Point, angle: number): Point {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return [p[0] * c - p[1] * s, p[0] * s + p[1] * c];
}

export function median(values: number[]): number {
  if (!values.length) return 0;
  const v = values.slice().sort((a, b) => a - b);
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

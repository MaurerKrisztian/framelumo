/**
 * Text detection (PP-OCR's DB model): the size the picture is resized to, and the step that turns
 * the model's text-probability map into one box per line of text. Ported from PaddleOCR's
 * DBPostProcess (findContours → minAreaRect → score → unclip), with connected components standing
 * in for OpenCV's contours.
 */
import { minAreaRect, orderCorners, rectCorners, type Point, type Quad } from './geometry';

export interface DetOptions {
  /** Probability above which a pixel counts as text. */
  thresh: number;
  /** Mean probability a box needs to be kept. */
  boxThresh: number;
  /** How far boxes are grown back out (the model predicts shrunken text regions). */
  unclipRatio: number;
  maxCandidates?: number;
}

export interface DetBox {
  /** Corners in the picture's pixels: top-left, top-right, bottom-right, bottom-left. */
  quad: Quad;
  score: number;
}

/**
 * The size the picture is resized to for detection: both sides multiples of 32, the long side at
 * most `maxSide`, and tiny pictures enlarged so the short side is at least 64 pixels.
 */
export function detSize(width: number, height: number, maxSide: number, maxPixels = 7_000_000): { w: number; h: number } {
  let s = 1;
  const lo = Math.min(width, height);
  const hi = Math.max(width, height);
  if (lo * s < 64) s = 64 / lo;
  if (hi * s > maxSide) s = maxSide / hi;
  if (width * height * s * s > maxPixels) s = Math.sqrt(maxPixels / (width * height));
  return { w: Math.max(32, Math.round((width * s) / 32) * 32), h: Math.max(32, Math.round((height * s) / 32) * 32) };
}

interface Component {
  points: Point[];
}

/**
 * Groups the pixels above `thresh` into 8-connected regions (two passes with union-find). Each
 * region keeps the ends of its runs on every row: enough for its convex hull.
 */
export function components(prob: Float32Array, w: number, h: number, thresh: number, max = 3000): Component[] {
  const labels = new Int32Array(w * h);
  let parent = new Int32Array(1024);
  let next = 1;
  const find = (a: number) => {
    while (parent[a] !== a) {
      parent[a] = parent[parent[a]];
      a = parent[a];
    }
    return a;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return ra;
    if (ra < rb) {
      parent[rb] = ra;
      return ra;
    }
    parent[ra] = rb;
    return rb;
  };
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (prob[row + x] <= thresh) continue;
      let l = 0;
      if (x > 0 && labels[row + x - 1]) l = labels[row + x - 1];
      if (y > 0) {
        const up = row - w + x;
        for (const n of [x > 0 ? labels[up - 1] : 0, labels[up], x < w - 1 ? labels[up + 1] : 0]) {
          if (!n) continue;
          l = l ? union(l, n) : n;
        }
      }
      if (!l) {
        if (next >= parent.length) {
          const grown = new Int32Array(parent.length * 2);
          grown.set(parent);
          parent = grown;
        }
        parent[next] = next;
        l = next++;
      }
      labels[row + x] = l;
    }
  }
  const byRoot = new Map<number, Component>();
  const order: Component[] = [];
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let x = 0;
    while (x < w) {
      if (!labels[row + x]) {
        x++;
        continue;
      }
      const start = x;
      while (x + 1 < w && labels[row + x + 1]) x++;
      const root = find(labels[row + start]);
      let c = byRoot.get(root);
      if (!c) {
        c = { points: [] };
        byRoot.set(root, c);
        order.push(c);
      }
      c.points.push([start, y], [x, y]);
      x++;
    }
  }
  return order.slice(0, max);
}

/** Mean probability inside a box (PaddleOCR's "fast" box score). */
export function boxScore(prob: Float32Array, w: number, h: number, q: Quad): number {
  const xs = q.map((p) => p[0]);
  const ys = q.map((p) => p[1]);
  const x0 = Math.max(0, Math.min(w - 1, Math.floor(Math.min(...xs))));
  const x1 = Math.max(0, Math.min(w - 1, Math.ceil(Math.max(...xs))));
  const y0 = Math.max(0, Math.min(h - 1, Math.floor(Math.min(...ys))));
  const y1 = Math.max(0, Math.min(h - 1, Math.ceil(Math.max(...ys))));
  // The box is convex: a point is inside when it is on the same side of every edge.
  const edges = q.map((a, i) => {
    const b = q[(i + 1) % 4];
    return [a[0], a[1], b[0] - a[0], b[1] - a[1]];
  });
  const area = edges.reduce((s, [ax, ay, dx, dy]) => s + (ax * (ay + dy) - (ax + dx) * ay), 0);
  const sign = area >= 0 ? 1 : -1;
  let sum = 0;
  let n = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      let inside = true;
      for (const [ax, ay, dx, dy] of edges) {
        if (sign * (dx * (y - ay) - dy * (x - ax)) < -0.5 * Math.hypot(dx, dy)) {
          inside = false;
          break;
        }
      }
      if (inside) {
        sum += prob[y * w + x];
        n++;
      }
    }
  }
  return n ? sum / n : 0;
}

/**
 * The boxes of the text in a probability map `mw`×`mh`, in the pixels of the picture it was made
 * from (`width`×`height`).
 */
export function dbBoxes(prob: Float32Array, mw: number, mh: number, width: number, height: number, o: DetOptions): DetBox[] {
  const out: DetBox[] = [];
  const sx = width / mw;
  const sy = height / mh;
  for (const c of components(prob, mw, mh, o.thresh, o.maxCandidates ?? 3000)) {
    const rect = minAreaRect(c.points);
    if (Math.min(rect.w, rect.h) < 3) continue;
    const score = boxScore(prob, mw, mh, orderCorners(rectCorners(rect)));
    if (score < o.boxThresh) continue;
    // Grow the box back by the distance the model's training shrank it by.
    const d = (rect.w * rect.h * o.unclipRatio) / (2 * (rect.w + rect.h));
    const grown = { ...rect, w: rect.w + 2 * d, h: rect.h + 2 * d };
    if (Math.min(grown.w, grown.h) < 5) continue;
    const quad = orderCorners(rectCorners(grown)).map(([x, y]) => [Math.min(width, Math.max(0, Math.round(x * sx))), Math.min(height, Math.max(0, Math.round(y * sy)))] as Point) as Quad;
    if (Math.hypot(quad[1][0] - quad[0][0], quad[1][1] - quad[0][1]) <= 3 || Math.hypot(quad[3][0] - quad[0][0], quad[3][1] - quad[0][1]) <= 3) continue;
    out.push({ quad, score });
  }
  return out;
}

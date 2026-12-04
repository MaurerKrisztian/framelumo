/**
 * How the camera moved between two frames, measured the way professional stabilizers do it, in
 * plain TypeScript (no GPU needed):
 *
 * 1. Corners worth following are picked all over the earlier frame (Shi–Tomasi, the best one in
 *    each cell of a grid, so one busy part of the picture can't outvote the rest).
 * 2. Each corner is followed into the next frame with pyramidal Lucas–Kanade optical flow, then
 *    followed back again; corners that don't return to where they started are dropped.
 * 3. The camera's move (shift, turn and zoom) is fitted to the corners that are left with RANSAC,
 *    so people, cars and waves moving through the shot don't count.
 *
 * Frames are small grayscale copies (about 480 px across); positions are sub-pixel.
 */

export interface Level {
  w: number;
  h: number;
  img: Float32Array;
  /** Horizontal and vertical brightness gradients (Scharr). */
  gx: Float32Array;
  gy: Float32Array;
}

export type Pyramid = Level[];

/** How the picture moved from one frame to the next. */
export interface FrameMotion {
  /** Shift of the picture's centre, in fractions of the frame width (both axes). */
  dx: number;
  dy: number;
  /** Turn in radians (clockwise on screen). */
  da: number;
  /** Zoom, as the natural log of the scale (0 = none). */
  ds: number;
  /** Corners that agree with the move, and corners that were followed. */
  inliers: number;
  tracked: number;
  /** False when the move couldn't be measured (a cut, a blank or blurred frame). */
  ok: boolean;
}

/** Brightness (0..255) from RGBA pixels. */
export function toGray(rgba: Uint8ClampedArray | Uint8Array, out: Float32Array): Float32Array {
  for (let i = 0, j = 0; i < out.length; i++, j += 4) out[i] = 0.299 * rgba[j] + 0.587 * rgba[j + 1] + 0.114 * rgba[j + 2];
  return out;
}

export function createPyramid(w: number, h: number, maxLevels = 4): Pyramid {
  const levels: Level[] = [];
  let lw = w;
  let lh = h;
  for (let l = 0; l < maxLevels; l++) {
    const n = lw * lh;
    levels.push({ w: lw, h: lh, img: new Float32Array(n), gx: new Float32Array(n), gy: new Float32Array(n) });
    lw >>= 1;
    lh >>= 1;
    if (Math.min(lw, lh) < 24) break;
  }
  return levels;
}

/** Fills a pyramid from a grayscale frame of its base size. */
export function buildPyramid(p: Pyramid, gray: Float32Array): void {
  p[0].img.set(gray);
  for (let l = 1; l < p.length; l++) downsample(p[l - 1], p[l]);
  for (const level of p) gradients(level);
}

/** Half size, with a [1 2 1] blur so fine detail doesn't alias. */
function downsample(src: Level, dst: Level): void {
  const { w: sw, h: sh, img: s } = src;
  const { w: dw, h: dh, img: d } = dst;
  for (let y = 0; y < dh; y++) {
    const sy = 2 * y;
    const r0 = Math.max(sy - 1, 0) * sw;
    const r1 = sy * sw;
    const r2 = Math.min(sy + 1, sh - 1) * sw;
    for (let x = 0; x < dw; x++) {
      const sx = 2 * x;
      const x0 = Math.max(sx - 1, 0);
      const x2 = Math.min(sx + 1, sw - 1);
      const a = s[r0 + x0] + 2 * s[r0 + sx] + s[r0 + x2];
      const b = s[r1 + x0] + 2 * s[r1 + sx] + s[r1 + x2];
      const c = s[r2 + x0] + 2 * s[r2 + sx] + s[r2 + x2];
      d[y * dw + x] = (a + 2 * b + c) * 0.0625;
    }
  }
}

function gradients(L: Level): void {
  const { w, h, img: a, gx, gy } = L;
  gx.fill(0);
  gy.fill(0);
  for (let y = 1; y < h - 1; y++) {
    const r = y * w;
    for (let x = 1; x < w - 1; x++) {
      const i = r + x;
      const tl = a[i - w - 1];
      const t = a[i - w];
      const tr = a[i - w + 1];
      const l = a[i - 1];
      const rr = a[i + 1];
      const bl = a[i + w - 1];
      const b = a[i + w];
      const br = a[i + w + 1];
      gx[i] = (3 * (tr - tl) + 10 * (rr - l) + 3 * (br - bl)) * (1 / 32);
      gy[i] = (3 * (bl - tl) + 10 * (b - t) + 3 * (br - tr)) * (1 / 32);
    }
  }
}

/** Weakest corner worth following (smallest eigenvalue of the 5×5 gradient matrix). */
const MIN_CORNER = 60;

/**
 * Picks up to about `target` corners spread over the frame: the strongest in each grid cell.
 * Returns how many were written to `out` (x, y pairs).
 */
export function detectCorners(L: Level, target: number, margin: number, out: Float32Array, step = 1): number {
  const { w, h, gx, gy } = L;
  const cell = Math.sqrt((w * h) / target);
  const cols = Math.max(1, Math.round(w / cell));
  const rows = Math.max(1, Math.round(h / cell));
  const cw = w / cols;
  const ch = h / rows;
  const max = Math.min(cols * rows, out.length >> 1);
  const scores = new Float32Array(max);
  const xs = new Float32Array(max);
  const ys = new Float32Array(max);
  let best = 0;
  let c = 0;
  for (let cy = 0; cy < rows; cy++) {
    for (let cx = 0; cx < cols && c < max; cx++, c++) {
      const y0 = Math.max(margin, Math.ceil(cy * ch));
      const y1 = Math.min(h - margin, Math.floor((cy + 1) * ch));
      const x0 = Math.max(margin, Math.ceil(cx * cw));
      const x1 = Math.min(w - margin, Math.floor((cx + 1) * cw));
      let s = 0;
      let bx = 0;
      let by = 0;
      for (let y = y0; y < y1; y += step) {
        for (let x = x0; x < x1; x += step) {
          let xx = 0;
          let yy = 0;
          let xy = 0;
          for (let j = -2; j <= 2; j++) {
            const r = (y + j) * w + x;
            for (let i = -2; i <= 2; i++) {
              const a = gx[r + i];
              const b = gy[r + i];
              xx += a * a;
              yy += b * b;
              xy += a * b;
            }
          }
          const half = (xx + yy) / 2;
          const diff = (xx - yy) / 2;
          const e = half - Math.sqrt(diff * diff + xy * xy);
          if (e > s) {
            s = e;
            bx = x;
            by = y;
          }
        }
      }
      scores[c] = s;
      xs[c] = bx;
      ys[c] = by;
      if (s > best) best = s;
    }
  }
  const floor = Math.max(MIN_CORNER, best * 0.015);
  let n = 0;
  for (let i = 0; i < c; i++) {
    if (scores[i] < floor) continue;
    out[2 * n] = xs[i];
    out[2 * n + 1] = ys[i];
    n++;
  }
  return n;
}

/** Window radius of the tracker (a 13×13 patch). */
const R = 6;
const SIDE = 2 * R + 1;
const WIN = SIDE * SIDE;

/** Follows points from one frame into the next (pyramidal Lucas–Kanade). */
export class Tracker {
  private readonly tI = new Float32Array(WIN);
  private readonly tX = new Float32Array(WIN);
  private readonly tY = new Float32Array(WIN);
  private readonly cols = new Int32Array(SIDE + 1);
  private readonly rows = new Int32Array(SIDE + 1);

  /**
   * Where the point (x, y) of `a` is in `b`, starting the search at (x + gx, y + gy). Writes the
   * position to `out` and returns true, or returns false when it can't be followed.
   */
  track(a: Pyramid, b: Pyramid, x: number, y: number, gx: number, gy: number, out: Float32Array, o: number): boolean {
    const top = Math.min(a.length, b.length) - 1;
    let ux = gx / (1 << top);
    let uy = gy / (1 << top);
    const { tI, tX, tY, cols, rows } = this;
    for (let l = top; l >= 0; l--) {
      const A = a[l];
      const B = b[l];
      const k = 1 / (1 << l);
      const px = x * k;
      const py = y * k;
      // The patch around the point in the first frame, its gradients and their 2×2 matrix.
      this.window(A.w, A.h, px - R, py - R);
      const fx = px - R - Math.floor(px - R);
      const fy = py - R - Math.floor(py - R);
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;
      let gxx = 0;
      let gyy = 0;
      let gxy = 0;
      for (let j = 0, n = 0; j < SIDE; j++) {
        const r0 = rows[j];
        const r1 = rows[j + 1];
        for (let i = 0; i < SIDE; i++, n++) {
          const c0 = cols[i];
          const c1 = cols[i + 1];
          const i00 = r0 + c0;
          const i10 = r0 + c1;
          const i01 = r1 + c0;
          const i11 = r1 + c1;
          tI[n] = w00 * A.img[i00] + w10 * A.img[i10] + w01 * A.img[i01] + w11 * A.img[i11];
          const ix = w00 * A.gx[i00] + w10 * A.gx[i10] + w01 * A.gx[i01] + w11 * A.gx[i11];
          const iy = w00 * A.gy[i00] + w10 * A.gy[i10] + w01 * A.gy[i01] + w11 * A.gy[i11];
          tX[n] = ix;
          tY[n] = iy;
          gxx += ix * ix;
          gyy += iy * iy;
          gxy += ix * iy;
        }
      }
      const det = gxx * gyy - gxy * gxy;
      const minEig = (gxx + gyy) / 2 - Math.sqrt(((gxx - gyy) / 2) ** 2 + gxy * gxy);
      if (det < 1e-6 || minEig / WIN < 1e-3) {
        // Too flat to follow here; try the finer levels.
        if (l === 0) return false;
        ux *= 2;
        uy *= 2;
        continue;
      }
      let vx = 0;
      let vy = 0;
      for (let it = 0; it < 12; it++) {
        const qx = px + ux + vx - R;
        const qy = py + uy + vy - R;
        if (qx < -R || qy < -R || qx + SIDE > B.w + R || qy + SIDE > B.h + R) return false;
        this.window(B.w, B.h, qx, qy);
        const gx2 = qx - Math.floor(qx);
        const gy2 = qy - Math.floor(qy);
        const v00 = (1 - gx2) * (1 - gy2);
        const v10 = gx2 * (1 - gy2);
        const v01 = (1 - gx2) * gy2;
        const v11 = gx2 * gy2;
        let bx = 0;
        let by = 0;
        for (let j = 0, n = 0; j < SIDE; j++) {
          const r0 = rows[j];
          const r1 = rows[j + 1];
          for (let i = 0; i < SIDE; i++, n++) {
            const c0 = cols[i];
            const c1 = cols[i + 1];
            const jv = v00 * B.img[r0 + c0] + v10 * B.img[r0 + c1] + v01 * B.img[r1 + c0] + v11 * B.img[r1 + c1];
            const d = tI[n] - jv;
            bx += d * tX[n];
            by += d * tY[n];
          }
        }
        const sx = (gyy * bx - gxy * by) / det;
        const sy = (gxx * by - gxy * bx) / det;
        vx += sx;
        vy += sy;
        // Only the finest level needs to be exact; the coarse ones just get it close.
        if (sx * sx + sy * sy < (l === 0 ? 1e-4 : 1e-3)) break;
      }
      if (l > 0) {
        ux = 2 * (ux + vx);
        uy = 2 * (uy + vy);
      } else {
        ux += vx;
        uy += vy;
      }
    }
    const nx = x + ux;
    const ny = y + uy;
    if (nx < 1 || ny < 1 || nx > a[0].w - 2 || ny > a[0].h - 2) return false;
    out[o] = nx;
    out[o + 1] = ny;
    return true;
  }

  /** Row offsets and columns of a window whose top-left is at (x, y), clamped to the image. */
  private window(w: number, h: number, x: number, y: number): void {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    for (let i = 0; i <= SIDE; i++) {
      const c = ix + i;
      this.cols[i] = c < 0 ? 0 : c >= w ? w - 1 : c;
      const r = iy + i;
      this.rows[i] = (r < 0 ? 0 : r >= h ? h - 1 : r) * w;
    }
  }
}

/** A similarity transform: q = [a −b; b a]·p + t. */
export interface Similarity {
  a: number;
  b: number;
  tx: number;
  ty: number;
}

/** Small deterministic random generator (mulberry32): the same video always gives the same result. */
function random(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Least-squares similarity from point pairs (only those with `mask[i]`, when given). */
export function fitSimilarity(p: Float32Array, q: Float32Array, n: number, mask?: Uint8Array): Similarity | null {
  let m = 0;
  let mpx = 0;
  let mpy = 0;
  let mqx = 0;
  let mqy = 0;
  for (let i = 0; i < n; i++) {
    if (mask && !mask[i]) continue;
    mpx += p[2 * i];
    mpy += p[2 * i + 1];
    mqx += q[2 * i];
    mqy += q[2 * i + 1];
    m++;
  }
  if (m < 2) return null;
  mpx /= m;
  mpy /= m;
  mqx /= m;
  mqy /= m;
  let ss = 0;
  let sa = 0;
  let sb = 0;
  for (let i = 0; i < n; i++) {
    if (mask && !mask[i]) continue;
    const px = p[2 * i] - mpx;
    const py = p[2 * i + 1] - mpy;
    const qx = q[2 * i] - mqx;
    const qy = q[2 * i + 1] - mqy;
    ss += px * px + py * py;
    sa += px * qx + py * qy;
    sb += px * qy - py * qx;
  }
  if (ss < 1e-9) return null;
  const a = sa / ss;
  const b = sb / ss;
  return { a, b, tx: mqx - (a * mpx - b * mpy), ty: mqy - (b * mpx + a * mpy) };
}

function plausible(m: Similarity): boolean {
  const s = Math.hypot(m.a, m.b);
  return s > 0.8 && s < 1.25 && Math.abs(Math.atan2(m.b, m.a)) < 0.35;
}

function countInliers(m: Similarity, p: Float32Array, q: Float32Array, n: number, t2: number, mask: Uint8Array): number {
  let c = 0;
  for (let i = 0; i < n; i++) {
    const px = p[2 * i];
    const py = p[2 * i + 1];
    const ex = m.a * px - m.b * py + m.tx - q[2 * i];
    const ey = m.b * px + m.a * py + m.ty - q[2 * i + 1];
    const ok = ex * ex + ey * ey < t2;
    mask[i] = ok ? 1 : 0;
    if (ok) c++;
  }
  return c;
}

/** The similarity most point pairs agree with (RANSAC, then refined by least squares). */
export function ransacSimilarity(p: Float32Array, q: Float32Array, n: number, threshold: number, seed = 1): { model: Similarity; inliers: number; mask: Uint8Array } | null {
  if (n < 3) return null;
  const rng = random(seed);
  const t2 = threshold * threshold;
  const mask = new Uint8Array(n);
  const bestMask = new Uint8Array(n);
  let best: Similarity | null = null;
  let bestCount = 0;
  let needed = 500;
  for (let it = 0; it < needed && it < 500; it++) {
    const i = Math.floor(rng() * n);
    const j = Math.floor(rng() * n);
    if (i === j) continue;
    const dpx = p[2 * j] - p[2 * i];
    const dpy = p[2 * j + 1] - p[2 * i + 1];
    const d2 = dpx * dpx + dpy * dpy;
    if (d2 < 100) continue; // too close together to tell a turn from a shift
    const dqx = q[2 * j] - q[2 * i];
    const dqy = q[2 * j + 1] - q[2 * i + 1];
    const a = (dpx * dqx + dpy * dqy) / d2;
    const b = (dpx * dqy - dpy * dqx) / d2;
    const m = { a, b, tx: q[2 * i] - (a * p[2 * i] - b * p[2 * i + 1]), ty: q[2 * i + 1] - (b * p[2 * i] + a * p[2 * i + 1]) };
    if (!plausible(m)) continue;
    const c = countInliers(m, p, q, n, t2, mask);
    if (c > bestCount) {
      bestCount = c;
      best = m;
      bestMask.set(mask);
      // Enough tries for a 99.9 % chance of drawing two good points at least once.
      const r = c / n;
      needed = r >= 1 ? 0 : Math.ceil(Math.log(0.001) / Math.log(1 - r * r));
    }
  }
  if (!best) return null;
  // Refine on the agreeing points, twice (the refined model can win back a few more).
  let model = best;
  let count = bestCount;
  for (let round = 0; round < 2; round++) {
    const refit = fitSimilarity(p, q, n, bestMask);
    if (!refit || !plausible(refit)) break;
    const c = countInliers(refit, p, q, n, t2, mask);
    if (c < count) break;
    model = refit;
    count = c;
    bestMask.set(mask);
  }
  return { model, inliers: count, mask: bestMask };
}

/** Corners to follow per frame. */
const TARGET_CORNERS = 130;
/** A corner must come back to within this many pixels when followed backwards. */
const MAX_ROUND_TRIP = 0.75;

/** Measures the camera move between consecutive frames of one size. */
export class MotionEstimator {
  private prev: Pyramid;
  private next: Pyramid;
  private hasPrev = false;
  private readonly tracker = new Tracker();
  private readonly corners = new Float32Array(TARGET_CORNERS * 4);
  private readonly fwd = new Float32Array(TARGET_CORNERS * 4);
  private readonly back = new Float32Array(2);
  private readonly p = new Float32Array(TARGET_CORNERS * 4);
  private readonly q = new Float32Array(TARGET_CORNERS * 4);
  /** The last move in pixels: where the search for the next one starts. */
  private guessX = 0;
  private guessY = 0;
  private frame = 0;

  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    this.prev = createPyramid(width, height);
    this.next = createPyramid(width, height);
  }

  /** Adds the next frame (grayscale, width × height); returns the move since the previous one. */
  push(gray: Float32Array): FrameMotion | null {
    buildPyramid(this.next, gray);
    const first = !this.hasPrev;
    this.hasPrev = true;
    const result = first ? null : this.measure();
    [this.prev, this.next] = [this.next, this.prev];
    this.frame++;
    return result;
  }

  private measure(): FrameMotion {
    const { width: w, height: h, prev, next, tracker, corners, fwd, back, p, q } = this;
    // Corners are looked for at half size (four times less work); the tracker doesn't need them
    // to the pixel, only somewhere with detail.
    const found = detectCorners(prev[1] ?? prev[0], TARGET_CORNERS, (R >> 1) + 2, corners, 2);
    const k = prev[1] ? 2 : 1;
    const cx = w / 2;
    const cy = h / 2;
    let n = 0;
    for (let i = 0; i < found; i++) {
      const x = corners[2 * i] * k;
      const y = corners[2 * i + 1] * k;
      if (!tracker.track(prev, next, x, y, this.guessX, this.guessY, fwd, 2 * i)) continue;
      const nx = fwd[2 * i];
      const ny = fwd[2 * i + 1];
      // Follow it back, searching independently (from the predicted move, not the answer): a point
      // that doesn't return was lost, hidden or matched to a look-alike.
      if (!tracker.track(next, prev, nx, ny, -this.guessX, -this.guessY, back, 0)) continue;
      if ((back[0] - x) ** 2 + (back[1] - y) ** 2 > MAX_ROUND_TRIP * MAX_ROUND_TRIP) continue;
      p[2 * n] = x - cx;
      p[2 * n + 1] = y - cy;
      q[2 * n] = nx - cx;
      q[2 * n + 1] = ny - cy;
      n++;
    }
    const fit = n >= 6 ? ransacSimilarity(p, q, n, Math.max(1.5, 0.004 * w), this.frame + 1) : null;
    if (!fit || fit.inliers < Math.max(6, 0.2 * n)) {
      this.guessX = 0;
      this.guessY = 0;
      return { dx: 0, dy: 0, da: 0, ds: 0, inliers: fit?.inliers ?? 0, tracked: n, ok: false };
    }
    const { a, b, tx, ty } = fit.model;
    this.guessX = tx;
    this.guessY = ty;
    return { dx: tx / w, dy: ty / w, da: Math.atan2(b, a), ds: Math.log(Math.hypot(a, b)), inliers: fit.inliers, tracked: n, ok: true };
  }
}

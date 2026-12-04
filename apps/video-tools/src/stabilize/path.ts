/**
 * Turns the measured camera moves into a steady camera path, and works out how each frame has to
 * be shifted, turned and zoomed to follow it.
 *
 * The shaky path is the sum of the frame-to-frame moves. "Smooth" keeps the intended moves (pans,
 * walking) and removes the shake with a Gaussian low-pass; "Locked" holds the camera still, like a
 * tripod. Either way the steady path is kept within a corridor around the shaky one, so that no
 * frame needs more than the zoom the user allows: the path is smoothed, pulled back where it
 * strays too far, and smoothed again until it fits. Cuts in the video start a new path.
 */

/** Frame-to-frame camera moves of a whole video (from analyze.ts). */
export interface Analysis {
  /** Display size of the video. */
  width: number;
  height: number;
  /** Time of each frame in seconds from the start of the video. */
  times: Float64Array;
  /** Move from the previous frame: shift in fractions of the width, turn (radians), log zoom. */
  dx: Float32Array;
  dy: Float32Array;
  da: Float32Array;
  ds: Float32Array;
  /** 1 where the move couldn't be measured (a cut, a blank or very blurred frame). */
  lost: Uint8Array;
}

export type Camera = 'smooth' | 'locked';
export type Edges = 'crop' | 'fill';

export interface Settings {
  camera: Camera;
  /** 0..1: how much of the camera's movement is smoothed away (Smooth only). */
  strength: number;
  /** Zoom in to hide the moving edges, or keep the full frame and fill the edges. */
  edges: Edges;
  /** Most zoom allowed with `crop`, as a fraction (0.1 = 10 %). */
  maxZoom: number;
}

export const DEFAULT_SETTINGS: Settings = { camera: 'smooth', strength: 0.5, edges: 'crop', maxZoom: 0.15 };

export const MAX_ZOOM_LIMIT = 0.3;
/** How far frames may move when the edges are filled in (as if 25 % zoom were allowed). */
const FILL_ROOM = 0.25;

/** Rounds of the solver that fits a path into the zoom allowed (it settles in well under 100). */
const SOLVER_ROUNDS = 100;

/** Seconds of smoothing (Gaussian sigma) for a strength. */
export const smoothingSeconds = (strength: number) => 0.12 * Math.pow(25, Math.min(1, Math.max(0, strength)));

export interface Plan {
  frames: number;
  times: Float64Array;
  /** Correction of each frame: shift (fractions of the width), turn (radians), log zoom. */
  cx: Float32Array;
  cy: Float32Array;
  ca: Float32Array;
  cs: Float32Array;
  /** Zoom applied to every frame (1 = none), the least that hides the edges of every frame. */
  zoom: number;
  /** 1 where an edge of the frame shows and is filled in. */
  fill: Uint8Array;
  /** The shaky and the steady camera path (shift in fractions of the width, turn in radians). */
  raw: { x: Float32Array; y: Float32Array; a: Float32Array };
  steady: { x: Float32Array; y: Float32Array; a: Float32Array };
  /** Shake before and after (average jolt per frame, in fractions of the width). */
  shake: { before: number; after: number };
  /** Index of the frame shown at time `t` (seconds from the start). */
  frameAt(t: number): number;
}

/**
 * The zoom a frame needs so none of its edges show, after a correction (shift dx/dy in fractions
 * of the width, turn da, log zoom ds). `aspect` is height / width. 1 when nothing moves; Infinity
 * when no zoom can hide the edges.
 */
export function requiredZoom(dx: number, dy: number, da: number, ds: number, aspect: number): number {
  // An output point q (centred, the frame is 1 × aspect) shows source point (R⁻¹(q/Z − t))/s; all
  // four corners must land inside the source frame.
  const s = Math.exp(ds);
  const c = Math.cos(da);
  const n = -Math.sin(da);
  const vx = c * dx - n * dy;
  const vy = n * dx + c * dy;
  const hx = s / 2 - Math.abs(vx);
  const hy = (s * aspect) / 2 - Math.abs(vy);
  if (hx <= 0 || hy <= 0) return Infinity;
  let z = 0;
  for (const qy of [aspect / 2, -aspect / 2]) {
    const ux = Math.abs(c * 0.5 - n * qy);
    const uy = Math.abs(n * 0.5 + c * qy);
    z = Math.max(z, ux / hx, uy / hy);
  }
  return z;
}

/** Box sizes whose three passes together blur like a Gaussian of `sigma`. */
function boxesFor(sigma: number): number[] {
  const n = 3;
  const ideal = Math.sqrt((12 * sigma * sigma) / n + 1);
  let wl = Math.floor(ideal);
  if (wl % 2 === 0) wl--;
  const wu = wl + 2;
  const m = Math.round((12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4));
  return Array.from({ length: n }, (_, i) => (i < m ? wl : wu));
}

/** Straight line fitted to `v[from..to)`, evaluated at index i. */
function lineAt(v: Float64Array, from: number, to: number): (i: number) => number {
  const m = to - from;
  if (m < 2) return () => v[from];
  let si = 0;
  let sv = 0;
  let sii = 0;
  let siv = 0;
  for (let i = from; i < to; i++) {
    si += i;
    sv += v[i];
    sii += i * i;
    siv += i * v[i];
  }
  const den = m * sii - si * si;
  const slope = den ? (m * siv - si * sv) / den : 0;
  const icept = (sv - slope * si) / m;
  return (i) => icept + slope * i;
}

/**
 * Gaussian low-pass of `v[from..to)` into `out` (same indices). The ends are extended along a line
 * fitted to the last stretch, so a pan keeps going at the ends instead of easing out.
 */
export function gaussian(v: Float64Array, from: number, to: number, sigma: number, out: Float64Array): void {
  const m = to - from;
  if (m < 3 || sigma < 0.3) {
    for (let i = from; i < to; i++) out[i] = v[i];
    return;
  }
  const boxes = boxesFor(sigma);
  const pad = boxes.reduce((s, b) => s + (b >> 1), 0) + 1;
  const reach = Math.min(m, Math.max(3, Math.ceil(2 * sigma)));
  const head = lineAt(v, from, from + reach);
  const tail = lineAt(v, to - reach, to);
  const len = m + 2 * pad;
  let a = new Float64Array(len);
  let b = new Float64Array(len);
  for (let i = 0; i < len; i++) {
    const k = from + i - pad;
    a[i] = k < from ? head(k) : k >= to ? tail(k) : v[k];
  }
  const sums = new Float64Array(len + 1);
  for (const box of boxes) {
    const r = box >> 1;
    for (let i = 0; i < len; i++) sums[i + 1] = sums[i] + a[i];
    for (let i = 0; i < len; i++) {
      const lo = Math.max(0, i - r);
      const hi = Math.min(len - 1, i + r);
      b[i] = (sums[hi + 1] - sums[lo]) / (hi - lo + 1);
    }
    [a, b] = [b, a];
  }
  for (let i = 0; i < m; i++) out[from + i] = a[pad + i];
}

/** Average jolt: root mean square of the path's second difference (shift only). */
function jolt(x: Float64Array, y: Float64Array, segments: [number, number][]): number {
  let sum = 0;
  let count = 0;
  for (const [from, to] of segments) {
    for (let i = from + 1; i < to - 1; i++) {
      const ax = x[i + 1] - 2 * x[i] + x[i - 1];
      const ay = y[i + 1] - 2 * y[i] + y[i - 1];
      sum += ax * ax + ay * ay;
      count++;
    }
  }
  return count ? Math.sqrt(sum / count) : 0;
}

export function planStabilization(an: Analysis, settings: Settings): Plan {
  const n = an.times.length;
  const aspect = an.height / an.width;
  const span = n > 1 ? an.times[n - 1] - an.times[0] : 0;
  const fps = span > 0 ? (n - 1) / span : 30;

  // The shaky path: how the picture has moved since the first frame (shift, turn, log zoom). Each
  // frame's move is applied on top of the ones before it, exactly: a turn also turns the shift
  // built up so far (adding the shifts up instead would be off by about turn × distance, which
  // during a pan is a visible fraction of a pixel per frame).
  const P = [new Float64Array(n), new Float64Array(n), new Float64Array(n), new Float64Array(n)];
  const segments: [number, number][] = [];
  let start = 0;
  for (let i = 1; i < n; i++) {
    if (an.lost[i]) {
      segments.push([start, i]);
      start = i;
    }
    const lost = an.lost[i] === 1;
    const da = lost ? 0 : an.da[i];
    const ds = lost ? 0 : an.ds[i];
    const k = Math.exp(ds);
    const c = k * Math.cos(da);
    const sn = k * Math.sin(da);
    P[0][i] = c * P[0][i - 1] - sn * P[1][i - 1] + (lost ? 0 : an.dx[i]);
    P[1][i] = sn * P[0][i - 1] + c * P[1][i - 1] + (lost ? 0 : an.dy[i]);
    P[2][i] = P[2][i - 1] + da;
    P[3][i] = P[3][i - 1] + ds;
  }
  if (n) segments.push([start, n]);

  // The path the camera should take: the shaky path smoothed, or held still.
  const locked = settings.camera === 'locked';
  const sigma = smoothingSeconds(settings.strength) * fps;
  const G = P.map(() => new Float64Array(n));
  for (const [from, to] of segments) {
    for (let c = 0; c < 4; c++) {
      if (locked) {
        // Midway between the extremes needs the least zoom.
        let lo = Infinity;
        let hi = -Infinity;
        for (let i = from; i < to; i++) {
          lo = Math.min(lo, P[c][i]);
          hi = Math.max(hi, P[c][i]);
        }
        G[c].fill((lo + hi) / 2, from, to);
      } else {
        gaussian(P[c], from, to, sigma, G[c]);
      }
    }
  }

  // Every frame's correction must fit in the zoom allowed. A frame that strays too far is pulled
  // back toward the shaky path, just enough.
  const limit = 1 + (settings.edges === 'crop' ? Math.min(MAX_ZOOM_LIMIT, Math.max(0, settings.maxZoom)) : FILL_ROOM);
  const fits = (X: Float64Array[], i: number, f: number) => {
    const c = correction(P, X, i, f);
    return requiredZoom(c.x, c.y, c.a, c.s, aspect) <= limit;
  };
  const pull = (X: Float64Array[]): number => {
    let pulled = 0;
    for (let i = 0; i < n; i++) {
      if (fits(X, i, 1)) continue;
      let lo = 0;
      let hi = 1;
      for (let k = 0; k < 14; k++) {
        const mid = (lo + hi) / 2;
        if (fits(X, i, mid)) lo = mid;
        else hi = mid;
      }
      for (let c = 0; c < 4; c++) X[c][i] = P[c][i] + lo * (X[c][i] - P[c][i]);
      pulled++;
    }
    return pulled;
  };
  const S = G.map((g) => Float64Array.from(g));
  if (pull(S)) {
    // The wished-for path doesn't fit everywhere. Find the path with the smallest jolts (second
    // differences) that stays close to it and fits: accelerated projected gradient descent
    // (FISTA), with the pull above as the projection. Bends where the path has to give way are
    // then spread over about `w` frames instead of being sharp.
    const w = Math.max(4, locked ? 0.5 * fps : sigma);
    const lambda = 1 / (w * w * w * w);
    const step = 1 / (16 + lambda);
    const copy = () => S.map((x) => Float64Array.from(x));
    let X = copy();
    let next = copy();
    const Y = copy();
    let t = 1;
    const g = new Float64Array(n);
    for (let it = 0; it < SOLVER_ROUNDS; it++) {
      for (let c = 0; c < 4; c++) {
        const y = Y[c];
        g.fill(0);
        for (const [from, to] of segments) {
          for (let i = from + 1; i < to - 1; i++) {
            const d = y[i + 1] - 2 * y[i] + y[i - 1];
            g[i - 1] += d;
            g[i] -= 2 * d;
            g[i + 1] += d;
          }
        }
        const out = next[c];
        const target = G[c];
        for (let i = 0; i < n; i++) out[i] = y[i] - step * (g[i] + lambda * (y[i] - target[i]));
      }
      pull(next);
      const tn = (1 + Math.sqrt(1 + 4 * t * t)) / 2;
      const k = (t - 1) / tn;
      for (let c = 0; c < 4; c++) {
        const a = next[c];
        const b = X[c];
        const y = Y[c];
        for (let i = 0; i < n; i++) y[i] = a[i] + k * (a[i] - b[i]);
      }
      [X, next] = [next, X];
      t = tn;
    }
    for (let c = 0; c < 4; c++) S[c].set(X[c]);
  }

  const cx = new Float32Array(n);
  const cy = new Float32Array(n);
  const ca = new Float32Array(n);
  const cs = new Float32Array(n);
  const need = new Float32Array(n);
  let zoom = 1;
  for (let i = 0; i < n; i++) {
    const c = correction(P, S, i, 1);
    cx[i] = c.x;
    cy[i] = c.y;
    ca[i] = c.a;
    cs[i] = c.s;
    need[i] = requiredZoom(cx[i], cy[i], ca[i], cs[i], aspect);
    if (settings.edges === 'crop') zoom = Math.max(zoom, need[i]);
  }
  zoom = Math.min(zoom, limit);
  const fill = new Uint8Array(n);
  for (let i = 0; i < n; i++) fill[i] = need[i] > zoom + 1e-4 ? 1 : 0;

  const times = an.times;
  return {
    frames: n,
    times,
    cx,
    cy,
    ca,
    cs,
    zoom,
    fill,
    raw: { x: Float32Array.from(P[0]), y: Float32Array.from(P[1]), a: Float32Array.from(P[2]) },
    steady: { x: Float32Array.from(S[0]), y: Float32Array.from(S[1]), a: Float32Array.from(S[2]) },
    shake: { before: jolt(P[0], P[1], segments), after: jolt(S[0], S[1], segments) },
    frameAt: (t) => nearestFrame(times, t),
  };
}

/**
 * How frame `i` must be moved to sit on the steady path `S` instead of the shaky path `P`
 * (`f` = 1), or a fraction `f` of the way there: the steady pose after the inverse of the shaky
 * one, as one shift, turn and zoom about the centre.
 */
function correction(P: Float64Array[], S: Float64Array[], i: number, f: number): { x: number; y: number; a: number; s: number } {
  const px = P[0][i];
  const py = P[1][i];
  const sx = px + f * (S[0][i] - px);
  const sy = py + f * (S[1][i] - py);
  const a = f * (S[2][i] - P[2][i]);
  const s = f * (S[3][i] - P[3][i]);
  const k = Math.exp(s);
  const c = k * Math.cos(a);
  const n = k * Math.sin(a);
  return { x: sx - (c * px - n * py), y: sy - (n * px + c * py), a, s };
}

/** Index of the frame whose time is nearest to `t`. */
export function nearestFrame(times: Float64Array, t: number): number {
  const n = times.length;
  if (n === 0) return 0;
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (times[mid] <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1 < n && times[lo + 1] - t < t - times[lo] ? lo + 1 : lo;
}

/** How to draw frame `i` onto a w × h canvas: centre shift in pixels, turn, scale. */
export function frameTransform(plan: Plan, i: number, w: number): { x: number; y: number; angle: number; scale: number } {
  const z = plan.zoom;
  return { x: plan.cx[i] * w * z, y: plan.cy[i] * w * z, angle: plan.ca[i], scale: Math.exp(plan.cs[i]) * z };
}

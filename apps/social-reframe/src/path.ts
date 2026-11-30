/**
 * Plans where the crop window sits over time, like a camera operator: it holds still while the
 * subject stays comfortably inside, re-frames when they leave the safe area, pans for small moves
 * and cuts for big ones (e.g. a different shot or the other speaker).
 */
import type { Face, FaceSample } from './faces';

/** Must match the sampling in faces.ts. */
const ANALYSIS_FPS = 5;

export type AspectId = '9:16' | '1:1' | '4:5' | '16:9';
export type Camera = 'steady' | 'follow' | 'fixed';

export const ASPECTS: Record<AspectId, { w: number; h: number; label: string; hint: string }> = {
  '9:16': { w: 9, h: 16, label: '9:16', hint: 'Shorts, Reels, TikTok, Stories' },
  '1:1': { w: 1, h: 1, label: '1:1', hint: 'Square feed posts' },
  '4:5': { w: 4, h: 5, label: '4:5', hint: 'Instagram and Facebook portrait posts' },
  '16:9': { w: 16, h: 9, label: '16:9', hint: 'Landscape, from a vertical video' },
};

export interface Crop {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface CropPlan {
  /** Crop size in source pixels. */
  w: number;
  h: number;
  /** Which way the window can move. */
  axis: 'x' | 'y' | null;
  /** Window position (left or top edge, in source pixels) per analysis sample. */
  positions: Float32Array;
  /** How many samples had a face. */
  coverage: number;
  /** Where the window is at time `t` (seconds from the start). */
  at(t: number): Crop;
}

/** Largest window with the target aspect that fits in the source. */
export function cropSize(srcW: number, srcH: number, aspect: AspectId): { w: number; h: number; axis: 'x' | 'y' | null } {
  const a = ASPECTS[aspect].w / ASPECTS[aspect].h;
  if (srcW / srcH > a + 1e-3) return { w: Math.round(srcH * a), h: srcH, axis: 'x' };
  if (srcW / srcH < a - 1e-3) return { w: srcW, h: Math.round(srcW / a), axis: 'y' };
  return { w: srcW, h: srcH, axis: null };
}

/** The face to follow: the biggest, but stick with the current one unless another is clearly bigger. */
function pick(faces: Face[], prev: number | null, axis: 'x' | 'y'): number | null {
  if (!faces.length) return null;
  const size = (f: Face) => f.w * f.h * (0.5 + f.score / 2);
  const biggest = faces.reduce((a, b) => (size(b) > size(a) ? b : a));
  if (prev === null) return axis === 'x' ? biggest.x : biggest.y;
  const near = faces.reduce((a, b) => (Math.abs((axis === 'x' ? b.x : b.y) - prev) < Math.abs((axis === 'x' ? a.x : a.y) - prev) ? b : a));
  const chosen = size(biggest) > size(near) * 1.6 ? biggest : near;
  return axis === 'x' ? chosen.x : chosen.y;
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

const smoothstep = (x: number) => x * x * (3 - 2 * x);

/**
 * `offset` (0..1) is where a fixed window sits; with a camera mode it nudges the automatic framing
 * (0.5 = centred on the face).
 */
export function planCrop(samples: FaceSample[], srcW: number, srcH: number, aspect: AspectId, camera: Camera, offset = 0.5): CropPlan {
  const { w, h, axis } = cropSize(srcW, srcH, aspect);
  const n = Math.max(1, samples.length);
  const span = axis === 'x' ? srcW : srcH;
  const size = axis === 'x' ? w : h;
  const room = Math.max(0, span - size);
  const clamp = (p: number) => Math.min(room, Math.max(0, p));
  const positions = new Float32Array(n);
  let coverage = 0;

  if (!axis || camera === 'fixed' || !samples.length) {
    positions.fill(clamp(room * offset));
  } else {
    // 1. Raw target (subject centre, 0..1), held through gaps.
    const raw: (number | null)[] = [];
    let prev: number | null = null;
    for (const s of samples) {
      const v = pick(s.faces, prev, axis);
      if (v !== null) {
        coverage++;
        prev = v;
      }
      raw.push(v);
    }
    const first = raw.find((v) => v !== null) ?? 0.5;
    let last = first;
    const filled = raw.map((v) => (v === null ? last : (last = v)));
    // 2. Median over ~1 s removes detector jitter.
    const half = Math.round(ANALYSIS_FPS / 2);
    const target = filled.map((_, i) => median(filled.slice(Math.max(0, i - half), i + half + 1)));
    // Bias: where in the window the face should sit (0.5 = middle).
    const bias = 0.5 + (offset - 0.5) * 0.6;
    const want = (i: number) => clamp(target[i] * span - size * bias);

    if (camera === 'follow') {
      // 3a. Keep the face centred, smoothly (zero-phase smoothing, ~0.6 s).
      const a = Math.exp(-1 / (ANALYSIS_FPS * 0.6));
      for (let i = 0; i < n; i++) positions[i] = want(i);
      for (let i = 1; i < n; i++) positions[i] = a * positions[i - 1] + (1 - a) * positions[i];
      for (let i = n - 2; i >= 0; i--) positions[i] = a * positions[i + 1] + (1 - a) * positions[i];
    } else {
      // 3b. Steady: hold until the subject leaves the middle 50 % for 0.4 s, then re-frame.
      const holdFor = Math.round(ANALYSIS_FPS * 0.4);
      let pos = want(0);
      let outside = 0;
      const moves: { at: number; end: number; from: number; to: number }[] = [];
      for (let i = 0; i < n; i++) {
        const subject = target[i] * span;
        const rel = (subject - pos) / size;
        outside = rel < 0.25 || rel > 0.75 ? outside + 1 : 0;
        if (outside >= holdFor) {
          const to = want(i);
          if (Math.abs(to - pos) > size * 0.04) moves.push({ at: Math.max(0, i - holdFor + 1), end: i, from: pos, to });
          pos = to;
          outside = 0;
        }
        positions[i] = pos;
      }
      // Small moves become pans of 0.6 s; big ones are cuts, placed where the subject left (often a
      // shot change in the source) rather than when we noticed.
      const panLen = Math.round(ANALYSIS_FPS * 0.6);
      for (const m of moves) {
        if (Math.abs(m.to - m.from) > size * 0.6) {
          for (let i = m.at; i <= m.end; i++) positions[i] = m.to;
          continue;
        }
        for (let k = 0; k < panLen; k++) {
          const i = m.at + k;
          if (i < 0 || i >= n) continue;
          const f = smoothstep((k + 1) / panLen);
          positions[i] = m.from + (m.to - m.from) * f;
        }
      }
    }
  }

  const fixedOther = axis === 'x' ? Math.round((srcH - h) / 2) : Math.round((srcW - w) / 2);
  return {
    w,
    h,
    axis,
    positions,
    coverage: samples.length ? coverage / samples.length : 0,
    at(t: number): Crop {
      const s = Math.max(0, t * ANALYSIS_FPS);
      const i = Math.min(n - 1, Math.floor(s));
      const j = Math.min(n - 1, i + 1);
      // Glide between samples, except across a cut.
      const jump = Math.abs(positions[j] - positions[i]) > size * 0.3;
      const p = jump ? positions[i] : positions[i] + (positions[j] - positions[i]) * (s - i);
      if (axis === 'x') return { x: Math.round(p), y: fixedOther, w, h };
      if (axis === 'y') return { x: fixedOther, y: Math.round(p), w, h };
      return { x: 0, y: 0, w, h };
    },
  };
}

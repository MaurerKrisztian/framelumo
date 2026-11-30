import type { AnimProp, Clip, Easing, Keyframe } from './types';

const KF_EPS = 1e-4;

function ease(e: Easing, x: number): number {
  switch (e) {
    case 'linear':
      return x;
    case 'ease-in':
      return x * x * x;
    case 'ease-out':
      return 1 - Math.pow(1 - x, 3);
    case 'ease-in-out':
      return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
    case 'hold':
      return 0;
  }
}

/** Evaluate a keyframed property at clip-local time `t`. Falls back to `base` without keyframes. */
export function evalKeyframes(kfs: Keyframe[] | undefined, t: number, base: number): number {
  if (!kfs || kfs.length === 0) return base;
  if (t <= kfs[0].t) return kfs[0].v;
  const last = kfs[kfs.length - 1];
  if (t >= last.t) return last.v;
  // Binary search for the segment.
  let lo = 0;
  let hi = kfs.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (kfs[mid].t <= t) lo = mid;
    else hi = mid;
  }
  const a = kfs[lo];
  const b = kfs[hi];
  const span = b.t - a.t;
  if (span <= 0) return b.v;
  const x = ease(a.ease, (t - a.t) / span);
  return a.v + (b.v - a.v) * x;
}

export function clipProp(clip: Clip, prop: AnimProp, localT: number): number {
  const base =
    prop === 'volume'
      ? clip.volume
      : prop === 'x'
        ? clip.transform.x
        : prop === 'y'
          ? clip.transform.y
          : prop === 'scale'
            ? clip.transform.scale
            : prop === 'rotation'
              ? clip.transform.rotation
              : clip.transform.opacity;
  return evalKeyframes(clip.keyframes[prop], localT, base);
}

export function hasKeyframes(clip: Clip, prop?: AnimProp): boolean {
  if (prop) return (clip.keyframes[prop]?.length ?? 0) > 0;
  return Object.values(clip.keyframes).some((k) => (k?.length ?? 0) > 0);
}

export function findKeyframe(kfs: Keyframe[] | undefined, t: number): number {
  if (!kfs) return -1;
  return kfs.findIndex((k) => Math.abs(k.t - t) < KF_EPS * 100);
}

/** Insert or replace a keyframe at time t (returns a new array). */
export function upsertKeyframe(kfs: Keyframe[] | undefined, t: number, v: number, easing: Easing = 'ease-in-out'): Keyframe[] {
  const list = kfs ? [...kfs] : [];
  const idx = findKeyframe(list, t);
  if (idx >= 0) list[idx] = { ...list[idx], v };
  else list.push({ t, v, ease: easing });
  list.sort((a, b) => a.t - b.t);
  return list;
}

export function removeKeyframeAt(kfs: Keyframe[] | undefined, t: number): Keyframe[] {
  if (!kfs) return [];
  const idx = findKeyframe(kfs, t);
  if (idx < 0) return kfs;
  return kfs.filter((_, i) => i !== idx);
}

/** Shift and clip keyframes so they stay attached to the same source content after a trim/split. */
export function retimeKeyframes(kfs: Keyframe[] | undefined, offset: number, duration: number): Keyframe[] | undefined {
  if (!kfs || kfs.length === 0) return kfs;
  const shifted = kfs.map((k) => ({ ...k, t: k.t - offset }));
  const inside = shifted.filter((k) => k.t >= -KF_EPS && k.t <= duration + KF_EPS);
  // Keep the interpolated values at the new boundaries so the animation looks identical.
  const result: Keyframe[] = [];
  if (!inside.length || inside[0].t > KF_EPS) {
    if (shifted.some((k) => k.t < 0) && shifted.some((k) => k.t > 0)) {
      result.push({ t: 0, v: evalKeyframes(shifted, 0, 0), ease: 'linear' });
    }
  }
  result.push(...inside.map((k) => ({ ...k, t: Math.max(0, Math.min(duration, k.t)) })));
  const lastInside = inside[inside.length - 1];
  if (!lastInside || lastInside.t < duration - KF_EPS) {
    if (shifted.some((k) => k.t > duration)) {
      result.push({ t: duration, v: evalKeyframes(shifted, duration, 0), ease: 'linear' });
    }
  }
  if (result.length === 0 && shifted.length) {
    // All keyframes are outside the new range: freeze at the interpolated value.
    result.push({ t: 0, v: evalKeyframes(shifted, 0, shifted[0].v), ease: 'linear' });
  }
  return result;
}

import { findKeyframe, removeKeyframeAt, upsertKeyframe } from '../core/keyframes';
import type { AnimProp, Clip, ID, Project } from '../core/types';
import { getProject, useEditor, usePlayhead } from './store';

/** Local (clip-relative) time of the playhead, clamped to the clip. */
export function localTime(clip: Clip): number {
  const t = usePlayhead.getState().time - clip.start;
  return Math.max(0, Math.min(clip.duration, Math.round(t * 1000) / 1000));
}

function setBase(c: Clip, prop: AnimProp, v: number) {
  if (prop === 'volume') c.volume = v;
  else if (prop === 'opacity') c.transform.opacity = v;
  else c.transform[prop] = v;
}

/**
 * Sets an animatable property. When the property already has keyframes, the value is written
 * as a keyframe at the playhead ("auto-key"); otherwise the static value changes.
 */
export function writeAnimated(d: Project, clipId: ID, prop: AnimProp, v: number) {
  const c = d.clips[clipId];
  if (!c) return;
  const kfs = c.keyframes[prop];
  if (kfs && kfs.length) {
    c.keyframes[prop] = upsertKeyframe(kfs, localTime(c), v);
  } else {
    setBase(c, prop, v);
  }
}

export function setAnimated(clipId: ID, prop: AnimProp, v: number) {
  useEditor.getState().update((d) => writeAnimated(d, clipId, prop, v), { coalesce: `${clipId}:${prop}` });
}

/** Toggles a keyframe for `prop` at the playhead. */
export function toggleKeyframe(clipId: ID, prop: AnimProp, currentValue: number) {
  useEditor.getState().update((d) => {
    const c = d.clips[clipId];
    if (!c) return;
    const t = localTime(c);
    const kfs = c.keyframes[prop];
    if (findKeyframe(kfs, t) >= 0) {
      const next = removeKeyframeAt(kfs, t);
      if (next.length) c.keyframes[prop] = next;
      else {
        delete c.keyframes[prop];
        setBase(c, prop, currentValue);
      }
    } else {
      c.keyframes[prop] = upsertKeyframe(kfs, t, currentValue);
    }
  });
}

export function keyframeState(clip: Clip, prop: AnimProp): { has: boolean; on: boolean } {
  const kfs = clip.keyframes[prop];
  const has = !!kfs && kfs.length > 0;
  return { has, on: has && findKeyframe(kfs, localTime(clip)) >= 0 };
}

/** Jumps the playhead to the previous/next keyframe of the clip. */
export function jumpKeyframe(clipId: ID, dir: 1 | -1): number | null {
  const c = getProject().clips[clipId];
  if (!c) return null;
  const times = new Set<number>();
  for (const list of Object.values(c.keyframes)) for (const k of list ?? []) times.add(c.start + k.t);
  const t = usePlayhead.getState().time;
  const sorted = [...times].sort((a, b) => a - b);
  const next = dir > 0 ? sorted.find((x) => x > t + 1e-3) : sorted.reverse().find((x) => x < t - 1e-3);
  return next ?? null;
}

/** Shorthand for editing a clip with an undo-coalescing key. */
export function editClip(clipId: ID, fn: (c: Clip) => void, coalesce?: string) {
  useEditor.getState().update(
    (d) => {
      const c = d.clips[clipId];
      if (c) fn(c);
    },
    coalesce ? { coalesce: `${clipId}:${coalesce}` } : undefined,
  );
}

export function editClips(ids: ID[], fn: (c: Clip) => void, coalesce?: string) {
  useEditor.getState().update(
    (d) => {
      for (const id of ids) {
        const c = d.clips[id];
        if (c) fn(c);
      }
    },
    coalesce ? { coalesce: `${ids.join(',')}:${coalesce}` } : undefined,
  );
}

/**
 * Scene building: turns (project, time) into an ordered list of layers to draw, and the
 * project into a list of audio segments to mix. Pure and deterministic so the preview and
 * the exporter render exactly the same thing.
 */
import { clipProp, evalKeyframes } from './keyframes';
import { adjacentAfter, adjacentBefore, clipEnd, trackClips, transitionDuration } from './timeline';
import type { AnimType, Clip, Crop, FitMode, ID, Project, TransitionType } from './types';

export type MaskType = 'none' | 'wipe-left' | 'wipe-right' | 'wipe-up' | 'wipe-down' | 'circle';

export interface SceneLayer {
  clip: Clip;
  kind: 'video' | 'image' | 'text' | 'color';
  assetId: ID | null;
  /** Source media time for video layers. */
  sourceTime: number;
  /** Time relative to the clip start (may be outside [0, duration] during transitions). */
  localTime: number;
  x: number;
  y: number;
  scale: number;
  rotation: number;
  opacity: number;
  flipH: boolean;
  flipV: boolean;
  crop: Crop;
  fit: FitMode;
  bgBlur: boolean;
  /** Additional blur 0..1 from animations / transitions. */
  extraBlur: number;
  maskType: MaskType;
  maskProgress: number;
  /** Mix the layer colour towards `fadeColor` by this amount (dip to black/white). */
  fadeAmount: number;
  fadeColor: [number, number, number];
  /** For the typewriter animation: number of visible characters (Infinity = all). */
  textChars: number;
}

const smooth = (x: number) => x * x * (3 - 2 * x);
const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
const backOut = (x: number) => {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
};

function layerKind(c: Clip): SceneLayer['kind'] | null {
  switch (c.type) {
    case 'video':
      return 'video';
    case 'image':
      return 'image';
    case 'text':
      return 'text';
    case 'color':
      return 'color';
    default:
      return null;
  }
}

function baseLayer(p: Project, c: Clip, t: number): SceneLayer | null {
  const kind = layerKind(c);
  if (!kind) return null;
  const local = t - c.start;
  const kLocal = Math.max(0, Math.min(c.duration, local));
  let sourceTime = c.in + local * c.speed;
  if (kind === 'video' && c.assetId) {
    const a = p.assets[c.assetId];
    const frame = a && a.fps ? 1 / a.fps : 1 / 30;
    const maxT = a ? Math.max(0, a.duration - frame * 0.5) : sourceTime;
    sourceTime = Math.max(0, Math.min(maxT, sourceTime));
  }
  return {
    clip: c,
    kind,
    assetId: c.assetId,
    sourceTime,
    localTime: local,
    x: clipProp(c, 'x', kLocal),
    y: clipProp(c, 'y', kLocal),
    scale: clipProp(c, 'scale', kLocal),
    rotation: clipProp(c, 'rotation', kLocal),
    opacity: clipProp(c, 'opacity', kLocal),
    flipH: c.transform.flipH,
    flipV: c.transform.flipV,
    crop: c.crop,
    fit: c.fit,
    bgBlur: c.bgBlur,
    extraBlur: 0,
    maskType: 'none',
    maskProgress: 1,
    fadeAmount: 0,
    fadeColor: [0, 0, 0],
    textChars: Infinity,
  };
}

function applyAnim(layer: SceneLayer, type: AnimType, a: number, isIn: boolean): void {
  // a: 0 = fully "away", 1 = fully settled.
  const e = smooth(clamp01(a));
  switch (type) {
    case 'fade':
      layer.opacity *= e;
      break;
    case 'slide-up':
      layer.y += (1 - e) * 0.18 * (isIn ? 1 : -1);
      layer.opacity *= e;
      break;
    case 'slide-down':
      layer.y -= (1 - e) * 0.18 * (isIn ? 1 : -1);
      layer.opacity *= e;
      break;
    case 'slide-left':
      layer.x += (1 - e) * 0.25 * (isIn ? 1 : -1);
      layer.opacity *= e;
      break;
    case 'slide-right':
      layer.x -= (1 - e) * 0.25 * (isIn ? 1 : -1);
      layer.opacity *= e;
      break;
    case 'zoom-in':
      layer.scale *= 0.55 + 0.45 * e;
      layer.opacity *= e;
      break;
    case 'zoom-out':
      layer.scale *= 1.6 - 0.6 * e;
      layer.opacity *= e;
      break;
    case 'pop': {
      const b = isIn ? backOut(clamp01(a)) : e;
      layer.scale *= Math.max(0, b);
      layer.opacity *= clamp01(a * 3);
      break;
    }
    case 'spin':
      layer.rotation += (1 - e) * (isIn ? -120 : 120);
      layer.scale *= 0.4 + 0.6 * e;
      layer.opacity *= e;
      break;
    case 'blur':
      layer.extraBlur = Math.max(layer.extraBlur, 1 - e);
      layer.opacity *= e;
      break;
    case 'typewriter':
      if (layer.kind === 'text') {
        if (isIn) {
          const n = [...(layer.clip.text || '')].length;
          layer.textChars = Math.floor(clamp01(a) * n + 1e-6);
        } else {
          layer.opacity *= e;
        }
      } else {
        layer.opacity *= e;
      }
      break;
  }
}

/**
 * Applies the transition look to the outgoing (`out`) and incoming (`inc`) layers.
 * `out` is null when the clip has an intro transition without a preceding clip.
 */
function applyTransition(type: TransitionType, p: number, out: SceneLayer | null, inc: SceneLayer | null): void {
  const e = smooth(clamp01(p));
  switch (type) {
    case 'crossfade':
      if (inc) inc.opacity *= e;
      break;
    case 'fade-black':
    case 'fade-white': {
      const color: [number, number, number] = type === 'fade-black' ? [0, 0, 0] : [1, 1, 1];
      if (out) {
        if (p < 0.5) {
          out.fadeAmount = Math.max(out.fadeAmount, smooth(p * 2));
          out.fadeColor = color;
          if (inc) inc.opacity = 0;
        } else {
          out.opacity = 0;
          if (inc) {
            inc.fadeAmount = Math.max(inc.fadeAmount, smooth((1 - p) * 2));
            inc.fadeColor = color;
          }
        }
      } else if (inc) {
        inc.fadeAmount = Math.max(inc.fadeAmount, 1 - e);
        inc.fadeColor = color;
      }
      break;
    }
    case 'wipe-left':
    case 'wipe-right':
    case 'wipe-up':
    case 'wipe-down':
    case 'circle':
      if (inc) {
        inc.maskType = type;
        inc.maskProgress = e;
      }
      break;
    case 'slide-left':
      if (inc) inc.x += 1 - e;
      break;
    case 'slide-right':
      if (inc) inc.x -= 1 - e;
      break;
    case 'push-up':
      if (inc) inc.y += 1 - e;
      if (out) out.y -= e;
      break;
    case 'zoom-in':
      if (out) {
        out.scale *= 1 + 0.35 * e;
        out.opacity *= 1 - e;
      }
      if (inc) {
        inc.scale *= 0.75 + 0.25 * e;
        inc.opacity *= e;
      }
      break;
    case 'blur':
      if (out) out.extraBlur = Math.max(out.extraBlur, e);
      if (inc) {
        inc.extraBlur = Math.max(inc.extraBlur, 1 - e);
        inc.opacity *= e;
      }
      break;
  }
}

/** Transition info for the junction where `clip` begins, or null. */
function incomingTransition(p: Project, clip: Clip): { d: number; prev: Clip | null } | null {
  if (!clip.transitionIn) return null;
  const d = transitionDuration(p, clip);
  if (d <= 1e-4) return null;
  return { d, prev: adjacentBefore(p, clip) };
}

/**
 * Builds the visual layers at time t, bottom-most first.
 */
export function buildScene(p: Project, t: number): SceneLayer[] {
  const layers: SceneLayer[] = [];
  // Bottom video track first: tracks are stored top-to-bottom.
  for (let ti = p.tracks.length - 1; ti >= 0; ti--) {
    const track = p.tracks[ti];
    if (track.kind !== 'video' || track.hidden) continue;
    const clips = trackClips(p, track.id);
    for (const c of clips) {
      const end = clipEnd(c);
      const inc = incomingTransition(p, c);
      const next = adjacentAfter(p, c);
      const outTr = next ? incomingTransition(p, next) : null;
      const visibleStart = inc && inc.prev ? c.start - inc.d / 2 : c.start;
      const visibleEnd = outTr && outTr.prev ? end + outTr.d / 2 : end;
      if (t < visibleStart - 1e-9 || t >= visibleEnd - 1e-9) continue;

      const layer = baseLayer(p, c, t);
      if (!layer) continue;
      const local = t - c.start;

      // Clip animations (only inside the clip's own range).
      if (c.animIn && local >= 0 && local < c.animIn.duration) {
        applyAnim(layer, c.animIn.type, local / Math.max(1e-3, c.animIn.duration), true);
      }
      if (c.animOut && local <= c.duration && c.duration - local < c.animOut.duration) {
        applyAnim(layer, c.animOut.type, (c.duration - local) / Math.max(1e-3, c.animOut.duration), false);
      }

      // Incoming transition (this clip is the incoming side).
      if (inc && c.transitionIn) {
        if (inc.prev) {
          const from = c.start - inc.d / 2;
          if (t >= from && t < c.start + inc.d / 2) {
            applyTransition(c.transitionIn.type, (t - from) / inc.d, null, layer);
          }
        } else if (local < inc.d) {
          applyTransition(c.transitionIn.type, local / inc.d, null, layer);
        }
      }
      // Outgoing transition (next clip transitions in over this one).
      if (outTr && outTr.prev && next?.transitionIn) {
        const from = next.start - outTr.d / 2;
        if (t >= from && t < next.start + outTr.d / 2) {
          applyTransition(next.transitionIn.type, (t - from) / outTr.d, layer, null);
        }
      }
      if (layer.opacity <= 0.001) continue;
      layers.push(layer);
    }
  }
  return layers;
}

/** Timeline range during which a clip is drawn, including transition overlap. */
export function clipVisibleRange(p: Project, c: Clip): [number, number] {
  const inc = incomingTransition(p, c);
  const next = adjacentAfter(p, c);
  const outTr = next ? incomingTransition(p, next) : null;
  return [inc && inc.prev ? c.start - inc.d / 2 : c.start, outTr && outTr.prev ? clipEnd(c) + outTr.d / 2 : clipEnd(c)];
}

/** Source time a clip shows at timeline time t (unclamped). */
export function clipSourceTime(c: Clip, t: number): number {
  return c.in + (t - c.start) * c.speed;
}

/** Is any visual content present at time t (used to decide whether to draw the background only)? */
export function hasVisualAt(p: Project, t: number): boolean {
  return buildScene(p, t).length > 0;
}

// ---------------------------------------------------------------------------
// Audio
// ---------------------------------------------------------------------------

export interface AudioSegment {
  clipId: ID;
  assetId: ID;
  /** Timeline range in which this segment is audible. */
  start: number;
  end: number;
  clipStart: number;
  in: number;
  speed: number;
  /** Gain multiplier at timeline time t (volume, keyframes, fades, transition crossfades). */
  gainAt: (t: number) => number;
  /** Sorted timeline times where the gain envelope changes slope (for Web Audio automation). */
  breakpoints: number[];
}

export function sourceTimeAt(seg: Pick<AudioSegment, 'clipStart' | 'in' | 'speed'>, t: number): number {
  return seg.in + (t - seg.clipStart) * seg.speed;
}

export function buildAudioSegments(p: Project): AudioSegment[] {
  const segs: AudioSegment[] = [];
  for (const track of p.tracks) {
    if (track.muted) continue;
    for (const c of trackClips(p, track.id)) {
      if ((c.type !== 'video' && c.type !== 'audio') || !c.assetId || c.muted) continue;
      const asset = p.assets[c.assetId];
      if (!asset || !asset.hasAudio) continue;
      // Video tracks only contribute audio for video clips (audio tracks for audio clips).
      if (track.kind === 'video' && c.type !== 'video') continue;
      const end = clipEnd(c);
      const inc = incomingTransition(p, c);
      const next = adjacentAfter(p, c);
      const outTr = next ? incomingTransition(p, next) : null;
      let start = inc && inc.prev ? c.start - inc.d / 2 : c.start;
      let segEnd = outTr && outTr.prev ? end + outTr.d / 2 : end;
      // Clamp so the source position stays inside the media.
      const srcAtStart = c.in + (start - c.start) * c.speed;
      if (srcAtStart < 0) start = c.start - c.in / c.speed;
      const maxSrc = asset.duration;
      const srcAtEnd = c.in + (segEnd - c.start) * c.speed;
      if (srcAtEnd > maxSrc) segEnd = c.start + (maxSrc - c.in) / c.speed;
      if (segEnd - start <= 1e-4) continue;

      const fadeIn = c.fadeIn;
      const fadeOut = c.fadeOut;
      const volKfs = c.keyframes.volume;
      const incFrom = inc && inc.prev ? c.start - inc.d / 2 : null;
      const incTo = inc && inc.prev ? c.start + inc.d / 2 : null;
      const outFrom = outTr && outTr.prev && next ? next.start - outTr.d / 2 : null;
      const outTo = outTr && outTr.prev && next ? next.start + outTr.d / 2 : null;

      const gainAt = (t: number): number => {
        const local = t - c.start;
        let g = evalKeyframes(volKfs, Math.max(0, Math.min(c.duration, local)), c.volume);
        if (fadeIn > 0 && local < fadeIn) g *= clamp01(local / fadeIn);
        if (fadeOut > 0 && local > c.duration - fadeOut) g *= clamp01((c.duration - local) / fadeOut);
        if (incFrom !== null && incTo !== null && t < incTo) g *= Math.sin((clamp01((t - incFrom) / (incTo - incFrom)) * Math.PI) / 2);
        if (outFrom !== null && outTo !== null && t > outFrom) g *= Math.cos((clamp01((t - outFrom) / (outTo - outFrom)) * Math.PI) / 2);
        return Math.max(0, g);
      };

      const bp = new Set<number>([start, segEnd]);
      const addRange = (a: number, b: number, step = 0.05) => {
        for (let x = a; x < b; x += step) bp.add(x);
        bp.add(b);
      };
      if (fadeIn > 0) addRange(c.start, c.start + fadeIn, Math.max(0.02, fadeIn / 20));
      if (fadeOut > 0) addRange(end - fadeOut, end, Math.max(0.02, fadeOut / 20));
      if (incFrom !== null && incTo !== null) addRange(incFrom, incTo, (incTo - incFrom) / 16);
      if (outFrom !== null && outTo !== null) addRange(outFrom, outTo, (outTo - outFrom) / 16);
      if (volKfs && volKfs.length) {
        for (let i = 0; i < volKfs.length; i++) {
          const k = volKfs[i];
          bp.add(c.start + k.t);
          const nxt = volKfs[i + 1];
          if (nxt && k.ease !== 'linear') addRange(c.start + k.t, c.start + nxt.t, Math.max(0.03, (nxt.t - k.t) / 16));
        }
      }
      const breakpoints = [...bp].filter((x) => x >= start - 1e-9 && x <= segEnd + 1e-9).sort((a, b) => a - b);
      segs.push({
        clipId: c.id,
        assetId: c.assetId,
        start,
        end: segEnd,
        clipStart: c.start,
        in: c.in,
        speed: c.speed,
        gainAt,
        breakpoints,
      });
    }
  }
  return segs;
}

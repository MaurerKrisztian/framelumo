/**
 * Core data model for a video editor project.
 *
 * All times are in seconds (floating point). "Timeline time" is the position on the
 * project timeline; "source time" is the position inside a media asset.
 *
 * The project is a plain serializable object (JSON) so it can be stored in IndexedDB,
 * diffed for undo/redo and shared between the preview and the exporter.
 */

export type ID = string;

export type AssetKind = 'video' | 'audio' | 'image';

export interface AssetMeta {
  id: ID;
  name: string;
  kind: AssetKind;
  mimeType: string;
  size: number;
  /** Seconds. 0 for still images (they can be stretched to any length). */
  duration: number;
  hasVideo: boolean;
  hasAudio: boolean;
  /** Display size after rotation / pixel aspect correction. */
  width: number;
  height: number;
  fps: number;
  videoCodec: string | null;
  audioCodec: string | null;
  sampleRate: number;
  channels: number;
  canDecodeVideo: boolean;
  canDecodeAudio: boolean;
  /** Timestamp of the first video/audio sample, used to normalise sources that don't start at 0. */
  startOffset: number;
  addedAt: number;
}

export type TrackKind = 'video' | 'audio';

export interface Track {
  id: ID;
  kind: TrackKind;
  name: string;
  /** Mutes audio of every clip on the track. */
  muted: boolean;
  /** Hides the visual output of the track. */
  hidden: boolean;
  locked: boolean;
  /** Magnetic tracks keep clips packed together without gaps (like a "main track"). */
  magnetic: boolean;
  /** UI height in px. */
  height: number;
}

export type ClipType = 'video' | 'audio' | 'image' | 'text' | 'color';

export type FitMode = 'contain' | 'cover' | 'stretch';

export type BlendMode = 'normal' | 'multiply' | 'screen' | 'add' | 'lighten';

export interface Transform {
  /** Centre of the clip in canvas space, as a fraction of canvas width (0.5 = centred). */
  x: number;
  /** Centre of the clip in canvas space, as a fraction of canvas height (0.5 = centred). */
  y: number;
  /** Multiplier on top of the fit size. */
  scale: number;
  /** Degrees, clockwise. */
  rotation: number;
  opacity: number;
  flipH: boolean;
  flipV: boolean;
}

/** Fractions (0..1) of the source cut off each edge. */
export interface Crop {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface ColorAdjust {
  /** All values default to 0 = unchanged. */
  brightness: number; // -1..1
  contrast: number; // -1..1
  saturation: number; // -1..1
  exposure: number; // -2..2 (stops)
  temperature: number; // -1..1
  tint: number; // -1..1
  hue: number; // -180..180 degrees
  highlights: number; // -1..1
  shadows: number; // -1..1
  vignette: number; // 0..1
  blur: number; // 0..1
  sharpen: number; // 0..1
  grain: number; // 0..1
}

export interface FilterRef {
  id: string;
  intensity: number; // 0..1
}

export interface ChromaKey {
  enabled: boolean;
  color: string; // hex
  similarity: number; // 0..1
  smoothness: number; // 0..1
  spill: number; // 0..1
}

export type TransitionType =
  | 'crossfade'
  | 'fade-black'
  | 'fade-white'
  | 'wipe-left'
  | 'wipe-right'
  | 'wipe-up'
  | 'wipe-down'
  | 'slide-left'
  | 'slide-right'
  | 'push-up'
  | 'zoom-in'
  | 'circle'
  | 'blur';

export interface Transition {
  type: TransitionType;
  /** Seconds. Centred on the cut between this clip and the previous adjacent clip. */
  duration: number;
}

export type AnimType =
  | 'fade'
  | 'slide-up'
  | 'slide-down'
  | 'slide-left'
  | 'slide-right'
  | 'zoom-in'
  | 'zoom-out'
  | 'pop'
  | 'spin'
  | 'typewriter'
  | 'blur';

export interface Anim {
  type: AnimType;
  duration: number;
}

export type Easing = 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out' | 'hold';

export interface Keyframe {
  /** Clip-local timeline time in seconds (0 = clip start). */
  t: number;
  v: number;
  ease: Easing;
}

export const ANIMATABLE_PROPS = ['x', 'y', 'scale', 'rotation', 'opacity', 'volume'] as const;
export type AnimProp = (typeof ANIMATABLE_PROPS)[number];
export type Keyframes = Partial<Record<AnimProp, Keyframe[]>>;

export interface TextStyle {
  fontFamily: string;
  /** Pixels at a 1080px tall canvas; scaled with the canvas. */
  fontSize: number;
  fontWeight: number;
  italic: boolean;
  uppercase: boolean;
  color: string;
  align: 'left' | 'center' | 'right';
  lineHeight: number;
  letterSpacing: number;
  strokeColor: string;
  strokeWidth: number;
  shadowColor: string;
  shadowBlur: number;
  shadowOffset: number;
  bgColor: string;
  bgOpacity: number;
  bgPadding: number;
  bgRadius: number;
}

export interface Clip {
  id: ID;
  type: ClipType;
  trackId: ID;
  name: string;
  /** Timeline start in seconds. */
  start: number;
  /** Timeline duration in seconds (already divided by speed for media clips). */
  duration: number;

  // ---- media ----
  assetId: ID | null;
  /** Source in-point in seconds. */
  in: number;
  speed: number;

  // ---- audio ----
  /** Linear gain, 1 = 100%. */
  volume: number;
  muted: boolean;
  /** Audio fade lengths in seconds. */
  fadeIn: number;
  fadeOut: number;

  // ---- visual ----
  transform: Transform;
  crop: Crop;
  fit: FitMode;
  /** Fill the empty canvas area behind the clip with a blurred copy of it. */
  bgBlur: boolean;
  adjust: ColorAdjust;
  filter: FilterRef | null;
  chroma: ChromaKey | null;
  blend: BlendMode;
  transitionIn: Transition | null;
  animIn: Anim | null;
  animOut: Anim | null;
  keyframes: Keyframes;

  // ---- text ----
  text: string;
  textStyle: TextStyle | null;

  // ---- solid colour ----
  color: string;
}

export interface Marker {
  id: ID;
  time: number;
  label: string;
  color: string;
}

export interface Project {
  version: 1;
  id: ID;
  name: string;
  width: number;
  height: number;
  fps: number;
  background: string;
  /** Display order, top to bottom. Video tracks are always above audio tracks. */
  tracks: Track[];
  clips: Record<ID, Clip>;
  markers: Marker[];
  assets: Record<ID, AssetMeta>;
  createdAt: number;
  updatedAt: number;
}

export interface TimeRange {
  start: number;
  end: number;
}

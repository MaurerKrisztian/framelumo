import type {
  AssetMeta,
  ChromaKey,
  Clip,
  ClipType,
  ColorAdjust,
  Crop,
  ID,
  Project,
  TextStyle,
  Track,
  TrackKind,
  Transform,
} from './types';

let counter = 0;
export function uid(prefix = ''): ID {
  counter = (counter + 1) % 1e6;
  const rand =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
      : Math.random().toString(36).slice(2, 14);
  return `${prefix}${rand}${counter.toString(36)}`;
}

export const DEFAULT_TRANSFORM: Transform = {
  x: 0.5,
  y: 0.5,
  scale: 1,
  rotation: 0,
  opacity: 1,
  flipH: false,
  flipV: false,
};

export const DEFAULT_CROP: Crop = { left: 0, top: 0, right: 0, bottom: 0 };

export const DEFAULT_ADJUST: ColorAdjust = {
  brightness: 0,
  contrast: 0,
  saturation: 0,
  exposure: 0,
  temperature: 0,
  tint: 0,
  hue: 0,
  highlights: 0,
  shadows: 0,
  vignette: 0,
  blur: 0,
  sharpen: 0,
  grain: 0,
};

export const DEFAULT_CHROMA: ChromaKey = {
  enabled: true,
  color: '#00ff00',
  similarity: 0.35,
  smoothness: 0.08,
  spill: 0.3,
};

export const DEFAULT_TEXT_STYLE: TextStyle = {
  fontFamily: 'Inter Variable',
  fontSize: 96,
  fontWeight: 800,
  italic: false,
  uppercase: false,
  color: '#ffffff',
  align: 'center',
  lineHeight: 1.15,
  letterSpacing: 0,
  strokeColor: '#000000',
  strokeWidth: 0,
  shadowColor: '#000000',
  shadowBlur: 12,
  shadowOffset: 3,
  bgColor: '#000000',
  bgOpacity: 0,
  bgPadding: 24,
  bgRadius: 16,
};

/** Default image clip length when dropped on the timeline. */
export const DEFAULT_STILL_DURATION = 5;
export const DEFAULT_TEXT_DURATION = 4;
export const MIN_CLIP_DURATION = 1 / 30;

export function createClip(type: ClipType, trackId: ID, partial: Partial<Clip> = {}): Clip {
  // Ignore explicit `undefined` overrides so they don't wipe out defaults.
  const overrides = Object.fromEntries(Object.entries(partial).filter(([, v]) => v !== undefined)) as Partial<Clip>;
  return {
    id: uid('c'),
    type,
    trackId,
    name: '',
    start: 0,
    duration: DEFAULT_STILL_DURATION,
    assetId: null,
    in: 0,
    speed: 1,
    volume: 1,
    muted: false,
    fadeIn: 0,
    fadeOut: 0,
    transform: { ...DEFAULT_TRANSFORM },
    crop: { ...DEFAULT_CROP },
    fit: 'contain',
    bgBlur: false,
    adjust: { ...DEFAULT_ADJUST },
    filter: null,
    chroma: null,
    blend: 'normal',
    transitionIn: null,
    animIn: null,
    animOut: null,
    keyframes: {},
    text: '',
    textStyle: type === 'text' ? { ...DEFAULT_TEXT_STYLE } : null,
    color: '#000000',
    ...overrides,
  };
}

export function createTrack(kind: TrackKind, partial: Partial<Track> = {}): Track {
  return {
    id: uid('t'),
    kind,
    name: kind === 'video' ? 'Video' : 'Audio',
    muted: false,
    hidden: false,
    locked: false,
    magnetic: false,
    height: kind === 'video' ? 64 : 60,
    ...partial,
  };
}

export function createProject(partial: Partial<Project> = {}): Project {
  const now = Date.now();
  const main = createTrack('video', { name: 'Main', magnetic: true, height: 72 });
  const audio = createTrack('audio', { name: 'Audio' });
  return {
    version: 1,
    id: uid('p'),
    name: 'Untitled project',
    width: 1920,
    height: 1080,
    fps: 30,
    background: '#000000',
    tracks: [main, audio],
    clips: {},
    markers: [],
    assets: {},
    createdAt: now,
    updatedAt: now,
    ...partial,
  };
}

export function isVisualType(type: ClipType): boolean {
  return type === 'video' || type === 'image' || type === 'text' || type === 'color';
}

/** Whether the clip produces sound. */
export function clipHasAudio(clip: Clip, assets: Record<ID, AssetMeta>): boolean {
  if (clip.type !== 'video' && clip.type !== 'audio') return false;
  const asset = clip.assetId ? assets[clip.assetId] : undefined;
  return !!asset && asset.hasAudio;
}

export function trackKindForClip(type: ClipType): TrackKind {
  return type === 'audio' ? 'audio' : 'video';
}

export const CANVAS_PRESETS: { id: string; label: string; w: number; h: number; hint: string }[] = [
  { id: '16:9', label: '16:9', w: 1920, h: 1080, hint: 'YouTube, landscape' },
  { id: '9:16', label: '9:16', w: 1080, h: 1920, hint: 'TikTok, Reels, Shorts' },
  { id: '1:1', label: '1:1', w: 1080, h: 1080, hint: 'Instagram post' },
  { id: '4:5', label: '4:5', w: 1080, h: 1350, hint: 'Instagram portrait' },
  { id: '4:3', label: '4:3', w: 1440, h: 1080, hint: 'Classic TV' },
  { id: '21:9', label: '21:9', w: 2560, h: 1080, hint: 'Cinematic' },
];

export const FPS_PRESETS = [24, 25, 30, 50, 60];

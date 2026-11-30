/** Recorder settings (saved in localStorage) and pure helpers for sizes, bitrates and the camera bubble. */
import { ASPECTS, isRect, type AspectPreset, type Rect } from './area';

export type Mode = 'screen' | 'camera';
export type Quality = '720p' | '1080p' | '1440p' | 'max';
export type Corner = 'tl' | 'tr' | 'bl' | 'br';
export type BubbleSize = 'small' | 'medium' | 'large';
export type BubbleShape = 'circle' | 'rounded';

export interface RecorderSettings {
  mode: Mode;
  camera: boolean;
  cameraId: string | null;
  mic: boolean;
  micId: string | null;
  /** Sound from the shared tab or screen (Chrome and Edge). */
  systemAudio: boolean;
  noiseSuppression: boolean;
  bubbleShape: BubbleShape;
  bubbleSize: BubbleSize;
  bubbleCorner: Corner;
  quality: Quality;
  fps: 30 | 60;
  format: 'mp4' | 'webm';
  countdown: boolean;
  /** Record everything that is shared, or only a selected part of it. */
  area: 'full' | 'select';
  /** The last selected part (fractions of the shared frame), offered again next time. */
  areaRect: Rect | null;
  areaAspect: AspectPreset;
}

export const DEFAULT_SETTINGS: RecorderSettings = {
  mode: 'screen',
  camera: false,
  cameraId: null,
  mic: true,
  micId: null,
  systemAudio: true,
  noiseSuppression: true,
  bubbleShape: 'circle',
  bubbleSize: 'medium',
  bubbleCorner: 'br',
  quality: '1080p',
  fps: 30,
  format: 'mp4',
  countdown: true,
  area: 'full',
  areaRect: null,
  areaAspect: 'free',
};

/** Largest frame each quality setting records (bigger screens are scaled down). */
export const QUALITY_BOX: Record<Quality, { width: number; height: number; label: string }> = {
  '720p': { width: 1280, height: 720, label: '720p' },
  '1080p': { width: 1920, height: 1080, label: '1080p (Full HD)' },
  '1440p': { width: 2560, height: 1440, label: '1440p' },
  max: { width: 3840, height: 2160, label: 'Up to 4K' },
};

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/** Scales a frame to fit the quality box (never up), with even dimensions. */
export function outputSize(width: number, height: number, quality: Quality): { width: number; height: number } {
  const box = QUALITY_BOX[quality];
  // Compare like with like: a portrait screen gets the box turned on its side.
  const portrait = height > width;
  const bw = portrait ? box.height : box.width;
  const bh = portrait ? box.width : box.height;
  const s = Math.min(1, bw / width, bh / height);
  return { width: even(width * s), height: even(height * s) };
}

/**
 * Video bitrate for a recording. Screen content is mostly still, so variable-bitrate files end up
 * much smaller than this ceiling; it mainly keeps fast motion and small text sharp.
 */
export function recordingBitrate(width: number, height: number, fps: number, mode: Mode): number {
  const pixels = width * height;
  const base = mode === 'screen' ? 0.1 : 0.085; // bits per pixel per frame at 30 fps
  const fpsFactor = Math.pow(fps / 30, 0.6);
  return Math.round(Math.min(40_000_000, Math.max(1_500_000, pixels * 30 * base * fpsFactor)));
}

const BUBBLE_SCALE: Record<BubbleSize, number> = { small: 0.2, medium: 0.27, large: 0.36 };

/** Where the camera bubble goes in a frame: its square's top-left corner and side length. */
export function bubbleRect(width: number, height: number, size: BubbleSize, corner: Corner): { x: number; y: number; size: number } {
  const short = Math.min(width, height);
  const side = Math.round(short * BUBBLE_SCALE[size]);
  const margin = Math.round(short * 0.035);
  const x = corner === 'tl' || corner === 'bl' ? margin : width - margin - side;
  const y = corner === 'tl' || corner === 'tr' ? margin : height - margin - side;
  return { x, y, size: side };
}

/** "Screen recording 2026-11-30 at 19.42.05" */
export function defaultName(date = new Date(), mode: Mode = 'screen'): string {
  const p = (n: number) => String(n).padStart(2, '0');
  const day = `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`;
  const time = `${p(date.getHours())}.${p(date.getMinutes())}.${p(date.getSeconds())}`;
  return `${mode === 'camera' ? 'Camera recording' : 'Screen recording'} ${day} at ${time}`;
}

export function sanitizeSettings(s: RecorderSettings): RecorderSettings {
  const out = { ...DEFAULT_SETTINGS, ...s };
  if (!(out.quality in QUALITY_BOX)) out.quality = DEFAULT_SETTINGS.quality;
  if (out.fps !== 30 && out.fps !== 60) out.fps = 30;
  if (out.format !== 'mp4' && out.format !== 'webm') out.format = 'mp4';
  if (out.mode !== 'screen' && out.mode !== 'camera') out.mode = 'screen';
  if (out.area !== 'full' && out.area !== 'select') out.area = 'full';
  if (!isRect(out.areaRect)) out.areaRect = null;
  if (!(out.areaAspect in ASPECTS)) out.areaAspect = 'free';
  return out;
}

/**
 * Pure maths for picking resolution, frame rate and bitrates: fitting a video under a size limit,
 * quality presets, and size estimates. No browser APIs here, so it is unit-tested.
 */
import type { VideoCodec } from 'mediabunny';

/** Short-side resolutions we scale to ("720p" = 720 px on the short side, also for portrait video). */
export const RESOLUTION_LADDER = [2160, 1440, 1080, 720, 540, 480, 360, 240] as const;

export type QualityPreset = 'high' | 'balanced' | 'small';

/** Relative bitrate needed by each codec for the same quality (H.264 = 1). */
export const CODEC_EFFICIENCY: Record<VideoCodec, number> = { avc: 1, hevc: 0.68, vp9: 0.7, av1: 0.58, vp8: 1.15, prores: 8 };

/** Bits per pixel per frame below which H.264 starts to look blocky. */
const MIN_BPP_AVC = 0.05;

/** Bits per pixel per frame (H.264) for each quality preset. */
export const QUALITY_BPP: Record<QualityPreset, number> = { high: 0.1, balanced: 0.068, small: 0.045 };

/** Container overhead: a share of the payload plus a fixed amount for headers and the index. */
const OVERHEAD_SHARE = 0.015;
const OVERHEAD_FIXED = 64_000;

/** Share of a size limit we aim for, leaving room for encoders that overshoot a little. */
export const TARGET_SAFETY = 0.95;

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/** Scales (w, h) so the short side is at most `shortSide`, keeping the aspect ratio and even numbers. */
export function scaleToShortSide(width: number, height: number, shortSide: number): { width: number; height: number } {
  const short = Math.min(width, height);
  if (short <= shortSide) return { width: even(width), height: even(height) };
  const s = shortSide / short;
  return { width: even(width * s), height: even(height * s) };
}

/** Scales (w, h) to fit inside a box, keeping the aspect ratio and even numbers. */
export function fitInside(width: number, height: number, maxWidth: number, maxHeight: number): { width: number; height: number } {
  const s = Math.min(1, maxWidth / width, maxHeight / height);
  return { width: even(width * s), height: even(height * s) };
}

/** Label for a size, e.g. 1920×1080 → "1080p", 1080×1920 → "1080p", 1000×700 → "700p". */
export function resolutionLabel(width: number, height: number): string {
  const short = Math.min(width, height);
  const known = RESOLUTION_LADDER.find((r) => Math.abs(r - short) <= 8);
  if (short >= 2100 && short <= 2200) return '4K';
  return `${known ?? short}p`;
}

/** Audio bitrate that fits a total bitrate budget: small budgets get thinner audio. */
export function audioBitrateForBudget(totalBps: number): number {
  if (totalBps >= 2_500_000) return 128_000;
  if (totalBps >= 1_000_000) return 96_000;
  if (totalBps >= 400_000) return 64_000;
  if (totalBps >= 160_000) return 48_000;
  return 32_000;
}

export const estimateBytes = (videoBps: number, audioBps: number, duration: number): number =>
  ((videoBps + audioBps) * duration * (1 + OVERHEAD_SHARE)) / 8 + OVERHEAD_FIXED;

export interface SourceVideo {
  width: number;
  height: number;
  fps: number;
}

export interface SizePlan {
  width: number;
  height: number;
  fps: number;
  videoBitrate: number;
  audioBitrate: number;
  /** False when even the smallest settings won't look acceptable at this size. */
  goodQuality: boolean;
  /** Longest duration that still fits at 480p with acceptable quality (to suggest trimming). */
  maxGoodDuration: number;
}

/**
 * Picks resolution, frame rate and bitrates so a video of `duration` seconds fits in `maxBytes`.
 * Prefers keeping the resolution and drops to 30 fps first, then steps down the resolution ladder
 * until the bitrate per pixel is high enough to look good.
 */
export function planForSize(opts: {
  maxBytes: number;
  duration: number;
  source: SourceVideo | null;
  hasAudio: boolean;
  codec: VideoCodec;
  /** Upper bound for the short side chosen by the user ("auto" when omitted). */
  maxShortSide?: number;
  /** Fixed frame rate chosen by the user. */
  fps?: number;
}): SizePlan {
  const duration = Math.max(0.1, opts.duration);
  const budgetBits = Math.max(0, (opts.maxBytes * TARGET_SAFETY - OVERHEAD_FIXED) / (1 + OVERHEAD_SHARE)) * 8;
  const totalBps = budgetBits / duration;
  // Never exceed the budget: tiny budgets get thin audio and a very low video bitrate (and a warning).
  const audioBitrate = opts.hasAudio ? Math.min(audioBitrateForBudget(totalBps), Math.max(12_000, totalBps * 0.35)) : 0;
  const videoBitrate = Math.max(8_000, totalBps - audioBitrate);
  const minBpp = MIN_BPP_AVC * (CODEC_EFFICIENCY[opts.codec] ?? 1);

  if (!opts.source) {
    return { width: 0, height: 0, fps: 0, videoBitrate: 0, audioBitrate: Math.max(24_000, Math.min(320_000, totalBps)), goodQuality: true, maxGoodDuration: Infinity };
  }

  const src = opts.source;
  const srcShort = Math.min(src.width, src.height);
  const cap = Math.min(srcShort, opts.maxShortSide ?? Infinity);
  const ladder = [cap, ...RESOLUTION_LADDER.filter((r) => r < cap)];
  const fpsOptions = opts.fps ? [opts.fps] : src.fps > 31 ? [src.fps, 30] : [src.fps];
  const bpp = (w: number, h: number, f: number) => videoBitrate / (w * h * f);

  let pick: { width: number; height: number; fps: number } | null = null;
  outer: for (const short of ladder) {
    const size = scaleToShortSide(src.width, src.height, short);
    for (const f of fpsOptions) {
      if (bpp(size.width, size.height, f) >= minBpp) {
        pick = { ...size, fps: f };
        break outer;
      }
    }
    // Below 720p, also try 24 fps before giving up on the resolution.
    if (short <= 720 && !opts.fps && src.fps > 25 && bpp(size.width, size.height, 24) >= minBpp) {
      pick = { ...size, fps: 24 };
      break;
    }
  }
  const goodQuality = !!pick;
  if (!pick) {
    const smallest = scaleToShortSide(src.width, src.height, Math.min(cap, 240));
    pick = { ...smallest, fps: opts.fps ?? Math.min(src.fps, 24) };
  }

  const ref = scaleToShortSide(src.width, src.height, Math.min(srcShort, 480));
  const minVideoBps = ref.width * ref.height * Math.min(src.fps, 30) * minBpp;
  const audioRef = opts.hasAudio ? 64_000 : 0;
  const maxGoodDuration = budgetBits / (minVideoBps + audioRef);

  return { ...pick, videoBitrate: Math.round(videoBitrate), audioBitrate: Math.round(audioBitrate), goodQuality, maxGoodDuration };
}

/** Video bitrate for a quality preset at a given size and frame rate. */
export function bitrateForQuality(width: number, height: number, fps: number, preset: QualityPreset, codec: VideoCodec): number {
  const bpp = QUALITY_BPP[preset] * (CODEC_EFFICIENCY[codec] ?? 1);
  // Bits per pixel needed shrinks a little at high resolutions and frame rates.
  const scale = Math.pow((1920 * 1080) / Math.max(1, width * height), 0.15) * Math.pow(30 / Math.max(1, fps), 0.3);
  return Math.round(Math.max(150_000, width * height * fps * bpp * Math.min(1.6, Math.max(0.55, scale))));
}

/**
 * Next video bitrate to try after an output came out too big: measures how much the encoder
 * overshot and asks for proportionally less, with a little extra margin.
 */
export function correctBitrate(opts: {
  requestedVideoBps: number;
  actualBytes: number;
  maxBytes: number;
  audioBps: number;
  duration: number;
}): number {
  const { requestedVideoBps, actualBytes, maxBytes, audioBps, duration } = opts;
  const overhead = (b: number) => b * OVERHEAD_SHARE + OVERHEAD_FIXED;
  const actualVideoBits = Math.max(1, (actualBytes - overhead(actualBytes)) * 8 - audioBps * duration);
  const overshoot = actualVideoBits / duration / requestedVideoBps;
  const wantedVideoBits = Math.max(1, (maxBytes * TARGET_SAFETY - overhead(maxBytes)) * 8 - audioBps * duration);
  return Math.max(30_000, Math.round((wantedVideoBits / duration / Math.max(0.5, overshoot)) * 0.97));
}

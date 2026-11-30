/**
 * Turns the user's settings and a probed file into a concrete encoding plan: format, codecs,
 * resolution, frame rate, bitrates, a size estimate and any warnings. Pure (no browser APIs), so
 * the decisions are unit-tested and the UI can show estimates instantly while settings change.
 */
import {
  bitrateForQuality,
  CODEC_EFFICIENCY,
  codecLabel,
  estimateBytes,
  estimateGifBytes,
  FORMAT_MAP,
  formatBitrate,
  formatBytes,
  formatDuration,
  formatFps,
  planForSize,
  resolutionLabel,
  scaleToShortSide,
  stripExtension,
  type AudioJob,
  type FormatId,
  type MediaInfo,
  type VideoJob,
} from '@framelumo/media';
import type { VideoCodec } from 'mediabunny';
import { outputFormat, sizeLimitBytes, SIZE_PRESETS, type Settings } from './settings';

export interface Trim {
  start: number;
  end: number;
}

export interface PlanNote {
  tone: 'info' | 'warn';
  text: string;
  /** Suggests trimming the clip (shows a Trim button). */
  trim?: boolean;
}

export interface JobPlan {
  format: FormatId;
  filename: string;
  /** Output duration in seconds. */
  duration: number;
  /** Hard size limit (size goal only). */
  maxBytes: number | null;
  video: VideoJob | false;
  audio: AudioJob | false;
  gif: { width: number; fps: number; loop: boolean } | null;
  /** Expected output size in bytes. */
  estimate: number;
  /** True when the estimate is an upper bound (size limit) rather than a guess. */
  estimateIsLimit: boolean;
  /** One-line description, e.g. "720p · 30 fps · H.264 · 2.1 Mbps". */
  summary: string;
  notes: PlanNote[];
  /** Set when the job can't run at all. */
  error: string | null;
}

const AUDIO_KBPS_FOR_QUALITY = { high: 160, balanced: 128, small: 96 } as const;

function suffixFor(s: Settings): string {
  if (s.goal === 'size') {
    const p = SIZE_PRESETS.find((x) => x.id === s.sizePreset);
    if (p?.id === 'discord' || p?.id === 'nitro-basic' || p?.id === 'nitro') return p.id === 'discord' ? 'discord' : p.id;
    return `${Math.round(sizeLimitBytes(s) / 1e6)}MB`;
  }
  if (s.goal === 'shrink') return 'compressed';
  return '';
}

export function outputName(inputName: string, s: Settings, format: FormatId): string {
  const base = stripExtension(inputName) || 'video';
  const ext = FORMAT_MAP[format].ext;
  const suffix = suffixFor(s);
  const sameExt = inputName.toLowerCase().endsWith(`.${ext}`);
  return `${base}${suffix ? `-${suffix}` : sameExt ? '-converted' : ''}.${ext}`;
}

function plannedCodec(s: Settings, format: FormatId): VideoCodec {
  const fmt = FORMAT_MAP[format];
  if (s.codec !== 'auto' && fmt.videoCodecs.includes(s.codec)) return s.codec;
  return fmt.videoCodecs[0] ?? 'avc';
}

function codecList(first: VideoCodec, format: FormatId): VideoCodec[] {
  return [first, ...FORMAT_MAP[format].videoCodecs.filter((c) => c !== first)];
}

/** Source bitrate of the video stream, estimated from the file when the container doesn't say. */
function sourceVideoBitrate(info: MediaInfo): number {
  const v = info.video?.bitrate;
  if (v && v > 0) return v;
  const audio = info.audio?.bitrate ?? (info.audio ? 128_000 : 0);
  return Math.max(100_000, info.bitrate - audio);
}

const fmtSize = (w: number, h: number) => resolutionLabel(w, h);

export function planJob(info: MediaInfo, s: Settings, trim: Trim | null): JobPlan {
  const duration = Math.max(0.05, trim ? trim.end - trim.start : info.duration);
  const share = duration / Math.max(0.05, info.duration);
  const hasVideo = !!info.video;
  const format = outputFormat(s, hasVideo);
  const fmt = FORMAT_MAP[format];
  const filename = outputName(info.name, s, format);
  const base: JobPlan = {
    format,
    filename,
    duration,
    maxBytes: null,
    video: false,
    audio: false,
    gif: null,
    estimate: 0,
    estimateIsLimit: false,
    summary: '',
    notes: [],
    error: null,
  };
  const fail = (error: string): JobPlan => ({ ...base, error });

  // ---- Audio only (extract audio, or the input has no video)
  if (fmt.kind === 'audio') {
    if (!info.audio) return fail('This file has no sound.');
    if (!info.audio.canDecode && !fmt.copyAudioCodecs.includes(info.audio.codec!)) {
      return fail(`Your browser can't decode the ${codecLabel(info.audio.codec)} sound in this file.`);
    }
    const srcKbps = (info.audio.bitrate ?? 0) / 1000;
    let kbps = s.goal === 'audio' ? s.audioKbps : s.goal === 'shrink' ? AUDIO_KBPS_FOR_QUALITY[s.quality] : 192;
    let maxBytes: number | null = null;
    if (s.goal === 'size') {
      maxBytes = sizeLimitBytes(s);
      const plan = planForSize({ maxBytes, duration, source: null, hasAudio: true, codec: 'avc' });
      kbps = Math.min(320, Math.max(24, Math.floor(plan.audioBitrate / 1000)));
    }
    const isPcm = format === 'wav';
    // Re-encoding a low-bitrate MP3 at a higher bitrate only makes it bigger: copy it instead.
    const copy = !trim && !!info.audio.codec && fmt.copyAudioCodecs.includes(info.audio.codec) && (isPcm || (srcKbps > 0 && srcKbps <= kbps * 1.05)) && s.goal !== 'size';
    const audio: AudioJob = { codecs: fmt.audioCodecs, copy, bitrate: isPcm ? undefined : kbps * 1000 };
    const estimate = copy
      ? info.size * share
      : isPcm
        ? duration * (info.audio.sampleRate || 48000) * Math.min(2, info.audio.channels || 2) * 2 + 44
        : (kbps * 1000 * duration) / 8 + 2000;
    const summary = copy ? `${codecLabel(info.audio.codec)} copied, no quality loss` : isPcm ? 'Uncompressed 16-bit PCM' : `${codecLabel(fmt.audioCodecs[0])} · ${kbps} kbps`;
    return { ...base, audio, maxBytes, estimate: maxBytes ? Math.min(maxBytes, estimate) : estimate, estimateIsLimit: !!maxBytes, summary };
  }

  // ---- GIF
  if (fmt.kind === 'gif') {
    if (!info.video) return fail('This file has no video to make a GIF from.');
    if (!info.video.canDecode) return fail(`Your browser can't decode ${codecLabel(info.video.codec)} video.`);
    const width = Math.min(s.gifWidth, info.video.width);
    const height = Math.round((width * info.video.height) / info.video.width / 2) * 2;
    const fps = Math.min(s.gifFps, Math.round(info.video.fps) || s.gifFps);
    const notes: PlanNote[] = [];
    if (duration > 12) notes.push({ tone: 'warn', text: 'GIFs get big quickly. Trim to the best few seconds for a small, smooth GIF.', trim: true });
    return {
      ...base,
      gif: { width, fps, loop: s.gifLoop },
      estimate: estimateGifBytes(width, height, fps, duration),
      summary: `${width}×${height} · ${fps} fps${s.gifLoop ? ' · loops' : ''}`,
      notes,
    };
  }

  // ---- Video formats
  if (!info.video) {
    return fail('This file has no video.');
  }
  const v = info.video;
  const codec = plannedCodec(s, format);
  const codecs = codecList(codec, format);
  const keepAudio = s.keepAudio && !!info.audio;
  const audioCodecs = fmt.audioCodecs;
  const audioCompatible = !!info.audio?.codec && fmt.copyAudioCodecs.includes(info.audio.codec);
  const videoCompatible = !!v.codec && fmt.copyVideoCodecs.includes(v.codec);
  const notes: PlanNote[] = [];
  const userShort = s.resolution === 'auto' ? null : s.resolution;
  const userFps = s.fps === 'auto' ? null : Math.min(s.fps, Math.round(v.fps) || s.fps);
  const resizing = userShort !== null && userShort < Math.min(v.width, v.height);
  const changingFps = userFps !== null && userFps < v.fps - 0.5;
  const srcVideoBps = sourceVideoBitrate(info);
  const canDecode = v.canDecode;
  const needsDecode = (copyPossible: boolean) => !copyPossible;

  const audioJob = (bitrate: number | null, allowCopy: boolean): AudioJob | false => {
    if (!keepAudio) return false;
    return {
      codecs: audioCodecs,
      copy: allowCopy && audioCompatible,
      bitrate: bitrate ?? undefined,
      channels: bitrate !== null && bitrate < 48_000 ? 1 : undefined,
    };
  };

  if (s.goal === 'size') {
    const maxBytes = sizeLimitBytes(s);
    // Already small enough and compatible: just copy into the right container (instant, lossless).
    if (info.size <= maxBytes && !trim && !resizing && !changingFps && videoCompatible && (!keepAudio || audioCompatible) && s.codec === 'auto') {
      return {
        ...base,
        maxBytes,
        video: { codecs, copy: true },
        audio: audioJob(null, true),
        estimate: info.size,
        summary: `Already under ${formatBytes(maxBytes)}: copied without re-encoding`,
      };
    }
    if (!canDecode) return fail(`Your browser can't decode ${codecLabel(v.codec)} video, so it can't be compressed here. Try Chrome or Edge on Windows or macOS.`);
    const plan = planForSize({
      maxBytes,
      duration,
      source: { width: v.width, height: v.height, fps: v.fps },
      hasAudio: keepAudio,
      codec,
      maxShortSide: userShort ?? undefined,
      fps: userFps ?? undefined,
    });
    if (!plan.goodQuality) {
      const limit = formatDuration(Math.max(1, Math.floor(plan.maxGoodDuration)));
      notes.push({
        tone: 'warn',
        text: `${formatDuration(duration)} is long for ${formatBytes(maxBytes)}, so it will look rough. Trim it to about ${limit} or less, or pick a bigger limit.`,
        trim: true,
      });
    }
    const resized = plan.width !== v.width || plan.height !== v.height;
    const video: VideoJob = {
      codecs,
      width: resized ? plan.width : undefined,
      height: resized ? plan.height : undefined,
      frameRate: Math.abs(plan.fps - v.fps) > 0.5 ? plan.fps : undefined,
      bitrate: plan.videoBitrate,
      // Longer key-frame spacing saves bits when every byte counts.
      keyFrameInterval: 5,
    };
    return {
      ...base,
      maxBytes,
      video,
      audio: audioJob(plan.audioBitrate, false),
      estimate: Math.min(maxBytes, estimateBytes(plan.videoBitrate, keepAudio ? plan.audioBitrate : 0, duration)),
      estimateIsLimit: true,
      summary: `${fmtSize(plan.width, plan.height)} · ${formatFps(plan.fps)} fps · ${codecLabel(codec)} · ${formatBitrate(plan.videoBitrate)}`,
      notes,
    };
  }

  // Resolution and frame rate for shrink / convert.
  const size = userShort !== null ? scaleToShortSide(v.width, v.height, userShort) : { width: v.width, height: v.height };
  const fps = userFps ?? v.fps;
  const pixelShare = (size.width * size.height) / Math.max(1, v.width * v.height);
  const fpsShare = fps / Math.max(1, v.fps);

  if (s.goal === 'convert') {
    const copyVideo = videoCompatible && !resizing && !changingFps && s.codec === 'auto';
    if (needsDecode(copyVideo) && !canDecode) return fail(`Your browser can't decode ${codecLabel(v.codec)} video. Choose MKV to copy it without re-encoding, or try Chrome or Edge.`);
    // When re-encoding, aim for "high" quality but never above the source's bitrate.
    const target = Math.min(bitrateForQuality(size.width, size.height, fps, 'high', codec), srcVideoBps * pixelShare * fpsShare * 1.1 * (CODEC_EFFICIENCY[codec] / (CODEC_EFFICIENCY[v.codec ?? 'avc'] ?? 1)));
    const videoBps = copyVideo ? srcVideoBps : Math.max(200_000, target);
    const audioBps = keepAudio ? (audioCompatible ? (info.audio!.bitrate ?? 128_000) : 192_000) : 0;
    const video: VideoJob = copyVideo
      ? { codecs, copy: true }
      : { codecs, width: resizing ? size.width : undefined, height: resizing ? size.height : undefined, frameRate: changingFps ? fps : undefined, bitrate: Math.round(videoBps) };
    if (!copyVideo && !resizing) notes.push({ tone: 'info', text: `${codecLabel(v.codec)} can't go into ${fmt.label} as-is, so the video is re-encoded at high quality.` });
    return {
      ...base,
      video,
      audio: audioJob(audioCompatible ? null : 192_000, true),
      estimate: copyVideo && (!keepAudio || audioCompatible) ? info.size * share : estimateBytes(videoBps, audioBps, duration),
      summary: copyVideo
        ? `${codecLabel(v.codec)} copied without re-encoding (fast, lossless)`
        : `${fmtSize(size.width, size.height)} · ${formatFps(fps)} fps · ${codecLabel(codec)} · ${formatBitrate(videoBps)}`,
      notes,
    };
  }

  // ---- shrink: quality preset
  if (!canDecode) return fail(`Your browser can't decode ${codecLabel(v.codec)} video, so it can't be compressed here. Try Chrome or Edge on Windows or macOS.`);
  const wanted = bitrateForQuality(size.width, size.height, fps, s.quality, codec);
  // Never ask for more than the source had (scaled to the new size), or the file gets bigger.
  const ceiling = srcVideoBps * Math.pow(pixelShare, 0.75) * fpsShare * 0.8 * (CODEC_EFFICIENCY[codec] / (CODEC_EFFICIENCY[v.codec ?? 'avc'] ?? 1));
  const videoBps = Math.round(Math.max(120_000, Math.min(wanted, ceiling)));
  const audioKbps = AUDIO_KBPS_FOR_QUALITY[s.quality];
  const srcAudioKbps = (info.audio?.bitrate ?? 0) / 1000;
  const copyAudio = audioCompatible && srcAudioKbps > 0 && srcAudioKbps <= audioKbps * 1.1;
  const audioBps = keepAudio ? (copyAudio ? srcAudioKbps * 1000 : audioKbps * 1000) : 0;
  const estimate = estimateBytes(videoBps, audioBps, duration);
  if (wanted > ceiling) {
    notes.push({ tone: 'info', text: 'This video is already well compressed, so it will only get a little smaller. Choose a lower resolution to save more.' });
  }
  return {
    ...base,
    video: {
      codecs,
      width: resizing ? size.width : undefined,
      height: resizing ? size.height : undefined,
      frameRate: changingFps ? fps : undefined,
      bitrate: videoBps,
    },
    audio: audioJob(copyAudio ? null : audioKbps * 1000, true),
    estimate,
    summary: `${fmtSize(size.width, size.height)} · ${formatFps(fps)} fps · ${codecLabel(codec)} · ${formatBitrate(videoBps)}`,
    notes,
  };
}

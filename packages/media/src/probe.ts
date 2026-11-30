/**
 * Reads a media file's container and track details (duration, resolution, codecs, frame rate…)
 * without decoding it, using Mediabunny. Works for files of any size: only the parts needed are read.
 */
import {
  ADTS,
  BlobSource,
  CanvasSink,
  FLAC,
  Input,
  MATROSKA,
  MP3,
  MP4,
  MPEG_TS,
  OGG,
  QTFF,
  WAVE,
  WEBM,
  type AudioCodec,
  type InputFormat,
  type VideoCodec,
} from 'mediabunny';
import { extensionOf } from './format';

/** Containers we can read (everything Mediabunny supports except streaming playlists). */
export const INPUT_FORMATS: InputFormat[] = [MP4, QTFF, WEBM, MATROSKA, MP3, WAVE, OGG, ADTS, FLAC, MPEG_TS];

/** `accept` attribute for file pickers: media types plus extensions browsers often don't map. */
export const MEDIA_ACCEPT = 'video/*,audio/*,.mkv,.mov,.m4v,.ts,.mts,.m2ts,.flac,.opus,.ogg,.oga,.aac,.m4a,.wav,.mp3,.webm,.3gp';

export const READABLE_FORMATS_TEXT = 'MP4, MOV, MKV, WebM, MPEG-TS, MP3, WAV, M4A, AAC, OGG, Opus and FLAC';

export interface VideoInfo {
  codec: VideoCodec | null;
  /** Display size (rotation and pixel aspect ratio applied). */
  width: number;
  height: number;
  rotation: number;
  fps: number;
  bitrate: number | null;
  canDecode: boolean;
  hdr: boolean;
}

export interface AudioInfo {
  codec: AudioCodec | null;
  sampleRate: number;
  channels: number;
  bitrate: number | null;
  canDecode: boolean;
}

export interface MediaInfo {
  name: string;
  size: number;
  /** Container name, e.g. "MP4" or "Matroska". */
  container: string;
  mimeType: string;
  /** Duration in seconds, measured from the first timestamp. */
  duration: number;
  /** Timestamp of the first sample (some files don't start at 0). */
  startTime: number;
  /** Average total bitrate in bits/s. */
  bitrate: number;
  video: VideoInfo | null;
  audio: AudioInfo | null;
}

export class MediaReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MediaReadError';
  }
}

const UNSUPPORTED_EXT: Record<string, string> = {
  avi: 'AVI',
  wmv: 'WMV',
  flv: 'FLV',
  rm: 'RealMedia',
  rmvb: 'RealMedia',
  vob: 'DVD VOB',
  mpg: 'MPEG-PS',
  mpeg: 'MPEG-PS',
  wma: 'WMA',
  amr: 'AMR',
  gif: 'GIF',
};

/** Opens a file with Mediabunny. Remember to `dispose()` the input when done. */
export function openInput(file: Blob): Input {
  return new Input({ source: new BlobSource(file), formats: INPUT_FORMATS });
}

async function frameRateOf(track: Awaited<ReturnType<Input['getPrimaryVideoTrack']>>): Promise<number> {
  if (!track) return 0;
  try {
    const m = await track.computeFrameRateMetrics({ targetPacketCount: 120 });
    const fps = m.bestGuessFrameRate;
    if (isFinite(fps) && fps > 0 && fps < 1000) return fps;
  } catch {
    /* fall through */
  }
  try {
    const stats = await track.computePacketStats(120);
    if (isFinite(stats.averagePacketRate) && stats.averagePacketRate > 0) return stats.averagePacketRate;
  } catch {
    /* fall through */
  }
  return 30;
}

/** Reads everything we need to know about a media file. Throws MediaReadError with a helpful message. */
export async function probe(file: File): Promise<MediaInfo> {
  const input = openInput(file);
  try {
    return await probeInput(input, file);
  } finally {
    input.dispose();
  }
}

export async function probeInput(input: Input, file: File): Promise<MediaInfo> {
  const name = file.name;
  let readable = false;
  try {
    readable = await input.canRead();
  } catch {
    readable = false;
  }
  if (!readable) {
    const ext = extensionOf(name);
    const known = UNSUPPORTED_EXT[ext];
    if (known) throw new MediaReadError(`${known} files can't be opened in the browser. Supported formats: ${READABLE_FORMATS_TEXT}.`);
    throw new MediaReadError(`"${name}" isn't a video or audio file we can read. Supported formats: ${READABLE_FORMATS_TEXT}.`);
  }

  const format = await input.getFormat();
  const videoTrack = await input.getPrimaryVideoTrack();
  const audioTrack = await input.getPrimaryAudioTrack();
  if (!videoTrack && !audioTrack) throw new MediaReadError(`"${name}" has no video or audio in it.`);

  const tracks = [videoTrack, audioTrack].filter((t): t is NonNullable<typeof t> => !!t);
  let startTime = 0;
  let duration = 0;
  try {
    startTime = Math.max(0, await input.getFirstTimestamp(tracks));
    duration = (await input.computeDuration(tracks)) - startTime;
  } catch {
    duration = (await input.getDurationFromMetadata().catch(() => null)) ?? 0;
  }
  if (!isFinite(duration) || duration <= 0) throw new MediaReadError(`"${name}" appears to be empty or damaged.`);

  let video: VideoInfo | null = null;
  if (videoTrack) {
    const [codec, width, height, rotation, canDecode, bitrate, hdr, fps] = await Promise.all([
      videoTrack.getCodec(),
      videoTrack.getDisplayWidth(),
      videoTrack.getDisplayHeight(),
      videoTrack.getRotation(),
      videoTrack.canDecode().catch(() => false),
      videoTrack.getAverageBitrate().catch(() => null),
      videoTrack.hasHighDynamicRange().catch(() => false),
      frameRateOf(videoTrack),
    ]);
    // Cover art in audio files (a single still frame) isn't a video.
    const still = await videoTrack.hasOnlyKeyPackets().catch(() => false);
    const packets = still ? await videoTrack.computePacketStats(3).catch(() => null) : null;
    if (!(still && packets && packets.packetCount <= 2)) {
      video = { codec, width, height, rotation, fps, bitrate, canDecode, hdr };
    }
  }

  let audio: AudioInfo | null = null;
  if (audioTrack) {
    const [codec, sampleRate, channels, canDecode, bitrate] = await Promise.all([
      audioTrack.getCodec(),
      audioTrack.getSampleRate(),
      audioTrack.getNumberOfChannels(),
      audioTrack.canDecode().catch(() => false),
      audioTrack.getAverageBitrate().catch(() => null),
    ]);
    audio = { codec, sampleRate, channels, bitrate, canDecode };
  }
  if (!video && !audio) throw new MediaReadError(`"${name}" has no video or audio in it.`);

  return {
    name,
    size: file.size,
    container: format.name,
    mimeType: (await input.getMimeType().catch(() => file.type)) || file.type,
    duration,
    startTime,
    bitrate: (file.size * 8) / duration,
    video,
    audio,
  };
}

/**
 * Renders one frame of a video as a JPEG (for thumbnails). Returns null when the browser can't
 * decode the video.
 */
export async function videoThumbnail(file: Blob, opts: { at?: number; width?: number } = {}): Promise<Blob | null> {
  const input = openInput(file);
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track || !(await track.canDecode().catch(() => false))) return null;
    const width = opts.width ?? 320;
    const w = Math.max(2, Math.round(width / 2) * 2);
    const dw = await track.getDisplayWidth();
    const dh = await track.getDisplayHeight();
    const h = Math.max(2, Math.round((w * dh) / Math.max(1, dw) / 2) * 2);
    const sink = new CanvasSink(track, { width: w, height: h, fit: 'contain', poolSize: 1 });
    const start = await track.getFirstTimestamp().catch(() => 0);
    const duration = await track.computeDuration().catch(() => 0);
    const at = opts.at ?? Math.min(start + Math.max(0.5, (duration - start) * 0.1), start + 8);
    const wrapped = (await sink.getCanvas(at)) ?? (await sink.getCanvas(start));
    if (!wrapped) return null;
    const canvas = wrapped.canvas;
    if (typeof OffscreenCanvas !== 'undefined' && canvas instanceof OffscreenCanvas) return await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.82 });
    return await new Promise<Blob | null>((resolve) => (canvas as HTMLCanvasElement).toBlob(resolve, 'image/jpeg', 0.82));
  } catch {
    return null;
  } finally {
    input.dispose();
  }
}

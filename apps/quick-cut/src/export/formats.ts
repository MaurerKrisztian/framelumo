import {
  type AudioCodec,
  canEncodeAudio,
  getEncodableVideoCodecs,
  MkvOutputFormat,
  MovOutputFormat,
  Mp3OutputFormat,
  Mp4OutputFormat,
  OggOutputFormat,
  type OutputFormat,
  type VideoCodec,
  WavOutputFormat,
  WebMOutputFormat,
} from 'mediabunny';

export type ExportFormat = 'mp4' | 'webm' | 'mov' | 'mkv' | 'gif' | 'mp3' | 'wav' | 'm4a' | 'ogg' | 'aac';

export interface FormatInfo {
  id: ExportFormat;
  label: string;
  ext: string;
  kind: 'video' | 'audio' | 'gif';
  description: string;
  videoCodecs: VideoCodec[];
  audioCodecs: AudioCodec[];
  make: () => OutputFormat;
}

export const FORMATS: FormatInfo[] = [
  {
    id: 'mp4',
    label: 'MP4',
    ext: 'mp4',
    kind: 'video',
    description: 'Plays everywhere. Best for sharing.',
    videoCodecs: ['avc', 'hevc', 'av1', 'vp9'],
    audioCodecs: ['aac', 'opus'],
    make: () => new Mp4OutputFormat({ fastStart: 'in-memory' }),
  },
  {
    id: 'webm',
    label: 'WebM',
    ext: 'webm',
    kind: 'video',
    description: 'Open format, great for the web.',
    videoCodecs: ['vp9', 'av1', 'vp8'],
    audioCodecs: ['opus', 'vorbis'],
    make: () => new WebMOutputFormat(),
  },
  {
    id: 'mov',
    label: 'MOV',
    ext: 'mov',
    kind: 'video',
    description: 'QuickTime, for Apple workflows.',
    videoCodecs: ['avc', 'hevc'],
    audioCodecs: ['aac', 'pcm-s16'],
    make: () => new MovOutputFormat({ fastStart: 'in-memory' }),
  },
  {
    id: 'mkv',
    label: 'MKV',
    ext: 'mkv',
    kind: 'video',
    description: 'Matroska, holds any codec.',
    videoCodecs: ['avc', 'hevc', 'vp9', 'av1', 'vp8'],
    audioCodecs: ['opus', 'aac', 'flac', 'pcm-s16'],
    make: () => new MkvOutputFormat(),
  },
  {
    id: 'gif',
    label: 'GIF',
    ext: 'gif',
    kind: 'gif',
    description: 'Animated image, no sound.',
    videoCodecs: [],
    audioCodecs: [],
    make: () => new Mp4OutputFormat(),
  },
  {
    id: 'mp3',
    label: 'MP3',
    ext: 'mp3',
    kind: 'audio',
    description: 'Audio only, universal.',
    videoCodecs: [],
    audioCodecs: ['mp3'],
    make: () => new Mp3OutputFormat(),
  },
  {
    id: 'wav',
    label: 'WAV',
    ext: 'wav',
    kind: 'audio',
    description: 'Uncompressed audio, lossless.',
    videoCodecs: [],
    audioCodecs: ['pcm-s16'],
    make: () => new WavOutputFormat(),
  },
  {
    id: 'm4a',
    label: 'M4A',
    ext: 'm4a',
    kind: 'audio',
    description: 'AAC audio, small and high quality.',
    videoCodecs: [],
    audioCodecs: ['aac'],
    make: () => new Mp4OutputFormat({ fastStart: 'in-memory' }),
  },
  {
    id: 'ogg',
    label: 'OGG',
    ext: 'ogg',
    kind: 'audio',
    description: 'Opus audio, open format.',
    videoCodecs: [],
    audioCodecs: ['opus', 'vorbis'],
    make: () => new OggOutputFormat(),
  },
];

export const FORMAT_MAP = Object.fromEntries(FORMATS.map((f) => [f.id, f])) as Record<ExportFormat, FormatInfo>;

export const VIDEO_CODEC_LABEL: Record<string, string> = {
  avc: 'H.264',
  hevc: 'H.265 / HEVC',
  vp9: 'VP9',
  av1: 'AV1',
  vp8: 'VP8',
};

export const AUDIO_CODEC_LABEL: Record<string, string> = {
  aac: 'AAC',
  opus: 'Opus',
  mp3: 'MP3',
  vorbis: 'Vorbis',
  flac: 'FLAC',
  'pcm-s16': 'PCM 16-bit',
};

let aacRegistered = false;
let mp3Registered = false;

/** Makes sure an encoder exists for the codec, loading a WASM polyfill if the browser lacks one. */
export async function ensureAudioEncoder(codec: AudioCodec): Promise<boolean> {
  if (codec.startsWith('pcm')) return true;
  if (await canEncodeAudio(codec).catch(() => false)) return true;
  try {
    if (codec === 'aac' && !aacRegistered) {
      const { registerAacEncoder } = await import('@mediabunny/aac-encoder');
      registerAacEncoder();
      aacRegistered = true;
    } else if (codec === 'mp3' && !mp3Registered) {
      const { registerMp3Encoder } = await import('@mediabunny/mp3-encoder');
      registerMp3Encoder();
      mp3Registered = true;
    }
  } catch (e) {
    console.warn('Encoder polyfill failed to load', e);
    return false;
  }
  return canEncodeAudio(codec).catch(() => false);
}

/** First audio codec of the format that can be encoded (with polyfills). */
export async function pickAudioCodec(format: FormatInfo, preferred?: AudioCodec | null): Promise<AudioCodec | null> {
  const list = preferred ? [preferred, ...format.audioCodecs.filter((c) => c !== preferred)] : format.audioCodecs;
  for (const c of list) if (await ensureAudioEncoder(c)) return c;
  return null;
}

const videoCodecCache = new Map<string, VideoCodec[]>();

export async function encodableVideoCodecs(format: FormatInfo, width: number, height: number): Promise<VideoCodec[]> {
  if (!format.videoCodecs.length) return [];
  const key = `${format.id}:${width}x${height}`;
  const hit = videoCodecCache.get(key);
  if (hit) return hit;
  let list: VideoCodec[] = [];
  try {
    list = await getEncodableVideoCodecs(format.videoCodecs, { width, height });
  } catch {
    list = [];
  }
  // Keep the format's preference order.
  list = format.videoCodecs.filter((c) => list.includes(c));
  videoCodecCache.set(key, list);
  return list;
}

export function safeFilename(name: string): string {
  return (name || 'export').replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 120) || 'export';
}

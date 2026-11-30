/** Output formats the tools can write, with the codecs each one should use. */
import {
  MkvOutputFormat,
  MovOutputFormat,
  Mp3OutputFormat,
  Mp4OutputFormat,
  OggOutputFormat,
  WavOutputFormat,
  WebMOutputFormat,
  type AudioCodec,
  type OutputFormat,
  type VideoCodec,
} from 'mediabunny';

export type FormatId = 'mp4' | 'webm' | 'mov' | 'mkv' | 'gif' | 'mp3' | 'm4a' | 'wav' | 'ogg';

export interface FormatInfo {
  id: FormatId;
  label: string;
  ext: string;
  mime: string;
  kind: 'video' | 'audio' | 'gif';
  description: string;
  /** Codecs to encode video with, best first (compatibility before compression). */
  videoCodecs: VideoCodec[];
  /** Source video codecs that may be copied without re-encoding and still play widely. */
  copyVideoCodecs: VideoCodec[];
  audioCodecs: AudioCodec[];
  copyAudioCodecs: AudioCodec[];
  /**
   * Creates the Mediabunny output format. `disk` = the file is streamed to storage while it is
   * written, so MP4/MOV reserve room for their index up front (fast start without buffering the
   * whole file in memory).
   */
  create(target: 'disk' | 'memory'): OutputFormat;
}

const isobmff = (target: 'disk' | 'memory') => ({ fastStart: target === 'disk' ? ('reserve' as const) : ('in-memory' as const) });

export const FORMATS: FormatInfo[] = [
  {
    id: 'mp4',
    label: 'MP4',
    ext: 'mp4',
    mime: 'video/mp4',
    kind: 'video',
    description: 'Plays everywhere: phones, Discord, WhatsApp, YouTube',
    videoCodecs: ['avc', 'hevc', 'av1', 'vp9'],
    copyVideoCodecs: ['avc', 'hevc'],
    audioCodecs: ['aac', 'opus'],
    copyAudioCodecs: ['aac', 'mp3'],
    create: (t) => new Mp4OutputFormat(isobmff(t)),
  },
  {
    id: 'webm',
    label: 'WebM',
    ext: 'webm',
    mime: 'video/webm',
    kind: 'video',
    description: 'Open format for the web, small files',
    videoCodecs: ['vp9', 'av1', 'vp8'],
    copyVideoCodecs: ['vp9', 'av1', 'vp8'],
    audioCodecs: ['opus', 'vorbis'],
    copyAudioCodecs: ['opus', 'vorbis'],
    create: () => new WebMOutputFormat(),
  },
  {
    id: 'mov',
    label: 'MOV',
    ext: 'mov',
    mime: 'video/quicktime',
    kind: 'video',
    description: 'QuickTime, for Apple apps like iMovie and Final Cut',
    videoCodecs: ['avc', 'hevc'],
    copyVideoCodecs: ['avc', 'hevc', 'prores'],
    audioCodecs: ['aac', 'pcm-s16'],
    copyAudioCodecs: ['aac', 'pcm-s16', 'pcm-s24'],
    create: (t) => new MovOutputFormat(isobmff(t)),
  },
  {
    id: 'mkv',
    label: 'MKV',
    ext: 'mkv',
    mime: 'video/x-matroska',
    kind: 'video',
    description: 'Matroska: keeps any codec, popular for archives',
    videoCodecs: ['avc', 'hevc', 'vp9', 'av1'],
    copyVideoCodecs: ['avc', 'hevc', 'vp9', 'av1', 'vp8', 'prores'],
    audioCodecs: ['opus', 'aac', 'flac'],
    copyAudioCodecs: ['aac', 'opus', 'mp3', 'vorbis', 'flac', 'ac3', 'eac3', 'pcm-s16', 'pcm-s24'],
    create: () => new MkvOutputFormat(),
  },
  {
    id: 'gif',
    label: 'GIF',
    ext: 'gif',
    mime: 'image/gif',
    kind: 'gif',
    description: 'Animated image, no sound. Best for short clips',
    videoCodecs: [],
    copyVideoCodecs: [],
    audioCodecs: [],
    copyAudioCodecs: [],
    create: () => {
      throw new Error('GIFs are written by videoToGif()');
    },
  },
  {
    id: 'mp3',
    label: 'MP3',
    ext: 'mp3',
    mime: 'audio/mpeg',
    kind: 'audio',
    description: 'Audio only. Plays on anything',
    videoCodecs: [],
    copyVideoCodecs: [],
    audioCodecs: ['mp3'],
    copyAudioCodecs: ['mp3'],
    create: () => new Mp3OutputFormat(),
  },
  {
    id: 'm4a',
    label: 'M4A',
    ext: 'm4a',
    mime: 'audio/mp4',
    kind: 'audio',
    description: 'AAC audio. Small, great on Apple devices',
    videoCodecs: [],
    copyVideoCodecs: [],
    audioCodecs: ['aac'],
    copyAudioCodecs: ['aac'],
    create: (t) => new Mp4OutputFormat(isobmff(t)),
  },
  {
    id: 'wav',
    label: 'WAV',
    ext: 'wav',
    mime: 'audio/wav',
    kind: 'audio',
    description: 'Uncompressed audio, for editing',
    videoCodecs: [],
    copyVideoCodecs: [],
    audioCodecs: ['pcm-s16'],
    copyAudioCodecs: ['pcm-s16'],
    create: () => new WavOutputFormat(),
  },
  {
    id: 'ogg',
    label: 'OGG',
    ext: 'ogg',
    mime: 'audio/ogg',
    kind: 'audio',
    description: 'Opus audio, open format',
    videoCodecs: [],
    copyVideoCodecs: [],
    audioCodecs: ['opus', 'vorbis'],
    copyAudioCodecs: ['opus', 'vorbis'],
    create: () => new OggOutputFormat(),
  },
];

export const FORMAT_MAP = Object.fromEntries(FORMATS.map((f) => [f.id, f])) as Record<FormatId, FormatInfo>;

export const isFormatId = (v: unknown): v is FormatId => typeof v === 'string' && v in FORMAT_MAP;

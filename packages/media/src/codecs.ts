/**
 * Codec availability. WebCodecs support differs per browser and OS, so every choice is checked at
 * runtime; AAC and MP3 fall back to WebAssembly encoders that are downloaded only when needed.
 */
import { canEncodeAudio, getEncodableVideoCodecs, type AudioCodec, type VideoCodec } from 'mediabunny';

export const VIDEO_CODEC_LABEL: Record<string, string> = {
  avc: 'H.264',
  hevc: 'H.265 (HEVC)',
  vp9: 'VP9',
  av1: 'AV1',
  vp8: 'VP8',
  prores: 'ProRes',
};

export const AUDIO_CODEC_LABEL: Record<string, string> = {
  aac: 'AAC',
  opus: 'Opus',
  mp3: 'MP3',
  vorbis: 'Vorbis',
  flac: 'FLAC',
  ac3: 'AC-3',
  eac3: 'E-AC-3',
  dts: 'DTS',
  truehd: 'TrueHD',
  'pcm-s16': 'PCM 16-bit',
  'pcm-s24': 'PCM 24-bit',
  'pcm-f32': 'PCM float',
};

export const codecLabel = (codec: string | null | undefined): string => (codec ? (VIDEO_CODEC_LABEL[codec] ?? AUDIO_CODEC_LABEL[codec] ?? codec.toUpperCase()) : 'Unknown');

const polyfills: Partial<Record<AudioCodec, Promise<void>>> = {};

/** Makes sure an audio encoder exists for `codec`, loading a WebAssembly encoder if the browser lacks one. */
export async function ensureAudioEncoder(codec: AudioCodec, opts?: { numberOfChannels?: number; sampleRate?: number; bitrate?: number }): Promise<boolean> {
  if (codec.startsWith('pcm')) return true;
  const check = () => canEncodeAudio(codec, opts).catch(() => false);
  if (await check()) return true;
  if (codec !== 'aac' && codec !== 'mp3') return false;
  polyfills[codec] ??= (async () => {
    if (codec === 'aac') (await import('@mediabunny/aac-encoder')).registerAacEncoder();
    else (await import('@mediabunny/mp3-encoder')).registerMp3Encoder();
  })();
  try {
    await polyfills[codec];
  } catch (e) {
    delete polyfills[codec];
    console.warn(`[media] could not load the ${codec} encoder`, e);
    return false;
  }
  return check();
}

/** First audio codec in `preferred` that can be encoded here (loading polyfills as needed). */
export async function pickAudioCodec(preferred: AudioCodec[], opts?: { numberOfChannels?: number; sampleRate?: number; bitrate?: number }): Promise<AudioCodec | null> {
  for (const c of preferred) if (await ensureAudioEncoder(c, opts)) return c;
  return null;
}

const videoCache = new Map<string, Promise<VideoCodec[]>>();

/** Video codecs from `preferred` that can encode at this size, in the same order. */
export function encodableVideoCodecs(preferred: VideoCodec[], width: number, height: number, bitrate?: number): Promise<VideoCodec[]> {
  const w = Math.max(2, Math.round(width / 2) * 2);
  const h = Math.max(2, Math.round(height / 2) * 2);
  const key = `${preferred.join(',')}@${w}x${h}`;
  let hit = videoCache.get(key);
  if (!hit) {
    hit = getEncodableVideoCodecs(preferred, { width: w, height: h, bitrate })
      .then((list) => preferred.filter((c) => list.includes(c)))
      .catch(() => []);
    videoCache.set(key, hit);
  }
  return hit;
}

export async function pickVideoCodec(preferred: VideoCodec[], width: number, height: number, bitrate?: number): Promise<VideoCodec | null> {
  return (await encodableVideoCodecs(preferred, width, height, bitrate))[0] ?? null;
}

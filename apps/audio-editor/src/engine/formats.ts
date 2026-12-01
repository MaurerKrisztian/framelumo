/** The formats the editor saves, described for the export dialog (no Mediabunny here). */

export type ExportFormat = 'mp3' | 'wav' | 'm4a' | 'ogg' | 'flac';
export type WavDepth = 16 | 24 | 32;

export interface ExportFormatInfo {
  id: ExportFormat;
  label: string;
  ext: string;
  mime: string;
  codec: 'mp3' | 'pcm-s16' | 'aac' | 'opus' | 'flac';
  description: string;
  lossless: boolean;
  /** Bitrates offered (bits/s), for lossy formats. */
  bitrates?: number[];
  defaultBitrate?: number;
  maxBitrate?: number;
  /** Writes title/artist/cover tags. */
  tags: boolean;
}

export const EXPORT_FORMATS: Record<ExportFormat, ExportFormatInfo> = {
  mp3: {
    id: 'mp3',
    label: 'MP3',
    ext: 'mp3',
    mime: 'audio/mpeg',
    codec: 'mp3',
    description: 'Plays on anything',
    lossless: false,
    bitrates: [96_000, 128_000, 192_000, 256_000, 320_000],
    defaultBitrate: 192_000,
    tags: true,
  },
  wav: { id: 'wav', label: 'WAV', ext: 'wav', mime: 'audio/wav', codec: 'pcm-s16', description: 'Uncompressed, for editing', lossless: true, tags: false },
  m4a: {
    id: 'm4a',
    label: 'M4A',
    ext: 'm4a',
    mime: 'audio/mp4',
    codec: 'aac',
    description: 'AAC: small, great on Apple devices',
    lossless: false,
    bitrates: [96_000, 128_000, 192_000, 256_000, 320_000],
    defaultBitrate: 192_000,
    tags: true,
  },
  ogg: {
    id: 'ogg',
    label: 'OGG',
    ext: 'ogg',
    mime: 'audio/ogg',
    codec: 'opus',
    description: 'Opus: smallest, open format',
    lossless: false,
    bitrates: [64_000, 96_000, 128_000, 192_000, 256_000],
    defaultBitrate: 128_000,
    maxBitrate: 256_000,
    tags: true,
  },
  flac: { id: 'flac', label: 'FLAC', ext: 'flac', mime: 'audio/flac', codec: 'flac', description: 'Lossless and compressed', lossless: true, tags: true },
};

export const isExportFormat = (v: unknown): v is ExportFormat => typeof v === 'string' && v in EXPORT_FORMATS;

/** Default output for a source file: its own format when the editor writes it. */
export function defaultFormatFor(name: string, codec: string | null): ExportFormat {
  const ext = name.toLowerCase().split('.').pop() ?? '';
  if (ext === 'wav' || ext === 'aif' || ext === 'aiff') return 'wav';
  if (ext === 'flac') return 'flac';
  if (ext === 'm4a' || ext === 'aac' || ext === 'm4r') return 'm4a';
  if (ext === 'ogg' || ext === 'oga' || ext === 'opus') return 'ogg';
  if (codec?.startsWith('pcm')) return 'wav';
  return 'mp3';
}

/** Rough size of the result in bytes. */
export function estimateBytes(format: ExportFormat, seconds: number, sampleRate: number, channels: number, bitrate: number, depth: WavDepth): number {
  if (format === 'wav') return seconds * sampleRate * channels * (depth / 8) + 44;
  if (format === 'flac') return seconds * sampleRate * channels * 2 * 0.6;
  return (seconds * bitrate) / 8;
}

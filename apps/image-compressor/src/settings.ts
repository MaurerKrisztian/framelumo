import type { OutputFormat } from './encode.worker';

export type FormatChoice = 'auto' | OutputFormat;
export type Mode = 'quality' | 'size';

export interface Settings {
  /** 'auto' keeps the original format (GIF, BMP and SVG become PNG, HEIC becomes JPG). */
  format: FormatChoice;
  mode: Mode;
  /** 1..100 */
  quality: number;
  /** Size limit in kB (1 kB = 1000 bytes). */
  maxKb: number;
  /** Longest side in pixels, 0 = keep. */
  maxSide: number;
  pngColors: boolean;
  background: string;
  keepSmaller: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  format: 'auto',
  mode: 'quality',
  quality: 80,
  maxKb: 500,
  maxSide: 0,
  pngColors: false,
  background: '#ffffff',
  keepSmaller: true,
};

export const FORMAT_LABEL: Record<OutputFormat, string> = { jpeg: 'JPG', webp: 'WebP', avif: 'AVIF', png: 'PNG' };
export const FORMAT_EXT: Record<OutputFormat, string> = { jpeg: 'jpg', webp: 'webp', avif: 'avif', png: 'png' };
export const FORMAT_MIME: Record<OutputFormat, string> = { jpeg: 'image/jpeg', webp: 'image/webp', avif: 'image/avif', png: 'image/png' };

export const SIZE_PRESETS = [100, 200, 500, 1000, 2000, 5000];
export const SIDE_PRESETS = [0, 3840, 2560, 1920, 1600, 1280, 1080, 800, 640];

const FORMATS: FormatChoice[] = ['auto', 'jpeg', 'webp', 'avif', 'png'];

export function sanitizeSettings(s: Partial<Settings>): Settings {
  const d = DEFAULT_SETTINGS;
  const num = (v: unknown, lo: number, hi: number, fallback: number) => (typeof v === 'number' && isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : fallback);
  return {
    format: FORMATS.includes(s.format as FormatChoice) ? (s.format as FormatChoice) : d.format,
    mode: s.mode === 'size' ? 'size' : 'quality',
    quality: num(s.quality, 1, 100, d.quality),
    maxKb: num(s.maxKb, 10, 100_000, d.maxKb),
    maxSide: num(s.maxSide, 0, 16384, d.maxSide),
    pngColors: typeof s.pngColors === 'boolean' ? s.pngColors : d.pngColors,
    background: typeof s.background === 'string' && /^#[0-9a-f]{6}$/i.test(s.background) ? s.background : d.background,
    keepSmaller: typeof s.keepSmaller === 'boolean' ? s.keepSmaller : d.keepSmaller,
  };
}

/** The format an image is saved in for these settings. */
export function outputFormat(file: File, choice: FormatChoice): OutputFormat {
  if (choice !== 'auto') return choice;
  const t = file.type.toLowerCase();
  const name = file.name.toLowerCase();
  if (t === 'image/jpeg' || /\.jpe?g$/.test(name)) return 'jpeg';
  if (t === 'image/webp' || name.endsWith('.webp')) return 'webp';
  if (t === 'image/avif' || name.endsWith('.avif')) return 'avif';
  if (t === 'image/heic' || t === 'image/heif' || /\.hei[cf]$/.test(name)) return 'jpeg';
  return 'png';
}

/** Stable key of everything that changes the result for one file. */
export function settingsKey(s: Settings, format: OutputFormat): string {
  const q = s.mode === 'quality' ? `q${s.quality}` : `s${s.maxKb}`;
  return [format, q, s.maxSide, format === 'png' ? s.pngColors : '', format === 'jpeg' ? s.background : '', s.keepSmaller].join('|');
}

import type { FormatId } from '@framelumo/media';

export type Denoise = 'off' | 'light' | 'full';
export type Target = 'podcast' | 'streaming' | 'broadcast' | 'keep';

export interface CleanOptions {
  denoise: Denoise;
  /** 80 Hz high-pass: removes rumble, handling noise and plosive thumps. */
  rumble: boolean;
  /** Even out quiet and loud passages (e.g. two speakers at different distances). */
  level: boolean;
  target: Target;
  shortenPauses: boolean;
  /** Longest pause kept, in seconds. */
  maxPause: number;
}

export const DEFAULT_OPTIONS: CleanOptions = { denoise: 'full', rumble: true, level: true, target: 'podcast', shortenPauses: false, maxPause: 0.7 };

export const TARGETS: Record<Target, { lufs: number | null; label: string; hint: string }> = {
  podcast: { lufs: -16, label: 'Podcast', hint: '-16 LUFS: Apple Podcasts, Spotify podcasts and most apps' },
  streaming: { lufs: -14, label: 'YouTube', hint: '-14 LUFS: YouTube, Spotify music, TikTok and Instagram' },
  broadcast: { lufs: -23, label: 'Broadcast', hint: '-23 LUFS: EBU R128 for TV and radio' },
  keep: { lufs: null, label: 'Keep', hint: 'Keep the overall loudness; only stop peaks from clipping' },
};

/** Share of the denoised signal in the mix. */
export const DENOISE_MIX: Record<Denoise, number> = { off: 0, light: 0.7, full: 1 };

export function sanitizeOptions(o: Partial<CleanOptions>): CleanOptions {
  const d = DEFAULT_OPTIONS;
  return {
    denoise: o.denoise === 'off' || o.denoise === 'light' || o.denoise === 'full' ? o.denoise : d.denoise,
    rumble: typeof o.rumble === 'boolean' ? o.rumble : d.rumble,
    level: typeof o.level === 'boolean' ? o.level : d.level,
    target: o.target && o.target in TARGETS ? o.target : d.target,
    shortenPauses: typeof o.shortenPauses === 'boolean' ? o.shortenPauses : d.shortenPauses,
    maxPause: typeof o.maxPause === 'number' && isFinite(o.maxPause) ? Math.min(3, Math.max(0.2, o.maxPause)) : d.maxPause,
  };
}

/** Output formats offered for a file: its own video container, or audio. */
export function outputChoices(hasVideo: boolean, name: string): { value: FormatId; label: string }[] {
  const audio: { value: FormatId; label: string }[] = [
    { value: 'mp3', label: 'MP3' },
    { value: 'm4a', label: 'M4A' },
    { value: 'wav', label: 'WAV' },
    { value: 'ogg', label: 'OGG' },
  ];
  if (!hasVideo) return audio;
  return [{ value: videoFormatFor(name), label: 'Video' }, ...audio];
}

export function videoFormatFor(name: string): FormatId {
  const ext = name.toLowerCase().split('.').pop() ?? '';
  if (ext === 'webm') return 'webm';
  if (ext === 'mkv') return 'mkv';
  return 'mp4';
}

/** Sensible default output for a file. */
export function defaultOutput(hasVideo: boolean, name: string): FormatId {
  if (hasVideo) return videoFormatFor(name);
  const ext = name.toLowerCase().split('.').pop() ?? '';
  if (ext === 'wav' || ext === 'flac' || ext === 'aif' || ext === 'aiff') return 'wav';
  if (ext === 'm4a' || ext === 'aac' || ext === 'mp4') return 'm4a';
  if (ext === 'ogg' || ext === 'oga' || ext === 'opus') return 'ogg';
  return 'mp3';
}

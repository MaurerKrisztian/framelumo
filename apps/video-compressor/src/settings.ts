/** What the user asks for: the goal and its options. Saved in localStorage between visits. */
import type { FormatId, QualityPreset } from '@framelumo/media';
import type { VideoCodec } from 'mediabunny';

export type Goal = 'size' | 'shrink' | 'convert' | 'gif' | 'audio';
export type VideoFormatId = 'mp4' | 'webm' | 'mov' | 'mkv';
export type AudioFormatId = 'mp3' | 'm4a' | 'wav' | 'ogg';

export interface SizePreset {
  id: string;
  label: string;
  /** Limit in MB (decimal); null for the custom value. */
  mb: number | null;
  hint: string;
}

/** Discord limits as of 2026: 20 MB free, 50 MB Nitro Basic, 500 MB Nitro. */
export const SIZE_PRESETS: SizePreset[] = [
  { id: 'discord', label: 'Discord', mb: 20, hint: 'Free accounts, 20 MB' },
  { id: 'nitro-basic', label: 'Nitro Basic', mb: 50, hint: 'Discord Nitro Basic, 50 MB' },
  { id: 'nitro', label: 'Nitro', mb: 500, hint: 'Discord Nitro, 500 MB' },
  { id: '10mb', label: '10 MB', mb: 10, hint: 'Old Discord limit, many forums' },
  { id: '25mb', label: '25 MB', mb: 25, hint: 'Email attachments (Gmail)' },
  { id: 'custom', label: 'Custom', mb: null, hint: 'Any size you need' },
];

export interface Settings {
  goal: Goal;
  sizePreset: string;
  customMB: number;
  quality: QualityPreset;
  format: VideoFormatId;
  audioFormat: AudioFormatId;
  /** kbps for MP3 / M4A / OGG. */
  audioKbps: number;
  /** Max short side in px, or 'auto'. */
  resolution: 'auto' | number;
  fps: 'auto' | number;
  codec: 'auto' | VideoCodec;
  keepAudio: boolean;
  gifWidth: number;
  gifFps: number;
  gifLoop: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  goal: 'size',
  sizePreset: 'discord',
  customMB: 8,
  quality: 'balanced',
  format: 'mp4',
  audioFormat: 'mp3',
  audioKbps: 192,
  resolution: 'auto',
  fps: 'auto',
  codec: 'auto',
  keepAudio: true,
  gifWidth: 480,
  gifFps: 15,
  gifLoop: true,
};

export function sizeLimitBytes(s: Settings): number {
  const preset = SIZE_PRESETS.find((p) => p.id === s.sizePreset) ?? SIZE_PRESETS[0];
  const mb = preset.mb ?? Math.max(0.5, s.customMB || 1);
  return Math.round(mb * 1_000_000);
}

export function sizeLimitLabel(s: Settings): string {
  const preset = SIZE_PRESETS.find((p) => p.id === s.sizePreset);
  const mb = sizeLimitBytes(s) / 1_000_000;
  const amount = `${Number.isInteger(mb) ? mb : mb.toFixed(1)} MB`;
  return preset && preset.mb !== null && !/MB$/.test(preset.label) ? `${preset.label} (${amount})` : amount;
}

const GOALS: Goal[] = ['size', 'shrink', 'convert', 'gif', 'audio'];

/** Repairs settings loaded from storage (older versions, hand edits). */
export function sanitizeSettings(raw: Settings): Settings {
  const s = { ...DEFAULT_SETTINGS, ...raw };
  if (!GOALS.includes(s.goal)) s.goal = DEFAULT_SETTINGS.goal;
  if (!SIZE_PRESETS.some((p) => p.id === s.sizePreset)) s.sizePreset = DEFAULT_SETTINGS.sizePreset;
  if (!['mp4', 'webm', 'mov', 'mkv'].includes(s.format)) s.format = 'mp4';
  if (!['mp3', 'm4a', 'wav', 'ogg'].includes(s.audioFormat)) s.audioFormat = 'mp3';
  if (!['high', 'balanced', 'small'].includes(s.quality)) s.quality = 'balanced';
  if (!(typeof s.customMB === 'number' && s.customMB > 0)) s.customMB = DEFAULT_SETTINGS.customMB;
  return s;
}

/** Output container for a goal (audio-only inputs get an audio container). */
export function outputFormat(s: Settings, hasVideo: boolean): FormatId {
  if (s.goal === 'gif') return 'gif';
  if (s.goal === 'audio') return s.audioFormat;
  if (!hasVideo) return s.format === 'webm' || s.format === 'mkv' ? 'ogg' : 'm4a';
  return s.format;
}

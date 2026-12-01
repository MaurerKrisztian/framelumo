/** What the page is doing, and the formats it offers. Shared by the page and the AI tools. */
import type { FormatId } from '@framelumo/media';
import type { Device, OutputId } from './model';

export type Step = 'download' | 'loading' | 'decode' | 'separate' | 'encode';

export type Phase =
  | { kind: 'idle' }
  | { kind: 'probing' }
  | { kind: 'ready' }
  | { kind: 'running'; step: Step; progress: number | null; loaded?: number; total?: number; piece?: number; pieces?: number; secondsLeft?: number | null }
  | { kind: 'done'; outputs: { id: OutputId; file: File }[]; ms: number; device: Device }
  | { kind: 'error'; message: string };

/** Audio formats offered, plus the file's own video container for videos. */
export function outputChoices(hasVideo: boolean, name: string): { value: FormatId; label: string }[] {
  const audio: { value: FormatId; label: string }[] = [
    { value: 'mp3', label: 'MP3' },
    { value: 'm4a', label: 'M4A' },
    { value: 'wav', label: 'WAV' },
  ];
  return hasVideo ? [{ value: videoFormatFor(name), label: 'Video' }, ...audio] : audio;
}

export function videoFormatFor(name: string): FormatId {
  const ext = name.toLowerCase().split('.').pop() ?? '';
  return ext === 'webm' ? 'webm' : ext === 'mkv' ? 'mkv' : 'mp4';
}

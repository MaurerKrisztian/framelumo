/** Times, tempos and colours as the mixer shows them. */
import type { TransitionKind } from '../engine/types';

/** 1:02:03 or 4:05. */
export function formatTime(seconds: number, hours = seconds >= 3600): string {
  const s = Math.max(0, Math.floor(seconds + 1e-6));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return hours ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** 4:05.3 */
export function formatPrecise(seconds: number): string {
  const s = Math.max(0, seconds);
  return `${formatTime(s)}.${Math.floor((s % 1) * 10)}`;
}

/** "1 h 52 min", "38 min", "45 s". */
export function formatLength(seconds: number): string {
  const s = Math.round(seconds);
  if (s < 60) return `${s} s`;
  const h = Math.floor(s / 3600);
  const m = Math.round((s % 3600) / 60);
  return h ? `${h} h ${m} min` : `${m} min`;
}

export const formatBpm = (bpm: number | null | undefined) => (bpm ? (Math.round(bpm * 10) / 10).toFixed(1) : '–');

/** One colour per song (the list and the timeline share them). */
const PALETTE = ['#2dd4bf', '#f59e0b', '#60a5fa', '#f472b6', '#a3e635', '#c084fc', '#fb923c', '#38bdf8', '#facc15', '#f87171'];
export const songColor = (index: number) => PALETTE[((index % PALETTE.length) + PALETTE.length) % PALETTE.length];

export const KIND_LABELS: Record<TransitionKind, string> = {
  blend: 'Blend',
  bass: 'Bass swap',
  filter: 'Filter sweep',
  echo: 'Echo out',
  cut: 'Cut',
  gap: 'Gap',
};

export const KIND_HINTS: Record<TransitionKind, string> = {
  blend: 'Smooth crossfade',
  bass: 'Crossfade, basses swapped mid-way',
  filter: 'The old song fades into a high-pass sweep',
  echo: 'The last beat echoes out as the next song starts',
  cut: 'Straight to the next song, on the beat',
  gap: 'Fade out, pause, then the next song',
};

/**
 * The tracklist of a mix: when each song takes over (the middle of its transition in, so skipping
 * to a time lands on the song), as text for a description (YouTube chapters, SoundCloud) and as a
 * CUE sheet that players use to show and skip between the songs of one long file.
 */
import { camelotName } from './keys';
import type { MixTrack, Plan } from './types';

export interface TracklistEntry {
  id: string;
  /** Mix seconds where the song takes over. */
  at: number;
  title: string;
  artist: string;
  bpm: number | null;
  key: number | null;
}

export function tracklist(plan: Plan, tracks: MixTrack[], keyOf: (id: string) => number | null = () => null): TracklistEntry[] {
  const byId = new Map(tracks.map((t) => [t.id, t]));
  const out: TracklistEntry[] = [];
  plan.placements.forEach((p, i) => {
    const t = byId.get(p.id);
    if (!t) return;
    const tr = plan.transitions.find((x) => x.to === i);
    let at = i === 0 ? 0 : tr ? (tr.start + tr.end) / 2 : p.inAt;
    // Never before the song before it took over (chapters must go up).
    if (out.length) at = Math.max(at, out[out.length - 1].at + 1);
    out.push({ id: p.id, at, title: t.title || t.name, artist: t.artist, bpm: p.bpm, key: keyOf(p.id) });
  });
  return out;
}

/** 1:02:03 or 4:05. */
export function clock(seconds: number, hours = seconds >= 3600): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return hours ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

const nameOf = (e: TracklistEntry) => (e.artist ? `${e.artist} – ${e.title}` : e.title);

/** Plain text: one line per song with its start time (works as YouTube chapters). */
export function tracklistText(entries: TracklistEntry[], name: string, duration: number, details = false): string {
  const hours = duration >= 3600;
  const lines = entries.map((e) => {
    const extra = details ? [e.bpm ? `${Math.round(e.bpm)} BPM` : '', camelotName(e.key)].filter(Boolean).join(', ') : '';
    return `${clock(e.at, hours)} ${nameOf(e)}${extra ? ` (${extra})` : ''}`;
  });
  return `${name} (${clock(duration, hours)})\n\n${lines.join('\n')}\n`;
}

const cueText = (s: string) => s.replace(/"/g, "'").replace(/[\r\n]+/g, ' ').trim();

/** CUE time: minutes:seconds:frames (75 frames a second). */
export function cueTime(seconds: number): string {
  const f = Math.max(0, Math.round(seconds * 75));
  const m = Math.floor(f / (75 * 60));
  const s = Math.floor(f / 75) % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}:${String(f % 75).padStart(2, '0')}`;
}

export function cueSheet(entries: TracklistEntry[], name: string, fileName: string, performer = ''): string {
  const type = fileName.toLowerCase().endsWith('.mp3') ? 'MP3' : 'WAVE';
  const lines = [`TITLE "${cueText(name)}"`, `PERFORMER "${cueText(performer.trim() || 'Various Artists')}"`, `FILE "${cueText(fileName)}" ${type}`];
  entries.forEach((e, i) => {
    lines.push(`  TRACK ${String(i + 1).padStart(2, '0')} AUDIO`);
    lines.push(`    TITLE "${cueText(e.title)}"`);
    if (e.artist) lines.push(`    PERFORMER "${cueText(e.artist)}"`);
    lines.push(`    INDEX 01 ${cueTime(i === 0 ? 0 : e.at)}`);
  });
  return lines.join('\r\n') + '\r\n';
}

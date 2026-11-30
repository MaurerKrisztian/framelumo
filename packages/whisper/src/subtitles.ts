/** Reading and writing subtitle files (SRT, WebVTT) and plain transcripts. */
import type { Caption } from './captions';

/** 3661.5 → "01:01:01,500" (SRT) or "01:01:01.500" (VTT). */
export function formatStamp(t: number, sep: ',' | '.' = ','): string {
  const ms = Math.max(0, Math.round(t * 1000));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const r = ms % 1000;
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(h)}:${p(m)}:${p(s)}${sep}${p(r, 3)}`;
}

export function toSRT(caps: Caption[]): string {
  return caps.map((c, i) => `${i + 1}\n${formatStamp(c.start, ',')} --> ${formatStamp(c.end, ',')}\n${c.text}\n`).join('\n');
}

export function toVTT(caps: Caption[]): string {
  return `WEBVTT\n\n${caps.map((c) => `${formatStamp(c.start, '.')} --> ${formatStamp(c.end, '.')}\n${c.text}\n`).join('\n')}`;
}

/**
 * Plain-text transcript. Captions are joined into paragraphs, starting a new paragraph after a pause
 * of `paragraphGap` seconds; with `timestamps`, each paragraph starts with [m:ss].
 */
export function toTranscript(caps: Caption[], opts: { timestamps?: boolean; paragraphGap?: number } = {}): string {
  const gap = opts.paragraphGap ?? 2;
  const paragraphs: { start: number; text: string[] }[] = [];
  let prevEnd = -Infinity;
  for (const c of caps) {
    const text = c.text.replace(/\s*\n\s*/g, ' ').trim();
    if (!text) continue;
    if (!paragraphs.length || c.start - prevEnd > gap) paragraphs.push({ start: c.start, text: [] });
    paragraphs[paragraphs.length - 1].text.push(text);
    prevEnd = c.end;
  }
  const clock = (t: number) => {
    const s = Math.floor(t);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const ss = String(s % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
  };
  return paragraphs.map((p) => `${opts.timestamps ? `[${clock(p.start)}] ` : ''}${p.text.join(' ')}`).join('\n\n') + '\n';
}

/** Parses "01:02:03,456", "02:03.456" or "1:02:03.4" into seconds; null when invalid. */
export function parseStamp(text: string): number | null {
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?$/.exec(text.trim());
  if (!m) return null;
  const [, h, min, s, frac] = m;
  return Number(h ?? 0) * 3600 + Number(min) * 60 + Number(s) + (frac ? Number(frac.padEnd(3, '0')) / 1000 : 0);
}

/** Removes VTT/SRT markup such as <b>, <i>, <c.yellow>, <00:01.000> and {\an8}. */
function stripMarkup(text: string): string {
  return text
    .replace(/<[^>]*>/g, '')
    .replace(/\{\\[^}]*\}/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ');
}

/** Parses SRT or WebVTT text into captions (sorted by start time). Throws if nothing is found. */
export function parseSubtitles(text: string): Caption[] {
  const lines = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n');
  const caps: Caption[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.includes('-->')) continue;
    const [a, rest] = line.split('-->');
    const b = rest.trim().split(/\s+/)[0]; // VTT cue settings may follow the end time
    const start = parseStamp(a);
    const end = parseStamp(b);
    if (start === null || end === null) continue;
    const body: string[] = [];
    while (i + 1 < lines.length && lines[i + 1].trim() !== '') {
      // A following timing line without a blank line in between starts a new cue.
      if (lines[i + 1].includes('-->')) break;
      body.push(stripMarkup(lines[++i]).trim());
    }
    const textOut = body.filter(Boolean).join('\n');
    if (textOut && end > start) caps.push({ start, end, text: textOut });
  }
  if (!caps.length) throw new Error('No subtitles found. Use an .srt or .vtt file.');
  return caps.sort((x, y) => x.start - y.start);
}

/** Moves all captions by `offset` seconds (dropping any that end before 0). */
export function shiftCaptions(caps: Caption[], offset: number): Caption[] {
  return caps
    .map((c) => ({ ...c, start: c.start + offset, end: c.end + offset }))
    .filter((c) => c.end > 0)
    .map((c) => ({ ...c, start: Math.max(0, c.start) }));
}

/** Index of the caption shown at time `t`, or -1. Captions must be sorted by start. */
export function captionAt(caps: Caption[], t: number): number {
  let lo = 0;
  let hi = caps.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (caps[mid].start <= t) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found >= 0 && t < caps[found].end ? found : -1;
}

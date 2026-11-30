/**
 * Pure helpers that turn speech-recognition output into readable subtitles.
 */

export interface Word {
  text: string;
  start: number;
  end: number;
}

export interface Caption {
  start: number;
  end: number;
  text: string;
}

export interface CaptionOptions {
  /** Maximum words on screen at once. */
  maxWords: number;
  /** Maximum characters per line (captions use at most two lines). */
  maxCharsPerLine: number;
  /** Maximum time a caption stays on screen, in seconds. */
  maxDuration: number;
  /** Minimum time a caption stays on screen, in seconds. */
  minDuration: number;
  /** A pause longer than this starts a new caption, in seconds. */
  gapSplit: number;
}

export const DEFAULT_CAPTION_OPTIONS: CaptionOptions = {
  maxWords: 8,
  maxCharsPerLine: 40,
  maxDuration: 5,
  minDuration: 0.7,
  gapSplit: 0.6,
};

// Bracketed annotations and common hallucinations Whisper produces on silence or music.
const NOISE = /^[[(<♪♫*].*[\])>♪♫*]$|^[♪♫*]+$|^(\[|\()?(blank_audio|music|silence|applause|laughter|inaudible|no speech)(\]|\))?$/i;

/** Normalises a recognised word or phrase; returns '' for non-speech annotations. */
export function cleanText(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (!t || NOISE.test(t)) return '';
  return t;
}

/** Spreads segment-level timestamps over their words, proportionally to word length. */
export function segmentsToWords(segments: { text: string; start: number; end: number }[]): Word[] {
  const out: Word[] = [];
  for (const s of segments) {
    const words = cleanText(s.text).split(' ').filter(Boolean);
    if (!words.length) continue;
    const total = words.reduce((n, w) => n + w.length + 1, 0);
    const dur = Math.max(0.05, s.end - s.start);
    let t = s.start;
    for (const w of words) {
      const d = (dur * (w.length + 1)) / total;
      out.push({ text: w, start: t, end: t + d });
      t += d;
    }
  }
  return out;
}

const SENTENCE_END = /[.!?…。！？]["')\]]?$/;

/** Groups timed words into subtitle captions. */
export function groupWords(input: Word[], opts: CaptionOptions = DEFAULT_CAPTION_OPTIONS): Caption[] {
  const words = input
    .map((w) => ({ ...w, text: cleanText(w.text) }))
    .filter((w) => w.text && isFinite(w.start) && isFinite(w.end))
    .sort((a, b) => a.start - b.start);
  const maxChars = opts.maxCharsPerLine * 2;
  const groups: Word[][] = [];
  let cur: Word[] = [];
  const curChars = () => cur.reduce((n, w) => n + w.text.length + 1, -1);
  for (const w of words) {
    if (cur.length) {
      const prev = cur[cur.length - 1];
      const gap = w.start - prev.end;
      const tooLong = curChars() + 1 + w.text.length > maxChars;
      const tooMany = cur.length >= opts.maxWords;
      const tooSlow = w.end - cur[0].start > opts.maxDuration;
      const sentenceBreak = SENTENCE_END.test(prev.text) && cur.length >= 2;
      if (gap > opts.gapSplit || tooLong || tooMany || tooSlow || sentenceBreak) {
        groups.push(cur);
        cur = [];
      }
    }
    cur.push(w);
  }
  if (cur.length) groups.push(cur);

  // Don't leave a single word on screen by itself ("…see you next" / "time."): merge it into the
  // neighbouring caption when the pause is short and the result still fits on two lines.
  const chars = (g: Word[]) => g.reduce((n, w) => n + w.text.length + 1, -1);
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    if (g.length !== 1) continue;
    const prev = groups[i - 1];
    const next = groups[i + 1];
    if (prev && g[0].start - prev[prev.length - 1].end < 1 && chars(prev) + 1 + chars(g) <= maxChars) {
      prev.push(...g);
      groups.splice(i--, 1);
    } else if (next && next[0].start - g[0].end < 1 && chars(g) + 1 + chars(next) <= maxChars) {
      next.unshift(...g);
      groups.splice(i--, 1);
    }
  }

  const all: Caption[] = groups.map((g) => ({
    start: g[0].start,
    end: Math.max(g[g.length - 1].end, g[0].start + 0.05),
    text: g.map((w) => w.text).join(' '),
  }));
  // Whisper sometimes loops and repeats the previous phrase; drop such echoes.
  const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, '').replace(/\s+/g, ' ').trim();
  const caps: Caption[] = [];
  for (const c of all) {
    const prev = caps[caps.length - 1];
    const n = norm(c.text);
    if (prev && n && n.split(' ').length >= 2 && norm(prev.text).startsWith(n) && c.start - prev.end < 2) continue;
    caps.push(c);
  }
  // Give captions enough reading time without overlapping the next one.
  for (let i = 0; i < caps.length; i++) {
    const c = caps[i];
    const next = caps[i + 1];
    const limit = next ? next.start : Infinity;
    const wanted = Math.max(c.end + 0.25, c.start + opts.minDuration);
    c.end = Math.max(c.end, Math.min(wanted, limit - 0.02));
    c.start = Math.max(0, c.start);
  }
  return caps.filter((c) => c.end - c.start > 0.05);
}

/** Wraps a caption into at most two balanced lines. */
export function wrapLines(text: string, maxCharsPerLine: number): string {
  if (text.length <= maxCharsPerLine) return text;
  const words = text.split(' ');
  let best = text;
  let bestScore = Infinity;
  for (let i = 1; i < words.length; i++) {
    const a = words.slice(0, i).join(' ');
    const b = words.slice(i).join(' ');
    // Prefer balanced lines that fit, and a slightly shorter top line.
    const over = Math.max(0, a.length - maxCharsPerLine) + Math.max(0, b.length - maxCharsPerLine);
    const score = over * 100 + Math.abs(a.length - b.length) + (a.length > b.length ? 1 : 0);
    if (score < bestScore) {
      bestScore = score;
      best = `${a}\n${b}`;
    }
  }
  return best;
}

function stamp(t: number, sep: ',' | '.'): string {
  const ms = Math.max(0, Math.round(t * 1000));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const r = ms % 1000;
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(h)}:${p(m)}:${p(s)}${sep}${p(r, 3)}`;
}

export function toSRT(caps: Caption[]): string {
  return caps.map((c, i) => `${i + 1}\n${stamp(c.start, ',')} --> ${stamp(c.end, ',')}\n${c.text}\n`).join('\n');
}

export function toVTT(caps: Caption[]): string {
  return `WEBVTT\n\n${caps.map((c) => `${stamp(c.start, '.')} --> ${stamp(c.end, '.')}\n${c.text}\n`).join('\n')}`;
}

/**
 * Picks window boundaries (≤ maxLen seconds) for transcription, cutting at the quietest
 * moment near each boundary so words aren't split between windows.
 */
export function splitWindows(samples: Float32Array, sampleRate: number, maxLen = 28, searchBack = 8): { start: number; end: number }[] {
  const n = samples.length;
  const frame = Math.max(1, Math.round(sampleRate * 0.05));
  const windows: { start: number; end: number }[] = [];
  let start = 0;
  while (start < n) {
    let end = Math.min(n, start + Math.round(maxLen * sampleRate));
    if (end < n) {
      // Search backwards for the lowest-energy 50 ms frame.
      const from = Math.max(start + frame, end - Math.round(searchBack * sampleRate));
      let bestPos = end;
      let bestE = Infinity;
      for (let pos = end - frame; pos >= from; pos -= frame) {
        let e = 0;
        for (let i = pos; i < pos + frame; i++) e += samples[i] * samples[i];
        if (e < bestE) {
          bestE = e;
          bestPos = pos + Math.floor(frame / 2);
        }
      }
      end = bestPos;
    }
    windows.push({ start, end });
    start = end;
  }
  return windows;
}

export function rms(samples: Float32Array, from = 0, to = samples.length): number {
  let e = 0;
  for (let i = from; i < to; i++) e += samples[i] * samples[i];
  return Math.sqrt(e / Math.max(1, to - from));
}

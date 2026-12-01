/**
 * Preparing text for the voices: reading numbers, money and abbreviations the way people say them
 * (English), splitting into sentence-sized pieces the models handle well, pauses written as
 * `[pause]` or `[pause 2s]`, and dialogues written as `Name: line`.
 *
 * The English normalisation follows kokoro-js (Apache-2.0) by Joshua Lochner.
 */

// ---------------------------------------------------------------------------
// English normalisation
// ---------------------------------------------------------------------------

function splitNum(m: string): string {
  if (m.includes('.')) return m;
  if (m.includes(':')) {
    const [h, min] = m.split(':').map(Number);
    if (min === 0) return `${h} o'clock`;
    if (min < 10) return `${h} oh ${min}`;
    return `${h} ${min}`;
  }
  const year = parseInt(m.slice(0, 4), 10);
  if (year < 1100 || year % 1000 < 10) return m;
  const left = m.slice(0, 2);
  const right = parseInt(m.slice(2, 4), 10);
  const s = m.endsWith('s') ? 's' : '';
  if (year % 1000 >= 100 && year % 1000 <= 999) {
    if (right === 0) return `${left} hundred${s}`;
    if (right < 10) return `${left} oh ${right}${s}`;
  }
  return `${left} ${right}${s}`;
}

function money(m: string): string {
  const unit = m[0] === '$' ? 'dollar' : m[0] === '€' ? 'euro' : 'pound';
  const rest = m.slice(1);
  if (isNaN(Number(rest))) return `${rest} ${unit}s`;
  if (!rest.includes('.')) return `${rest} ${unit}${rest === '1' ? '' : 's'}`;
  const [whole, frac] = rest.split('.');
  const cents = parseInt(frac.padEnd(2, '0'), 10);
  const small = m[0] === '$' || m[0] === '€' ? (cents === 1 ? 'cent' : 'cents') : cents === 1 ? 'penny' : 'pence';
  return `${whole} ${unit}${whole === '1' ? '' : 's'} and ${cents} ${small}`;
}

function decimal(m: string): string {
  const [a, b] = m.split('.');
  return `${a} point ${b.split('').join(' ')}`;
}

/** Makes English text easier to read aloud (numbers, money, times, years, abbreviations). */
export function normalizeEnglish(text: string): string {
  return text
    .replace(/[‘’]/g, "'")
    .replace(/[“”«»]/g, '"')
    .replace(/[^\S \n]/g, ' ')
    .replace(/ {2,}/g, ' ')
    .replace(/\bD[Rr]\.(?= [A-Z])/g, 'Doctor')
    .replace(/\b(?:Mr\.|MR\.(?= [A-Z]))/g, 'Mister')
    .replace(/\b(?:Ms\.|MS\.(?= [A-Z]))/g, 'Miss')
    .replace(/\b(?:Mrs\.|MRS\.(?= [A-Z]))/g, 'Missus')
    .replace(/\bvs\.?(?= )/gi, 'versus')
    .replace(/\betc\.(?! [A-Z])/gi, 'etcetera')
    .replace(/\be\.g\.(?= )/gi, 'for example')
    .replace(/\bi\.e\.(?= )/gi, 'that is')
    .replace(/(\d)\s*%/g, '$1 percent')
    .replace(/\d*\.\d+|\b\d{4}s?\b|(?<!:)\b(?:[1-9]|1[0-2]):[0-5]\d\b(?!:)/g, splitNum)
    .replace(/(?<=\d),(?=\d)/g, '')
    .replace(/[$£€]\d+(?:\.\d+)?(?: hundred| thousand| (?:[bm]|tr)illion)*\b|[$£€]\d+\.\d\d?\b/gi, money)
    .replace(/\d*\.\d+/g, decimal)
    .replace(/(?<=\d)-(?=\d)/g, ' to ')
    .replace(/(?<=\d)S/g, ' S')
    .replace(/(?<=[BCDFGHJ-NP-TV-Z])'?s\b/g, "'S")
    .replace(/(?<=X')S\b/g, 's')
    .replace(/(?:[A-Za-z]\.){2,} [a-z]/g, (m) => m.replace(/\./g, '-'))
    .replace(/(?<=[A-Z])\.(?=[A-Z])/gi, '-')
    .replace(/&/g, ' and ')
    .trim();
}

// ---------------------------------------------------------------------------
// Splitting into pieces
// ---------------------------------------------------------------------------

const ABBREV = new Set(['mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'st', 'mt', 'vs', 'etc', 'inc', 'ltd', 'co', 'no', 'fig', 'approx', 'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec', 'sra', 'srta', 'mme', 'mlle']);

/** Splits text into sentences (keeps the punctuation; skips abbreviations and decimals). */
export function splitSentences(text: string): string[] {
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (!'.!?…。！？'.includes(ch)) continue;
    // Include closing punctuation and quotes.
    let end = i + 1;
    while (end < text.length && '.!?…"\')]}”’'.includes(text[end])) end++;
    if (end < text.length && !/\s/.test(text[end])) continue;
    if (ch === '.') {
      const word = /(\S+)$/.exec(text.slice(start, i))?.[1] ?? '';
      if (ABBREV.has(word.replace(/^[("'“]+/, '').toLowerCase())) continue;
      if (/^\d+$/.test(word) && /^\s*\d/.test(text.slice(end))) continue;
      if (/^([A-Za-z]\.)+[A-Za-z]?$/.test(word)) continue;
    }
    const s = text.slice(start, end).trim();
    if (s) out.push(s);
    start = end;
    i = end - 1;
  }
  const rest = text.slice(start).trim();
  if (rest) out.push(rest);
  return out;
}

/** Breaks a long sentence at commas, semicolons or spaces so no piece is longer than `max` characters. */
export function splitLong(sentence: string, max: number): string[] {
  if (sentence.length <= max) return [sentence];
  const out: string[] = [];
  let rest = sentence;
  while (rest.length > max) {
    const window = rest.slice(0, max);
    let cut = Math.max(window.lastIndexOf(', '), window.lastIndexOf('; '), window.lastIndexOf(': '), window.lastIndexOf(' – '), window.lastIndexOf(' — '));
    if (cut < max * 0.4) cut = window.lastIndexOf(' ');
    if (cut < max * 0.25) cut = max - 1;
    out.push(rest.slice(0, cut + 1).trim());
    rest = rest.slice(cut + 1).trim();
  }
  if (rest) out.push(rest);
  return out;
}

// ---------------------------------------------------------------------------
// Script: pauses, paragraphs, speakers
// ---------------------------------------------------------------------------

export interface ScriptPiece {
  /** Text to speak (empty for a pure pause). */
  text: string;
  /** Silence after it, in seconds. */
  pause: number;
  /** Speaker name in dialogue mode. */
  speaker?: string;
}

const PAUSE = /\[\s*(?:pause|break)(?:\s+(\d+(?:\.\d+)?)\s*(ms|s|sec|seconds?)?)?\s*\]/gi;

export const PAUSES = { sentence: 0.12, line: 0.3, paragraph: 0.55, speaker: 0.35, defaultMarker: 0.6 };

/** Splits a passage into pieces with pauses: sentences, line and paragraph breaks, [pause] markers. */
export function scriptPieces(text: string, maxChars: number, speaker?: string): ScriptPiece[] {
  const out: ScriptPiece[] = [];
  const paragraphs = text.replace(/\r\n?/g, '\n').split(/\n\s*\n/);
  paragraphs.forEach((para, pi) => {
    const lines = para.split('\n');
    lines.forEach((line, li) => {
      // Pause markers split the line.
      let last = 0;
      const parts: { text: string; pause: number }[] = [];
      for (const m of line.matchAll(PAUSE)) {
        parts.push({ text: line.slice(last, m.index), pause: 0 });
        const n = m[1] ? Number(m[1]) : null;
        const sec = n === null ? PAUSES.defaultMarker : m[2] === 'ms' ? n / 1000 : n;
        parts.push({ text: '', pause: Math.min(30, Math.max(0, sec)) });
        last = (m.index ?? 0) + m[0].length;
      }
      parts.push({ text: line.slice(last), pause: 0 });
      for (const part of parts) {
        if (!part.text.trim()) {
          if (part.pause) out.push({ text: '', pause: part.pause, speaker });
          continue;
        }
        for (const s of splitSentences(part.text.trim())) for (const piece of splitLong(s, maxChars)) out.push({ text: piece, pause: PAUSES.sentence, speaker });
      }
      const lastPiece = out[out.length - 1];
      if (lastPiece && li < lines.length - 1 && lastPiece.text) lastPiece.pause = Math.max(lastPiece.pause, PAUSES.line);
    });
    const lastPiece = out[out.length - 1];
    if (lastPiece && pi < paragraphs.length - 1) lastPiece.pause = Math.max(lastPiece.pause, PAUSES.paragraph);
  });
  // Merge consecutive pauses.
  const merged: ScriptPiece[] = [];
  for (const p of out) {
    const prev = merged[merged.length - 1];
    // A [pause] after a sentence replaces the usual short gap.
    if (!p.text && prev) prev.pause = prev.pause <= PAUSES.sentence ? p.pause : prev.pause + p.pause;
    else merged.push({ ...p });
  }
  return merged;
}

export interface DialogueLine {
  speaker: string;
  text: string;
}

const SPEAKER = /^\s*([\p{L}][\p{L}\p{N} .'_-]{0,30}?)\s*:\s+(.*)$/u;

/** Lines of a dialogue written as `Name: text` (lines without a name continue the previous speaker). */
export function parseDialogue(text: string): DialogueLine[] {
  const out: DialogueLine[] = [];
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const m = SPEAKER.exec(line);
    if (m && !/^https?$/i.test(m[1])) out.push({ speaker: m[1].trim(), text: m[2].trim() });
    else if (out.length) out[out.length - 1].text += `\n${line}`;
    else out.push({ speaker: 'Narrator', text: line });
  }
  return out.filter((l) => l.text.trim());
}

/** Speakers in order of first appearance. */
export const speakersOf = (lines: DialogueLine[]): string[] => [...new Set(lines.map((l) => l.speaker))];

/** Rough speaking time of a text (about 15 characters a second at normal speed). */
export const estimateSeconds = (text: string, speed = 1): number => text.replace(PAUSE, ' ').replace(/\s+/g, ' ').trim().length / 15 / speed;

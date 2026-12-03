/**
 * Text recognition (PP-OCR's CTC models): the characters a model knows, how wide a line's input
 * is, and decoding the model's per-column character probabilities into text with the position of
 * every character, so words can be placed (searchable PDFs, selecting part of a line).
 */

/** Height of the recognition models' input; widths follow each line's shape. */
export const REC_HEIGHT = 48;
/** Narrowest input: shorter lines are padded to it, as in training. */
export const REC_MIN_WIDTH = 320;
/** Widest input (a line longer than 133 times its height is squeezed). */
export const REC_MAX_WIDTH = 6400;

/**
 * Reads the character list from a PaddleOCR `inference.yml` (`PostProcess.character_dict`, one
 * YAML list item per character). Only the YAML it uses is understood: plain, single-quoted and
 * double-quoted scalars.
 */
export function parseCharacterDict(yml: string): string[] {
  const lines = yml.split(/\r?\n/);
  let i = lines.findIndex((l) => /^\s*character_dict:\s*$/.test(l));
  if (i < 0) throw new Error('The text model’s character list is missing.');
  const indent = /^(\s*)/.exec(lines[i])![1].length;
  const out: string[] = [];
  for (i++; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    const m = /^(\s*)- ?(.*)$/.exec(line);
    // The list ends where the indentation goes back to (or before) the key's.
    if (!m || m[1].length < indent) break;
    out.push(yamlScalar(m[2]));
  }
  if (!out.length) throw new Error('The text model’s character list is empty.');
  return out;
}

function yamlScalar(s: string): string {
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) return s.slice(1, -1).replace(/''/g, "'");
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    return s.slice(1, -1).replace(/\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|.)/g, (_, e: string) => {
      if (e[0] === 'x' || e[0] === 'u' || e[0] === 'U') return String.fromCodePoint(parseInt(e.slice(1), 16));
      return ({ n: '\n', t: '\t', r: '\r', '0': '\0', ' ': ' ', '"': '"', '\\': '\\', '/': '/', N: '\u0085', _: ' ', L: ' ', P: ' ' } as Record<string, string>)[e] ?? e;
    });
  }
  // A plain scalar (YAML would read a trailing " #…" as a comment, but the dictionaries have none).
  // Only spaces and tabs are trimmed: the ideographic space (U+3000) is a character of its own.
  return s.replace(/^[ \t]+|[ \t]+$/g, '');
}

/** The labels a model's output columns stand for: blank, the dictionary, then a space. */
export const ctcLabels = (dict: string[]): string[] => ['', ...dict, ' '];

/** Input width for a crop `w`×`h` once its height is REC_HEIGHT. */
export function recWidth(w: number, h: number): number {
  return Math.max(1, Math.min(REC_MAX_WIDTH, Math.ceil((REC_HEIGHT * w) / Math.max(1, h))));
}

/**
 * Lines grouped into batches of similar width (each batch padded to its widest member, at
 * least REC_MIN_WIDTH), so little is wasted on padding. Returns indexes into `widths`.
 */
export function recBatches(widths: number[], maxBatch: number, maxPixels = 48 * 320 * 16): { items: number[]; width: number }[] {
  const order = widths.map((_, i) => i).sort((a, b) => widths[a] - widths[b]);
  const out: { items: number[]; width: number }[] = [];
  let cur: number[] = [];
  let curW = REC_MIN_WIDTH;
  for (const i of order) {
    const w = Math.max(REC_MIN_WIDTH, widths[i]);
    if (cur.length && (cur.length >= maxBatch || (cur.length + 1) * w * REC_HEIGHT > maxPixels)) {
      out.push({ items: cur, width: curW });
      cur = [];
      curW = REC_MIN_WIDTH;
    }
    cur.push(i);
    curW = Math.max(curW, w);
  }
  if (cur.length) out.push({ items: cur, width: curW });
  return out;
}

export interface DecodedChar {
  text: string;
  /** Where the character is along the input, 0…1 of the padded width (start and end of its columns). */
  start: number;
  end: number;
  prob: number;
}

export interface Decoded {
  text: string;
  /** Mean probability of the characters read (0 when none were). */
  confidence: number;
  chars: DecodedChar[];
}

/**
 * Best-path CTC decoding of one line: the likeliest label per column, repeats merged, blanks
 * dropped. `probs` holds `steps` rows of `classes` probabilities, starting at `offset`.
 */
export function ctcDecode(probs: Float32Array, offset: number, steps: number, classes: number, labels: string[]): Decoded {
  const chars: DecodedChar[] = [];
  let last = -1;
  for (let t = 0; t < steps; t++) {
    const row = offset + t * classes;
    let best = 0;
    let p = probs[row];
    for (let c = 1; c < classes; c++) {
      if (probs[row + c] > p) {
        p = probs[row + c];
        best = c;
      }
    }
    if (best !== 0 && best === last && chars.length) {
      // The same character over several columns: one character, wider.
      chars[chars.length - 1].end = (t + 1) / steps;
    } else if (best !== 0) {
      chars.push({ text: labels[best] ?? '', start: t / steps, end: (t + 1) / steps, prob: p });
    }
    last = best;
  }
  const text = chars.map((c) => c.text).join('');
  const confidence = chars.length ? chars.reduce((s, c) => s + c.prob, 0) / chars.length : 0;
  return { text, confidence, chars };
}

/**
 * Right-to-left scripts (the Arabic model) come out of the model in visual order, left to right.
 * As PaddleOCR does, runs of Latin letters, digits and a few symbols keep their order and the rest
 * is reversed, giving the text in reading order.
 */
export function reverseVisual(chars: DecodedChar[]): DecodedChar[] {
  const runs: DecodedChar[][] = [];
  let run: DecodedChar[] = [];
  for (const c of chars) {
    if (/[a-zA-Z0-9 :*./%+-]/.test(c.text)) run.push(c);
    else {
      if (run.length) runs.push(run);
      runs.push([c]);
      run = [];
    }
  }
  if (run.length) runs.push(run);
  return runs.reverse().flat();
}

export interface Word {
  text: string;
  /** Span along the line, 0…1 of its length. */
  start: number;
  end: number;
}

/**
 * The words of a decoded line with their spans along the line (`used` is the share of the padded
 * input the line itself filled). Characters are split at spaces; scripts without spaces (Chinese,
 * Japanese) give one word per run.
 */
export function words(chars: DecodedChar[], used: number): Word[] {
  const out: Word[] = [];
  let cur: DecodedChar[] = [];
  const flush = () => {
    if (!cur.length) return;
    // Right-to-left words list their characters from the right: take the outermost columns.
    const lo = Math.min(...cur.map((c) => c.start));
    const hi = Math.max(...cur.map((c) => c.end));
    // A character's columns cover its middle: widen by about a third of a character each side.
    const charW = (hi - lo) / cur.length;
    const start = Math.max(0, (lo - charW * 0.35) / used);
    const end = Math.min(1, (hi + charW * 0.35) / used);
    out.push({ text: cur.map((c) => c.text).join(''), start, end: Math.max(end, start) });
    cur = [];
  };
  for (const c of chars) {
    if (c.text === ' ') flush();
    else cur.push(c);
  }
  flush();
  return out;
}

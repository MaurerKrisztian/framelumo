/**
 * Reading order: the recognized lines of a page, put in the order a person reads them, joined
 * into rows (pieces of one line that the detector split, like table cells), paragraphs and
 * columns. Recursive XY-cut over the line boxes, with two refinements:
 *  - a vertical gap only splits columns when it separates running text (or parts that don't line
 *    up row by row), so a table or a receipt keeps its rows together instead of being read
 *    column by column;
 *  - the page's slant (a photo taken at an angle) is undone first, so slanted lines don't overlap.
 */
import { median, quadAngle, quadSize, rotatePoint, type Quad } from './geometry';

export interface LayoutLine {
  quad: Quad;
  text: string;
}

export interface Row {
  /** Indexes of the lines on this row, left to right. */
  lines: number[];
  /** Text of the row: pieces joined by a space, or a tab where they stand far apart (tables). */
  text: string;
}

export interface Paragraph {
  rows: Row[];
  /** Set apart from the paragraph before by blank space or a column break (a blank line in the text). */
  spaced: boolean;
}

export interface Layout {
  /** Paragraphs in reading order. A new column or block always starts a new paragraph. */
  paragraphs: Paragraph[];
  /** Line indexes in reading order. */
  order: number[];
}

interface Item {
  i: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** Height across the text (not the slanted bounds). */
  h: number;
  /** Runs top to bottom (a sideways label): kept out of rows and columns. */
  vertical: boolean;
}

const overlapY = (a: Item, b: Item) => Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);

/** Joins the pieces of a row (left to right). */
function rowText(items: Item[], lines: LayoutLine[], h: number): string {
  let s = '';
  for (let k = 0; k < items.length; k++) {
    const t = lines[items[k].i].text;
    if (k > 0) {
      const gap = items[k].x0 - items[k - 1].x1;
      s += gap > 2.5 * h ? '\t' : ' ';
    }
    s += t;
  }
  return s;
}

/** Splits items into rows: pieces that share a line of text. */
function rows(items: Item[]): Item[][] {
  const sorted = items.slice().sort((a, b) => (a.y0 + a.y1) / 2 - (b.y0 + b.y1) / 2);
  const out: Item[][] = [];
  for (const it of sorted) {
    const row = out[out.length - 1];
    // Same row when they overlap by more than half of the shorter one's height.
    if (row && row.some((r) => overlapY(r, it) > 0.5 * Math.min(r.y1 - r.y0, it.y1 - it.y0))) row.push(it);
    else out.push([it]);
  }
  return out.map((r) => r.sort((a, b) => a.x0 - b.x0));
}

/** Gaps (start, end) in the cover of [a, b] intervals, sorted by start. */
function gaps(intervals: [number, number][]): [number, number][] {
  const sorted = intervals.slice().sort((p, q) => p[0] - q[0]);
  const out: [number, number][] = [];
  let reach = -Infinity;
  for (const [a, b] of sorted) {
    if (reach > -Infinity && a > reach) out.push([reach, a]);
    reach = Math.max(reach, b);
  }
  return out;
}

/** Whether a group of lines looks like running text: wide, with most lines filling its width. */
function prose(items: Item[], h: number): boolean {
  if (items.length < 2) return false;
  const x0 = Math.min(...items.map((i) => i.x0));
  const x1 = Math.max(...items.map((i) => i.x1));
  const width = x1 - x0;
  if (width < 8 * h) return false;
  const long = items.filter((i) => i.x1 - i.x0 >= 0.6 * width).length;
  return long >= Math.max(2, 0.4 * items.length);
}

/** Whether the pieces on the two sides of a gap line up row by row, as table cells do. */
function aligned(a: Item[], b: Item[]): boolean {
  const [small, big] = a.length <= b.length ? [a, b] : [b, a];
  let paired = 0;
  for (const s of small) {
    const cy = (s.y0 + s.y1) / 2;
    if (big.some((t) => Math.abs((t.y0 + t.y1) / 2 - cy) < 0.3 * Math.min(s.h, t.h) && s.h / t.h < 1.35 && t.h / s.h < 1.35)) paired++;
  }
  return paired >= 0.6 * small.length;
}

/**
 * Orders items by recursive cuts: columns first (where a gap separates text that doesn't belong
 * to the same rows), then the widest horizontal gap. Returns blocks (each a list of rows); a
 * column split starts a new block.
 */
function cut(items: Item[], h: number, out: Item[][][], depth = 0): void {
  if (!items.length) return;
  if (items.length === 1 || depth > 400) {
    appendRows(out, rows(items));
    return;
  }
  const minGap = Math.max(h, 1);
  // Columns: vertical gaps, widest first.
  const xGaps = gaps(items.map((i) => [i.x0, i.x1])).filter(([a, b]) => b - a >= minGap);
  xGaps.sort((p, q) => q[1] - q[0] - (p[1] - p[0]));
  for (const [a, b] of xGaps) {
    const mid = (a + b) / 2;
    const left = items.filter((i) => i.x1 <= mid);
    const right = items.filter((i) => i.x0 >= mid);
    if (!left.length || !right.length) continue;
    const pl = prose(left, h);
    const pr = prose(right, h);
    if ((pl && pr) || ((pl || pr) && !aligned(left, right)) || (!aligned(left, right) && left.length > 1 && right.length > 1)) {
      // Each column is a block of its own, apart from what came before and after it.
      out.push([]);
      cut(left, h, out, depth + 1);
      out.push([]);
      cut(right, h, out, depth + 1);
      out.push([]);
      return;
    }
  }
  // Rows of text: the widest horizontal gap.
  const yGaps = gaps(items.map((i) => [i.y0, i.y1])).filter(([a, b]) => b - a > 0);
  if (yGaps.length) {
    yGaps.sort((p, q) => q[1] - q[0] - (p[1] - p[0]));
    const mid = (yGaps[0][0] + yGaps[0][1]) / 2;
    cut(
      items.filter((i) => i.y1 <= mid),
      h,
      out,
      depth + 1,
    );
    cut(
      items.filter((i) => i.y0 >= mid),
      h,
      out,
      depth + 1,
    );
    return;
  }
  appendRows(out, rows(items));
}

function appendRows(out: Item[][][], r: Item[][]) {
  if (!out.length) out.push([]);
  out[out.length - 1].push(...r);
}

/** Script without spaces between words (Chinese, Japanese): lines join without a space. */
const CJK = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uff00-\uffef]/;

/** Characters in the first word of a text (one for scripts without spaces). */
function firstWordChars(text: string): number {
  const t = text.trimStart();
  if (CJK.test(t[0] ?? '')) return 1;
  const m = /^\S+/.exec(t);
  return m ? m[0].length : 0;
}

/**
 * Splits a block's rows into paragraphs: the runs of rows that are one piece of running text, whose
 * lines can be joined. Paragraphs end at gaps wider than the block's usual line spacing (`spaced`),
 * where the text size changes (a heading), at table rows, before an indented first line, and where
 * a line breaks early: when the next line's first word would have fit after it, the break was
 * meant (a paragraph's last line, a list item, a line of code), not a wrap. Narrow blocks (menus,
 * labels, lists) never join.
 */
function paragraphs(block: Item[][], lines: LayoutLine[], h: number): { rows: Item[][]; spaced: boolean }[] {
  if (!block.length) return [];
  const heights = block.map((r) => median(r.map((i) => i.h)));
  const x0s = block.map((r) => Math.min(...r.map((i) => i.x0)));
  const x1s = block.map((r) => Math.max(...r.map((i) => i.x1)));
  const texts = block.map((r) => r.map((i) => lines[i.i].text).join(' '));
  const tabbed = block.map((r) => r.some((it, k) => k > 0 && it.x0 - r[k - 1].x1 > 2.5 * median(r.map((i) => i.h))));
  const spacing: number[] = [];
  for (let k = 1; k < block.length; k++) spacing.push(Math.min(...block[k].map((i) => i.y0)) - Math.max(...block[k - 1].map((i) => i.y1)));
  // The usual spacing is the tight one: a quarter of the gaps are at most this.
  const usual = spacing.length ? spacing.slice().sort((a, b) => a - b)[Math.floor((spacing.length - 1) / 4)] : 0;
  // The block's left and right edges (the right one robust to a line sticking out).
  const left = Math.min(...x0s);
  const ends = x1s.slice().sort((a, b) => a - b);
  const right = ends.length < 5 ? ends[ends.length - 1] : ends[Math.floor(0.9 * (ends.length - 1))];
  const running = right - left > 12 * h;
  const flush = (j: number, lineH: number) => j >= block.length || x0s[j] - left < 0.5 * lineH;

  const out = [{ rows: [block[0]], spaced: true }];
  for (let k = 1; k < block.length; k++) {
    const lineH = Math.max(heights[k], heights[k - 1], h * 0.5);
    const wide = spacing[k - 1] > usual + Math.max(0.4 * lineH, 0.6 * Math.max(0, usual));
    const size = heights[k] / heights[k - 1];
    // Would the next line's first word (and a space) have fit at the end of this one?
    const charW = (x1s[k] - x0s[k]) / Math.max(1, texts[k].length);
    const fits = right - x1s[k - 1] > (firstWordChars(texts[k]) + 2) * charW;
    const indent = x0s[k] - left > 1.5 * lineH && flush(k - 1, lineH) && flush(k + 1, lineH);
    if (wide || size > 1.3 || size < 1 / 1.3 || !running || tabbed[k - 1] || tabbed[k] || fits || indent) out.push({ rows: [block[k]], spaced: wide });
    else out[out.length - 1].rows.push(block[k]);
  }
  return out;
}

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/**
 * The direction most of the page's text runs in (radians, 0 = left to right): the length-weighted
 * mean of the lines' directions, refined by the median of those close to it. Every line's box
 * already runs along its text, so this also covers pages that are sideways or upside down.
 */
export function readingDirection(quads: Quad[]): number {
  let sx = 0;
  let sy = 0;
  for (const q of quads) {
    const a = quadAngle(q);
    const w = quadSize(q).w;
    sx += Math.cos(a) * w;
    sy += Math.sin(a) * w;
  }
  if (!sx && !sy) return 0;
  const mean = Math.atan2(sy, sx);
  const near = quads.map((q) => wrap(quadAngle(q) - mean)).filter((d) => Math.abs(d) < Math.PI / 6);
  return wrap(mean + (near.length ? median(near) : 0));
}

/**
 * Puts the lines of a page in reading order, in rows and paragraphs. `rtl`: the script is read
 * right to left (Arabic), so are rows and columns.
 */
export function layout(lines: LayoutLine[], opts: { rtl?: boolean } = {}): Layout {
  const live = lines.map((l, i) => ({ l, i })).filter(({ l }) => l.text.trim());
  if (!live.length) return { paragraphs: [], order: [] };

  // Undo the page's direction (a slanted photo, a sideways page): its text then runs left to right.
  const dir = readingDirection(live.map(({ l }) => l.quad));
  const flipX = opts.rtl ? -1 : 1;

  const items: Item[] = live.map(({ l, i }) => {
    const pts = l.quad.map((p) => rotatePoint(p, -dir));
    const xs = pts.map((p) => p[0] * flipX);
    const ys = pts.map((p) => p[1]);
    const { w, h } = quadSize(l.quad);
    const a = wrap(quadAngle(l.quad) - dir);
    const vertical = Math.abs(Math.sin(a)) > 0.7 && w > 1.5 * h;
    return { i, x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys), h: Math.max(1, h), vertical };
  });
  const flat = items.filter((i) => !i.vertical);
  const side = items.filter((i) => i.vertical);
  const h = median(flat.map((i) => i.h)) || median(items.map((i) => i.h)) || 1;

  const blocks: Item[][][] = [];
  cut(flat, h, blocks);
  // Sideways labels (on a chart axis, a book spine) come last, each on its own.
  for (const s of side.sort((a, b) => a.x0 - b.x0 || a.y0 - b.y0)) blocks.push([[s]]);

  const result: Paragraph[] = [];
  const order: number[] = [];
  for (const block of blocks.filter((b) => b.length)) {
    for (const para of paragraphs(block, lines, h)) {
      result.push({
        spaced: para.spaced,
        rows: para.rows.map((r) => {
          order.push(...r.map((i) => i.i));
          return { lines: r.map((i) => i.i), text: rowText(r, lines, median(r.map((i) => i.h))) };
        }),
      });
    }
  }
  return { paragraphs: result, order };
}

export interface PageText {
  text: string;
  /** Where each line (by index) is in the text: [start, end), or null when it isn't in it. */
  spans: ([number, number] | null)[];
}

/**
 * The page's text: a line of text per line of the picture, with a blank line where paragraphs are
 * set apart. Unless `keepLines`, the lines of a paragraph are joined into one (words broken with a
 * hyphen at a line end are mended). Also says where each line ended up, to link text and picture.
 */
export function pageText(page: { lines: { text: string }[]; paragraphs: Paragraph[] }, keepLines: boolean): PageText {
  const spans: ([number, number] | null)[] = page.lines.map(() => null);
  let out = '';
  /** Appends a row (its pieces with their one-character separators), recording where each piece is. */
  const addRow = (r: Row) => {
    const lead = r.text.length - r.text.trimStart().length;
    const t = r.text.trim();
    let at = out.length - lead;
    out += t;
    for (const i of r.lines) {
      const len = page.lines[i]?.text.length ?? 0;
      spans[i] = [Math.max(out.length - t.length, at), Math.min(out.length, at + len)];
      at += len + 1;
    }
  };
  page.paragraphs.forEach((p, k) => {
    if (k) out += p.spaced ? '\n\n' : '\n';
    p.rows.forEach((r, j) => {
      if (j) {
        const t = r.text.trim();
        if (keepLines) out += '\n';
        else if (/[A-Za-zÀ-ÿĀ-ž]-$/.test(out) && /^[a-zà-ÿā-ž]/.test(t)) out = out.slice(0, -1);
        else if (!(CJK.test(out.slice(-1)) && CJK.test(t[0] ?? ''))) out += ' ';
      }
      addRow(r);
    });
  });
  return { text: out, spans };
}

/** The page's text (see pageText). */
export function layoutText(page: { lines: { text: string }[]; paragraphs: Paragraph[] }, keepLines: boolean): string {
  return pageText(page, keepLines).text;
}

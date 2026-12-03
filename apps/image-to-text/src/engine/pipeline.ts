/**
 * Reading a page: page orientation → text detection → each line's orientation → recognition →
 * reading order. The models run behind the `Models` interface (ONNX Runtime in the worker), so
 * the steps between them are plain code.
 */
import { dbBoxes, detSize, type DetOptions } from './det';
import { flipQuad, quadSize, quarterQuad, unturnQuad, type Quad, type Turn } from './geometry';
import { layout, type Paragraph } from './layout';
import { docOrientationTensor, detTensor, rotateRaster, sampleQuad, type Raster } from './raster';
import { ctcDecode, recBatches, recWidth, REC_HEIGHT, reverseVisual, words, type Word } from './rec';

export interface Models {
  /** Text probability map for a BGR picture `w`×`h` (same size as the input). */
  det(input: Float32Array<ArrayBuffer>, w: number, h: number): Promise<Float32Array>;
  /** Character probabilities for `n` lines `w` wide: `steps` columns of `classes` each. */
  rec(input: Float32Array<ArrayBuffer>, n: number, w: number): Promise<{ data: Float32Array; steps: number; classes: number }>;
  /** Upright / upside-down probabilities for `n` line crops 160×80 (absent: lines aren't checked). */
  textline?(input: Float32Array<ArrayBuffer>, n: number): Promise<Float32Array>;
  /** 0°, 90°, 180°, 270° probabilities for a 224×224 crop (absent: pages aren't turned). */
  docOrientation?(input: Float32Array<ArrayBuffer>): Promise<Float32Array>;
}

export interface ReadOptions {
  det: DetOptions;
  /** Longest side the picture is resized to for detection. */
  maxSide: number;
  /** Labels of the recognition model's output columns (blank first, space last). */
  labels: string[];
  /** The script runs right to left (the Arabic model). */
  rtl?: boolean;
  /** Lines read in one go (more is faster on a graphics card, uses more memory). */
  batch?: number;
  /** Lines below this confidence are dropped as noise (pictures, lines, smudges). */
  minConfidence?: number;
  onProgress?: (p: Progress) => void;
  signal?: AbortSignal;
}

export type Progress = { step: 'orientation' } | { step: 'detect' } | { step: 'read'; done: number; total: number };

export interface OcrLine {
  text: string;
  /** Mean probability of its characters, 0…1. */
  confidence: number;
  /** Box in the picture's pixels, its first edge along the text (as read). */
  quad: Quad;
  words: Word[];
}

export interface OcrPage {
  /** Size of the picture that was read. */
  width: number;
  height: number;
  /** How far (clockwise) the page was turned to read it. */
  turn: Turn;
  /** Lines in reading order. */
  lines: OcrLine[];
  /** Paragraphs of rows of `lines` indexes. */
  paragraphs: Paragraph[];
}

const aborted = (signal?: AbortSignal) => {
  if (signal?.aborted) throw new DOMException('Stopped', 'AbortError');
};

/** Detects and reads the lines of an (upright) picture. */
async function readLines(r: Raster, models: Models, o: ReadOptions): Promise<OcrLine[]> {
  o.onProgress?.({ step: 'detect' });
  const size = detSize(r.width, r.height, o.maxSide);
  const prob = await models.det(detTensor(r, size.w, size.h), size.w, size.h);
  aborted(o.signal);
  const boxes = dbBoxes(prob, size.w, size.h, r.width, r.height, o.det);

  // Each crop as PaddleOCR cuts it: tall boxes are read sideways.
  let quads = boxes.map((b) => {
    const { w, h } = quadSize(b.quad);
    return h >= 1.5 * w ? quarterQuad(b.quad) : b.quad;
  });

  // Upside-down lines are turned around.
  if (models.textline && quads.length) {
    const per = 3 * 80 * 160;
    for (let s = 0; s < quads.length; s += 16) {
      const part = quads.slice(s, s + 16);
      const input = new Float32Array(part.length * per);
      part.forEach((q, k) => sampleQuad(r, q, 160, 80, input, 160, 80, k * per, 'cls'));
      const p = await models.textline(input, part.length);
      aborted(o.signal);
      part.forEach((q, k) => {
        if (p[k * 2 + 1] > 0.85 && p[k * 2 + 1] > p[k * 2]) quads[s + k] = flipQuad(q);
      });
    }
  }

  const shapes = quads.map((q) => quadSize(q));
  const widths = shapes.map(({ w, h }) => recWidth(w, h));
  const lines: (OcrLine | null)[] = quads.map(() => null);
  let done = 0;
  o.onProgress?.({ step: 'read', done, total: quads.length });
  for (const batch of recBatches(widths, o.batch ?? 8)) {
    const W = batch.width;
    const per = 3 * REC_HEIGHT * W;
    const input = new Float32Array(batch.items.length * per);
    batch.items.forEach((i, k) => sampleQuad(r, quads[i], Math.min(W, widths[i]), REC_HEIGHT, input, W, REC_HEIGHT, k * per, 'rec'));
    const out = await models.rec(input, batch.items.length, W);
    aborted(o.signal);
    batch.items.forEach((i, k) => {
      const d = ctcDecode(out.data, k * out.steps * out.classes, out.steps, out.classes, o.labels);
      const chars = o.rtl ? reverseVisual(d.chars) : d.chars;
      const text = chars.map((c) => c.text).join('').trim();
      if (!text || d.confidence < (o.minConfidence ?? 0.5)) return;
      lines[i] = { text, confidence: d.confidence, quad: quads[i], words: words(chars, Math.min(W, widths[i]) / W) };
    });
    done += batch.items.length;
    o.onProgress?.({ step: 'read', done, total: quads.length });
  }
  return lines.filter((l): l is OcrLine => !!l);
}

/** How sure the page's text is: confidence weighted by length (0 when there is none). */
function quality(lines: OcrLine[]): number {
  let n = 0;
  let s = 0;
  for (const l of lines) {
    n += l.text.length;
    s += l.confidence * l.text.length;
  }
  return n ? s / n : 0;
}

/**
 * Reads a page. A page the orientation model finds sideways or upside down is turned first; if
 * the text read that way is less sure than reading it as it is, the page is read as it is.
 */
export async function readPage(r: Raster, models: Models, o: ReadOptions): Promise<OcrPage> {
  let turn: Turn = 0;
  if (models.docOrientation) {
    o.onProgress?.({ step: 'orientation' });
    const p = await models.docOrientation(docOrientationTensor(r));
    aborted(o.signal);
    let best = 0;
    for (let k = 1; k < 4; k++) if (p[k] > p[best]) best = k;
    // The label is how far the content is turned clockwise; turning it on to a full turn sets it upright.
    if (best && p[best] >= 0.7) turn = ((360 - best * 90) % 360) as Turn;
  }

  let lines = await readLines(turn ? rotateRaster(r, turn) : r, models, o);
  if (turn) {
    const turnedQuality = quality(lines);
    if (turnedQuality < 0.85) {
      const plain = await readLines(r, models, o);
      if (quality(plain) > turnedQuality) {
        lines = plain;
        turn = 0;
      }
    }
    // Boxes back in the page's own pixels.
    if (turn) lines = lines.map((l) => ({ ...l, quad: unturnQuad(l.quad, turn, r.width, r.height) }));
  }

  return { width: r.width, height: r.height, turn, ...arrange(lines, o.rtl) };
}

/** Lines put in reading order, with the paragraphs and rows they make (as indexes into the ordered lines). */
export function arrange<L extends OcrLine>(lines: L[], rtl?: boolean): { lines: L[]; paragraphs: Paragraph[] } {
  const lay = layout(lines, { rtl });
  const index = new Map(lay.order.map((i, k) => [i, k]));
  return {
    lines: lay.order.map((i) => lines[i]),
    paragraphs: lay.paragraphs.map((p) => ({ ...p, rows: p.rows.map((row) => ({ ...row, lines: row.lines.map((i) => index.get(i)!) })) })),
  };
}

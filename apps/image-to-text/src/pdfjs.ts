/**
 * PDFs dropped on the tool, through pdf.js: drawing pages to read them (scans) and to show them,
 * and the text of pages that have their own (made on a computer, or already read). pdf.js loads the
 * first time a PDF is opened, with the files it needs from this app's pdfjs/ folder.
 */
import type { PDFDocumentProxy, PageViewport } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { Point, Quad } from './engine/geometry';
import { arrange, type OcrLine, type OcrPage } from './engine/pipeline';

type PdfJs = typeof import('pdfjs-dist');

let lib: Promise<PdfJs> | null = null;

function pdfjs(): Promise<PdfJs> {
  lib ??= import('pdfjs-dist').then((m) => {
    m.GlobalWorkerOptions.workerSrc = new URL(workerUrl, import.meta.url).href;
    return m;
  });
  lib.catch(() => (lib = null));
  return lib;
}

const asset = (path: string) => new URL(path, document.baseURI).href;

/** The PDF needs a password (or the one given is wrong). */
export class NeedsPassword extends Error {
  constructor(readonly wrong: boolean) {
    super(wrong ? 'That password is not right. Try again.' : 'This PDF is protected with a password.');
    this.name = 'NeedsPassword';
  }
}

/** Opens a PDF. `bytes` is handed to pdf.js (give it a copy). */
export async function openPdf(bytes: Uint8Array, password?: string): Promise<PDFDocumentProxy> {
  const m = await pdfjs();
  const task = m.getDocument({
    data: bytes,
    password,
    cMapUrl: asset('pdfjs/cmaps/'),
    cMapPacked: true,
    standardFontDataUrl: asset('pdfjs/standard_fonts/'),
    wasmUrl: asset('pdfjs/wasm/'),
    iccUrl: asset('pdfjs/iccs/'),
    enableXfa: false,
  });
  try {
    return await task.promise;
  } catch (e) {
    const err = e as Error & { code?: number };
    if (err?.name === 'PasswordException') throw new NeedsPassword(err.code === m.PasswordResponses.INCORRECT_PASSWORD);
    if (err?.name === 'InvalidPDFException') throw new Error('This file is not a PDF, or it is damaged.');
    throw new Error(err?.message || 'This PDF could not be opened.');
  }
}

/** Points to pixels for reading a page: 300 dots per inch, at most `maxPixels`. */
export function readScale(width: number, height: number, maxPixels = 12e6): number {
  return Math.min(300 / 72, Math.sqrt(maxPixels / (width * height)));
}

export interface DrawnPage {
  bitmap: ImageBitmap;
  width: number;
  height: number;
  /** From the PDF's points to the drawing's pixels (pdf.js viewport transform). */
  transform: number[];
}

/** Draws a page (turned as the PDF says) at `scale` pixels per point, or `width` pixels wide. */
export async function drawPage(doc: PDFDocumentProxy, index: number, size: { scale?: number; width?: number }): Promise<DrawnPage> {
  const page = await doc.getPage(index + 1);
  const base = page.getViewport({ scale: 1 });
  const scale = size.scale ?? (size.width ? size.width / base.width : 1);
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));
  try {
    const m = await pdfjs();
    // Filled forms are drawn with their values, as printed.
    await page.render({ canvas, viewport, annotationMode: m.AnnotationMode.ENABLE_STORAGE, background: '#ffffff' }).promise;
    const bitmap = await createImageBitmap(canvas);
    return { bitmap, width: canvas.width, height: canvas.height, transform: viewport.transform };
  } finally {
    canvas.width = canvas.height = 0;
    page.cleanup();
  }
}

/** Size of a page as shown (turned), in points. */
export async function pageSize(doc: PDFDocumentProxy, index: number): Promise<{ width: number; height: number }> {
  const vp = (await doc.getPage(index + 1)).getViewport({ scale: 1 });
  return { width: vp.width, height: vp.height };
}

interface Piece {
  text: string;
  /** Baseline start, the text's direction (unit) and up (font size long), in pixels. */
  origin: Point;
  dir: Point;
  up: Point;
  width: number;
  eol: boolean;
}

/** Words of a line, spread by their characters. */
function spreadWords(text: string): OcrLine['words'] {
  const out: OcrLine['words'] = [];
  const n = Math.max(1, text.length);
  for (const m of text.matchAll(/\S+/g)) out.push({ text: m[0], start: m.index / n, end: (m.index + m[0].length) / n });
  return out;
}

/**
 * The text a page has of its own, as lines in the drawing's pixels (at `viewport`), in reading
 * order; null when it has (next to) none, as a scan does. Runs of text the PDF splits a line into
 * are joined back, so words aren't broken.
 */
export async function ownText(doc: PDFDocumentProxy, index: number, viewport: Pick<PageViewport, 'transform' | 'width' | 'height'>): Promise<OcrPage | null> {
  const m = await pdfjs();
  const page = await doc.getPage(index + 1);
  const content = await page.getTextContent();
  const pieces: Piece[] = [];
  let chars = 0;
  // Run widths are in points: pixels per point of the drawing.
  const scale = Math.hypot(viewport.transform[0], viewport.transform[1]);
  for (const it of content.items) {
    if (!('str' in it)) continue;
    const t = m.Util.transform(viewport.transform, it.transform) as number[];
    const len = Math.hypot(t[0], t[1]);
    const size = Math.hypot(t[2], t[3]);
    if (!len || !size) continue;
    pieces.push({ text: it.str, origin: [t[4], t[5]], dir: [t[0] / len, t[1] / len], up: [t[2], t[3]], width: it.width * scale, eol: it.hasEOL });
    chars += it.str.replace(/\s/g, '').length;
  }
  page.cleanup();
  // A scanned page often has a word or two of its own (a stamp, a page number): not enough to keep.
  if (chars < 20) return null;

  // Join the runs of each line: same baseline, next to each other.
  const lines: OcrLine[] = [];
  let cur: { text: string; first: Piece; end: Point } | null = null;
  const flush = () => {
    if (!cur) return;
    const text = cur.text.trim();
    if (text) {
      const { first, end } = cur;
      const top = (p: Point): Point => [p[0] + first.up[0] * 0.85, p[1] + first.up[1] * 0.85];
      const bottom = (p: Point): Point => [p[0] - first.up[0] * 0.25, p[1] - first.up[1] * 0.25];
      const quad: Quad = [top(first.origin), top(end), bottom(end), bottom(first.origin)];
      lines.push({ text, confidence: 1, quad, words: spreadWords(text) });
    }
    cur = null;
  };
  for (const p of pieces) {
    const size = Math.hypot(p.up[0], p.up[1]);
    if (cur) {
      // Where this run starts, measured along and across the line so far.
      const dx = p.origin[0] - cur.end[0];
      const dy = p.origin[1] - cur.end[1];
      const along = dx * cur.first.dir[0] + dy * cur.first.dir[1];
      const across = Math.abs(-dx * cur.first.dir[1] + dy * cur.first.dir[0]);
      const sameDir = p.dir[0] * cur.first.dir[0] + p.dir[1] * cur.first.dir[1] > 0.99;
      if (!sameDir || across > 0.4 * size || along < -0.5 * size || along > 1.5 * size) flush();
      else if (p.text && along > 0.2 * size && !/\s$/.test(cur.text) && !/^\s/.test(p.text)) cur.text += ' ';
    }
    if (p.text) {
      const end: Point = [p.origin[0] + p.dir[0] * p.width, p.origin[1] + p.dir[1] * p.width];
      if (cur) {
        cur.text += p.text;
        cur.end = end;
      } else cur = { text: p.text, first: p, end };
    }
    if (p.eol) flush();
  }
  flush();
  return { width: viewport.width, height: viewport.height, turn: 0, ...arrange(lines) };
}

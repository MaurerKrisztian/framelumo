/**
 * pdf.js on the page: opening PDFs to show them (pages, thumbnails, text, form fields). It is
 * loaded while the page is idle (warmUp), or the first time a PDF is opened, with its worker and
 * the files it needs from this app's pdfjs/ folder.
 */
import type { PDFDocumentProxy, PDFPageProxy, PDFWorker, PageViewport } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { asset } from './paths';

type PdfJs = typeof import('pdfjs-dist');

let lib: Promise<PdfJs> | null = null;
let worker: PDFWorker | null = null;

export function pdfjs(): Promise<PdfJs> {
  lib ??= import('pdfjs-dist').then((m) => {
    m.GlobalWorkerOptions.workerSrc = new URL(workerUrl, import.meta.url).href;
    return m;
  });
  lib.catch(() => (lib = null));
  return lib;
}

/**
 * The pdf.js worker every open PDF shares. Starting one takes a few hundred milliseconds (a big
 * script to compile), so it is started once, ahead of time, instead of once per file.
 */
function sharedWorker(m: PdfJs): PDFWorker {
  if (!worker || worker.destroyed) worker = new m.PDFWorker();
  return worker;
}

/** Loads pdf.js and starts its worker, so the first PDF opens without waiting for them. */
export async function warmUpPdfjs(): Promise<void> {
  await sharedWorker(await pdfjs()).promise;
}

/** The PDF needs a password (or the one given is wrong). */
export class NeedsPassword extends Error {
  readonly wrong: boolean;
  constructor(wrong: boolean) {
    super(wrong ? 'That password is not right. Try again.' : 'This PDF is protected with a password.');
    this.name = 'NeedsPassword';
    this.wrong = wrong;
  }
}

/** Opens a PDF for viewing. `bytes` is handed to pdf.js (give it a copy). */
export async function openPdf(bytes: Uint8Array, password?: string): Promise<PDFDocumentProxy> {
  const m = await pdfjs();
  const task = m.getDocument({
    data: bytes,
    password,
    worker: sharedWorker(m),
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

/** Size of each page as shown (rotation applied), in points. */
export function pageSizes(doc: PDFDocumentProxy): Promise<{ width: number; height: number }[]> {
  // All at once: the worker answers them in one go.
  return Promise.all(
    Array.from({ length: doc.numPages }, async (_, i) => {
      const vp = (await doc.getPage(i + 1)).getViewport({ scale: 1 });
      return { width: vp.width, height: vp.height };
    }),
  );
}

// A few pages are drawn at a time (pdf.js prepares the next ones in its worker meanwhile), so
// scrolling through a long PDF stays smooth. Waiting pages go by priority: thumbnails by page
// number, so the top of the screen comes first; everything else before thumbnails.
interface Waiting {
  start: () => void;
  priority: number;
}
let running = 0;
const waiting: Waiting[] = [];
const MAX_RENDERS = 3;
let pumping = false;

const canceled = () => new DOMException('Canceled', 'AbortError');

function next() {
  while (running < MAX_RENDERS && waiting.length) waiting.shift()!.start();
}

/** Starts waiting pages after the current task, so pages asked for together are sorted first. */
function pump() {
  if (pumping) return;
  pumping = true;
  setTimeout(() => {
    pumping = false;
    next();
  }, 0);
}

interface SlotOptions {
  /** Takes it out of the line while it waits. */
  signal?: AbortSignal;
  onStart?: () => void;
  /** Lower goes first (default -1). */
  priority?: number;
}

/** Runs `fn` when one of the drawing slots is free. */
function slot<T>(fn: () => Promise<T>, o: SlotOptions = {}): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (o.signal?.aborted) {
      reject(canceled());
      return;
    }
    const entry: Waiting = {
      priority: o.priority ?? -1,
      start: () => {
        running++;
        o.onStart?.();
        fn()
          .then(resolve, reject)
          .finally(() => {
            running--;
            next();
          });
      },
    };
    let i = waiting.length;
    while (i > 0 && waiting[i - 1].priority > entry.priority) i--;
    waiting.splice(i, 0, entry);
    o.signal?.addEventListener(
      'abort',
      () => {
        const k = waiting.indexOf(entry);
        if (k < 0) return;
        waiting.splice(k, 1);
        reject(canceled());
      },
      { once: true },
    );
    pump();
  });
}

export interface RenderOptions {
  /** Points to pixels; or give `width` in CSS pixels. */
  scale?: number;
  width?: number;
  /** Extra clockwise rotation. */
  rotate?: number;
  /** Device pixels per CSS pixel (defaults to the screen's, at most 2). */
  pixelRatio?: number;
  /**
   * Form fields: true draws them with their values (like printing), 'html' leaves them out (the
   * page shows inputs over them instead); otherwise as saved in the file.
   */
  forms?: boolean | 'html';
  /** Cancels the drawing, also once it has started. */
  signal?: AbortSignal;
  /** Cancels it only while it waits for its turn (see thumbnail). */
  queueSignal?: AbortSignal;
  onStart?: () => void;
  /** Place in the line of pages waiting to be drawn: lower goes first (default -1). */
  priority?: number;
}

/** Draws a page into a new canvas. */
export async function renderPage(doc: PDFDocumentProxy, index: number, o: RenderOptions = {}): Promise<{ canvas: HTMLCanvasElement; viewport: PageViewport; page: PDFPageProxy }> {
  return slot(async () => {
    if (o.signal?.aborted) throw canceled();
    const page = await doc.getPage(index + 1);
    const base = page.getViewport({ scale: 1, rotation: (page.rotate + (o.rotate ?? 0)) % 360 });
    const scale = o.scale ?? (o.width ? o.width / base.width : 1);
    const ratio = o.pixelRatio ?? Math.min(2, window.devicePixelRatio || 1);
    const viewport = page.getViewport({ scale: scale * ratio, rotation: (page.rotate + (o.rotate ?? 0)) % 360 });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    const m = await pdfjs();
    const task = page.render({ canvas, viewport, annotationMode: o.forms === 'html' ? m.AnnotationMode.ENABLE_FORMS : o.forms ? m.AnnotationMode.ENABLE_STORAGE : m.AnnotationMode.ENABLE });
    const stop = () => task.cancel();
    o.signal?.addEventListener('abort', stop, { once: true });
    try {
      await task.promise;
    } finally {
      o.signal?.removeEventListener('abort', stop);
    }
    return { canvas, viewport: page.getViewport({ scale, rotation: (page.rotate + (o.rotate ?? 0)) % 360 }), page };
  }, { signal: o.queueSignal ?? o.signal, onStart: o.onStart, priority: o.priority });
}

export function canvasBlob(canvas: HTMLCanvasElement, type = 'image/jpeg', quality = 0.85): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('The page could not be drawn.'))), type, quality));
}

interface Thumb {
  url: Promise<string>;
  /** Callers still waiting for it that can give up (those that passed a signal). */
  users: number;
  started: boolean;
  stop: AbortController;
}

/** Thumbnails, kept while the document is open. */
const thumbs = new WeakMap<PDFDocumentProxy, Map<string, Thumb>>();

/**
 * URL of a page picture `width` CSS pixels wide (cached per document). With `signal`, the caller
 * can give up on it (a page scrolled out of view): when every caller has and it hasn't been
 * started, it leaves the line, so the pages on screen are drawn first. Pictures are drawn in page
 * order unless `priority` says otherwise (lower first; a page shown large uses -1).
 */
export function thumbnail(doc: PDFDocumentProxy, index: number, width = 160, opts: { signal?: AbortSignal; priority?: number } = {}): Promise<string> {
  const { signal } = opts;
  let map = thumbs.get(doc);
  if (!map) {
    map = new Map();
    thumbs.set(doc, map);
  }
  const key = `${index}:${width}`;
  let t = map.get(key);
  if (!t) {
    const stop = new AbortController();
    const entry: Thumb = { url: Promise.resolve(''), users: 0, started: false, stop };
    entry.url = renderPage(doc, index, { width, queueSignal: stop.signal, onStart: () => (entry.started = true), priority: opts.priority ?? index }).then(({ canvas }) => {
      // A data URL: encoding a small picture takes a millisecond or two, while canvas.toBlob waits
      // for the page to be idle, which it isn't while other pages are being drawn (up to a second).
      const url = canvas.toDataURL('image/jpeg', 0.82);
      canvas.width = canvas.height = 0;
      return url;
    });
    entry.url.catch(() => map!.get(key) === entry && map!.delete(key));
    map.set(key, entry);
    t = entry;
  }
  const entry = t;
  if (signal) {
    entry.users++;
    signal.addEventListener(
      'abort',
      () => {
        if (--entry.users > 0 || entry.started) return;
        map!.delete(key);
        entry.stop.abort();
      },
      { once: true },
    );
  } else entry.users = Infinity;
  return entry.url;
}

/** Frees a document's thumbnails. */
export function dropThumbnails(doc: PDFDocumentProxy) {
  const map = thumbs.get(doc);
  if (!map) return;
  for (const t of map.values()) t.stop.abort();
  thumbs.delete(doc);
}

export interface TextItem {
  str: string;
  /** Box in view space at scale 1 (points from the top-left of the page as shown). */
  x: number;
  y: number;
  width: number;
  height: number;
  fontSize: number;
  fontName: string;
  /** 'serif', 'sans-serif' or 'monospace' as pdf.js guesses it. */
  family: string;
  bold: boolean;
  italic: boolean;
  hasEOL: boolean;
  /** Runs left to right on the page as shown (most text); only these can be edited in place. */
  horizontal: boolean;
  /** View-space y of the baseline (for horizontal runs). */
  baseline: number;
}

/** Bold and italic of a font pdf.js has loaded for drawing (null when it hasn't). */
function fontStyle(page: PDFPageProxy, id: string): { bold: boolean; italic: boolean } | null {
  try {
    if (!page.commonObjs.has(id)) return null;
    const f = page.commonObjs.get(id) as { bold?: boolean; black?: boolean; italic?: boolean } | null;
    return f ? { bold: !!(f.bold || f.black), italic: !!f.italic } : null;
  } catch {
    return null;
  }
}

/**
 * The text runs of a page with their boxes (for editing text, search and redaction). With
 * `styles`, the page's fonts are loaded first so each run knows whether it is bold or italic.
 */
export async function pageText(doc: PDFDocumentProxy, index: number, opts: { styles?: boolean } = {}): Promise<TextItem[]> {
  const page = await doc.getPage(index + 1);
  const vp = page.getViewport({ scale: 1 });
  if (opts.styles) await page.getOperatorList().catch(() => undefined);
  const content = await page.getTextContent();
  const out: TextItem[] = [];
  for (const it of content.items) {
    if (!('str' in it)) continue;
    const style = content.styles[it.fontName];
    const [a, b, c, d, e, f] = it.transform;
    // Font size from the text matrix; the box spans from the baseline up by the ascent.
    const size = Math.hypot(c, d) || Math.hypot(a, b) || 10;
    const ascent = style?.ascent ? style.ascent : 0.8;
    const descent = style?.descent ? Math.abs(style.descent) : 0.2;
    // Corners of the run in user space, through the viewport to view space.
    const dirX = Math.hypot(a, b) ? [a / Math.hypot(a, b), b / Math.hypot(a, b)] : [1, 0];
    const up = [-dirX[1], dirX[0]];
    const w = it.width;
    const corners = [
      [e - up[0] * descent * size, f - up[1] * descent * size],
      [e + dirX[0] * w - up[0] * descent * size, f + dirX[1] * w - up[1] * descent * size],
      [e + up[0] * ascent * size, f + up[1] * ascent * size],
      [e + dirX[0] * w + up[0] * ascent * size, f + dirX[1] * w + up[1] * ascent * size],
    ].map(([x, y]) => vp.convertToViewportPoint(x, y));
    const [bx, by] = vp.convertToViewportPoint(e, f);
    const [ax, ay] = vp.convertToViewportPoint(e + dirX[0], f + dirX[1]);
    const xs = corners.map((p) => p[0]);
    const ys = corners.map((p) => p[1]);
    const name = `${it.fontName} ${style?.fontFamily ?? ''}`.toLowerCase();
    const loaded = fontStyle(page, it.fontName);
    out.push({
      str: it.str,
      x: Math.min(...xs),
      y: Math.min(...ys),
      width: Math.max(...xs) - Math.min(...xs),
      height: Math.max(...ys) - Math.min(...ys),
      fontSize: size,
      fontName: it.fontName,
      family: style?.fontFamily ?? 'sans-serif',
      bold: loaded?.bold ?? /bold|black|heavy|semibold/.test(name),
      italic: loaded?.italic ?? /italic|oblique/.test(name),
      hasEOL: it.hasEOL,
      horizontal: ax > bx && Math.abs(ay - by) < 0.02 * (ax - bx),
      baseline: by,
    });
  }
  return out;
}

/** A page's text as lines, for PDF to Text and search. */
export async function pagePlainText(doc: PDFDocumentProxy, index: number): Promise<string> {
  const page = await doc.getPage(index + 1);
  const content = await page.getTextContent();
  let text = '';
  for (const it of content.items) {
    if (!('str' in it)) continue;
    text += it.str;
    if (it.hasEOL) text += '\n';
  }
  return text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

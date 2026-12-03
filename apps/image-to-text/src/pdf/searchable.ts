/**
 * Searchable PDFs: the text read from a page is laid over it as invisible text, word by word where
 * each word stands, so the PDF can be searched, selected and copied while it looks exactly as
 * before. Pictures become the pages of a new PDF; a PDF gets the text added to its own pages. No
 * DOM use (tested in Node).
 */
import {
  beginText,
  concatTransformationMatrix,
  drawObject,
  endText,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFInvalidObject,
  PDFName,
  PDFRef,
  PDFStream,
  PDFString,
  popGraphicsState,
  pushGraphicsState,
  setFontAndSize,
  setTextMatrix,
  setTextRenderingMode,
  showText,
  TextRenderingMode,
  type PDFOperator,
  type PDFPage,
} from '@cantoo/pdf-lib';
import type { Point } from '../engine/geometry';
import type { OcrPage } from '../engine/pipeline';
import { jpegOrientation } from './exif';
import { FONT_NAME, GLYPH_WIDTH, glyphlessFont } from './font';

/** Maps a point of the picture that was read (pixels from the top left) to the page (points from the bottom left). */
export type ToPdf = (p: Point) => Point;

/** A run of invisible text and where it stands: its bottom-left corner, and its bottom and left edges. */
export interface Run {
  text: string;
  origin: Point;
  along: Point;
  up: Point;
}

const lerp = (a: Point, b: Point, t: number): Point => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

/**
 * The runs of a page: each word with the space after it, stretched over the word and the gap to the
 * next, so viewers find the spaces between words and the lines in order.
 */
export function pageRuns(page: Pick<OcrPage, 'lines'>, toPdf: ToPdf): Run[] {
  const runs: Run[] = [];
  for (const line of page.lines) {
    const [tl, tr, br, bl] = line.quad;
    const words = line.words.length ? line.words : [{ text: line.text, start: 0, end: 1 }];
    words.forEach((w, k) => {
      const last = k === words.length - 1;
      const end = last ? w.end : Math.max(w.end, words[k + 1].start);
      const o = toPdf(lerp(bl, br, w.start));
      const e = toPdf(lerp(bl, br, end));
      const t = toPdf(lerp(tl, tr, w.start));
      runs.push({ text: last ? w.text : `${w.text} `, origin: o, along: [e[0] - o[0], e[1] - o[1]], up: [t[0] - o[0], t[1] - o[1]] });
    });
  }
  return runs;
}

const hex4 = (n: number) => n.toString(16).padStart(4, '0').toUpperCase();

/**
 * The invisible font of a document: each character gets a number (CID) as it is first used, and
 * the font's ToUnicode map says which character each number is. Written once all pages are.
 */
class TextFont {
  readonly ref: PDFRef;
  private cids = new Map<string, number>();

  constructor(private readonly doc: PDFDocument) {
    this.ref = doc.context.nextRef();
  }

  /** The text as CIDs (two bytes each, in hex). */
  encode(text: string): string {
    let out = '';
    for (const ch of text) {
      let cid = this.cids.get(ch);
      if (cid === undefined) {
        // 65,534 different characters fit; any beyond are drawn as the last one.
        if (this.cids.size >= 0xfffe) cid = 0xfffe;
        else this.cids.set(ch, (cid = this.cids.size + 1));
      }
      out += hex4(cid);
    }
    return out;
  }

  finish() {
    const ctx = this.doc.context;
    const font = glyphlessFont();
    const file = ctx.register(ctx.flateStream(font, { Length1: font.length }));
    const descriptor = ctx.register(
      ctx.obj({
        Type: 'FontDescriptor',
        FontName: FONT_NAME,
        Flags: 5,
        FontBBox: [0, 0, GLYPH_WIDTH, 1000],
        ItalicAngle: 0,
        Ascent: 1000,
        Descent: 0,
        CapHeight: 1000,
        StemV: 80,
        FontFile2: file,
      }),
    );
    // Every character is drawn with the blank glyph (number 1).
    const map = new Uint8Array(2 * (this.cids.size + 1));
    for (let i = 1; i <= this.cids.size; i++) map[2 * i + 1] = 1;
    const cidToGid = ctx.register(ctx.flateStream(map));
    const cidFont = ctx.register(
      ctx.obj({
        Type: 'Font',
        Subtype: 'CIDFontType2',
        BaseFont: FONT_NAME,
        CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of('Identity'), Supplement: 0 },
        FontDescriptor: descriptor,
        DW: GLYPH_WIDTH,
        CIDToGIDMap: cidToGid,
      }),
    );
    const toUnicode = ctx.register(ctx.flateStream(toUnicodeCMap(this.cids)));
    ctx.assign(this.ref, ctx.obj({ Type: 'Font', Subtype: 'Type0', BaseFont: FONT_NAME, Encoding: 'Identity-H', DescendantFonts: [cidFont], ToUnicode: toUnicode }));
  }
}

/** The CMap that tells viewers which character each CID is (UTF-16, so any character works). */
export function toUnicodeCMap(cids: Map<string, number>): string {
  const entries = [...cids].map(([ch, cid]) => {
    let u = '';
    for (let i = 0; i < ch.length; i++) u += hex4(ch.charCodeAt(i));
    return `<${hex4(cid)}> <${u}>`;
  });
  let body = '';
  // At most 100 entries per block.
  for (let i = 0; i < entries.length; i += 100) {
    const part = entries.slice(i, i + 100);
    body += `${part.length} beginbfchar\n${part.join('\n')}\nendbfchar\n`;
  }
  return [
    '/CIDInit /ProcSet findresource begin',
    '12 dict begin',
    'begincmap',
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
    '/CMapName /Adobe-Identity-UCS def',
    '/CMapType 2 def',
    '1 begincodespacerange',
    '<0000> <FFFF>',
    'endcodespacerange',
    body.trimEnd(),
    'endcmap',
    'CMapName currentdict /CMap defineresource pop',
    'end',
    'end',
  ].join('\n');
}

/** Name of the font in the pages' resources (unlikely to clash with a PDF's own). */
const FONT_KEY = PDFName.of('FlOcrText');

/** Adds the runs to a page as invisible text. */
function writeRuns(page: PDFPage, font: TextFont, runs: Run[]) {
  const ops: PDFOperator[] = [];
  for (const r of runs) {
    const n = [...r.text].length;
    const along = Math.hypot(r.along[0], r.along[1]);
    const up = Math.hypot(r.up[0], r.up[1]);
    if (!n || along < 0.01 || up < 0.01) continue;
    // With a font size of 1, the run is n half-em glyphs long: the matrix stretches it over the word.
    const unit = (n * GLYPH_WIDTH) / 1000;
    ops.push(setTextMatrix(r.along[0] / unit, r.along[1] / unit, r.up[0], r.up[1], r.origin[0], r.origin[1]), showText(PDFHexString.of(font.encode(r.text))));
  }
  if (!ops.length) return;
  page.node.setFontDictionary(FONT_KEY, font.ref);
  page.pushOperators(beginText(), setTextRenderingMode(TextRenderingMode.Invisible), setFontAndSize(FONT_KEY, 1), ...ops, endText());
}

export interface ImagePage {
  /** The picture as a JPEG or PNG file (a JPEG is turned as its camera says). */
  bytes: Uint8Array;
  format: 'jpeg' | 'png';
  /** Its size in pixels, as shown (turned). */
  width: number;
  height: number;
  /** The text read from it (its boxes in the pixels of the picture that was read, which may be smaller). */
  ocr: OcrPage | null;
}

// For each EXIF orientation, where the stored picture's unit square lands on the page:
// (a·u + b·v + c, d·u + e·v + f).
const ORIENT: Record<number, [number, number, number, number, number, number]> = {
  1: [1, 0, 0, 0, 1, 0],
  2: [-1, 0, 1, 0, 1, 0],
  3: [-1, 0, 1, 0, -1, 1],
  4: [1, 0, 0, 0, -1, 1],
  5: [0, -1, 1, -1, 0, 1],
  6: [0, 1, 0, -1, 0, 1],
  7: [0, 1, 0, 1, 0, 0],
  8: [0, -1, 1, 1, 0, 0],
};

/** Points per pixel for a picture as a page: at most A4 on its long side, at least 72 pixels per inch. */
export function pageScale(width: number, height: number): number {
  const dpi = Math.max(72, Math.max(width, height) / 11.69);
  return 72 / dpi;
}

function finishDoc(doc: PDFDocument, font: TextFont): Promise<Uint8Array> {
  font.finish();
  return doc.save({ useObjectStreams: true, addDefaultPage: false, updateFieldAppearances: false });
}

/** A new PDF with a page per picture, each with its text. */
export async function imagesToPdf(pages: ImagePage[], title?: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  if (title) doc.setTitle(title);
  doc.setCreator('Framelumo Image to Text');
  doc.setProducer('Framelumo');
  const font = new TextFont(doc);
  for (const p of pages) {
    const image = p.format === 'jpeg' ? await doc.embedJpg(p.bytes) : await doc.embedPng(p.bytes);
    const k = pageScale(p.width, p.height);
    const w = p.width * k;
    const h = p.height * k;
    const page = doc.addPage([w, h]);
    // The file goes in as it is (no quality lost); the page turns it as the camera said.
    const [a11, a12, t1, a21, a22, t2] = ORIENT[p.format === 'jpeg' ? jpegOrientation(p.bytes) : 1] ?? ORIENT[1];
    const name = page.node.newXObject('Image', image.ref);
    page.pushOperators(pushGraphicsState(), concatTransformationMatrix(w * a11, h * a21, w * a12, h * a22, w * t1, h * t2), drawObject(name), popGraphicsState());
    if (p.ocr) {
      // From the pixels that were read to the picture's pixels, then to points.
      const sx = (p.width / p.ocr.width) * k;
      const sy = (p.height / p.ocr.height) * k;
      writeRuns(page, font, pageRuns(p.ocr, ([x, y]) => [x * sx, h - y * sy]));
    }
  }
  return finishDoc(doc, font);
}

/** The PDF needs a password, or the one given is wrong. */
export class PasswordError extends Error {
  constructor(readonly wrong: boolean) {
    super(wrong ? 'That password is not right.' : 'This PDF is protected with a password.');
    this.name = 'PasswordError';
  }
}

/** A cross-reference stream left from the file as read (pdf-lib keeps them when it decrypts). */
function isXRefStream(o: unknown): boolean {
  const dict = o instanceof PDFStream ? o.dict : o instanceof PDFDict ? o : null;
  if (dict) return dict.lookup(PDFName.of('Type')) === PDFName.of('XRef');
  if (!(o instanceof PDFInvalidObject)) return false;
  const bytes = new Uint8Array(o.sizeInBytes());
  o.copyBytesInto(bytes, 0);
  return /\/Type\s*\/XRef\b/.test(new TextDecoder('latin1').decode(bytes.subarray(0, 2048)));
}

/**
 * Reads a PDF to add text to it, as the PDF tools do: a protected PDF is opened with `password` (or
 * none, when only editing is restricted) and saved without the protection.
 */
async function loadPdf(bytes: Uint8Array, password?: string): Promise<PDFDocument> {
  let plain: PDFDocument;
  try {
    plain = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  } catch (e) {
    throw new Error(`This file can’t be read as a PDF (${(e as Error).message}).`);
  }
  if (!plain.isEncrypted) return plain;
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(bytes, { password: password ?? '', updateMetadata: false });
  } catch (e) {
    if (/password/i.test((e as Error).message)) throw new PasswordError(!!password);
    throw new Error(`This protected PDF can’t be opened (${(e as Error).message}).`);
  }
  const ctx = doc.context;
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) if (isXRefStream(obj)) ctx.delete(ref);
  for (const enc of [ctx.trailerInfo.Encrypt, plain.context.trailerInfo.Encrypt]) if (enc instanceof PDFRef) ctx.delete(enc);
  delete ctx.trailerInfo.Encrypt;
  if (!ctx.trailerInfo.Info && plain.context.trailerInfo.Info instanceof PDFRef) ctx.trailerInfo.Info = plain.context.trailerInfo.Info;
  return doc;
}

export interface PdfPageText {
  /** Page number, from 0. */
  index: number;
  ocr: OcrPage;
  toPdf: ToPdf;
}

/** The PDF with the text of the given pages added (pages left out keep what they have). */
export async function addTextToPdf(bytes: Uint8Array, pages: PdfPageText[], password?: string): Promise<Uint8Array> {
  const doc = await loadPdf(bytes, password);
  const font = new TextFont(doc);
  const count = doc.getPageCount();
  for (const p of pages) if (p.index < count) writeRuns(doc.getPage(p.index), font, pageRuns(p.ocr, p.toPdf));
  return finishDoc(doc, font);
}

/** The inverse of a pdf.js viewport transform: from the drawn page's pixels to the PDF's points. */
export function pixelsToPdf(transform: number[]): ToPdf {
  const [a, b, c, d, e, f] = transform;
  const det = a * d - b * c;
  return ([x, y]) => [(d * (x - e) - c * (y - f)) / det, (-b * (x - e) + a * (y - f)) / det];
}

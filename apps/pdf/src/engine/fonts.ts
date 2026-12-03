/**
 * Fonts for text the tools add (editor text, watermarks, page numbers, form values).
 *
 * Three families, each matching a PDF standard font in every letter width: Sans (Helvetica; drawn
 * with Liberation Sans), Serif (Times; Tinos) and Mono (Courier; Cousine). Text a standard font can
 * show (Western European letters) uses it, so nothing is embedded; any other text (ő, ű, Greek,
 * Cyrillic…) embeds the matching TrueType font, with only the letters used. The editor previews
 * text with the same TrueType fonts, so what you see is what you get.
 */
import { StandardFonts, type PDFDocument, type PDFFont } from '@cantoo/pdf-lib';
import { baselineOffset, METRICS } from './metrics';

export { baselineOffset, METRICS };

export type FontFamily = 'sans' | 'serif' | 'mono';

export interface FontSpec {
  family: FontFamily;
  bold?: boolean;
  italic?: boolean;
}

/** 'sans', 'sans-b', 'sans-i', 'sans-bi', 'serif', …: names the TrueType file of a style. */
export type FontKey = `${FontFamily}${'' | '-b' | '-i' | '-bi'}`;

export const fontKey = (s: FontSpec): FontKey => `${s.family}${s.bold || s.italic ? `-${s.bold ? 'b' : ''}${s.italic ? 'i' : ''}` : ''}` as FontKey;

/** Gets a TrueType file (fetched in the browser, read from disk in tests). */
export type FontLoader = (key: FontKey) => Promise<Uint8Array>;

const STANDARD: Record<FontFamily, [StandardFonts, StandardFonts, StandardFonts, StandardFonts]> = {
  sans: [StandardFonts.Helvetica, StandardFonts.HelveticaBold, StandardFonts.HelveticaOblique, StandardFonts.HelveticaBoldOblique],
  serif: [StandardFonts.TimesRoman, StandardFonts.TimesRomanBold, StandardFonts.TimesRomanItalic, StandardFonts.TimesRomanBoldItalic],
  mono: [StandardFonts.Courier, StandardFonts.CourierBold, StandardFonts.CourierOblique, StandardFonts.CourierBoldOblique],
};

/** Fonts embedded in one document, reused across calls. */
export class FontBox {
  private standard = new Map<StandardFonts, Promise<PDFFont>>();
  private embedded = new Map<FontKey, Promise<PDFFont>>();
  private kit: Promise<void> | null = null;

  constructor(
    private doc: PDFDocument,
    private load?: FontLoader,
  ) {}

  /** The font for `text` in style `spec`: a standard font when it can show the text, else the TrueType one. */
  async get(spec: FontSpec, text: string): Promise<PDFFont> {
    const std = STANDARD[spec.family][(spec.bold ? 1 : 0) + (spec.italic ? 2 : 0)];
    let p = this.standard.get(std);
    if (!p) {
      p = this.doc.embedFont(std);
      this.standard.set(std, p);
    }
    const font = await p;
    if (canEncode(font, text) || !this.load) return font;
    return this.trueType(spec);
  }

  /** The TrueType font of a style (for text a standard font can't show). */
  trueType(spec: FontSpec): Promise<PDFFont> {
    const key = fontKey(spec);
    let p = this.embedded.get(key);
    if (!p) {
      p = (async () => {
        this.kit ??= import('@cantoo/fontkit').then((m) => this.doc.registerFontkit(m.default));
        const [bytes] = await Promise.all([this.load!(key), this.kit]);
        return this.doc.embedFont(bytes, { subset: true });
      })();
      this.embedded.set(key, p);
    }
    return p;
  }
}

const charsets = new WeakMap<PDFFont, Set<number>>();

function charset(font: PDFFont): Set<number> {
  let set = charsets.get(font);
  if (!set) {
    set = new Set(font.getCharacterSet());
    charsets.set(font, set);
  }
  return set;
}

/** Whether `font` has every character of `text` (line breaks and spaces aside). */
export function canEncode(font: PDFFont, text: string): boolean {
  const set = charset(font);
  for (const ch of text) {
    if (ch === '\n' || ch === '\r' || ch === ' ') continue;
    if (!set.has(ch.codePointAt(0)!)) return false;
  }
  return true;
}

/** `text` without the letters `font` can't draw (e.g. Chinese), so they don't come out as boxes. */
export function drawableText(font: PDFFont, text: string): string {
  if (canEncode(font, text)) return text;
  const set = charset(font);
  let out = '';
  for (const ch of text) out += ch === '\n' || ch === ' ' || set.has(ch.codePointAt(0)!) ? ch : '';
  return out;
}

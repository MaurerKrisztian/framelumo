/** Watermarks and page numbers: text or a picture stamped on chosen pages, upright as each page is shown. */
import { degrees, PDFArray, rgb, type PDFDocument, type PDFFont, type PDFPage } from '@cantoo/pdf-lib';
import { drawableText, FontBox, type FontLoader, type FontSpec } from './fonts';
import { drawUpright } from './space';
import { numberLabel, toRoman, type NumberStyle } from './labels';

export { numberLabel, toRoman, type NumberStyle };

export type RGB = [number, number, number];

/** Nine places on a page, plus 'tile' (repeated over the whole page). */
export type Spot = 'top-left' | 'top-center' | 'top-right' | 'middle-left' | 'center' | 'middle-right' | 'bottom-left' | 'bottom-center' | 'bottom-right';

export interface WatermarkOptions {
  text?: string;
  font?: FontSpec;
  /** Text size in points. */
  size?: number;
  color?: RGB;
  /** A PNG or JPEG instead of text. */
  image?: { bytes: Uint8Array; type: 'image/png' | 'image/jpeg' };
  /** Picture width as a share of the page width (0–1). */
  imageScale?: number;
  opacity: number;
  /** Counter-clockwise, in degrees, as seen on the page. */
  angle: number;
  spot: Spot | 'tile';
  /** Behind the page's content instead of over it. */
  behind?: boolean;
  /** 0-based pages to stamp (all when left out). */
  pages?: number[];
  margin?: number;
}

/** Moves the content stream pdf-lib just drew into to the front, so it is painted first (behind). */
function sendToBack(page: PDFPage) {
  const contents = page.node.Contents();
  if (!(contents instanceof PDFArray) || contents.size() < 2) return;
  const last = contents.get(contents.size() - 1);
  contents.remove(contents.size() - 1);
  contents.insert(0, last);
}

/** Lower-left corner of a w×h box (rotated by `angle` about its centre) placed at `spot`. */
function place(spot: Spot, pw: number, ph: number, w: number, h: number, angle: number, margin: number) {
  const r = (angle * Math.PI) / 180;
  // The rotated box's bounding size, so a turned stamp stays inside the margins.
  const bw = Math.abs(w * Math.cos(r)) + Math.abs(h * Math.sin(r));
  const bh = Math.abs(w * Math.sin(r)) + Math.abs(h * Math.cos(r));
  const [v, hz] = spot === 'center' ? ['middle', 'center'] : spot.split('-');
  const cx = hz === 'left' ? margin + bw / 2 : hz === 'right' ? pw - margin - bw / 2 : pw / 2;
  const cy = v === 'top' ? ph - margin - bh / 2 : v === 'bottom' ? margin + bh / 2 : ph / 2;
  // pdf-lib rotates about the lower-left corner: find that corner for a box centred at (cx, cy).
  return { x: cx - (w / 2) * Math.cos(r) + (h / 2) * Math.sin(r), y: cy - (w / 2) * Math.sin(r) - (h / 2) * Math.cos(r) };
}

export async function addWatermark(doc: PDFDocument, o: WatermarkOptions, loadFont?: FontLoader, onProgress?: (p: number) => void): Promise<void> {
  const fonts = new FontBox(doc, loadFont);
  const pages = doc.getPages();
  const targets = o.pages ?? pages.map((_, i) => i);
  const margin = o.margin ?? 36;
  const image = o.image ? (o.image.type === 'image/png' ? await doc.embedPng(o.image.bytes) : await doc.embedJpg(o.image.bytes)) : null;
  const text = (o.text ?? '').replace(/\r/g, '');
  const font = image ? null : await fonts.get(o.font ?? { family: 'sans', bold: true }, text);
  const shown = font ? drawableText(font, text) : '';
  if (!image && !shown.trim()) throw new Error('Type the watermark text first.');
  const size = o.size ?? 48;
  const color = o.color ?? [0.5, 0.5, 0.5];

  for (let n = 0; n < targets.length; n++) {
    const page = pages[targets[n]];
    if (!page) continue;
    drawUpright(page, (g) => {
      let w: number;
      let h: number;
      if (image) {
        w = g.width * Math.min(1, Math.max(0.02, o.imageScale ?? 0.3));
        h = (w * image.height) / image.width;
      } else {
        const lines = shown.split('\n');
        w = Math.max(...lines.map((l) => font!.widthOfTextAtSize(l, size)));
        h = lines.length * size * 1.15;
      }
      const draw = (x: number, y: number) => {
        if (image) page.drawImage(image, { x, y, width: w, height: h, rotate: degrees(o.angle), opacity: o.opacity });
        else drawLines(page, font!, shown, { x, y, h, size, color, opacity: o.opacity, angle: o.angle, w });
      };
      if (o.spot === 'tile') {
        const stepX = w + Math.max(60, w * 0.6);
        const stepY = h + Math.max(80, h * 2.5);
        for (let row = 0, y = -h; y < g.height + h; row++, y += stepY) {
          for (let x = -w + (row % 2) * (stepX / 2); x < g.width + w; x += stepX) draw(x, y);
        }
      } else {
        const at = place(o.spot, g.width, g.height, w, h, o.angle, margin);
        draw(at.x, at.y);
      }
    });
    if (o.behind) sendToBack(page);
    onProgress?.((n + 1) / targets.length);
  }
}

/** Centred lines of text in a w×h box whose lower-left corner is (x, y), turned `angle` degrees. */
function drawLines(page: PDFPage, font: PDFFont, text: string, o: { x: number; y: number; w: number; h: number; size: number; color: RGB; opacity: number; angle: number }) {
  const lines = text.split('\n');
  const r = (o.angle * Math.PI) / 180;
  const lh = o.size * 1.15;
  lines.forEach((line, i) => {
    const lw = font.widthOfTextAtSize(line, o.size);
    // Offset of this line's baseline start inside the box, before turning.
    const dx = (o.w - lw) / 2;
    const dy = o.h - (i + 1) * lh + (lh - o.size) / 2 + o.size * 0.22;
    page.drawText(line, {
      x: o.x + dx * Math.cos(r) - dy * Math.sin(r),
      y: o.y + dx * Math.sin(r) + dy * Math.cos(r),
      size: o.size,
      font,
      color: rgb(...o.color),
      opacity: o.opacity,
      rotate: degrees(o.angle),
    });
  });
}

// ---------------------------------------------------------------------------
// Page numbers
// ---------------------------------------------------------------------------

export interface PageNumberOptions {
  spot: Spot;
  /** Alternate left and right on facing pages (outside corners). */
  mirror?: boolean;
  style: NumberStyle;
  /** The number on the first numbered page. */
  start: number;
  /** 0-based pages that get a number (all when left out). */
  pages?: number[];
  size: number;
  margin: number;
  color: RGB;
  font: FontSpec;
  /** Text for "Page" in the styles that have it. */
  word?: string;
  /** Text for "of". */
  of?: string;
}

const MIRROR: Partial<Record<Spot, Spot>> = { 'top-left': 'top-right', 'top-right': 'top-left', 'bottom-left': 'bottom-right', 'bottom-right': 'bottom-left' };

export async function addPageNumbers(doc: PDFDocument, o: PageNumberOptions, loadFont?: FontLoader, onProgress?: (p: number) => void): Promise<void> {
  const pages = doc.getPages();
  const targets = o.pages ?? pages.map((_, i) => i);
  const total = o.start + targets.length - 1;
  const labels = targets.map((_, k) => numberLabel(o.style, o.start + k, total, o.word, o.of));
  const fonts = new FontBox(doc, loadFont);
  const font = await fonts.get(o.font, labels.join(' '));
  for (let k = 0; k < targets.length; k++) {
    const page = pages[targets[k]];
    if (!page) continue;
    // Facing pages: odd page numbers on the right, even ones on the left.
    const spot = o.mirror && (o.start + k) % 2 === 0 ? (MIRROR[o.spot] ?? o.spot) : o.spot;
    const label = drawableText(font, labels[k]);
    drawUpright(page, (g) => {
      const w = font.widthOfTextAtSize(label, o.size);
      const at = place(spot, g.width, g.height, w, o.size, 0, o.margin);
      page.drawText(label, { x: at.x, y: at.y + o.size * 0.22, size: o.size, font, color: rgb(...o.color) });
    });
    onProgress?.((k + 1) / targets.length);
  }
}

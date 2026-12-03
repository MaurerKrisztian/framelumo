/** Pictures to PDF pages. JPEGs and PNGs go in as they are (no quality lost); the page turns them as their camera said. */
import { concatTransformationMatrix, drawObject, popGraphicsState, pushGraphicsState, type PDFDocument, type PDFImage } from '@cantoo/pdf-lib';
import { PAPER } from './assemble';
import { jpegOrientation } from './exif';

export { jpegOrientation };

export interface ImageInput {
  bytes: Uint8Array;
  type: 'image/jpeg' | 'image/png';
}

export interface ImagePageOptions {
  /** 'fit': each page is the size of its picture; otherwise a paper size from PAPER. */
  size: 'fit' | keyof typeof PAPER;
  orientation: 'auto' | 'portrait' | 'landscape';
  /** Space around the picture, in points (paper sizes only). */
  margin: number;
}

// For each EXIF orientation, where the stored picture's unit square lands in the shown one:
// shown = (a·u + b·v + c, d·u + e·v + f).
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

/** Draws an image into the rectangle (x, y, w, h) of a page, turned by its EXIF orientation. */
export function placeImage(page: ReturnType<PDFDocument['addPage']>, image: PDFImage, orientation: number, x: number, y: number, w: number, h: number) {
  const [a11, a12, t1, a21, a22, t2] = ORIENT[orientation] ?? ORIENT[1];
  const name = page.node.newXObject('Image', image.ref);
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(w * a11, h * a21, w * a12, h * a22, x + w * t1, y + h * t2), drawObject(name), popGraphicsState());
}

/** Adds one page per picture. */
export async function addImagePages(doc: PDFDocument, images: ImageInput[], opts: ImagePageOptions, onProgress?: (p: number) => void): Promise<void> {
  for (let i = 0; i < images.length; i++) {
    const { bytes, type } = images[i];
    const image = type === 'image/png' ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
    const orientation = type === 'image/jpeg' ? jpegOrientation(bytes) : 1;
    const sideways = orientation >= 5;
    // The picture's size as shown, at 96 pixels per inch (how browsers size pictures).
    const iw = (sideways ? image.height : image.width) * 0.75;
    const ih = (sideways ? image.width : image.height) * 0.75;

    let pw: number;
    let ph: number;
    let margin = 0;
    if (opts.size === 'fit') {
      // The largest page a PDF may have is 200 inches.
      const k = Math.min(1, 14400 / Math.max(iw, ih));
      pw = iw * k;
      ph = ih * k;
    } else {
      const paper = PAPER[opts.size] ?? PAPER.a4;
      const landscape = opts.orientation === 'landscape' || (opts.orientation === 'auto' && iw > ih);
      pw = landscape ? paper.height : paper.width;
      ph = landscape ? paper.width : paper.height;
      margin = Math.max(0, Math.min(opts.margin, Math.min(pw, ph) / 2 - 10));
    }
    const page = doc.addPage([pw, ph]);
    const k = Math.min((pw - 2 * margin) / iw, (ph - 2 * margin) / ih);
    const w = opts.size === 'fit' ? pw : iw * k;
    const h = opts.size === 'fit' ? ph : ih * k;
    placeImage(page, image, orientation, (pw - w) / 2, (ph - h) / 2, w, h);
    onProgress?.((i + 1) / images.length);
  }
}

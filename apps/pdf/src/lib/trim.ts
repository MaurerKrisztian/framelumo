/** Finding where a page's content is, to crop away white margins. */
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { Rect } from '../engine/space';
import { renderPage } from './pdfjs';

/** The box around everything that isn't (nearly) white on a page, in view space; null for a blank page. */
export async function contentBox(doc: PDFDocumentProxy, index: number, size: { width: number; height: number }, padding = 6): Promise<Rect | null> {
  const { canvas } = await renderPage(doc, index, { width: 400, pixelRatio: 1, forms: true });
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const { width: w, height: h } = canvas;
  const px = ctx.getImageData(0, 0, w, h).data;
  let top = h;
  let left = w;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w * 4;
    for (let x = 0; x < w; x++) {
      const i = row + x * 4;
      // Not white: some ink (and not see-through).
      if (px[i + 3] > 16 && (px[i] < 235 || px[i + 1] < 235 || px[i + 2] < 235)) {
        if (y < top) top = y;
        if (y > bottom) bottom = y;
        if (x < left) left = x;
        if (x > right) right = x;
      }
    }
  }
  canvas.width = canvas.height = 0;
  if (right < 0) return null;
  const sx = size.width / w;
  const sy = size.height / h;
  const x = Math.max(0, left * sx - padding);
  const y = Math.max(0, top * sy - padding);
  return { x, y, width: Math.min(size.width, (right + 1) * sx + padding) - x, height: Math.min(size.height, (bottom + 1) * sy + padding) - y };
}

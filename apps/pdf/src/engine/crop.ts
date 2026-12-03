/** Cropping: what a page shows becomes the rectangle the user chose (in view space). */
import { PDFName, type PDFDocument } from '@cantoo/pdf-lib';
import { pageGeometry, viewRectToUser, type Rect } from './space';

export interface CropSpec {
  page: number;
  /** In view space (points from the top-left of the page as shown). */
  rect: Rect;
}

export function cropPages(doc: PDFDocument, specs: CropSpec[]): void {
  const pages = doc.getPages();
  for (const { page: index, rect } of specs) {
    const page = pages[index];
    if (!page) continue;
    const g = pageGeometry(page);
    // Keep the rectangle on the page and at least an inch big.
    const x = Math.max(0, Math.min(rect.x, g.width - 1));
    const y = Math.max(0, Math.min(rect.y, g.height - 1));
    const width = Math.max(1, Math.min(rect.width, g.width - x));
    const height = Math.max(1, Math.min(rect.height, g.height - y));
    const box = viewRectToUser(g, { x, y, width, height });
    // Both boxes, so every viewer and printer shows only the cropped area.
    page.setMediaBox(box.x, box.y, box.width, box.height);
    page.setCropBox(box.x, box.y, box.width, box.height);
    for (const key of ['TrimBox', 'BleedBox', 'ArtBox']) page.node.delete(PDFName.of(key));
  }
}

/**
 * Redaction that removes what is hidden: each page with black boxes is replaced by a picture of
 * itself (rendered on the main thread with the boxes painted in), so the text, images and vectors
 * under the boxes are gone from the file. Pages without boxes are kept as they are.
 */
import { PDFDict, type PDFDocument } from '@cantoo/pdf-lib';
import { pruneUnreachable } from './prune';
import { pageGeometry } from './space';

export interface RedactedPage {
  page: number;
  /** The page as shown, boxes painted, as a JPEG or PNG. */
  image: Uint8Array;
  type: 'image/jpeg' | 'image/png';
}

export async function replaceWithImages(doc: PDFDocument, pages: RedactedPage[], onProgress?: (p: number) => void): Promise<void> {
  // Annotations (form fields among them) of the replaced pages: their text would survive otherwise.
  const gone = new Set<PDFDict>();
  for (const { page: index } of pages) {
    const annots = doc.getPage(index).node.Annots();
    for (let i = 0; i < (annots?.size() ?? 0); i++) {
      const a = annots!.lookup(i);
      if (a instanceof PDFDict) gone.add(a);
    }
  }
  for (let n = 0; n < pages.length; n++) {
    const { page: index, image, type } = pages[n];
    const old = doc.getPage(index);
    const g = pageGeometry(old);
    const img = type === 'image/png' ? await doc.embedPng(image) : await doc.embedJpg(image);
    const page = doc.insertPage(index, [g.width, g.height]);
    page.drawImage(img, { x: 0, y: 0, width: g.width, height: g.height });
    doc.removePage(index + 1);
    onProgress?.((n + 1) / pages.length);
  }
  if (gone.size) {
    const form = doc.getForm();
    for (const field of form.getFields()) {
      const widgets = field.acroField.getWidgets();
      if (widgets.length && widgets.every((w) => gone.has(w.dict))) form.acroForm.removeField(field.acroField);
    }
  }
  pruneUnreachable(doc);
}

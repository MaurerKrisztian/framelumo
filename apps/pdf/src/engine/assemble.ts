/**
 * Building PDFs out of pages: merge, split, organize, rotate, delete and extract all describe the
 * result as a list of pages, each taken from one of the open files (or blank), with a rotation.
 */
import { degrees, PDFDocument, PDFName, PDFNumber, PDFPage, PDFRef } from '@cantoo/pdf-lib';
import { normalizeRotation } from './space';
import { pruneUnreachable } from './prune';

export type PageSpec =
  /** Page `page` (0-based) of source `src`, turned `rotate` degrees clockwise more. */
  | { src: number; page: number; rotate?: number }
  /** A blank page of this size, in points. */
  | { blank: { width: number; height: number }; rotate?: number };

const isBlank = (p: PageSpec): p is Extract<PageSpec, { blank: unknown }> => 'blank' in p;

function turn(page: PDFPage, by: number | undefined) {
  if (by) page.setRotation(degrees(normalizeRotation(page.getRotation().angle + by)));
}

const INHERITED = ['Resources', 'MediaBox', 'CropBox', 'Rotate'].map((n) => PDFName.of(n));

/**
 * Makes `pages` the document's pages, in this order, under one page-tree node. Attributes pages
 * inherit from the tree are copied onto each page first, so moving them changes nothing else.
 */
function setPages(doc: PDFDocument, pages: PDFPage[]) {
  const ctx = doc.context;
  for (const p of pages) {
    for (const key of INHERITED) {
      if (p.node.get(key)) continue;
      const v = p.node.getInheritableAttribute(key);
      if (v) p.node.set(key, v);
    }
  }
  const rootRef = doc.catalog.get(PDFName.of('Pages'));
  const root = doc.catalog.Pages();
  root.set(PDFName.of('Kids'), ctx.obj(pages.map((p) => p.ref)));
  root.set(PDFName.of('Count'), PDFNumber.of(pages.length));
  if (rootRef instanceof PDFRef) for (const p of pages) p.node.set(PDFName.of('Parent'), rootRef);
  // pdf-lib caches the page list; it is read again from the tree.
  const internal = doc as unknown as { pageCache?: { invalidate(): void }; pageCount?: number };
  internal.pageCache?.invalidate();
  internal.pageCount = pages.length;
}

/**
 * Rearranges a document's own pages in place (reorder, rotate, delete, duplicate), which keeps
 * everything else in it: bookmarks, form fields, links, metadata.
 */
export async function rearrange(doc: PDFDocument, plan: PageSpec[]): Promise<PDFDocument> {
  const original = doc.getPages();
  const used = new Set<number>();
  const pages: PDFPage[] = [];
  for (const spec of plan) {
    let page: PDFPage;
    if (isBlank(spec)) {
      page = PDFPage.create(doc);
      page.setSize(spec.blank.width, spec.blank.height);
    } else if (used.has(spec.page)) {
      // A second copy of a page.
      [page] = await doc.copyPages(doc, [spec.page]);
    } else {
      used.add(spec.page);
      page = original[spec.page];
    }
    turn(page, spec.rotate);
    pages.push(page);
  }
  setPages(doc, pages);
  pruneUnreachable(doc);
  return doc;
}

/**
 * A new document made of pages from several sources. Pages from one source are copied together, so
 * fonts and images they share are stored once. With `inPlace`, a plan that only uses the first
 * source's pages changes that document instead (keeping its bookmarks and forms).
 */
export async function assemble(sources: PDFDocument[], plan: PageSpec[], inPlace = true): Promise<PDFDocument> {
  // One source and its own pages only: rearrange it, keeping bookmarks and form fields.
  if (inPlace && sources.length === 1 && plan.every((p) => isBlank(p) || p.src === 0)) return rearrange(sources[0], plan);

  const out = await PDFDocument.create({ updateMetadata: false });
  // First use of each page in one copyPages call per source; repeats are copied on their own.
  const copied = new Map<number, Map<number, PDFPage>>();
  const firstUse = new Map<number, number[]>();
  const seen = new Set<string>();
  for (const spec of plan) {
    if (isBlank(spec)) continue;
    const key = `${spec.src}:${spec.page}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const list = firstUse.get(spec.src) ?? [];
    list.push(spec.page);
    firstUse.set(spec.src, list);
  }
  for (const [src, indices] of firstUse) {
    const pages = await out.copyPages(sources[src], indices);
    copied.set(src, new Map(indices.map((idx, i) => [idx, pages[i]])));
  }
  const placed = new Set<PDFPage>();
  for (const spec of plan) {
    let page: PDFPage;
    if (isBlank(spec)) {
      page = out.addPage([spec.blank.width, spec.blank.height]);
    } else {
      const first = copied.get(spec.src)!.get(spec.page)!;
      page = placed.has(first) ? (await out.copyPages(sources[spec.src], [spec.page]))[0] : first;
      placed.add(page);
      out.addPage(page);
    }
    turn(page, spec.rotate);
  }
  return out;
}

/** Standard paper sizes in points (portrait). */
export const PAPER: Record<string, { width: number; height: number; label: string }> = {
  a4: { width: 595.28, height: 841.89, label: 'A4' },
  letter: { width: 612, height: 792, label: 'US Letter' },
  legal: { width: 612, height: 1008, label: 'US Legal' },
  a3: { width: 841.89, height: 1190.55, label: 'A3' },
  a5: { width: 419.53, height: 595.28, label: 'A5' },
};

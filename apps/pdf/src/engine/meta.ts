/** A PDF's title, author and other details (the document information dictionary). */
import { PDFDict, PDFName, PDFRef, type PDFDocument } from '@cantoo/pdf-lib';

export interface PdfMeta {
  title: string;
  author: string;
  subject: string;
  keywords: string;
  creator: string;
  producer: string;
  /** ISO dates, or '' when unknown. */
  created: string;
  modified: string;
}

const iso = (d: Date | undefined) => (d && !isNaN(d.getTime()) ? d.toISOString() : '');

export function readMeta(doc: PDFDocument): PdfMeta {
  const safe = <T>(f: () => T, fallback: T): T => {
    try {
      return f() ?? fallback;
    } catch {
      return fallback;
    }
  };
  return {
    title: safe(() => doc.getTitle(), '') ?? '',
    author: safe(() => doc.getAuthor(), '') ?? '',
    subject: safe(() => doc.getSubject(), '') ?? '',
    keywords: safe(() => doc.getKeywords(), '') ?? '',
    creator: safe(() => doc.getCreator(), '') ?? '',
    producer: safe(() => doc.getProducer(), '') ?? '',
    created: iso(safe(() => doc.getCreationDate(), undefined)),
    modified: iso(safe(() => doc.getModificationDate(), undefined)),
  };
}

/**
 * Sets the given details ('' removes one). Viewers prefer the XMP metadata stream over the info
 * dictionary when both exist, so the stream is removed: otherwise they would keep showing the old
 * title.
 */
export function writeMeta(doc: PDFDocument, meta: Partial<PdfMeta>): void {
  const info = infoDict(doc);
  const set = (key: string, value: string | undefined, apply: (v: string) => void) => {
    if (value === undefined) return;
    if (value.trim()) apply(value.trim());
    else info.delete(PDFName.of(key));
  };
  set('Title', meta.title, (v) => doc.setTitle(v));
  set('Author', meta.author, (v) => doc.setAuthor(v));
  set('Subject', meta.subject, (v) => doc.setSubject(v));
  set('Keywords', meta.keywords, (v) => doc.setKeywords(v.split(/\s*[,;]\s*/).filter(Boolean)));
  set('Creator', meta.creator, (v) => doc.setCreator(v));
  set('Producer', meta.producer, (v) => doc.setProducer(v));
  const date = (key: string, value: string | undefined, apply: (d: Date) => void) => {
    if (value === undefined) return;
    const d = value ? new Date(value) : null;
    if (d && !isNaN(d.getTime())) apply(d);
    else info.delete(PDFName.of(key));
  };
  date('CreationDate', meta.created, (d) => doc.setCreationDate(d));
  date('ModDate', meta.modified, (d) => doc.setModificationDate(d));
  doc.catalog.delete(PDFName.of('Metadata'));
}

function infoDict(doc: PDFDocument): PDFDict {
  const ctx = doc.context;
  const existing = ctx.lookup(ctx.trailerInfo.Info);
  if (existing instanceof PDFDict) return existing;
  const dict = ctx.obj({});
  ctx.trailerInfo.Info = ctx.register(dict);
  return dict;
}

/**
 * Removes the details people often don't mean to share: every info entry, the XMP metadata, the
 * private data editing apps leave in files (PieceInfo) and the page thumbnails.
 */
export function wipeMeta(doc: PDFDocument): void {
  const ctx = doc.context;
  const info = ctx.trailerInfo.Info;
  if (info instanceof PDFRef) ctx.delete(info);
  delete ctx.trailerInfo.Info;
  for (const key of ['Metadata', 'PieceInfo']) doc.catalog.delete(PDFName.of(key));
  for (const page of doc.getPages()) {
    for (const key of ['Metadata', 'PieceInfo', 'Thumb', 'LastModified']) page.node.delete(PDFName.of(key));
  }
}

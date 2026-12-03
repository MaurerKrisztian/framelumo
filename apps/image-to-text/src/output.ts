/** What the user takes away: the text (copied, or as .txt files) and searchable PDFs. */
import { createZip } from '@framelumo/media/zip';
import { pageText } from './engine/layout';
import type { ImagePage } from './pdf/searchable';
import { decodeImage, passwordOf, type Job, type PageState } from './store';

/** The file's name without its extension. */
export const baseName = (f: { name: string }) => f.name.replace(/\.[^.]+$/, '') || 'text';

/** A page's text: as typed over, or as read. */
export function textOfPage(p: PageState, keepLines: boolean): string {
  if (p.edited !== null) return p.edited;
  return p.result ? pageText(p.result, keepLines).text : '';
}

/** A file's text: its pages', a blank line apart. */
export function textOfJob(job: Job, keepLines: boolean): string {
  return job.pages
    .filter((p) => p.status === 'done')
    .map((p) => textOfPage(p, keepLines))
    .filter((t) => t.trim())
    .join('\n\n');
}

export const isDone = (job: Job) => !job.error && job.pages.length > 0 && job.pages.every((p) => p.status === 'done');

const countWords = (s: string) => (s.match(/\S+/g) ?? []).length;
/** Words per page as read (the lists are shown on every progress update: counted once). */
const wordsRead = new WeakMap<object, number>();

/** Words in the pages of a file read so far. */
export function jobWords(job: Job): number {
  let n = 0;
  for (const p of job.pages) {
    if (p.status !== 'done') continue;
    if (p.edited !== null) n += countWords(p.edited);
    else if (p.result) {
      let c = wordsRead.get(p.result);
      if (c === undefined) {
        c = p.result.lines.reduce((s, l) => s + countWords(l.text), 0);
        wordsRead.set(p.result, c);
      }
      n += c;
    }
  }
  return n;
}

export function textFile(job: Job, keepLines: boolean): File {
  return new File([textOfJob(job, keepLines)], `${baseName(job.file)}.txt`, { type: 'text/plain', lastModified: Date.now() });
}

/** Names made unique for one folder or ZIP ("scan.txt", "scan (2).txt"). */
function uniqueNames<T extends { name: string }>(files: T[]): { name: string; file: T }[] {
  const seen = new Map<string, number>();
  return files.map((file) => {
    const n = (seen.get(file.name.toLowerCase()) ?? 0) + 1;
    seen.set(file.name.toLowerCase(), n);
    return { name: n === 1 ? file.name : file.name.replace(/(\.[^.]+)?$/, (ext) => ` (${n})${ext}`), file };
  });
}

/** The text of every file: one .txt each, in a ZIP. */
export async function textZip(jobs: Job[], keepLines: boolean): Promise<Blob> {
  return createZip(uniqueNames(jobs.map((j) => textFile(j, keepLines))).map(({ name, file }) => ({ name, blob: file })));
}

/** The text of every file in one, each under its name. */
export function allText(jobs: Job[], keepLines: boolean): string {
  if (jobs.length === 1) return textOfJob(jobs[0], keepLines);
  return jobs.map((j) => `${j.file.name}\n\n${textOfJob(j, keepLines)}`).join('\n\n\n');
}

/** A picture as a PDF page: JPEG and PNG files go in as they are, others as JPEG (PNG if see-through). */
async function imagePage(job: Job): Promise<ImagePage> {
  const page = job.pages[0];
  const ocr = page.status === 'done' && page.source === 'ocr' ? page.result : null;
  const type = job.file.type.toLowerCase();
  const name = job.file.name.toLowerCase();
  const jpeg = type === 'image/jpeg' || (!type && /\.jpe?g$/.test(name));
  const png = type === 'image/png' || (!type && name.endsWith('.png'));
  if (jpeg || png) {
    const bytes = new Uint8Array(await job.file.arrayBuffer());
    if (ocr) return { bytes, format: jpeg ? 'jpeg' : 'png', width: ocr.width, height: ocr.height, ocr };
    const b = await decodeImage(job.file);
    const size = { width: b.width, height: b.height };
    b.close();
    return { bytes, format: jpeg ? 'jpeg' : 'png', ...size, ocr: null };
  }
  const bitmap = await decodeImage(job.file);
  const { width, height } = bitmap;
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  const pixels = ctx.getImageData(0, 0, width, height).data;
  let clear = false;
  for (let i = 3; i < pixels.length && !clear; i += 4) clear = pixels[i] < 255;
  let blob: Blob;
  if (clear) blob = await canvas.convertToBlob({ type: 'image/png' });
  else blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 });
  return { bytes: new Uint8Array(await blob.arrayBuffer()), format: clear ? 'png' : 'jpeg', width, height, ocr };
}

/** The PDF bytes of a file with its text laid over its pages. */
async function searchableBytes(job: Job): Promise<Uint8Array> {
  const { addTextToPdf, imagesToPdf, pixelsToPdf } = await import('./pdf/searchable');
  if (job.kind === 'image') return imagesToPdf([await imagePage(job)], baseName(job.file));
  // Pages with text of their own keep it (adding more would double it).
  const pages = job.pages.flatMap((p) => (p.status === 'done' && p.source === 'ocr' && !p.hasOwnText && p.result && p.transform ? [{ index: p.index, ocr: p.result, toPdf: pixelsToPdf(p.transform) }] : []));
  return addTextToPdf(new Uint8Array(await job.file.arrayBuffer()), pages, passwordOf(job.id));
}

const pdfFile = (bytes: Uint8Array, name: string) => new File([bytes as Uint8Array<ArrayBuffer>], name, { type: 'application/pdf', lastModified: Date.now() });

/** A file as a searchable PDF: a picture becomes a page; a PDF gets its scanned pages' text. */
export async function searchablePdf(job: Job): Promise<File> {
  return pdfFile(await searchableBytes(job), `${baseName(job.file)}${job.kind === 'pdf' ? ' (searchable)' : ''}.pdf`);
}

/** Every file in one searchable PDF, in order. */
export async function combinedPdf(jobs: Job[]): Promise<File> {
  const name = `${jobs.length > 1 ? 'scans' : baseName(jobs[0].file)} (searchable).pdf`;
  const { imagesToPdf } = await import('./pdf/searchable');
  // Pictures only: one document with one font.
  if (jobs.every((j) => j.kind === 'image')) {
    const pages: ImagePage[] = [];
    for (const j of jobs) pages.push(await imagePage(j));
    return pdfFile(await imagesToPdf(pages), name);
  }
  const { PDFDocument } = await import('@cantoo/pdf-lib');
  const out = await PDFDocument.create();
  out.setCreator('Framelumo Image to Text');
  out.setProducer('Framelumo');
  for (const j of jobs) {
    const src = await PDFDocument.load(await searchableBytes(j), { updateMetadata: false });
    for (const p of await out.copyPages(src, src.getPageIndices())) out.addPage(p);
  }
  return pdfFile(await out.save({ useObjectStreams: true, addDefaultPage: false }), name);
}

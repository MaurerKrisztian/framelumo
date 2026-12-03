/**
 * PDFs for the PDF tools' tests. The inputs are made in code with pdf-lib (like the audio clips in
 * media.ts), and what the tools save is read back in Node with pdf.js, the reader Firefox uses, so a
 * result only passes if a PDF reader opens it and finds the pages, text and pictures it should.
 */
import { PDFDocument, StandardFonts, degrees, rgb } from '@cantoo/pdf-lib';
import { fixtureBytes } from './media';
import type { FilePayload } from './test';

const asInput = (name: string, bytes: Uint8Array): FilePayload => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });

const LOREM = 'Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod.';

/**
 * report.pdf: four Letter pages, each with a heading ("Chapter 2: Results"), a paragraph and a
 * contact line with an email address. Page 2 has a photo (1280 × 960 px shown 320 pt wide, so
 * about 290 dpi), page 3 is turned sideways.
 */
export async function reportPdf(name = 'report.pdf'): Promise<FilePayload> {
  const doc = await PDFDocument.create();
  doc.setTitle('Quarterly report');
  doc.setAuthor('Jane Doe');
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const photo = await doc.embedJpg(fixtureBytes('photo.jpg'));
  for (let i = 1; i <= 4; i++) {
    const page = doc.addPage([612, 792]);
    page.drawText(`Chapter ${i}: Results`, { x: 72, y: 700, size: 24, font: bold, color: rgb(0.1, 0.1, 0.3) });
    for (let k = 0; k < 6; k++) page.drawText(LOREM, { x: 72, y: 660 - k * 18, size: 12, font });
    page.drawText(`Contact: jane.doe@example.com, extension ${100 + i}`, { x: 72, y: 530, size: 12, font });
    if (i === 2) page.drawImage(photo, { x: 72, y: 150, width: 320, height: 240 });
    if (i === 3) page.setRotation(degrees(90));
  }
  return asInput(name, await doc.save());
}

/** appendix.pdf: two A4 pages, "Appendix A" and "Appendix B". */
export async function appendixPdf(name = 'appendix.pdf'): Promise<FilePayload> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const letter of ['A', 'B']) {
    const page = doc.addPage([595, 842]);
    page.drawRectangle({ x: 40, y: 40, width: 515, height: 762, borderColor: rgb(0.8, 0.2, 0.2), borderWidth: 3 });
    page.drawText(`Appendix ${letter}`, { x: 60, y: 760, size: 28, font, color: rgb(0.7, 0.1, 0.1) });
  }
  return asInput(name, await doc.save());
}

/**
 * photos.pdf: two 6 × 4.5 inch pages, each filled by a photo with a caption. The photos (1280 ×
 * 960 px, stored separately) are sharper than the page needs (about 213 dpi), as in a PDF made from
 * phone pictures, so Compress has something to shrink.
 */
export async function photosPdf(name = 'photos.pdf'): Promise<FilePayload> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  for (const caption of ['Harbour at dawn', 'Old town square']) {
    const page = doc.addPage([432, 324]);
    page.drawImage(await doc.embedJpg(fixtureBytes('photo.jpg')), { x: 0, y: 0, width: 432, height: 324 });
    page.drawText(caption, { x: 18, y: 18, size: 16, font, color: rgb(1, 1, 1) });
  }
  return asInput(name, await doc.save());
}

/** form.pdf: a form with a text field "name", a checkbox "agree" and a drop-down "country". */
export async function formPdf(name = 'form.pdf'): Promise<FilePayload> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 792]);
  const form = doc.getForm();
  page.drawText('Application form', { x: 72, y: 720, size: 22, font });
  page.drawText('Full name', { x: 72, y: 672, size: 11, font });
  form.createTextField('name').addToPage(page, { x: 72, y: 640, width: 260, height: 24 });
  page.drawText('I agree to the terms', { x: 100, y: 606, size: 11, font });
  form.createCheckBox('agree').addToPage(page, { x: 72, y: 600, width: 18, height: 18 });
  page.drawText('Country', { x: 72, y: 572, size: 11, font });
  const country = form.createDropdown('country');
  country.addOptions(['Hungary', 'Germany', 'France', 'Japan']);
  country.addToPage(page, { x: 72, y: 540, width: 180, height: 24 });
  return asInput(name, await doc.save());
}

export interface PdfPageReport {
  /** Size as shown, in points (a page turned sideways reports its turned size). */
  width: number;
  height: number;
  /** The page's /Rotate: 0, 90, 180 or 270. */
  rotation: number;
  /** Its text, in reading order, with runs of white space as one space. */
  text: string;
  /** How many pictures it draws. */
  images: number;
  /** How many vector paths it draws (lines, shapes, ink). */
  paths: number;
}

export interface PdfReport {
  pages: PdfPageReport[];
  title: string;
  author: string;
}

type PdfJs = typeof import('pdfjs-dist/legacy/build/pdf.mjs');
let pdfjs: Promise<PdfJs> | null = null;

/** Reads a PDF the way a PDF reader does. Rejects with a PasswordException if it needs a password. */
export async function readPdf(data: Buffer, password?: string): Promise<PdfReport> {
  const lib = await (pdfjs ??= import('pdfjs-dist/legacy/build/pdf.mjs'));
  const task = lib.getDocument({ data: new Uint8Array(data), password, verbosity: 0 });
  try {
    const doc = await task.promise;
    const pages: PdfPageReport[] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const { width, height } = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const text = content.items
        .map((item) => ('str' in item ? item.str : ''))
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      const ops = await page.getOperatorList();
      const count = (...wanted: number[]) => ops.fnArray.filter((fn) => wanted.includes(fn)).length;
      const images = count(lib.OPS.paintImageXObject, lib.OPS.paintInlineImageXObject);
      pages.push({ width: Math.round(width), height: Math.round(height), rotation: page.rotate, text, images, paths: count(lib.OPS.constructPath) });
    }
    const { info } = (await doc.getMetadata()) as { info: { Title?: string; Author?: string } };
    return { pages, title: info.Title ?? '', author: info.Author ?? '' };
  } finally {
    await task.destroy();
  }
}

/** True when the PDF can't be opened without a password. */
export async function needsPassword(data: Buffer): Promise<boolean> {
  try {
    await readPdf(data);
    return false;
  } catch (e) {
    if ((e as Error).name === 'PasswordException') return true;
    throw e;
  }
}

/** The values of form.pdf's fields in a filled-in copy. */
export async function formValues(data: Buffer): Promise<{ name: string | undefined; agree: boolean; country: string[] }> {
  const form = (await PDFDocument.load(data)).getForm();
  return { name: form.getTextField('name').getText(), agree: form.getCheckBox('agree').isChecked(), country: form.getDropdown('country').getSelected() };
}

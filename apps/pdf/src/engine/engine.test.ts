import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { degrees, PDFDocument, PDFName, StandardFonts } from '@cantoo/pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { assemble } from './assemble';
import { compress, type JpegEncoder } from './compress';
import { cropPages } from './crop';
import { applyEdits } from './edit';
import { extractImages } from './extract';
import type { FontKey } from './fonts';
import { fillForm } from './forms';
import { addImagePages, jpegOrientation } from './images';
import { loadPdf, PasswordError, savePdf } from './load';
import { readMeta, wipeMeta, writeMeta } from './meta';
import { formatRanges, parseRangeGroups, parseRanges } from './ranges';
import { replaceWithImages } from './redact';
import { protect } from './security';
import { addPageNumbers, addWatermark, numberLabel, toRoman } from './stamp';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = (name: string) => new Uint8Array(readFileSync(join(here, '__fixtures__', name)));
const require = createRequire(import.meta.url);
const pdfjsDir = dirname(require.resolve('pdfjs-dist/package.json'));
const loadFont = async (key: FontKey) => {
  const file = { sans: 'LiberationSans-Regular.ttf', 'sans-b': 'LiberationSans-Bold.ttf' }[key as string] ?? 'LiberationSans-Regular.ttf';
  return new Uint8Array(readFileSync(join(pdfjsDir, 'standard_fonts', file)));
};

async function makePdf(pages: { w?: number; h?: number; text?: string; rotate?: number }[], title?: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const p of pages) {
    const page = doc.addPage([p.w ?? 300, p.h ?? 400]);
    if (p.text) page.drawText(p.text, { x: 20, y: (p.h ?? 400) - 40, size: 14, font });
    if (p.rotate) page.setRotation(degrees(p.rotate));
  }
  if (title) doc.setTitle(title);
  return doc.save();
}

/** Text and positions of each page, read with pdf.js (as the app shows them). */
async function readText(bytes: Uint8Array, password?: string) {
  const task = getDocument({ data: bytes.slice(), password });
  const doc = await task.promise;
  const pages: { text: string; items: { str: string; x: number; y: number }[]; width: number; height: number }[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const vp = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    const items = content.items
      .filter((it): it is Extract<typeof it, { str: string }> => 'str' in it)
      .map((it) => {
        const [x, y] = vp.convertToViewportPoint(it.transform[4], it.transform[5]);
        return { str: it.str, x, y };
      });
    pages.push({ text: items.map((i) => i.str).join(' '), items, width: vp.width, height: vp.height });
  }
  const perms = await doc.getPermissions();
  await task.destroy();
  return { pages, perms };
}

describe('ranges', () => {
  it('parses what people type', () => {
    expect(parseRanges('1-3, 5', 10)).toEqual([0, 1, 2, 4]);
    expect(parseRanges('8-', 10)).toEqual([7, 8, 9]);
    expect(parseRanges('-2', 10)).toEqual([0, 1]);
    expect(parseRanges('odd', 5)).toEqual([0, 2, 4]);
    expect(parseRanges('even', 5)).toEqual([1, 3]);
    expect(parseRanges('last', 5)).toEqual([4]);
    expect(parseRanges('3–1', 5)).toEqual([2, 1, 0]);
    expect(parseRanges('0', 5)).toBeNull();
    expect(parseRanges('6', 5)).toBeNull();
    expect(parseRanges('abc', 5)).toBeNull();
    expect(parseRanges('', 5)).toBeNull();
    expect(parseRangeGroups('1-2; 3-4', 5)).toEqual([[0, 1], [2, 3]]);
    expect(formatRanges([0, 1, 2, 4, 6, 7])).toBe('1-3, 5, 7-8');
  });
});

describe('passwords', () => {
  for (const algo of ['AES-256', 'AES-128', 'RC4-128']) {
    it(`opens and unlocks ${algo}`, async () => {
      const bytes = fixture(`enc-${algo}.pdf`);
      await expect(loadPdf(bytes)).rejects.toMatchObject({ name: 'PasswordError', wrong: false });
      await expect(loadPdf(bytes, 'nope')).rejects.toMatchObject({ name: 'PasswordError', wrong: true });
      const doc = await loadPdf(bytes, 'secret');
      expect(doc.getPageCount()).toBe(3);
      const out = await savePdf(doc);
      const again = await PDFDocument.load(out, { updateMetadata: false });
      expect(again.isEncrypted).toBe(false);
      expect(again.getTitle()).toBe('Reference ű title');
      const { pages } = await readText(out);
      expect(pages).toHaveLength(3);
    });
  }

  it('opens files that only limit printing and copying without a password', async () => {
    for (const f of ['owner-AES-256.pdf', 'owner-RC4-128.pdf']) {
      const doc = await loadPdf(fixture(f));
      const out = await savePdf(doc);
      expect((await PDFDocument.load(out)).isEncrypted).toBe(false);
    }
  });

  it('protects with AES-256 and permissions', async () => {
    const doc = await loadPdf(await makePdf([{ text: 'Secret page' }]));
    protect(doc, { userPassword: 'pw1', allowPrinting: 'none', allowCopying: false, allowChanges: false, allowComments: false, allowForms: false });
    const out = await savePdf(doc);
    await expect(loadPdf(out)).rejects.toBeInstanceOf(PasswordError);
    const { pages, perms } = await readText(out, 'pw1');
    expect(pages[0].text).toContain('Secret page');
    expect(perms).not.toBeNull();
    // Printing (3) and copying (5) are not allowed.
    expect(perms).not.toContain(4);
    expect(perms).not.toContain(16);
    const reopened = await loadPdf(out, 'pw1');
    expect((await PDFDocument.load(await savePdf(reopened))).isEncrypted).toBe(false);
  });

  it('refuses to protect with nothing to protect', async () => {
    const doc = await loadPdf(await makePdf([{}]));
    expect(() => protect(doc, { userPassword: '', allowPrinting: 'high', allowCopying: true, allowChanges: true, allowComments: true, allowForms: true })).toThrow();
  });
});

describe('assemble', () => {
  it('merges, reorders, rotates, duplicates and adds blank pages', async () => {
    const a = await loadPdf(await makePdf([{ text: 'A1' }, { text: 'A2' }]));
    const b = await loadPdf(await makePdf([{ text: 'B1', w: 500, h: 300 }]));
    const out = await savePdf(await assemble([a, b], [{ src: 1, page: 0 }, { src: 0, page: 1, rotate: 90 }, { blank: { width: 100, height: 100 } }, { src: 0, page: 1 }, { src: 0, page: 0 }]));
    const { pages } = await readText(out);
    expect(pages.map((p) => p.text)).toEqual(['B1', 'A2', '', 'A2', 'A1']);
    expect(pages[1].width).toBe(400); // turned sideways
    expect(pages[2].width).toBe(100);
  });

  it('rearranges one file in place, keeping its title', async () => {
    const a = await loadPdf(await makePdf([{ text: 'P1' }, { text: 'P2' }, { text: 'P3' }], 'Keep me'));
    const out = await savePdf(await assemble([a], [{ src: 0, page: 2 }, { src: 0, page: 0, rotate: 180 }, { src: 0, page: 0 }]));
    const doc = await PDFDocument.load(out);
    expect(doc.getTitle()).toBe('Keep me');
    expect(doc.getPage(1).getRotation().angle).toBe(180);
    const { pages } = await readText(out);
    expect(pages.map((p) => p.text)).toEqual(['P3', 'P1', 'P1']);
  });

  it('makes several files from one without them sharing changes', async () => {
    const a = await loadPdf(await makePdf([{ text: 'P1' }, { text: 'P2' }, { text: 'P3' }]));
    const first = await savePdf(await assemble([a], [{ src: 0, page: 0 }], false));
    const second = await savePdf(await assemble([a], [{ src: 0, page: 1 }, { src: 0, page: 2 }], false));
    expect((await readText(first)).pages.map((p) => p.text)).toEqual(['P1']);
    expect((await readText(second)).pages.map((p) => p.text)).toEqual(['P2', 'P3']);
  });
});

describe('images', () => {
  it('reads EXIF orientation', () => {
    expect(jpegOrientation(fixture('photo-exif6.jpg'))).toBe(6);
    expect(jpegOrientation(fixture('logo.png'))).toBe(1);
  });

  it('turns pictures upright and sizes pages', async () => {
    const doc = await PDFDocument.create();
    await addImagePages(doc, [{ bytes: fixture('photo-exif6.jpg'), type: 'image/jpeg' }, { bytes: fixture('logo.png'), type: 'image/png' }], { size: 'fit', orientation: 'auto', margin: 0 });
    // Stored 40×20, shown 20×40: the page is portrait.
    expect(doc.getPage(0).getSize()).toEqual({ width: 15, height: 30 });
    expect(doc.getPage(1).getSize()).toEqual({ width: 24, height: 24 });
    const a4 = await PDFDocument.create();
    await addImagePages(a4, [{ bytes: fixture('photo-exif6.jpg'), type: 'image/jpeg' }], { size: 'a4', orientation: 'landscape', margin: 20 });
    expect(Math.round(a4.getPage(0).getSize().width)).toBe(842);
  });
});

describe('stamps', () => {
  it('labels page numbers', () => {
    expect(toRoman(14)).toBe('xiv');
    expect(numberLabel('page-n-of', 3, 9)).toBe('Page 3 of 9');
    expect(numberLabel('ROMAN', 4, 9)).toBe('IV');
    expect(numberLabel('n-slash', 2, 5)).toBe('2 / 5');
  });

  it('numbers pages upright on rotated pages', async () => {
    const doc = await loadPdf(await makePdf([{}, { rotate: 90 }, {}]));
    await addPageNumbers(doc, { spot: 'bottom-right', style: 'page-n-of', start: 1, pages: [1, 2], size: 10, margin: 20, color: [0, 0, 0], font: { family: 'sans' } }, loadFont);
    const { pages } = await readText(await savePdf(doc));
    expect(pages[0].text).toBe('');
    expect(pages[1].text).toBe('Page 1 of 2');
    // Shown bottom-right on the turned page (400 wide, 300 high as shown).
    const it0 = pages[1].items[0];
    expect(pages[1].width).toBe(400);
    expect(it0.x).toBeGreaterThan(300);
    expect(it0.y).toBeGreaterThan(260);
    expect(pages[2].text).toBe('Page 2 of 2');
  });

  it('watermarks with letters outside Western European fonts', async () => {
    const doc = await loadPdf(await makePdf([{}, {}]));
    await addWatermark(doc, { text: 'Árvíztűrő', font: { family: 'sans', bold: true }, size: 30, opacity: 0.3, angle: 45, spot: 'center', pages: [0] }, loadFont);
    await addWatermark(doc, { image: { bytes: fixture('logo.png'), type: 'image/png' }, imageScale: 0.2, opacity: 0.5, angle: 0, spot: 'tile', behind: true }, loadFont);
    const { pages } = await readText(await savePdf(doc));
    expect(pages[0].text.replace(/\s/g, '')).toContain('Árvíztűrő');
    expect(pages[1].text).toBe('');
  });
});

describe('metadata', () => {
  it('writes, reads and wipes', async () => {
    const doc = await loadPdf(await makePdf([{}], 'Old'));
    writeMeta(doc, { title: 'New title', author: 'Ada', keywords: 'a, b', subject: '' });
    const again = await loadPdf(await savePdf(doc));
    const m = readMeta(again);
    expect(m.title).toBe('New title');
    expect(m.author).toBe('Ada');
    expect(m.keywords).toBe('a b');
    wipeMeta(again);
    const clean = readMeta(await loadPdf(await savePdf(again)));
    expect(clean.title).toBe('');
    expect(clean.author).toBe('');
  });
});

describe('crop', () => {
  it('crops what is shown, on rotated pages too', async () => {
    const doc = await loadPdf(await makePdf([{}, { rotate: 90 }]));
    cropPages(doc, [
      { page: 0, rect: { x: 10, y: 20, width: 100, height: 200 } },
      { page: 1, rect: { x: 0, y: 0, width: 200, height: 100 } },
    ]);
    const { pages } = await readText(await savePdf(doc));
    expect([pages[0].width, pages[0].height]).toEqual([100, 200]);
    expect([pages[1].width, pages[1].height]).toEqual([200, 100]);
    const crop = doc.getPage(0).getCropBox();
    expect([crop.x, crop.y]).toEqual([10, 180]);
  });
});

describe('editor', () => {
  it('places text where it was put on screen, on rotated pages too', async () => {
    const doc = await loadPdf(await makePdf([{}, { rotate: 270 }]));
    await applyEdits(
      doc,
      [
        { type: 'text', page: 0, x: 50, y: 60, width: 200, text: 'Hello\nworld', size: 12, font: { family: 'sans' }, color: [0, 0, 0], align: 'left', lineHeight: 1.2 },
        { type: 'text', page: 1, x: 30, y: 40, width: 200, text: 'Turned ő', size: 12, font: { family: 'serif' }, color: [1, 0, 0], align: 'left', lineHeight: 1.2, cover: { x: 0, y: 0, width: 10, height: 10 } },
        { type: 'rect', page: 0, x: 10, y: 10, width: 50, height: 20, fill: [1, 1, 0], stroke: null, strokeWidth: 0, opacity: 0.4, blend: 'multiply' },
        { type: 'ellipse', page: 0, x: 10, y: 100, width: 50, height: 20, fill: null, stroke: [0, 0, 1], strokeWidth: 2 },
        { type: 'arrow', page: 0, x1: 10, y1: 200, x2: 100, y2: 220, stroke: [0, 0, 0], strokeWidth: 2 },
        { type: 'ink', page: 0, paths: [[10, 300, 20, 310, 30, 305, 40, 320]], stroke: [0, 0, 0], strokeWidth: 2 },
        { type: 'image', page: 0, x: 200, y: 300, width: 40, height: 40, image: 0 },
      ],
      [{ bytes: fixture('logo.png'), type: 'image/png' }],
      loadFont,
    );
    const { pages } = await readText(await savePdf(doc));
    const hello = pages[0].items.find((i) => i.str === 'Hello')!;
    expect(hello.x).toBeCloseTo(50, 0);
    // Baseline of the first line: top + (1.2 − 1.117) / 2 · 12 + 0.905 · 12 ≈ 71.4.
    expect(hello.y).toBeCloseTo(71.4, 0);
    const world = pages[0].items.find((i) => i.str === 'world')!;
    expect(world.y - hello.y).toBeCloseTo(14.4, 0);
    const turned = pages[1].items.find((i) => i.str.startsWith('Turned'))!;
    expect(turned.x).toBeCloseTo(30, 0);
    expect(turned.y).toBeGreaterThan(40);
    expect(turned.y).toBeLessThan(60);
  });
});

describe('forms', () => {
  it('fills, keeps editable or flattens', async () => {
    const src = await PDFDocument.create();
    const page = src.addPage([400, 400]);
    const form = src.getForm();
    form.createTextField('name').addToPage(page, { x: 20, y: 300, width: 200, height: 24 });
    form.createCheckBox('agree').addToPage(page, { x: 20, y: 250, width: 16, height: 16 });
    const dd = form.createDropdown('color');
    dd.addOptions(['Red', 'Green']);
    dd.addToPage(page, { x: 20, y: 200, width: 100, height: 24 });
    const bytes = await src.save();

    const doc = await loadPdf(bytes);
    const failed = await fillForm(doc, { values: { name: 'Kovács Ő', agree: true, color: 'Green', missing: 'x' } }, loadFont);
    expect(failed).toEqual(['missing']);
    const filled = await loadPdf(await savePdf(doc));
    expect(filled.getForm().getTextField('name').getText()).toBe('Kovács Ő');
    expect(filled.getForm().getCheckBox('agree').isChecked()).toBe(true);
    expect(filled.getForm().getDropdown('color').getSelected()).toEqual(['Green']);

    const flat = await loadPdf(bytes);
    await fillForm(flat, { values: { name: 'Flat value' }, flatten: true }, loadFont);
    const out = await savePdf(flat);
    expect((await loadPdf(out)).getForm().getFields()).toHaveLength(0);
    expect((await readText(out)).pages[0].text).toContain('Flat value');
  });
});

describe('redact', () => {
  it('replaces pages with pictures, so hidden text is gone', async () => {
    const doc = await loadPdf(await makePdf([{ text: 'Top secret 123' }, { text: 'Public' }]));
    await replaceWithImages(doc, [{ page: 0, image: fixture('logo.png'), type: 'image/png' }]);
    const out = await savePdf(doc);
    const { pages } = await readText(out);
    expect(pages[0].text).toBe('');
    expect(pages[1].text).toBe('Public');
    expect(Buffer.from(out).toString('latin1')).not.toContain('Top secret');
  });
});

describe('pictures inside', () => {
  const fake: JpegEncoder = { jpeg: async () => new Uint8Array(100).fill(1) };

  it('compresses pictures and removes leftovers', async () => {
    const src = await PDFDocument.create();
    const page = src.addPage([300, 400]);
    const jpg = await src.embedJpg(fixture('photo-exif6.jpg'));
    page.drawImage(jpg, { x: 0, y: 0, width: 300, height: 150 });
    page.node.set(PDFName.of('PieceInfo'), src.context.obj({ Junk: 'x' }));
    const doc = await loadPdf(await src.save());
    const report = await compress(doc, { dpi: 150, quality: 0.7 }, fake);
    expect(report.images).toBe(1);
    expect(report.recompressed).toBe(1);
    expect(doc.getPage(0).node.get(PDFName.of('PieceInfo'))).toBeUndefined();
  });

  it('pulls pictures out as they are stored', async () => {
    const src = await PDFDocument.create();
    const page = src.addPage([300, 400]);
    page.drawImage(await src.embedJpg(fixture('photo-exif6.jpg')), { x: 0, y: 0, width: 40, height: 20 });
    page.drawImage(await src.embedPng(fixture('logo.png')), { x: 50, y: 50, width: 32, height: 32 });
    const doc = await loadPdf(await src.save());
    const { images } = await extractImages(doc, { png: async (img) => new Uint8Array([img.width, img.height, img.channels]) }, { minSize: 8 });
    expect(images.map((i) => i.name)).toEqual(['page-1-image-1.jpg', 'page-1-image-2.png']);
    expect(images[0].bytes).toEqual(fixture('photo-exif6.jpg'));
    // The PNG's transparency comes along as a fourth channel.
    expect([...images[1].bytes]).toEqual([32, 32, 4]);
  });
});

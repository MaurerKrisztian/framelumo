import { describe, expect, it } from 'vitest';
import { deflateSync } from 'node:zlib';
import { degrees, PDFDocument } from '@cantoo/pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { Quad } from '../engine/geometry';
import type { OcrLine, OcrPage } from '../engine/pipeline';
import { addTextToPdf, imagesToPdf, pageScale, pixelsToPdf } from './searchable';

/** A grey PNG w×h. */
function png(w: number, h: number): Uint8Array {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b: Uint8Array) => {
    let c = 0xffffffff;
    for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    const v = new DataView(out.buffer);
    v.setUint32(0, data.length);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    v.setUint32(8 + data.length, crc(out.subarray(4, 8 + data.length)));
    return out;
  };
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, w);
  v.setUint32(4, h);
  ihdr.set([8, 0, 0, 0, 0], 8); // 8-bit greyscale
  const raw = new Uint8Array(h * (w + 1)).fill(200);
  for (let y = 0; y < h; y++) raw[y * (w + 1)] = 0;
  const parts = [Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', new Uint8Array())];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const box = (x: number, y: number, w: number, h: number): Quad => [
  [x, y],
  [x + w, y],
  [x + w, y + h],
  [x, y + h],
];

/** A line whose words are spread evenly along it. */
function line(text: string, quad: Quad): OcrLine {
  const parts = text.split(' ');
  const n = parts.length;
  return { text, confidence: 0.99, quad, words: parts.map((t, i) => ({ text: t, start: i / n, end: (i + 0.8) / n })) };
}

const page = (width: number, height: number, lines: OcrLine[]): OcrPage => ({ width, height, turn: 0, lines, paragraphs: [] });

/** The text pdf.js finds on each page, and where its runs start (in the page's view, top left). */
async function extract(bytes: Uint8Array) {
  const task = getDocument({ data: bytes.slice() });
  const doc = await task.promise;
  const out: { text: string; items: { str: string; x: number; y: number }[] }[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const p = await doc.getPage(i);
    const vp = p.getViewport({ scale: 1 });
    const content = await p.getTextContent();
    const items = content.items.flatMap((it) => {
      if (!('str' in it)) return [];
      const [x, y] = vp.convertToViewportPoint(it.transform[4], it.transform[5]);
      return [{ str: it.str, x, y, eol: it.hasEOL }];
    });
    out.push({ text: items.map((it) => it.str + (it.eol ? '\n' : '')).join(''), items });
  }
  await task.destroy();
  return out;
}

const words = (s: string) => s.split(/\s+/).filter(Boolean);

describe('imagesToPdf', () => {
  it('lays the text over each picture, word by word', async () => {
    const ocr = page(400, 200, [line('Hello brave world', box(20, 20, 300, 30)), line('Árvíztűrő 中文 😀 done', box(20, 80, 300, 30))]);
    const bytes = await imagesToPdf(
      [
        { bytes: png(400, 200), format: 'png', width: 400, height: 200, ocr },
        { bytes: png(100, 100), format: 'png', width: 100, height: 100, ocr: null },
      ],
      'Scan',
    );
    const pages = await extract(bytes);
    expect(pages).toHaveLength(2);
    expect(words(pages[0].text)).toEqual(['Hello', 'brave', 'world', 'Árvíztűrő', '中文', '😀', 'done']);
    expect(pages[1].text.trim()).toBe('');
    // Words start where they stand on the picture (72 points per inch at this size).
    const k = pageScale(400, 200);
    const hello = pages[0].items.find((i) => i.str.startsWith('Hello'))!;
    expect(hello.x).toBeCloseTo(20 * k, 0);
    expect(hello.y).toBeCloseTo(50 * k, 0);
    const doc = await PDFDocument.load(bytes);
    expect(doc.getTitle()).toBe('Scan');
  });

  it('places text read from a smaller copy of the picture', async () => {
    const ocr = page(200, 100, [line('Half size', box(10, 10, 100, 15))]);
    const pages = await extract(await imagesToPdf([{ bytes: png(400, 200), format: 'png', width: 400, height: 200, ocr }]));
    const item = pages[0].items.find((i) => i.str.startsWith('Half'))!;
    const k = pageScale(400, 200);
    expect(item.x).toBeCloseTo(20 * k, 0);
    expect(item.y).toBeCloseTo(50 * k, 0);
  });
});

describe('addTextToPdf', () => {
  it('adds text where it was read on the drawn page, turned pages too', async () => {
    const src = await PDFDocument.create();
    src.addPage([600, 800]);
    src.addPage([600, 800]).setRotation(degrees(90));
    src.addPage([600, 800]);
    const original = await src.save();

    // pdf.js draws page 2 turned (800 wide): read at 2 pixels per point.
    const task = getDocument({ data: original.slice() });
    const doc = await task.promise;
    const views = await Promise.all([1, 2].map(async (n) => (await doc.getPage(n)).getViewport({ scale: 2 })));
    await task.destroy();
    const out = await addTextToPdf(original, [
      { index: 0, ocr: page(1200, 1600, [line('First page text', box(100, 100, 600, 40))]), toPdf: pixelsToPdf(views[0].transform) },
      { index: 1, ocr: page(1600, 1200, [line('Turned page text', box(200, 300, 800, 40))]), toPdf: pixelsToPdf(views[1].transform) },
    ]);
    const pages = await extract(out);
    expect(words(pages[0].text)).toEqual(['First', 'page', 'text']);
    expect(words(pages[1].text)).toEqual(['Turned', 'page', 'text']);
    expect(pages[2].text.trim()).toBe('');
    // In the page as shown (pdf.js applies the turn), at 1 point per unit: half the pixels.
    const first = pages[0].items.find((i) => i.str.startsWith('First'))!;
    expect(first.x).toBeCloseTo(50, 0);
    expect(first.y).toBeCloseTo(70, 0);
    const turned = pages[1].items.find((i) => i.str.startsWith('Turned'))!;
    expect(turned.x).toBeCloseTo(100, 0);
    expect(turned.y).toBeCloseTo(170, 0);
  });
});

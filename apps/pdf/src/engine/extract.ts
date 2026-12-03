/** Pulling the pictures out of a PDF as files: JPEGs as they are stored (no quality lost), others as PNG. */
import type { PDFDocument } from '@cantoo/pdf-lib';
import { pageImages, rawPixels, withAlpha, type RawImage } from './imagedata';

export interface ExtractedImage {
  name: string;
  bytes: Uint8Array;
  type: 'image/jpeg' | 'image/png';
  width: number;
  height: number;
  /** 0-based page it first appears on. */
  page: number;
}

export interface PngEncoder {
  png(img: RawImage): Promise<Uint8Array>;
}

export async function extractImages(doc: PDFDocument, encoder: PngEncoder, opts: { minSize?: number; pages?: number[] } = {}, onProgress?: (p: number) => void): Promise<{ images: ExtractedImage[]; skipped: number }> {
  const ctx = doc.context;
  const min = opts.minSize ?? 32;
  const wanted = opts.pages ? new Set(opts.pages) : null;
  const list = pageImages(doc).filter((x) => !wanted || wanted.has(x.page));
  const images: ExtractedImage[] = [];
  let skipped = 0;
  const count = new Map<number, number>();
  for (let i = 0; i < list.length; i++) {
    onProgress?.(i / Math.max(1, list.length));
    const { info, page } = list[i];
    if (info.width < min || info.height < min || info.isMask) continue;
    const n = (count.get(page) ?? 0) + 1;
    count.set(page, n);
    const base = `page-${page + 1}-image-${n}`;
    if (info.filter === 'dct' && !info.tricky && (info.space === 'rgb' || info.space === 'gray')) {
      images.push({ name: `${base}.jpg`, bytes: info.stream.contents.slice(), type: 'image/jpeg', width: info.width, height: info.height, page });
      continue;
    }
    const raw = rawPixels(ctx, info);
    if (!raw || info.tricky) {
      skipped++;
      continue;
    }
    try {
      const bytes = await encoder.png(withAlpha(ctx, raw, info.smask));
      images.push({ name: `${base}.png`, bytes, type: 'image/png', width: info.width, height: info.height, page });
    } catch {
      skipped++;
    }
  }
  onProgress?.(1);
  return { images, skipped };
}

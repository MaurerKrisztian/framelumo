/**
 * Compress PDF: the pictures inside are scaled down to the resolution the page needs and saved as
 * JPEG again, leftovers editing apps keep in files are removed, unpacked streams are packed, and
 * the file is written compactly. Text and vector drawings are not touched, so they stay sharp.
 */
import { PDFArray, PDFName, PDFNumber, PDFRawStream, type PDFDocument } from '@cantoo/pdf-lib';
import { pageImages, rawPixels, type ImageInfo, type RawImage } from './imagedata';
import { mapAtOnce } from './parallel';
import { pruneUnreachable } from './prune';

export interface CompressOptions {
  /** Highest picture resolution kept, in pixels per inch of the page. */
  dpi: number;
  /** JPEG quality, 0–1. */
  quality: number;
}

/** Makes JPEGs (in the browser: createImageBitmap and OffscreenCanvas). */
export interface JpegEncoder {
  /** A JPEG of `src` scaled to width × height, or null if it can't be read. */
  jpeg(src: { jpeg: Uint8Array } | { raw: RawImage }, width: number, height: number, quality: number): Promise<Uint8Array | null>;
  /** How many calls may run at once (default 1). */
  parallel?: number;
}

export interface CompressReport {
  images: number;
  recompressed: number;
  /** Objects nothing used. */
  removed: number;
}

/** Removes data viewers never show: page thumbnails and editing apps' private data. */
export function removeLeftovers(doc: PDFDocument): void {
  doc.catalog.delete(PDFName.of('PieceInfo'));
  for (const page of doc.getPages()) {
    page.node.delete(PDFName.of('Thumb'));
    page.node.delete(PDFName.of('PieceInfo'));
  }
}

/** Packs streams stored without compression (some apps write content streams that way). */
export function packStreams(doc: PDFDocument): void {
  const ctx = doc.context;
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream) || obj.dict.get(PDFName.of('Filter')) || obj.contents.length < 200) continue;
    const type = obj.dict.lookup(PDFName.of('Type'));
    if (type === PDFName.of('XRef') || type === PDFName.of('Metadata')) continue;
    const packed = ctx.flateStream(obj.contents);
    for (const [k, v] of obj.dict.entries()) {
      if (k !== PDFName.of('Length') && k !== PDFName.of('DecodeParms')) packed.dict.set(k, v);
    }
    packed.dict.set(PDFName.of('Filter'), PDFName.of('FlateDecode'));
    if (packed.contents.length < obj.contents.length) ctx.assign(ref, packed);
  }
}

function canRecode(info: ImageInfo): boolean {
  if (info.isMask || info.tricky || info.bpc !== 8 || info.width < 16 || info.height < 16) return false;
  if (info.filter === 'dct') return info.space === 'rgb' || info.space === 'gray';
  if (info.filter === 'flate' || info.filter === 'none') return (info.space === 'rgb' || info.space === 'gray' || info.space === 'indexed') && info.width * info.height >= 64 * 64;
  return false;
}

export async function compressImages(doc: PDFDocument, o: CompressOptions, encoder: JpegEncoder, onProgress?: (p: number) => void): Promise<CompressReport> {
  const ctx = doc.context;
  const images = pageImages(doc);
  let recompressed = 0;
  let done = 0;
  // Several pictures are re-encoded at once (the encoder spreads them over the cores).
  await mapAtOnce(images, encoder.parallel ?? 1, async ({ info, pageSize }) => {
    try {
      if (await recode(info, pageSize)) recompressed++;
    } finally {
      onProgress?.(++done / Math.max(1, images.length));
    }
  });

  async function recode(info: ImageInfo, pageSize: number): Promise<boolean> {
    if (!canRecode(info)) return false;
    const limit = Math.max(16, Math.round((pageSize / 72) * o.dpi));
    const k = Math.min(1, limit / Math.max(info.width, info.height));
    const width = Math.max(1, Math.round(info.width * k));
    const height = Math.max(1, Math.round(info.height * k));
    const before = info.stream.contents.length;
    let src: { jpeg: Uint8Array } | { raw: RawImage };
    if (info.filter === 'dct') {
      // Already a small JPEG at the right size: leave it.
      if (k > 0.9 && before < info.width * info.height * 0.25) return false;
      src = { jpeg: info.stream.contents };
    } else {
      const raw = rawPixels(ctx, info);
      if (!raw) return false;
      src = { raw };
    }
    let out: Uint8Array | null = null;
    try {
      out = await encoder.jpeg(src, width, height, o.quality);
    } catch {
      out = null;
    }
    // Keep the new version only when it is clearly smaller; drawings stored losslessly must shrink
    // by half to be worth the JPEG softness.
    const needed = info.filter === 'dct' ? 0.9 : 0.5;
    if (!out || out.length > before * needed) return false;
    const d = info.stream.dict;
    const dict = ctx.obj({
      Type: 'XObject',
      Subtype: 'Image',
      Width: PDFNumber.of(width),
      Height: PDFNumber.of(height),
      BitsPerComponent: PDFNumber.of(8),
      Filter: 'DCTDecode',
      Length: PDFNumber.of(out.length),
    });
    // The pixels are RGB now unless the source was gray JPEG data; ICC profiles stay valid for RGB.
    const cs = d.get(PDFName.of('ColorSpace'));
    const keepCs = info.space === 'rgb' && cs && !(cs instanceof PDFArray && cs.lookup(0) === PDFName.of('Indexed'));
    dict.set(PDFName.of('ColorSpace'), keepCs ? cs : PDFName.of('DeviceRGB'));
    for (const key of ['SMask', 'Mask', 'Intent', 'Interpolate', 'Name', 'StructParent', 'OC', 'Metadata']) {
      const v = d.get(PDFName.of(key));
      if (v) dict.set(PDFName.of(key), v);
    }
    ctx.assign(info.ref, PDFRawStream.of(dict, out));
    return true;
  }

  onProgress?.(1);
  return { images: images.length, recompressed, removed: 0 };
}

/** All of Compress PDF except saving. */
export async function compress(doc: PDFDocument, o: CompressOptions, encoder: JpegEncoder, onProgress?: (p: number) => void): Promise<CompressReport> {
  removeLeftovers(doc);
  const report = await compressImages(doc, o, encoder, onProgress);
  packStreams(doc);
  report.removed = pruneUnreachable(doc);
  return report;
}

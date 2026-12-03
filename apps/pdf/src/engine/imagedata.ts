/**
 * Reading the pictures inside a PDF (image XObjects) for Compress PDF and for pulling photos out:
 * what they are, and their pixels when they are stored as plain samples (Flate, with or without
 * PNG predictors, 1–8 bits, gray, RGB or a palette). JPEGs are handed over as they are.
 */
import { decodePDFRawStream, PDFArray, PDFDict, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream, PDFString, PDFHexString, type PDFContext, type PDFDocument, type PDFObject } from '@cantoo/pdf-lib';

export interface RawImage {
  width: number;
  height: number;
  /** 1 (gray), 3 (RGB) or 4 (RGBA), 8 bits each. */
  channels: 1 | 3 | 4;
  data: Uint8Array;
}

export type Space = 'gray' | 'rgb' | 'cmyk' | 'indexed' | 'other';

export interface ImageInfo {
  ref: PDFRef;
  stream: PDFRawStream;
  width: number;
  height: number;
  bpc: number;
  space: Space;
  /** The first filter: 'dct' (JPEG), 'flate', 'none', or another one we leave alone. */
  filter: 'dct' | 'flate' | 'none' | 'other';
  isMask: boolean;
  smask: PDFRef | null;
  /** Has a /Decode array, a colour-key /Mask, or a soft mask with /Matte: left alone. */
  tricky: boolean;
}

const name = (o: PDFObject | undefined) => (o instanceof PDFName ? o.decodeText() : undefined);
const num = (o: PDFObject | undefined) => (o instanceof PDFNumber ? o.asNumber() : undefined);

function spaceOf(ctx: PDFContext, cs: PDFObject | undefined): { space: Space; base?: Space; hival?: number; lookup?: Uint8Array } {
  cs = cs instanceof PDFRef ? ctx.lookup(cs) : cs;
  const n = name(cs);
  if (n) return { space: n === 'DeviceGray' || n === 'G' ? 'gray' : n === 'DeviceRGB' || n === 'RGB' ? 'rgb' : n === 'DeviceCMYK' || n === 'CMYK' ? 'cmyk' : 'other' };
  if (cs instanceof PDFArray && cs.size()) {
    const kind = name(cs.lookup(0));
    if (kind === 'ICCBased') {
      const s = cs.lookup(1);
      const comps = s instanceof PDFStream ? num(s.dict.lookup(PDFName.of('N'))) : undefined;
      return { space: comps === 1 ? 'gray' : comps === 3 ? 'rgb' : comps === 4 ? 'cmyk' : 'other' };
    }
    if (kind === 'CalRGB') return { space: 'rgb' };
    if (kind === 'CalGray') return { space: 'gray' };
    if (kind === 'Indexed' || kind === 'I') {
      const base = spaceOf(ctx, cs.get(1)).space;
      const hival = num(cs.lookup(2)) ?? 255;
      const raw = cs.lookup(3);
      let lookup: Uint8Array | undefined;
      if (raw instanceof PDFString || raw instanceof PDFHexString) lookup = raw.asBytes();
      else if (raw instanceof PDFRawStream) lookup = decodePDFRawStream(raw).decode();
      return { space: 'indexed', base, hival, lookup };
    }
  }
  return { space: 'other' };
}

export function inspectImage(ctx: PDFContext, ref: PDFRef, stream: PDFRawStream): ImageInfo | null {
  const d = stream.dict;
  if (name(d.lookup(PDFName.of('Subtype'))) !== 'Image') return null;
  const width = num(d.lookup(PDFName.of('Width'))) ?? 0;
  const height = num(d.lookup(PDFName.of('Height'))) ?? 0;
  const isMask = d.lookup(PDFName.of('ImageMask'))?.toString() === 'true';
  const bpc = isMask ? 1 : (num(d.lookup(PDFName.of('BitsPerComponent'))) ?? 8);
  const f = d.lookup(PDFName.of('Filter'));
  const filters = f instanceof PDFArray ? f.asArray().map((x) => name(x instanceof PDFRef ? ctx.lookup(x) : x)) : f ? [name(f)] : [];
  const filter = filters.length === 0 ? 'none' : filters.length > 1 ? 'other' : filters[0] === 'DCTDecode' || filters[0] === 'DCT' ? 'dct' : filters[0] === 'FlateDecode' || filters[0] === 'Fl' ? 'flate' : 'other';
  const smaskObj = d.get(PDFName.of('SMask'));
  const smask = smaskObj instanceof PDFRef ? smaskObj : null;
  const smaskStream = smask ? ctx.lookup(smask) : null;
  const matte = smaskStream instanceof PDFStream && !!smaskStream.dict.get(PDFName.of('Matte'));
  const tricky = !!d.get(PDFName.of('Decode')) || d.lookup(PDFName.of('Mask')) instanceof PDFArray || matte;
  return { ref, stream, width, height, bpc, space: isMask ? 'gray' : spaceOf(ctx, d.get(PDFName.of('ColorSpace'))).space, filter, isMask, smask, tricky };
}

/** Undoes PNG predictors (DecodeParms /Predictor 10–15) row by row. */
function unpredict(data: Uint8Array, colors: number, bpc: number, columns: number): Uint8Array | null {
  const bpp = Math.max(1, Math.ceil((colors * bpc) / 8));
  const rowLen = Math.ceil((colors * bpc * columns) / 8);
  const rows = Math.floor(data.length / (rowLen + 1));
  const out = new Uint8Array(rows * rowLen);
  let prev = new Uint8Array(rowLen);
  for (let r = 0; r < rows; r++) {
    const type = data[r * (rowLen + 1)];
    const src = data.subarray(r * (rowLen + 1) + 1, (r + 1) * (rowLen + 1));
    const cur = out.subarray(r * rowLen, (r + 1) * rowLen);
    for (let i = 0; i < rowLen; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      let v = src[i];
      switch (type) {
        case 1:
          v += a;
          break;
        case 2:
          v += b;
          break;
        case 3:
          v += (a + b) >> 1;
          break;
        case 4: {
          const p = a + b - c;
          const pa = Math.abs(p - a);
          const pb = Math.abs(p - b);
          const pc = Math.abs(p - c);
          v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
          break;
        }
        case 0:
          break;
        default:
          return null;
      }
      cur[i] = v & 0xff;
    }
    prev = cur;
  }
  return out;
}

/** Plain samples of a Flate or unfiltered image (no predictor, or a PNG one); null otherwise. */
function samples(info: ImageInfo, colors: number): Uint8Array | null {
  if (info.filter !== 'flate' && info.filter !== 'none') return null;
  let data: Uint8Array;
  try {
    data = decodePDFRawStream(info.stream).decode();
  } catch {
    return null;
  }
  const parms = info.stream.dict.lookup(PDFName.of('DecodeParms'));
  const predictor = parms instanceof PDFDict ? (num(parms.lookup(PDFName.of('Predictor'))) ?? 1) : 1;
  if (predictor >= 10) {
    const columns = parms instanceof PDFDict ? (num(parms.lookup(PDFName.of('Columns'))) ?? info.width) : info.width;
    const un = unpredict(data, colors, info.bpc, columns);
    if (!un) return null;
    data = un;
  } else if (predictor !== 1) {
    return null;
  }
  return data;
}

/** Unpacks 1, 2 or 4-bit samples to one byte each (rows are padded to whole bytes). */
function unpack(data: Uint8Array, bpc: number, perRow: number, rows: number, scale: boolean): Uint8Array {
  if (bpc === 8) return data;
  const out = new Uint8Array(perRow * rows);
  const rowBytes = Math.ceil((perRow * bpc) / 8);
  const max = (1 << bpc) - 1;
  for (let r = 0; r < rows; r++) {
    for (let i = 0; i < perRow; i++) {
      const bit = i * bpc;
      const byte = data[r * rowBytes + (bit >> 3)] ?? 0;
      const v = (byte >> (8 - bpc - (bit & 7))) & max;
      out[r * perRow + i] = scale ? Math.round((v * 255) / max) : v;
    }
  }
  return out;
}

/** The pixels of a plainly stored image (gray, RGB or palette), or null when it is stored another way. */
export function rawPixels(ctx: PDFContext, info: ImageInfo): RawImage | null {
  const { width, height, bpc } = info;
  if (!width || !height || ![1, 2, 4, 8].includes(bpc)) return null;
  const cs = spaceOf(ctx, info.stream.dict.get(PDFName.of('ColorSpace')));
  if (info.isMask) {
    const data = samples(info, 1);
    if (!data) return null;
    const px = unpack(data, 1, width, height, true);
    // Mask images paint where the sample is 0: show those as black on white.
    for (let i = 0; i < px.length; i++) px[i] = 255 - px[i];
    return { width, height, channels: 1, data: px };
  }
  if (cs.space === 'gray' || cs.space === 'rgb') {
    const channels = cs.space === 'gray' ? 1 : 3;
    const data = samples(info, channels);
    if (!data) return null;
    const px = unpack(data, bpc, width * channels, height, true);
    if (px.length < width * height * channels) return null;
    return { width, height, channels, data: px.subarray(0, width * height * channels) };
  }
  if (cs.space === 'indexed' && cs.lookup && (cs.base === 'rgb' || cs.base === 'gray')) {
    const data = samples(info, 1);
    if (!data) return null;
    const idx = unpack(data, bpc, width, height, false);
    const channels = cs.base === 'rgb' ? 3 : 1;
    const out = new Uint8Array(width * height * channels);
    const hival = cs.hival ?? 255;
    for (let i = 0; i < width * height; i++) {
      const k = Math.min(idx[i] ?? 0, hival) * channels;
      for (let c = 0; c < channels; c++) out[i * channels + c] = cs.lookup[k + c] ?? 0;
    }
    return { width, height, channels, data: out };
  }
  return null;
}

/** Adds a soft mask's values as an alpha channel (when sizes match). */
export function withAlpha(ctx: PDFContext, img: RawImage, smask: PDFRef | null): RawImage {
  if (!smask) return img;
  const s = ctx.lookup(smask);
  if (!(s instanceof PDFRawStream)) return img;
  const info = inspectImage(ctx, smask, s);
  if (!info || info.width !== img.width || info.height !== img.height) return img;
  const alpha = rawPixels(ctx, { ...info, isMask: false });
  if (!alpha || alpha.channels !== 1) return img;
  const out = new Uint8Array(img.width * img.height * 4);
  for (let i = 0; i < img.width * img.height; i++) {
    if (img.channels === 1) {
      out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = img.data[i];
    } else {
      out[i * 4] = img.data[i * 3];
      out[i * 4 + 1] = img.data[i * 3 + 1];
      out[i * 4 + 2] = img.data[i * 3 + 2];
    }
    out[i * 4 + 3] = alpha.data[i];
  }
  return { width: img.width, height: img.height, channels: 4, data: out };
}

/**
 * Every image XObject used by the pages (in nested forms too), in page order, each once, with the
 * largest page (in points) it appears on.
 */
export function pageImages(doc: PDFDocument): { info: ImageInfo; page: number; pageSize: number }[] {
  const ctx = doc.context;
  const found = new Map<string, { info: ImageInfo; page: number; pageSize: number }>();
  const visitResources = (res: PDFObject | undefined, page: number, pageSize: number, depth: number, seenForms: Set<string>) => {
    const dict = res instanceof PDFRef ? ctx.lookup(res) : res;
    if (!(dict instanceof PDFDict) || depth > 12) return;
    const xo = dict.lookup(PDFName.of('XObject'));
    if (!(xo instanceof PDFDict)) return;
    for (const [, v] of xo.entries()) {
      if (!(v instanceof PDFRef)) continue;
      const obj = ctx.lookup(v);
      if (!(obj instanceof PDFRawStream)) continue;
      const sub = name(obj.dict.lookup(PDFName.of('Subtype')));
      if (sub === 'Image') {
        const prev = found.get(v.tag);
        if (prev) prev.pageSize = Math.max(prev.pageSize, pageSize);
        else {
          const info = inspectImage(ctx, v, obj);
          if (info) found.set(v.tag, { info, page, pageSize });
        }
      } else if (sub === 'Form' && !seenForms.has(v.tag)) {
        seenForms.add(v.tag);
        visitResources(obj.dict.get(PDFName.of('Resources')), page, pageSize, depth + 1, seenForms);
      }
    }
  };
  doc.getPages().forEach((p, i) => {
    const { width, height } = p.getSize();
    visitResources(p.node.Resources(), i, Math.max(width, height), 0, new Set());
  });
  return [...found.values()];
}

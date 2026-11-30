/// <reference lib="webworker" />
/// <reference path="./gifenc.d.ts" />
/**
 * Encodes one image per message: resize on an OffscreenCanvas, then encode with the Squoosh codecs
 * (MozJPEG, libwebp, libavif, OxiPNG) compiled to WebAssembly. In size-limit mode the quality is
 * found by binary search, and the image is scaled down when even the lowest quality is too big.
 */
import { applyPalette, quantize } from 'gifenc';

export type OutputFormat = 'jpeg' | 'webp' | 'avif' | 'png';

export interface EncodeRequest {
  id: number;
  bitmap: ImageBitmap;
  format: OutputFormat;
  /** 1..100 */
  quality: number;
  /** Size limit in bytes (size mode), or 0. */
  maxBytes: number;
  /** Longest side in pixels, or 0 to keep the size. */
  maxSide: number;
  /** Reduce PNGs to 256 colours (much smaller, slightly lossy). */
  pngColors: boolean;
  /** Fill colour behind transparent areas when saving as JPEG. */
  background: string;
}

export type EncodeResponse =
  | { id: number; ok: true; buffer: ArrayBuffer; width: number; height: number; quality: number | null; fits: boolean }
  | { id: number; ok: false; error: string }
  | { id: number; ok: null; stage: string };

const scope = self as unknown as DedicatedWorkerGlobalScope;
const post = (m: EncodeResponse, transfer: Transferable[] = []) => scope.postMessage(m, transfer);

function render(bitmap: ImageBitmap, width: number, height: number, background: string | null): ImageData {
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas 2D is not available.');
  if (background) {
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, width, height);
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  // Large reductions in one step alias; halve repeatedly first (like a mipmap) for a clean result.
  let src: CanvasImageSource = bitmap;
  let sw = bitmap.width;
  let sh = bitmap.height;
  while (sw / 2 >= width && sh / 2 >= height) {
    const half = new OffscreenCanvas(Math.max(1, Math.round(sw / 2)), Math.max(1, Math.round(sh / 2)));
    const hc = half.getContext('2d')!;
    hc.imageSmoothingQuality = 'high';
    hc.drawImage(src, 0, 0, half.width, half.height);
    src = half;
    sw = half.width;
    sh = half.height;
  }
  ctx.drawImage(src, 0, 0, width, height);
  return ctx.getImageData(0, 0, width, height);
}

/** Reduces an image to at most 256 colours (keeps alpha); OxiPNG then stores it as a palette PNG. */
function reduceColors(img: ImageData): ImageData {
  const palette = quantize(img.data, 256, { format: 'rgba4444' });
  const index = applyPalette(img.data, palette, 'rgba4444');
  const out = new ImageData(img.width, img.height);
  for (let i = 0; i < index.length; i++) {
    const c = palette[index[i]];
    out.data[i * 4] = c[0];
    out.data[i * 4 + 1] = c[1];
    out.data[i * 4 + 2] = c[2];
    out.data[i * 4 + 3] = c.length > 3 ? c[3] : 255;
  }
  return out;
}

async function encode(img: ImageData, format: OutputFormat, quality: number, pngColors: boolean): Promise<ArrayBuffer> {
  switch (format) {
    case 'jpeg': {
      const { default: enc } = await import('@jsquash/jpeg/encode');
      return enc(img, { quality, progressive: true, optimize_coding: true });
    }
    case 'webp': {
      const { default: enc } = await import('@jsquash/webp/encode');
      return enc(img, { quality, method: 4 });
    }
    case 'avif': {
      const { default: enc } = await import('@jsquash/avif/encode');
      // AVIF looks as good as JPEG at a much lower number; map the shared scale onto it.
      return enc(img, { quality: Math.max(1, Math.round(quality * 0.72)), speed: 6 });
    }
    case 'png': {
      const { default: optimise } = await import('@jsquash/oxipng/optimise');
      return optimise(pngColors ? reduceColors(img) : img, { level: 2, optimiseAlpha: true, interlace: false });
    }
  }
}

const even = (n: number) => Math.max(1, Math.round(n));

async function run(req: EncodeRequest) {
  const { bitmap } = req;
  try {
    const scale = req.maxSide > 0 ? Math.min(1, req.maxSide / Math.max(bitmap.width, bitmap.height)) : 1;
    let width = even(bitmap.width * scale);
    let height = even(bitmap.height * scale);
    const background = req.format === 'jpeg' ? req.background : null;
    let img = render(bitmap, width, height, background);
    const lossy = req.format !== 'png';

    // Quality mode: one encode.
    if (!req.maxBytes) {
      post({ id: req.id, ok: null, stage: 'Compressing…' });
      const buffer = await encode(img, req.format, req.quality, req.pngColors);
      post({ id: req.id, ok: true, buffer, width, height, quality: lossy ? req.quality : null, fits: true }, [buffer]);
      return;
    }

    // Size mode: highest quality that fits, scaling down when needed.
    let best: { buffer: ArrayBuffer; quality: number | null } | null = null;
    let smallest: { buffer: ArrayBuffer; quality: number | null } | null = null;
    for (let round = 0; round < 6 && !best; round++) {
      if (round > 0) {
        // Scale so the area shrinks roughly in proportion to how much we are over.
        const over = smallest ? smallest.buffer.byteLength / req.maxBytes : 2;
        const f = Math.max(0.5, Math.min(0.9, Math.sqrt(1 / over) * 0.95));
        width = even(width * f);
        height = even(height * f);
        if (width < 16 || height < 16) break;
        img = render(bitmap, width, height, background);
      }
      if (lossy) {
        let lo = 5;
        let hi = Math.min(95, Math.max(req.quality, 10));
        for (let i = 0; i < 7 && lo <= hi; i++) {
          const q = Math.round((lo + hi) / 2);
          post({ id: req.id, ok: null, stage: `Finding the best quality… (try ${round * 7 + i + 1})` });
          const buffer = await encode(img, req.format, q, false);
          if (!smallest || buffer.byteLength < smallest.buffer.byteLength) smallest = { buffer, quality: q };
          if (buffer.byteLength <= req.maxBytes) {
            if (!best || q > (best.quality ?? 0)) best = { buffer, quality: q };
            lo = q + 1;
          } else hi = q - 1;
        }
      } else {
        post({ id: req.id, ok: null, stage: round ? `Scaling down… (${width}×${height})` : 'Compressing…' });
        for (const colors of req.pngColors ? [true] : [false, true]) {
          const buffer = await encode(img, 'png', 0, colors);
          if (!smallest || buffer.byteLength < smallest.buffer.byteLength) smallest = { buffer, quality: null };
          if (buffer.byteLength <= req.maxBytes) {
            best = { buffer, quality: null };
            break;
          }
        }
      }
    }
    const pick = best ?? smallest;
    if (!pick) throw new Error('The image could not be encoded.');
    post({ id: req.id, ok: true, buffer: pick.buffer, width, height, quality: pick.quality, fits: !!best }, [pick.buffer]);
  } catch (e) {
    post({ id: req.id, ok: false, error: e instanceof Error ? e.message : String(e) });
  } finally {
    bitmap.close();
  }
}

scope.onmessage = (e: MessageEvent<EncodeRequest>) => void run(e.data);

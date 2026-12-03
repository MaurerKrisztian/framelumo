/// <reference lib="webworker" />
/**
 * Making JPEGs and PNGs of pictures in a worker (createImageBitmap and OffscreenCanvas), for
 * Compress PDF and for saving the pictures inside a PDF. Used by the engine worker and by the
 * helper workers that re-encode several pictures at once (jpegWorker.ts).
 */
import type { RawImage } from './imagedata';

/** A picture to re-encode: JPEG data as it is in the PDF, or decoded samples. */
export type JpegSource = { jpeg: Uint8Array } | { raw: RawImage };

export function rgba(img: RawImage): ImageData {
  const px = new Uint8ClampedArray(img.width * img.height * 4);
  for (let i = 0, n = img.width * img.height; i < n; i++) {
    if (img.channels === 1) {
      px[i * 4] = px[i * 4 + 1] = px[i * 4 + 2] = img.data[i];
      px[i * 4 + 3] = 255;
    } else if (img.channels === 3) {
      px[i * 4] = img.data[i * 3];
      px[i * 4 + 1] = img.data[i * 3 + 1];
      px[i * 4 + 2] = img.data[i * 3 + 2];
      px[i * 4 + 3] = 255;
    } else {
      px[i * 4] = img.data[i * 4];
      px[i * 4 + 1] = img.data[i * 4 + 1];
      px[i * 4 + 2] = img.data[i * 4 + 2];
      px[i * 4 + 3] = img.data[i * 4 + 3];
    }
  }
  return new ImageData(px, img.width, img.height);
}

export async function blobBytes(blob: Blob): Promise<Uint8Array> {
  return new Uint8Array(await blob.arrayBuffer());
}

/** Draws a picture at a smaller size in steps of halves, which looks better than one big jump. */
export function shrink(source: CanvasImageSource & { width: number; height: number }, width: number, height: number): OffscreenCanvas {
  let src: CanvasImageSource = source;
  let w = source.width;
  let h = source.height;
  while (w / 2 >= width * 1.5 && h / 2 >= height * 1.5) {
    w = Math.round(w / 2);
    h = Math.round(h / 2);
    const step = new OffscreenCanvas(w, h);
    const c = step.getContext('2d')!;
    c.imageSmoothingQuality = 'high';
    c.drawImage(src, 0, 0, w, h);
    src = step;
  }
  const out = new OffscreenCanvas(width, height);
  const c = out.getContext('2d')!;
  c.fillStyle = '#fff';
  c.fillRect(0, 0, width, height);
  c.imageSmoothingQuality = 'high';
  c.drawImage(src, 0, 0, width, height);
  return out;
}

/** A JPEG of `src` scaled to width × height. */
export async function encodeJpeg(src: JpegSource, width: number, height: number, quality: number): Promise<Uint8Array> {
  // PDF viewers ignore a JPEG's EXIF orientation (the page's drawing turns it), so it must not be applied here.
  const bitmap =
    'jpeg' in src
      ? await createImageBitmap(new Blob([src.jpeg as BlobPart], { type: 'image/jpeg' }), { colorSpaceConversion: 'none', imageOrientation: 'none' })
      : await createImageBitmap(rgba(src.raw));
  try {
    const canvas = shrink(bitmap, width, height);
    return blobBytes(await canvas.convertToBlob({ type: 'image/jpeg', quality }));
  } finally {
    bitmap.close();
  }
}

export async function encodePng(img: RawImage): Promise<Uint8Array> {
  const canvas = new OffscreenCanvas(img.width, img.height);
  canvas.getContext('2d')!.putImageData(rgba(img), 0, 0);
  return blobBytes(await canvas.convertToBlob({ type: 'image/png' }));
}

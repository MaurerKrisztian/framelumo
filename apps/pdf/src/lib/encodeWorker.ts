/// <reference lib="webworker" />
/** Encodes drawn pages (as bitmaps) to JPEG, PNG or WebP, off the page's thread (see encode.ts). */
declare const self: DedicatedWorkerGlobalScope;

export interface EncodeTask {
  id: number;
  bitmap: ImageBitmap;
  type: string;
  quality: number;
}

export type EncodeReply = { id: number; blob: Blob } | { id: number; error: string };

self.onmessage = async (e: MessageEvent<EncodeTask>) => {
  const { id, bitmap, type, quality } = e.data;
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
    bitmap.close();
    const blob = await canvas.convertToBlob({ type, quality });
    self.postMessage({ id, blob } satisfies EncodeReply);
  } catch (err) {
    self.postMessage({ id, error: (err as Error)?.message ?? String(err) } satisfies EncodeReply);
  }
};

/// <reference lib="webworker" />
/** A helper of the engine worker: re-encodes pictures for Compress PDF (see jpegPool.ts). */
import { encodeJpeg, type JpegSource } from './jpeg';

declare const self: DedicatedWorkerGlobalScope;

export interface JpegTask {
  id: number;
  src: JpegSource;
  width: number;
  height: number;
  quality: number;
}

export type JpegReply = { id: number; jpeg: Uint8Array } | { id: number; error: string };

self.onmessage = async (e: MessageEvent<JpegTask>) => {
  const { id, src, width, height, quality } = e.data;
  try {
    const jpeg = await encodeJpeg(src, width, height, quality);
    self.postMessage({ id, jpeg } satisfies JpegReply, [jpeg.buffer as ArrayBuffer]);
  } catch (err) {
    self.postMessage({ id, error: (err as Error)?.message ?? String(err) } satisfies JpegReply);
  }
};

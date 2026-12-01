/// <reference lib="webworker" />
/**
 * Encodes AVIF (and WebP where the browser's own encoder is missing, e.g. older Safari) with the
 * Squoosh codecs compiled to WebAssembly. Loaded only when such a file is exported.
 */
export interface EncodeRequest {
  image: ImageData;
  format: 'avif' | 'webp';
  quality: number;
}

export type EncodeResponse = { ok: true; data: ArrayBuffer } | { ok: false; message: string };

const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = async (e: MessageEvent<EncodeRequest>) => {
  const { image, format, quality } = e.data;
  try {
    let data: ArrayBuffer;
    if (format === 'avif') {
      const { default: enc } = await import('@jsquash/avif/encode');
      // AVIF looks as good as JPEG at a much lower number; map the shared scale onto it.
      data = await enc(image, { quality: Math.max(1, Math.round(quality * 0.72)), speed: 6 });
    } else {
      const { default: enc } = await import('@jsquash/webp/encode');
      data = await enc(image, { quality, method: 4 });
    }
    scope.postMessage({ ok: true, data } satisfies EncodeResponse, [data]);
  } catch (err) {
    scope.postMessage({ ok: false, message: String((err as Error)?.message ?? err) } satisfies EncodeResponse);
  }
};

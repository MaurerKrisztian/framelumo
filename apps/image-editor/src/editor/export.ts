/** Turning the edit into a file: JPG, PNG and WebP with the browser's encoders, AVIF in a worker. */
import { stripExtension } from '@framelumo/media/format';
import type { Doc } from './doc';
import type { EncodeRequest, EncodeResponse } from './encode.worker';
import { canvasToBlob, renderOutput } from './render';

export type ExportFormat = 'jpeg' | 'png' | 'webp' | 'avif';

export const FORMAT_INFO: Record<ExportFormat, { label: string; ext: string; type: string; lossy: boolean; alpha: boolean; hint: string }> = {
  jpeg: { label: 'JPG', ext: 'jpg', type: 'image/jpeg', lossy: true, alpha: false, hint: 'Photos for anywhere. No transparency.' },
  png: { label: 'PNG', ext: 'png', type: 'image/png', lossy: false, alpha: true, hint: 'Lossless, keeps transparency. Larger files.' },
  webp: { label: 'WebP', ext: 'webp', type: 'image/webp', lossy: true, alpha: true, hint: 'Smaller than JPG, keeps transparency.' },
  avif: { label: 'AVIF', ext: 'avif', type: 'image/avif', lossy: true, alpha: true, hint: 'Smallest files; slower to save.' },
};

export const isExportFormat = (v: unknown): v is ExportFormat => typeof v === 'string' && v in FORMAT_INFO;

export interface ExportOptions {
  format: ExportFormat;
  /** 1–100 for lossy formats. */
  quality: number;
  /** Fills transparent areas (always used for JPG). */
  background: string | null;
}

function workerEncode(canvas: HTMLCanvasElement, format: 'avif' | 'webp', quality: number): Promise<Blob> {
  const image = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
  const worker = new Worker(new URL('./encode.worker.ts', import.meta.url), { type: 'module' });
  return new Promise<Blob>((resolve, reject) => {
    worker.onmessage = (e: MessageEvent<EncodeResponse>) => {
      worker.terminate();
      if (e.data.ok) resolve(new Blob([e.data.data], { type: FORMAT_INFO[format].type }));
      else reject(new Error(`The ${FORMAT_INFO[format].label} encoder failed: ${e.data.message}`));
    };
    worker.onerror = (e) => {
      worker.terminate();
      reject(new Error(e.message || 'The encoder crashed. The picture may be too large for this device.'));
    };
    worker.postMessage({ image, format, quality } satisfies EncodeRequest, [image.data.buffer]);
  });
}

/** Encodes a finished canvas. */
export async function encode(canvas: HTMLCanvasElement, format: ExportFormat, quality: number): Promise<Blob> {
  const info = FORMAT_INFO[format];
  if (format === 'avif') return workerEncode(canvas, 'avif', quality);
  const blob = await canvasToBlob(canvas, info.type, info.lossy ? quality / 100 : undefined);
  // Browsers without the encoder hand back a PNG instead.
  if (blob.type !== info.type && format === 'webp') return workerEncode(canvas, 'webp', quality);
  return blob;
}

/** Renders and encodes the edit at its export size. */
export async function exportImage(doc: Doc, name: string, opts: ExportOptions): Promise<File> {
  const info = FORMAT_INFO[opts.format];
  const background = info.alpha ? opts.background : (opts.background ?? '#ffffff');
  const canvas = await renderOutput(doc, { background });
  const blob = await encode(canvas, opts.format, opts.quality);
  return new File([blob], `${stripExtension(name) || 'image'}.${info.ext}`, { type: info.type, lastModified: Date.now() });
}

/** Default export name for an opened file. */
export const editedName = (name: string) => `${stripExtension(name) || 'image'}-edited`;

/**
 * Saving drawn pages as pictures (PDF to Image, Redact). canvas.toBlob encodes on the page's own
 * thread and only when it is idle, which it isn't while the next pages are being drawn, so the
 * picture is handed to a couple of workers as a bitmap instead: encoding runs alongside drawing.
 */
import type { EncodeReply, EncodeTask } from './encodeWorker';
import { canvasBlob } from './pdfjs';

const WORKERS = 2;
const workers: { worker: Worker; jobs: Map<number, { resolve: (b: Blob) => void; reject: (e: Error) => void }> }[] = [];
let nextId = 1;
let broken = false;

const supported = () => !broken && typeof OffscreenCanvas !== 'undefined' && 'convertToBlob' in OffscreenCanvas.prototype && typeof createImageBitmap === 'function';

function pick() {
  let best = workers.find((w) => w.jobs.size === 0);
  if (!best && workers.length < WORKERS) {
    const w = { worker: new Worker(new URL('./encodeWorker.ts', import.meta.url), { type: 'module', name: 'pdf-encode' }), jobs: new Map() };
    w.worker.onmessage = (e: MessageEvent<EncodeReply>) => {
      const job = w.jobs.get(e.data.id);
      if (!job) return;
      w.jobs.delete(e.data.id);
      if ('blob' in e.data) job.resolve(e.data.blob);
      else job.reject(new Error(e.data.error));
    };
    w.worker.onerror = (e) => {
      // Can't start here (an old browser): encode on the page from now on.
      e.preventDefault();
      broken = true;
      for (const job of w.jobs.values()) job.reject(new Error('fallback'));
      w.jobs.clear();
    };
    workers.push(w);
    best = w;
  }
  return best ?? workers.reduce((a, b) => (b.jobs.size < a.jobs.size ? b : a));
}

/** The canvas as a picture file (keep the canvas until it is done: it is the fallback's source). */
export async function encodeCanvas(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob> {
  if (!supported()) return canvasBlob(canvas, type, quality);
  const bitmap = await createImageBitmap(canvas);
  const w = pick();
  const id = nextId++;
  try {
    return await new Promise<Blob>((resolve, reject) => {
      w.jobs.set(id, { resolve, reject });
      w.worker.postMessage({ id, bitmap, type, quality } satisfies EncodeTask, [bitmap]);
    });
  } catch (e) {
    if ((e as Error).message !== 'fallback') throw e;
    return canvasBlob(canvas, type, quality);
  }
}

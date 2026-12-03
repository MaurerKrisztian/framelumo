/// <reference lib="webworker" />
/**
 * Re-encoding the pictures of Compress PDF on several cores at once. Decoding, shrinking and
 * encoding a large photo takes about a tenth of a second and a PDF can hold hundreds, so the engine
 * worker hands them to a few helper workers. Where workers can't start workers, they are done in
 * the engine worker itself, a few at a time (decoding still runs off its thread there).
 */
import type { JpegEncoder } from './compress';
import { encodeJpeg, type JpegSource } from './jpeg';
import type { JpegReply, JpegTask } from './jpegWorker';

/** How many pictures are worked on at once: a large photo in progress can take ~30 MB of memory. */
export function helperCount(): number {
  const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 2 : 2;
  return Math.max(1, Math.min(4, cores - 1));
}

/** A copy of a picture's bytes (they are part of the PDF's), to hand to a helper. */
function copy(src: JpegSource): { src: JpegSource; transfer: Transferable[] } {
  if ('jpeg' in src) {
    const jpeg = src.jpeg.slice();
    return { src: { jpeg }, transfer: [jpeg.buffer as ArrayBuffer] };
  }
  const data = src.raw.data.slice();
  return { src: { raw: { ...src.raw, data } }, transfer: [data.buffer as ArrayBuffer] };
}

export interface JpegPool extends JpegEncoder {
  close(): void;
}

interface Pending {
  args: [JpegSource, number, number, number];
  resolve: (b: Uint8Array) => void;
  reject: (e: Error) => void;
}

interface Helper {
  worker: Worker;
  jobs: Map<number, Pending>;
  broken: boolean;
}

export function jpegPool(size = helperCount()): JpegPool {
  if (typeof Worker === 'undefined') return { parallel: Math.max(2, size), jpeg: encodeJpeg, close() {} };
  const helpers: Helper[] = [];
  let nextId = 1;

  const start = (): Helper => {
    const h: Helper = { worker: new Worker(new URL('./jpegWorker.ts', import.meta.url), { type: 'module', name: 'pdf-pictures' }), jobs: new Map(), broken: false };
    h.worker.onmessage = (e: MessageEvent<JpegReply>) => {
      const p = h.jobs.get(e.data.id);
      if (!p) return;
      h.jobs.delete(e.data.id);
      if ('jpeg' in e.data) p.resolve(e.data.jpeg);
      else p.reject(new Error(e.data.error));
    };
    h.worker.onerror = (e) => {
      // The helper couldn't start or stopped: its pictures are done here instead.
      e.preventDefault();
      h.broken = true;
      h.worker.terminate();
      for (const p of h.jobs.values()) encodeJpeg(...p.args).then(p.resolve, p.reject);
      h.jobs.clear();
    };
    helpers.push(h);
    return h;
  };

  return {
    parallel: size,
    jpeg(src, width, height, quality) {
      // The least busy helper, or a new one while there are fewer than `size`.
      let h: Helper | null = null;
      for (const x of helpers) if (!x.broken && (!h || x.jobs.size < h.jobs.size)) h = x;
      if ((!h || h.jobs.size > 0) && helpers.length < size) h = start();
      if (!h) return encodeJpeg(src, width, height, quality);
      const helper = h;
      const id = nextId++;
      const sent = copy(src);
      return new Promise<Uint8Array>((resolve, reject) => {
        helper.jobs.set(id, { args: [src, width, height, quality], resolve, reject });
        helper.worker.postMessage({ id, src: sent.src, width, height, quality } satisfies JpegTask, sent.transfer);
      });
    },
    close() {
      for (const h of helpers) {
        h.worker.terminate();
        for (const p of h.jobs.values()) p.reject(new Error('Stopped.'));
      }
      helpers.length = 0;
    },
  };
}

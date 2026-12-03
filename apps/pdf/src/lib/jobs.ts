/**
 * Runs PDF jobs in the worker (engine/worker.ts), one at a time, with progress. Canceling ends the
 * worker; the next job starts a fresh one.
 */
import type { FromWorker, Job, JobResult, ToWorker } from '../engine/protocol';
import { FONT_URLS } from './fonts';

export class JobError extends Error {
  readonly wrong?: boolean;
  constructor(name: string, message: string, wrong?: boolean) {
    super(message);
    this.name = name;
    this.wrong = wrong;
  }
}

let worker: Worker | null = null;
let nextId = 1;
let queue: Promise<unknown> = Promise.resolve();
const pending = new Map<number, { resolve: (r: JobResult) => void; reject: (e: Error) => void; progress?: (p: number) => void }>();

function getWorker(): Worker {
  if (worker) return worker;
  const w = new Worker(new URL('../engine/worker.ts', import.meta.url), { type: 'module', name: 'pdf-engine' });
  w.onmessage = (e: MessageEvent<FromWorker>) => {
    const m = e.data;
    const p = pending.get(m.id);
    if (!p) return;
    if ('progress' in m) p.progress?.(m.progress);
    else {
      pending.delete(m.id);
      if ('result' in m) p.resolve(m.result);
      else p.reject(new JobError(m.error.name, m.error.message, m.error.wrong));
    }
  };
  w.onerror = (e) => {
    for (const [id, p] of pending) {
      pending.delete(id);
      p.reject(new Error(e.message || 'The PDF engine stopped. Try again.'));
    }
    w.terminate();
    if (worker === w) worker = null;
  };
  worker = w;
  return w;
}

/** Starts the engine ahead of the first job (it has a large library to load). */
export function warmUpEngine() {
  getWorker();
}

function stopWorker() {
  worker?.terminate();
  worker = null;
  for (const [id, p] of pending) {
    pending.delete(id);
    p.reject(new DOMException('Canceled', 'AbortError'));
  }
}

/** Every buffer in a job, so they move to the worker instead of being copied. */
function buffersOf(job: Job): Transferable[] {
  const out = new Set<ArrayBuffer>();
  const add = (b?: Uint8Array) => {
    if (b && b.byteOffset === 0 && b.byteLength === b.buffer.byteLength) out.add(b.buffer as ArrayBuffer);
  };
  const walk = (v: unknown) => {
    if (v instanceof Uint8Array) add(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(job);
  return [...out];
}

/**
 * Runs a job. Byte arrays in it are handed to the worker (they can't be used here afterwards), so
 * give it fresh copies (e.g. from file.arrayBuffer()).
 */
export function runJob(job: Job, opts: { onProgress?: (p: number) => void; signal?: AbortSignal } = {}): Promise<JobResult> {
  const run = () =>
    new Promise<JobResult>((resolve, reject) => {
      if (opts.signal?.aborted) {
        reject(new DOMException('Canceled', 'AbortError'));
        return;
      }
      const id = nextId++;
      pending.set(id, { resolve, reject, progress: opts.onProgress });
      const onAbort = () => stopWorker();
      opts.signal?.addEventListener('abort', onAbort, { once: true });
      const message: ToWorker = { id, job, fonts: FONT_URLS };
      try {
        getWorker().postMessage(message, buffersOf(job));
      } catch (e) {
        pending.delete(id);
        reject(e as Error);
      }
    });
  const p = queue.then(run, run);
  queue = p.catch(() => undefined);
  return p;
}

/** Bytes of a file (a fresh copy each time, as runJob takes ownership). */
export async function bytesOf(file: Blob): Promise<Uint8Array> {
  return new Uint8Array(await file.arrayBuffer());
}

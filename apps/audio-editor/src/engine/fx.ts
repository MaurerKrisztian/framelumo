/**
 * Runs sample effects in the effects worker. The planes are handed over (not copied) and new ones
 * come back. Aborting stops the worker; the next call starts a fresh one.
 */
import type { FadeCurve, LevelStats, Planes } from './dsp';

export type FxOp =
  | { op: 'fade'; dir: 'in' | 'out'; curve: FadeCurve }
  | { op: 'gain'; db: number; ceilingDb: number | null }
  | { op: 'reverse' }
  | { op: 'invert' }
  | { op: 'speed'; speed: number; keepPitch: boolean }
  | { op: 'pitch'; semitones: number }
  | { op: 'denoise'; mix: number }
  | { op: 'resample'; to: number }
  | { op: 'channels'; channels: number }
  | { op: 'swap' }
  | { op: 'measure' };

export interface FxRequest {
  id: number;
  planes: Planes;
  sampleRate: number;
  fx: FxOp;
}

export type FxResponse =
  | { id: number; type: 'progress'; progress: number }
  | { id: number; type: 'done'; planes: Planes; stats?: LevelStats }
  | { id: number; type: 'error'; message: string };

interface Pending {
  resolve: (r: { planes: Planes; stats?: LevelStats }) => void;
  reject: (e: Error) => void;
  onProgress?: (f: number) => void;
}

let worker: Worker | null = null;
let seq = 0;
const pending = new Map<number, Pending>();

function failAll(message: string) {
  for (const p of pending.values()) p.reject(new Error(message));
  pending.clear();
}

function getWorker(): Worker {
  if (worker) return worker;
  const w = new Worker(new URL('./fx.worker.ts', import.meta.url), { type: 'module' });
  w.onmessage = (e: MessageEvent<FxResponse>) => {
    const m = e.data;
    const p = pending.get(m.id);
    if (!p) return;
    if (m.type === 'progress') p.onProgress?.(m.progress);
    else {
      pending.delete(m.id);
      if (m.type === 'done') p.resolve({ planes: m.planes, stats: m.stats });
      else p.reject(new Error(m.message));
    }
  };
  w.onerror = (e) => {
    e.preventDefault();
    failAll(e.message || 'The effect stopped unexpectedly.');
    w.terminate();
    if (worker === w) worker = null;
  };
  worker = w;
  return w;
}

export const abortError = () => new DOMException('Canceled', 'AbortError');
export const isAbort = (e: unknown) => e instanceof DOMException && e.name === 'AbortError';

/** Runs `fx` on `planes` (which are handed over and can't be used afterwards). */
export function runFx(planes: Planes, sampleRate: number, fx: FxOp, opts: { onProgress?: (f: number) => void; signal?: AbortSignal } = {}): Promise<{ planes: Planes; stats?: LevelStats }> {
  if (opts.signal?.aborted) return Promise.reject(abortError());
  const id = ++seq;
  const w = getWorker();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      // Stop the work for real: the worker is replaced.
      pending.delete(id);
      w.terminate();
      if (worker === w) worker = null;
      failAll('Canceled');
      reject(abortError());
    };
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    pending.set(id, {
      resolve: (r) => {
        opts.signal?.removeEventListener('abort', onAbort);
        resolve(r);
      },
      reject: (e) => {
        opts.signal?.removeEventListener('abort', onAbort);
        reject(e);
      },
      onProgress: opts.onProgress,
    });
    const transfer = [...new Set(planes.map((p) => p.buffer as ArrayBuffer))];
    const req: FxRequest = { id, planes, sampleRate, fx };
    w.postMessage(req, transfer);
  });
}

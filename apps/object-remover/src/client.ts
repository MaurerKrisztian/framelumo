/** The page's side of the inpainting worker, and the model's state for the UI. */
import { useSyncExternalStore } from 'react';
import type { Device } from './model';
import type { InpaintRequest, InpaintResponse } from './inpaint.worker';

export type ModelPhase = { phase: 'idle' } | { phase: 'downloading'; loaded: number; total: number } | { phase: 'loading' } | { phase: 'ready'; device: Device } | { phase: 'error'; message: string };

let phase: ModelPhase = { phase: 'idle' };
const listeners = new Set<() => void>();
const setPhase = (p: ModelPhase) => {
  phase = p;
  listeners.forEach((l) => l());
};

export const getModelPhase = () => phase;

export function useModelPhase(): ModelPhase {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => phase,
  );
}

let worker: Worker | null = null;
let loading: { promise: Promise<Device>; resolve: (d: Device) => void; reject: (e: Error) => void; preferGpu: boolean } | null = null;
const pending = new Map<number, { resolve: (r: { image: Float32Array; ms: number }) => void; reject: (e: Error) => void }>();
let nextId = 1;

function ensure(): Worker {
  if (worker) return worker;
  const w = new Worker(new URL('./inpaint.worker.ts', import.meta.url), { type: 'module' });
  w.onmessage = (e: MessageEvent<InpaintResponse>) => {
    const m = e.data;
    if (m.type === 'download') setPhase({ phase: 'downloading', loaded: m.loaded, total: m.total });
    else if (m.type === 'loading') setPhase({ phase: 'loading' });
    else if (m.type === 'ready') {
      setPhase({ phase: 'ready', device: m.device });
      loading?.resolve(m.device);
      loading = null;
    } else if (m.type === 'result') {
      pending.get(m.id)?.resolve({ image: m.image, ms: m.ms });
      pending.delete(m.id);
    } else {
      const err = new Error(m.message);
      if (m.id !== undefined) {
        pending.get(m.id)?.reject(err);
        pending.delete(m.id);
      } else {
        setPhase({ phase: 'error', message: m.message });
        loading?.reject(err);
        loading = null;
      }
    }
  };
  w.onerror = (e) => {
    const err = new Error(e.message || 'The AI worker stopped: the device may be out of memory.');
    for (const p of pending.values()) p.reject(err);
    pending.clear();
    loading?.reject(err);
    loading = null;
    setPhase({ phase: 'error', message: err.message });
    w.terminate();
    worker = null;
  };
  worker = w;
  return w;
}

/** Loads the model (once). Called when a picture opens, so it's ready by the time a stroke is painted. */
export function loadInpainter(preferGpu: boolean): Promise<Device> {
  if (phase.phase === 'ready' && (preferGpu || phase.device === 'wasm')) return Promise.resolve(phase.device);
  if (loading && loading.preferGpu === preferGpu) return loading.promise;
  let resolve!: (d: Device) => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<Device>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  promise.catch(() => {});
  loading = { promise, resolve, reject, preferGpu };
  if (phase.phase !== 'downloading') setPhase({ phase: 'loading' });
  ensure().postMessage({ type: 'load', preferGpu } satisfies InpaintRequest);
  return promise;
}

/** Runs the model on a 512×512 crop (planar RGB in 0..1) and its mask (1 = fill in). */
export async function inpaint(image: Float32Array<ArrayBuffer>, mask: Float32Array<ArrayBuffer>, preferGpu: boolean): Promise<{ image: Float32Array; ms: number }> {
  await loadInpainter(preferGpu);
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ensure().postMessage({ type: 'inpaint', id, image, mask } satisfies InpaintRequest, [image.buffer, mask.buffer]);
  });
}

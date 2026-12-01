/** Pictures, their upscaled versions and the model state. Pictures are upscaled one at a time. */
import { useSyncExternalStore } from 'react';
import { MAX_OUTPUT_PIXELS, type Device, type ModelId, type Scale } from './models';
import type { UpscaleRequest, UpscaleResponse } from './upscale.worker';

export type Status = 'queued' | 'running' | 'done' | 'error';

export interface Result {
  png: Blob;
  url: string;
  width: number;
  height: number;
  ms: number;
  model: ModelId;
  scale: Scale;
}

export interface Job {
  id: string;
  file: File;
  url: string;
  width: number;
  height: number;
  status: Status;
  progress: { done: number; total: number } | null;
  result: Result | null;
  error: string | null;
}

export type ModelPhase = { phase: 'idle' } | { phase: 'loading' } | { phase: 'downloading'; loaded: number; total: number } | { phase: 'ready'; device: Device } | { phase: 'error'; message: string };

interface State {
  jobs: Job[];
  selected: string | null;
  model: ModelPhase;
}

let state: State = { jobs: [], selected: null, model: { phase: 'idle' } };
const listeners = new Set<() => void>();
const set = (patch: Partial<State>) => {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
};
const patchJob = (id: string, patch: Partial<Job>) => set({ jobs: state.jobs.map((j) => (j.id === id ? { ...j, ...patch } : j)) });

export const getState = () => state;

export function useStore(): State {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );
}

// ---------------------------------------------------------------------------
// The worker
// ---------------------------------------------------------------------------

let worker: Worker | null = null;
let loaded: { model: ModelId; device: Device } | null = null;
let loadWaiter: { resolve: (d: Device) => void; reject: (e: Error) => void } | null = null;
const pending = new Map<number, { resolve: (r: Extract<UpscaleResponse, { type: 'result' }>) => void; reject: (e: Error) => void; onProgress: (done: number, total: number) => void }>();
let nextId = 1;

function ensureWorker(): Worker {
  if (worker) return worker;
  const w = new Worker(new URL('./upscale.worker.ts', import.meta.url), { type: 'module' });
  w.onmessage = (e: MessageEvent<UpscaleResponse>) => {
    const m = e.data;
    if (m.type === 'download') set({ model: { phase: 'downloading', loaded: m.loaded, total: m.total } });
    else if (m.type === 'ready') {
      loaded = { model: m.model, device: m.device };
      set({ model: { phase: 'ready', device: m.device } });
      loadWaiter?.resolve(m.device);
      loadWaiter = null;
    } else if (m.type === 'progress') pending.get(m.id)?.onProgress(m.done, m.total);
    else if (m.type === 'result') {
      pending.get(m.id)?.resolve(m);
      pending.delete(m.id);
    } else if (m.type === 'error') {
      const err = new Error(m.message);
      if (m.id !== undefined) {
        pending.get(m.id)?.reject(err);
        pending.delete(m.id);
      } else {
        loadWaiter?.reject(err);
        loadWaiter = null;
      }
    }
  };
  w.onerror = (e) => terminate(new Error(e.message || 'The AI worker stopped. The picture may be too large for this device.'));
  worker = w;
  return w;
}

function terminate(err: Error) {
  worker?.terminate();
  worker = null;
  loaded = null;
  loadWaiter?.reject(err);
  loadWaiter = null;
  for (const p of pending.values()) p.reject(err);
  pending.clear();
}

let wanted: { model: ModelId; scale: Scale; preferGpu: boolean } = { model: 'fast', scale: 4, preferGpu: true };
let running = false;
let nextJob = 1;

async function ensureModel(): Promise<boolean> {
  const { model, preferGpu } = wanted;
  if (loaded && loaded.model === model && (preferGpu || loaded.device === 'wasm')) return true;
  set({ model: { phase: 'loading' } });
  try {
    await new Promise<Device>((resolve, reject) => {
      loadWaiter = { resolve, reject };
      ensureWorker().postMessage({ type: 'load', model, preferGpu } satisfies UpscaleRequest);
    });
    return true;
  } catch (e) {
    set({ model: { phase: 'error', message: `The AI model couldn’t be loaded: ${(e as Error).message}` } });
    return false;
  }
}

async function decode(file: File): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    const heic = /hei[cf]/i.test(file.type) || /\.hei[cf]$/i.test(file.name);
    throw new Error(heic ? 'This browser can’t open HEIC photos. Try Safari, or export them as JPG first.' : 'This image could not be opened.');
  }
}

async function pump() {
  if (running) return;
  running = true;
  try {
    for (;;) {
      const job = state.jobs.find((j) => j.status === 'queued');
      if (!job) break;
      if (!(await ensureModel())) break;
      const { model, scale } = wanted;
      patchJob(job.id, { status: 'running', error: null, progress: null });
      try {
        const bitmap = await decode(job.file);
        if (bitmap.width * scale * bitmap.height * scale > MAX_OUTPUT_PIXELS) {
          bitmap.close();
          throw new Error(`At ${scale}× this would be ${bitmap.width * scale}×${bitmap.height * scale} pixels, more than the browser can hold. ${scale === 4 ? 'Choose 2×, or' : 'Use'} a smaller picture.`);
        }
        const id = nextId++;
        const r = await new Promise<Extract<UpscaleResponse, { type: 'result' }>>((resolve, reject) => {
          pending.set(id, { resolve, reject, onProgress: (done, total) => patchJob(job.id, { progress: { done, total } }) });
          ensureWorker().postMessage({ type: 'upscale', id, bitmap, scale } satisfies UpscaleRequest, [bitmap]);
        });
        const still = state.jobs.find((j) => j.id === job.id);
        if (!still) continue;
        if (still.result) URL.revokeObjectURL(still.result.url);
        // Settings changed while this ran: do it again with the new ones.
        const stale = wanted.model !== model || wanted.scale !== scale;
        patchJob(job.id, { status: stale ? 'queued' : 'done', progress: null, result: { png: r.png, url: URL.createObjectURL(r.png), width: r.width, height: r.height, ms: r.ms, model, scale } });
      } catch (e) {
        if (!state.jobs.some((j) => j.id === job.id)) continue;
        patchJob(job.id, { status: 'error', progress: null, error: (e as Error).message });
      }
    }
  } finally {
    running = false;
  }
}

/** Applies the settings; finished pictures made with other ones are done again. */
export function configure(model: ModelId, scale: Scale, preferGpu: boolean) {
  const changed = model !== wanted.model || scale !== wanted.scale || preferGpu !== wanted.preferGpu;
  wanted = { model, scale, preferGpu };
  if (!changed) return;
  set({ jobs: state.jobs.map((j) => ((j.status === 'done' && j.result && (j.result.model !== model || j.result.scale !== scale)) || j.status === 'error' ? { ...j, status: 'queued', error: null } : j)) });
  // The worker swaps the model (or the device) before the next picture.
  void pump();
}

export async function addFiles(files: File[]) {
  const added: Job[] = [];
  for (const file of files) {
    let width = 0;
    let height = 0;
    try {
      const b = await createImageBitmap(file, { imageOrientation: 'from-image' });
      width = b.width;
      height = b.height;
      b.close();
    } catch {
      /* reported when it is processed */
    }
    added.push({ id: `up${nextJob++}`, file, url: URL.createObjectURL(file), width, height, status: 'queued', progress: null, result: null, error: null });
  }
  set({ jobs: [...state.jobs, ...added], selected: state.selected ?? added[0]?.id ?? null });
  void pump();
  return added.map((j) => j.id);
}

export const select = (id: string) => set({ selected: id });

function release(j: Job) {
  URL.revokeObjectURL(j.url);
  if (j.result) URL.revokeObjectURL(j.result.url);
}

export function removeJob(id: string) {
  const job = state.jobs.find((j) => j.id === id);
  if (job) release(job);
  const jobs = state.jobs.filter((j) => j.id !== id);
  set({ jobs, selected: state.selected === id ? (jobs[0]?.id ?? null) : state.selected });
}

export function clearJobs() {
  state.jobs.forEach(release);
  set({ jobs: [], selected: null });
}

export function retryJob(id: string) {
  patchJob(id, { status: 'queued', error: null });
  void pump();
}

export function retryModel() {
  set({ model: { phase: 'idle' } });
  void pump();
}

/** Stops the picture being worked on (the model loads again for the next one). */
export function stop() {
  const runningJob = state.jobs.find((j) => j.status === 'running');
  terminate(new Error('Stopped.'));
  if (runningJob) patchJob(runningJob.id, { status: 'error', progress: null, error: 'Stopped.' });
  set({ model: { phase: 'idle' } });
}

// ---------------------------------------------------------------------------
// Saving
// ---------------------------------------------------------------------------

export type OutFormat = 'png' | 'jpeg' | 'webp';
export const isOutFormat = (v: unknown): v is OutFormat => v === 'png' || v === 'jpeg' || v === 'webp';

/** The format a picture is saved in by default: like the original. */
export const formatFor = (file: File): OutFormat => (/jpe?g/i.test(file.type) || /\.jpe?g$/i.test(file.name) ? 'jpeg' : /webp/i.test(file.type) ? 'webp' : 'png');

/** The upscaled picture as a file in `format` (PNG is the lossless master; others are encoded from it). */
export async function exportJob(job: Job, format: OutFormat): Promise<File> {
  if (!job.result) throw new Error('This picture isn’t ready yet.');
  const { png, width, height, scale } = job.result;
  const base = job.file.name.replace(/\.[^.]+$/, '') || 'image';
  const ext = format === 'jpeg' ? 'jpg' : format;
  const name = `${base}-${scale}x.${ext}`;
  if (format === 'png') return new File([png], name, { type: 'image/png', lastModified: Date.now() });
  const bmp = await createImageBitmap(png);
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d')!;
  if (format === 'jpeg') {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
  }
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  const blob = await canvas.convertToBlob({ type: `image/${format}`, quality: 0.92 });
  return new File([blob], name, { type: blob.type, lastModified: Date.now() });
}

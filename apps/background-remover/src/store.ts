/** Images, their masks and the model state. Images are processed one at a time by the worker. */
import { useSyncExternalStore } from 'react';
import { RemoverClient, type Mask } from './client';
import type { Device, ModelId } from './models';

export type Status = 'queued' | 'running' | 'done' | 'error';

export interface Job {
  id: string;
  file: File;
  url: string;
  bitmap: ImageBitmap | null;
  status: Status;
  mask: Mask | null;
  /** Model the mask was made with. */
  model: ModelId | null;
  error: string | null;
  ms: number;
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

const client = new RemoverClient();
let wanted: { model: ModelId; preferGpu: boolean } = { model: 'general', preferGpu: true };
let running = false;
let nextId = 1;

export function configure(model: ModelId, preferGpu: boolean) {
  const changed = model !== wanted.model || preferGpu !== wanted.preferGpu;
  wanted = { model, preferGpu };
  if (!changed) return;
  // Redo finished images with the new model.
  set({ jobs: state.jobs.map((j) => (j.status === 'done' && j.model !== model) || j.status === 'error' ? { ...j, status: 'queued', error: null } : j) });
  if (preferGpu !== (client.device === 'webgpu') || model !== client.model) {
    if (!running) client.terminate();
  }
  void pump();
}

export function addFiles(files: File[]) {
  const added: Job[] = files.map((file) => ({
    id: `bg${nextId++}`,
    file,
    url: URL.createObjectURL(file),
    bitmap: null,
    status: 'queued',
    mask: null,
    model: null,
    error: null,
    ms: 0,
  }));
  set({ jobs: [...state.jobs, ...added], selected: state.selected ?? added[0]?.id ?? null });
  void pump();
}

export function select(id: string) {
  set({ selected: id });
}

function release(j: Job) {
  URL.revokeObjectURL(j.url);
  j.bitmap?.close();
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

async function decode(file: File): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      return await createImageBitmap(img);
    } catch {
      const heic = /hei[cf]/i.test(file.type) || /\.hei[cf]$/i.test(file.name);
      throw new Error(heic ? 'This browser can’t open HEIC photos. Try Safari, or export them as JPG first.' : 'This image could not be opened.');
    } finally {
      URL.revokeObjectURL(url);
    }
  }
}

async function ensureModel(): Promise<boolean> {
  const { model, preferGpu } = wanted;
  if (client.model === model && client.device && (preferGpu || client.device === 'wasm')) return true;
  set({ model: { phase: 'loading' } });
  try {
    const device = await client.load(model, preferGpu, (loaded, total) => set({ model: { phase: 'downloading', loaded, total } }));
    set({ model: { phase: 'ready', device } });
    return true;
  } catch (e) {
    set({ model: { phase: 'error', message: `The AI model couldn’t be loaded: ${(e as Error).message}. Check your connection and try again.` } });
    return false;
  }
}

async function pump() {
  if (running) return;
  running = true;
  try {
    for (;;) {
      const job = state.jobs.find((j) => j.status === 'queued');
      if (!job) break;
      if (!(await ensureModel())) {
        // Leave the queue as it is; the user can retry once the model loads.
        break;
      }
      const model = wanted.model;
      patchJob(job.id, { status: 'running', error: null });
      try {
        const bitmap = job.bitmap ?? (await decode(job.file));
        if (!state.jobs.some((j) => j.id === job.id)) {
          bitmap.close();
          continue;
        }
        patchJob(job.id, { bitmap });
        const copy = await createImageBitmap(bitmap);
        const mask = await client.segment(copy);
        if (!state.jobs.some((j) => j.id === job.id)) continue;
        // The model may have changed while this ran: then this image is queued again.
        patchJob(job.id, { status: wanted.model === model ? 'done' : 'queued', mask, model, ms: mask.ms });
      } catch (e) {
        if (!state.jobs.some((j) => j.id === job.id)) continue;
        patchJob(job.id, { status: 'error', error: (e as Error).message });
      }
    }
  } finally {
    running = false;
  }
}

export function retryModel() {
  set({ model: { phase: 'idle' } });
  void pump();
}

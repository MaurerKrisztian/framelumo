/**
 * The list of images and their results, plus a small pool of encode workers. Results are keyed by
 * the settings that produced them, so changing a setting re-encodes only what is affected.
 */
import { useSyncExternalStore } from 'react';
import { stripExtension } from '@framelumo/media/format';
import type { EncodeRequest, EncodeResponse, OutputFormat } from './encode.worker';
import { FORMAT_EXT, FORMAT_MIME, outputFormat, settingsKey, type Settings } from './settings';

export type Status = 'queued' | 'running' | 'done' | 'error';

export interface ImageResult {
  file: File;
  url: string;
  width: number;
  height: number;
  quality: number | null;
  /** False when a size limit could not be reached (the smallest version is kept). */
  fits: boolean;
  /** The original was already smaller, so it is kept unchanged. */
  keptOriginal: boolean;
  format: OutputFormat;
  key: string;
}

export interface ImageJob {
  id: string;
  file: File;
  url: string;
  width: number;
  height: number;
  status: Status;
  stage: string;
  error: string | null;
  /** The file itself couldn't be opened, so other settings won't help. */
  unreadable: boolean;
  result: ImageResult | null;
}

interface State {
  jobs: ImageJob[];
}

let state: State = { jobs: [] };
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

function update(id: string, patch: Partial<ImageJob>) {
  state = { jobs: state.jobs.map((j) => (j.id === id ? { ...j, ...patch } : j)) };
  emit();
}

export function useImages(): State {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );
}

export const getImages = () => state.jobs;

let current: Settings | null = null;
let nextId = 1;

export function addFiles(files: File[], settings: Settings) {
  const added: ImageJob[] = files.map((file) => ({
    id: `img${nextId++}`,
    file,
    url: URL.createObjectURL(file),
    width: 0,
    height: 0,
    status: 'queued',
    stage: '',
    error: null,
    unreadable: false,
    result: null,
  }));
  state = { jobs: [...state.jobs, ...added] };
  emit();
  apply(settings);
}

function release(job: ImageJob) {
  URL.revokeObjectURL(job.url);
  if (job.result && job.result.url !== job.url) URL.revokeObjectURL(job.result.url);
}

export function removeImage(id: string) {
  const job = state.jobs.find((j) => j.id === id);
  if (job) release(job);
  state = { jobs: state.jobs.filter((j) => j.id !== id) };
  emit();
}

export function clearImages() {
  state.jobs.forEach(release);
  state = { jobs: [] };
  queue.length = 0;
  emit();
}

/** Re-encodes every image whose result doesn't match these settings. */
export function apply(settings: Settings) {
  current = settings;
  for (const job of state.jobs) {
    const key = settingsKey(settings, outputFormat(job.file, settings.format));
    if (job.result?.key === key || job.unreadable) continue;
    if (!queue.includes(job.id) && !(job.status === 'running' && running.get(job.id) === key)) queue.push(job.id);
    if (job.status !== 'running') update(job.id, { status: 'queued', stage: '' });
  }
  pump();
}

export function retry(id: string) {
  update(id, { status: 'queued', error: null });
  if (!queue.includes(id)) queue.push(id);
  pump();
}

// ---------------------------------------------------------------------------
// Decoding (main thread: some formats, like SVG, only decode here)
// ---------------------------------------------------------------------------

async function decode(file: File): Promise<ImageBitmap> {
  const isSvg = file.type === 'image/svg+xml' || /\.svg$/i.test(file.name);
  if (!isSvg) {
    try {
      return await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch {
      /* try an <img> element below */
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    const w = img.naturalWidth || 1024;
    const h = img.naturalHeight || 1024;
    // Vector images are rasterised at a useful size.
    const scale = isSvg ? Math.max(1, 2048 / Math.max(w, h)) : 1;
    return await createImageBitmap(img, { resizeWidth: Math.round(w * scale), resizeHeight: Math.round(h * scale), resizeQuality: 'high' });
  } catch {
    const heic = /hei[cf]/i.test(file.type) || /\.hei[cf]$/i.test(file.name);
    throw new Error(heic ? 'This browser can’t open HEIC photos. Try Safari, or export them as JPG on your phone first.' : 'This image could not be opened. It may be damaged or in a format the browser can’t read.');
  } finally {
    URL.revokeObjectURL(url);
  }
}

// ---------------------------------------------------------------------------
// Worker pool
// ---------------------------------------------------------------------------

const queue: string[] = [];
/** Job id → settings key it is being encoded with. */
const running = new Map<string, string>();
const size = Math.max(1, Math.min(4, Math.floor((navigator.hardwareConcurrency || 4) / 2)));
const pool: Slot[] = [];
interface Slot {
  worker: Worker;
  busy: boolean;
}
const pending = new Map<number, { slot: Slot; jobId: string; done: (r: EncodeResponse) => void }>();
let requestId = 1;

function makeWorker() {
  const worker = new Worker(new URL('./encode.worker.ts', import.meta.url), { type: 'module' });
  const slot: Slot = { worker, busy: false };
  worker.onmessage = (e: MessageEvent<EncodeResponse>) => {
    const m = e.data;
    const p = pending.get(m.id);
    if (!p) return;
    if (m.ok === null) {
      if (state.jobs.some((j) => j.id === p.jobId)) update(p.jobId, { stage: m.stage });
      return;
    }
    pending.delete(m.id);
    slot.busy = false;
    p.done(m);
    pump();
  };
  worker.onerror = (e) => {
    // A crashed worker (e.g. out of memory on a huge image): fail its job and start a new one.
    for (const [id, p] of pending) {
      if (p.slot !== slot) continue;
      pending.delete(id);
      p.done({ id, ok: false, error: e.message || 'The encoder crashed. The image may be too large.' });
    }
    worker.terminate();
    pool.splice(pool.indexOf(slot), 1);
    pump();
  };
  pool.push(slot);
  return slot;
}

function idleWorker() {
  return pool.find((s) => !s.busy) ?? (pool.length < size ? makeWorker() : null);
}

function pump() {
  while (queue.length && current) {
    const slot = idleWorker();
    if (!slot) return;
    const jobId = queue.shift()!;
    const job = state.jobs.find((j) => j.id === jobId);
    if (!job) continue;
    slot.busy = true;
    void start(slot, job, current);
  }
}

async function start(slot: Slot, job: ImageJob, settings: Settings) {
  const format = outputFormat(job.file, settings.format);
  const key = settingsKey(settings, format);
  running.set(job.id, key);
  update(job.id, { status: 'running', stage: 'Opening…', error: null });
  let bitmap: ImageBitmap;
  try {
    bitmap = await decode(job.file);
  } catch (e) {
    slot.busy = false;
    running.delete(job.id);
    update(job.id, { status: 'error', error: (e as Error).message, stage: '', unreadable: true });
    pump();
    return;
  }
  const { width, height } = bitmap;
  update(job.id, { width, height });
  const sameFormat = format === outputFormat(job.file, 'auto') && !/svg|gif|bmp|hei[cf]/i.test(job.file.type || job.file.name);
  const resized = settings.maxSide > 0 && Math.max(width, height) > settings.maxSide;
  const maxBytes = settings.mode === 'size' ? settings.maxKb * 1000 : 0;

  // Already small enough in size mode: nothing to do.
  if (maxBytes && sameFormat && !resized && job.file.size <= maxBytes && settings.keepSmaller) {
    bitmap.close();
    slot.busy = false;
    finish(job.id, key, { file: job.file, url: job.url, width, height, quality: null, fits: true, keptOriginal: true, format, key });
    pump();
    return;
  }

  const id = requestId++;
  const req: EncodeRequest = {
    id,
    bitmap,
    format,
    quality: settings.quality,
    maxBytes,
    maxSide: settings.maxSide,
    pngColors: settings.pngColors,
    background: settings.background,
  };
  pending.set(id, {
    slot,
    jobId: job.id,
    done: (r) => {
      if (r.ok === false) {
        running.delete(job.id);
        if (state.jobs.some((j) => j.id === job.id)) update(job.id, { status: 'error', error: r.error, stage: '' });
        return;
      }
      if (r.ok !== true) return;
      const name = `${stripExtension(job.file.name)}.${FORMAT_EXT[format]}`;
      let out = new File([r.buffer], name, { type: FORMAT_MIME[format], lastModified: Date.now() });
      let keptOriginal = false;
      if (settings.keepSmaller && sameFormat && !resized && out.size >= job.file.size) {
        out = job.file;
        keptOriginal = true;
      }
      const url = keptOriginal ? job.url : URL.createObjectURL(out);
      finish(job.id, key, { file: out, url, width: keptOriginal ? width : r.width, height: keptOriginal ? height : r.height, quality: r.quality, fits: r.fits, keptOriginal, format, key });
    },
  });
  slot.worker.postMessage(req, [bitmap]);
}

function finish(jobId: string, key: string, result: ImageResult) {
  running.delete(jobId);
  const job = state.jobs.find((j) => j.id === jobId);
  if (!job) {
    if (!result.keptOriginal) URL.revokeObjectURL(result.url);
    return;
  }
  // Settings changed while encoding: drop this result; the job is already queued again.
  const wanted = current ? settingsKey(current, outputFormat(job.file, current.format)) : key;
  if (wanted !== key) {
    if (!result.keptOriginal) URL.revokeObjectURL(result.url);
    return;
  }
  if (job.result && job.result.url !== job.url) URL.revokeObjectURL(job.result.url);
  update(jobId, { status: 'done', stage: '', result });
}

export function isBusy(): boolean {
  return state.jobs.some((j) => j.status === 'running' || j.status === 'queued');
}

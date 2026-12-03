/**
 * Files to read, their pages and the text found in them, and the models in the worker. Pages are
 * read one at a time, in order. PDF pages that have text of their own (made on a computer, or
 * already read) use it instead of being read again.
 */
import { useSyncExternalStore } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { fileKind } from '@framelumo/media/tools';
import type { LangId, Quality } from './engine/models';
import type { OcrPage, Progress } from './engine/pipeline';
import type { Device, OcrRequest, OcrResponse } from './ocr.worker';

export type PageStatus = 'queued' | 'running' | 'done' | 'error';

export interface PageState {
  /** Page number in the file, from 0 (always 0 for a picture). */
  index: number;
  status: PageStatus;
  progress: Progress | null;
  result: OcrPage | null;
  /** Where the text came from: read from the picture, or the PDF page's own text. */
  source: 'ocr' | 'pdf' | null;
  /** PDF pages that were read: from the PDF's points to the result's pixels. */
  transform: number[] | null;
  /** The page has text of its own (PDF), whether it was used or read again. */
  hasOwnText: boolean;
  /** Read from the picture even though the page has text of its own. */
  forceOcr: boolean;
  /** What it was read with (null for a PDF's own text). */
  settings: { lang: LangId; quality: Quality } | null;
  ms: number | null;
  error: string | null;
  /** Text typed over what was read (null: as read). */
  edited: string | null;
}

export interface Job {
  id: string;
  file: File;
  kind: 'image' | 'pdf';
  /** Pictures: the file, to show. */
  url: string | null;
  pages: PageState[];
  /** The file couldn't be opened. */
  error: string | null;
  /** A PDF that waits for its password ('wrong' after a wrong one). */
  password: 'ask' | 'wrong' | null;
}

export type ModelPhase = { phase: 'idle' } | { phase: 'loading' } | { phase: 'downloading'; loaded: number; total: number } | { phase: 'ready'; device: Device } | { phase: 'error'; message: string };

interface State {
  jobs: Job[];
  selected: string | null;
  /** Page shown of the selected file. */
  page: number;
  model: ModelPhase;
}

let state: State = { jobs: [], selected: null, page: 0, model: { phase: 'idle' } };
const listeners = new Set<() => void>();
const set = (patch: Partial<State>) => {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
};
const patchJob = (id: string, patch: Partial<Job> | ((j: Job) => Partial<Job>)) =>
  set({ jobs: state.jobs.map((j) => (j.id === id ? { ...j, ...(typeof patch === 'function' ? patch(j) : patch) } : j)) });
const patchPage = (id: string, index: number, patch: Partial<PageState>) => patchJob(id, (j) => ({ pages: j.pages.map((p) => (p.index === index ? { ...p, ...patch } : p)) }));
const findJob = (id: string) => state.jobs.find((j) => j.id === id);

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

const newPage = (index: number): PageState => ({
  index,
  status: 'queued',
  progress: null,
  result: null,
  source: null,
  transform: null,
  hasOwnText: false,
  forceOcr: false,
  settings: null,
  ms: null,
  error: null,
  edited: null,
});

// ---------------------------------------------------------------------------
// The worker
// ---------------------------------------------------------------------------

let worker: Worker | null = null;
let loaded: { lang: LangId; quality: Quality; device: Device } | null = null;
let loadWaiter: { resolve: (d: Device) => void; reject: (e: Error) => void } | null = null;
type Pending = { resolve: (r: Extract<OcrResponse, { type: 'result' }>) => void; reject: (e: Error) => void; onProgress: (p: Progress) => void };
const pending = new Map<number, Pending>();
let nextId = 1;

function ensureWorker(): Worker {
  if (worker) return worker;
  const w = new Worker(new URL('./ocr.worker.ts', import.meta.url), { type: 'module' });
  w.onmessage = (e: MessageEvent<OcrResponse>) => {
    const m = e.data;
    if (m.type === 'download') set({ model: { phase: 'downloading', loaded: m.loaded, total: m.total } });
    else if (m.type === 'ready') {
      loaded = { lang: m.lang, quality: m.quality, device: m.device };
      set({ model: { phase: 'ready', device: m.device } });
      loadWaiter?.resolve(m.device);
      loadWaiter = null;
    } else if (m.type === 'progress') pending.get(m.id)?.onProgress(m.progress);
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
  w.onerror = (e) => terminate(new Error(e.message || 'The text reader stopped. The picture may be too large for this device.'));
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

let wanted: { lang: LangId; quality: Quality; preferGpu: boolean } = { lang: 'auto', quality: 'standard', preferGpu: true };

async function ensureModel(): Promise<boolean> {
  const { lang, quality, preferGpu } = wanted;
  if (loaded && loaded.lang === lang && loaded.quality === quality && (preferGpu || loaded.device === 'wasm')) return true;
  set({ model: { phase: 'loading' } });
  try {
    await new Promise<Device>((resolve, reject) => {
      loadWaiter = { resolve, reject };
      ensureWorker().postMessage({ type: 'load', lang, quality, preferGpu } satisfies OcrRequest);
    });
    return true;
  } catch (e) {
    set({ model: { phase: 'error', message: (e as Error).message } });
    return false;
  }
}

let reading: number | null = null;

function workerRead(image: ImageBitmap, onProgress: (p: Progress) => void): Promise<Extract<OcrResponse, { type: 'result' }>> {
  const id = nextId++;
  reading = id;
  return new Promise<Extract<OcrResponse, { type: 'result' }>>((resolve, reject) => {
    pending.set(id, { resolve, reject, onProgress });
    ensureWorker().postMessage({ type: 'read', id, image } satisfies OcrRequest, [image]);
  }).finally(() => {
    if (reading === id) reading = null;
  });
}

// ---------------------------------------------------------------------------
// Opening files
// ---------------------------------------------------------------------------

/** Largest picture read (pixels); bigger ones are scaled down, which keeps small text readable. */
const MAX_PIXELS = 16e6;

/** The picture as the browser shows it (turned as its camera said), at most MAX_PIXELS. */
export async function decodeImage(file: Blob & { name?: string }): Promise<ImageBitmap> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    // SVG and a few other formats only open as an <img>.
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      bitmap = await createImageBitmap(img);
    } catch {
      const name = file.name ?? '';
      const heic = /hei[cf]/i.test(file.type) || /\.hei[cf]$/i.test(name);
      const tiff = /tiff?/i.test(file.type) || /\.tiff?$/i.test(name);
      throw new Error(heic ? 'This browser can’t open HEIC photos. Try Safari, or save them as JPG first.' : tiff ? 'This browser can’t open TIFF files. Try Safari, or save them as PNG or PDF first.' : 'This image could not be opened.');
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  const px = bitmap.width * bitmap.height;
  if (px > MAX_PIXELS) {
    const k = Math.sqrt(MAX_PIXELS / px);
    const small = await createImageBitmap(bitmap, { resizeWidth: Math.round(bitmap.width * k), resizeHeight: Math.round(bitmap.height * k), resizeQuality: 'high' });
    bitmap.close();
    bitmap = small;
  }
  return bitmap;
}

const pdfModule = () => import('./pdfjs');

/** Open PDFs, by job. */
const docs = new Map<string, Promise<PDFDocumentProxy>>();
/** Passwords given, by job. */
const passwords = new Map<string, string>();

export function openDoc(job: Job): Promise<PDFDocumentProxy> {
  let d = docs.get(job.id);
  if (!d) {
    d = (async () => {
      const { openPdf } = await pdfModule();
      return openPdf(new Uint8Array(await job.file.arrayBuffer()), passwords.get(job.id));
    })();
    d.catch(() => docs.get(job.id) === d && docs.delete(job.id));
    docs.set(job.id, d);
  }
  return d;
}

export const passwordOf = (jobId: string) => passwords.get(jobId);

/** Pictures of PDF pages to show, by job, page and width. */
const previews = new Map<string, Promise<string>>();

/** A picture of a PDF page `width` pixels wide, to show (kept while the file is open). */
export function pagePreview(job: Job, index: number, width: number): Promise<string> {
  const key = `${job.id}:${index}:${width}`;
  let p = previews.get(key);
  if (!p) {
    p = (async () => {
      const [{ drawPage }, doc] = await Promise.all([pdfModule(), openDoc(job)]);
      const { bitmap } = await drawPage(doc, index, { width });
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
      bitmap.close();
      return URL.createObjectURL(await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 }));
    })();
    p.catch(() => previews.get(key) === p && previews.delete(key));
    previews.set(key, p);
  }
  return p;
}

function closeJob(job: Job) {
  if (job.url) URL.revokeObjectURL(job.url);
  for (const [key, p] of previews) {
    if (!key.startsWith(`${job.id}:`)) continue;
    previews.delete(key);
    void p.then((u) => URL.revokeObjectURL(u)).catch(() => {});
  }
  const d = docs.get(job.id);
  docs.delete(job.id);
  passwords.delete(job.id);
  void d?.then((doc) => doc.loadingTask.destroy()).catch(() => {});
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

let running = false;
let nextJob = 1;

function nextQueued(): { job: Job; page: PageState } | null {
  for (const job of state.jobs) {
    if (job.error || job.password) continue;
    const page = job.pages.find((p) => p.status === 'queued');
    if (page) return { job, page };
  }
  return null;
}

const stale = (p: PageState) => !!p.settings && (p.settings.lang !== wanted.lang || p.settings.quality !== wanted.quality);

/** Reads a picture with the models (loaded first if they aren't). Null when they couldn't load. */
async function ocr(jobId: string, index: number, image: () => Promise<ImageBitmap>): Promise<{ page: OcrPage; ms: number; settings: PageState['settings'] } | null> {
  if (!(await ensureModel())) return null;
  const settings = { lang: wanted.lang, quality: wanted.quality };
  const r = await workerRead(await image(), (progress) => patchPage(jobId, index, { progress }));
  return { page: r.page, ms: r.ms, settings };
}

async function readPage(job: Job, page: PageState): Promise<Partial<PageState> | null> {
  if (job.kind === 'image') {
    const r = await ocr(job.id, page.index, () => decodeImage(job.file));
    return r && { result: r.page, ms: r.ms, settings: r.settings, source: 'ocr' };
  }
  const pdf = await pdfModule();
  const doc = await openDoc(job);
  const pg = await doc.getPage(page.index + 1);
  const base = pg.getViewport({ scale: 1 });
  const viewport = pg.getViewport({ scale: pdf.readScale(base.width, base.height) });
  const started = performance.now();
  const own = await pdf.ownText(doc, page.index, viewport);
  if (own && !page.forceOcr) return { result: own, source: 'pdf', hasOwnText: true, transform: viewport.transform, settings: null, ms: performance.now() - started };
  let transform: number[] = viewport.transform;
  const r = await ocr(job.id, page.index, async () => {
    const drawn = await pdf.drawPage(doc, page.index, { scale: viewport.scale });
    transform = drawn.transform;
    return drawn.bitmap;
  });
  return r && { result: r.page, ms: r.ms, settings: r.settings, source: 'ocr', hasOwnText: !!own, transform };
}

async function pump() {
  if (running) return;
  running = true;
  try {
    for (;;) {
      const next = nextQueued();
      if (!next) break;
      const { job, page } = next;
      patchPage(job.id, page.index, { status: 'running', progress: null, error: null });
      try {
        const done = await readPage(job, page);
        if (!done) {
          // The models couldn't load: wait for "Try again".
          patchPage(job.id, page.index, { status: 'queued', progress: null });
          break;
        }
        const now = findJob(job.id)?.pages.find((p) => p.index === page.index);
        if (!now || now.status !== 'running') continue;
        const redo = !!done.settings && stale(done as PageState);
        patchPage(job.id, page.index, { ...done, status: redo ? 'queued' : 'done', progress: null, edited: null });
      } catch (e) {
        const j = findJob(job.id);
        if (!j) continue;
        const err = e as Error;
        if (err.name === 'NeedsPassword') {
          patchJob(job.id, (x) => ({ password: (err as Error & { wrong: boolean }).wrong ? 'wrong' : 'ask', pages: x.pages.map((p) => (p.status === 'running' ? { ...p, status: 'queued' } : p)) }));
          continue;
        }
        if (j.kind === 'pdf' && !(await docs.get(job.id)?.catch(() => null))) {
          // The file itself can't be opened: say so once, for the file.
          patchJob(job.id, (x) => ({ error: err.message, pages: x.pages.map((p) => ({ ...p, status: p.status === 'done' ? p.status : 'error', progress: null, error: err.message })) }));
          continue;
        }
        if (isRunning(job.id, page.index)) patchPage(job.id, page.index, { status: 'error', progress: null, error: err.message });
      }
    }
  } finally {
    running = false;
  }
}

const isRunning = (id: string, index: number) => findJob(id)?.pages.some((p) => p.index === index && p.status === 'running');

/** Applies the settings; pages read with another language or quality are read again. */
export function configure(lang: LangId, quality: Quality, preferGpu: boolean) {
  const changed = lang !== wanted.lang || quality !== wanted.quality;
  const gpuChanged = preferGpu !== wanted.preferGpu;
  wanted = { lang, quality, preferGpu };
  if (!changed && !gpuChanged) return;
  if (changed) set({ jobs: state.jobs.map((j) => ({ ...j, pages: j.pages.map((p) => ((p.status === 'done' && stale(p)) || (p.status === 'error' && !j.error) ? { ...p, status: 'queued', error: null } : p)) })) });
  void pump();
}

export function addFiles(files: File[]): string[] {
  const added: Job[] = [];
  for (const file of files) {
    const kind = fileKind(file) === 'pdf' ? 'pdf' : 'image';
    const job: Job = { id: `ocr${nextJob++}`, file, kind, url: kind === 'image' ? URL.createObjectURL(file) : null, pages: [newPage(0)], error: null, password: null };
    added.push(job);
  }
  set({ jobs: [...state.jobs, ...added], ...(state.selected ? {} : { selected: added[0]?.id ?? null, page: 0 }) });
  // PDFs get a page entry per page once they are open.
  for (const job of added.filter((j) => j.kind === 'pdf')) void countPages(job);
  void pump();
  return added.map((j) => j.id);
}

async function countPages(job: Job) {
  try {
    const doc = await openDoc(job);
    const j = findJob(job.id);
    if (!j || j.pages.length === doc.numPages) return;
    patchJob(job.id, (x) => ({ pages: [...x.pages, ...Array.from({ length: doc.numPages - x.pages.length }, (_, i) => newPage(x.pages.length + i))] }));
    void pump();
  } catch {
    /* reported when its first page is read */
  }
}

/** Opens a protected PDF with its password. */
export function unlock(id: string, password: string) {
  const job = findJob(id);
  if (!job) return;
  passwords.set(id, password);
  docs.delete(id);
  patchJob(id, { password: null });
  void countPages({ ...job, password: null });
  void pump();
}

export const select = (id: string, page = 0) => set({ selected: id, page });
export const showPage = (page: number) => set({ page });

export function removeJob(id: string) {
  const job = findJob(id);
  if (!job) return;
  if (job.pages.some((p) => p.status === 'running') && reading !== null) worker?.postMessage({ type: 'stop', id: reading } satisfies OcrRequest);
  closeJob(job);
  const jobs = state.jobs.filter((j) => j.id !== id);
  set({ jobs, ...(state.selected === id ? { selected: jobs[0]?.id ?? null, page: 0 } : {}) });
}

export function clearJobs() {
  if (reading !== null) worker?.postMessage({ type: 'stop', id: reading } satisfies OcrRequest);
  state.jobs.forEach(closeJob);
  set({ jobs: [], selected: null, page: 0 });
}

/** Reads again the pages of a file that failed or were stopped. */
export function retryJob(id: string) {
  const job = findJob(id);
  if (!job) return;
  if (job.error) {
    closeJob(job);
    patchJob(id, { error: null, url: job.kind === 'image' ? URL.createObjectURL(job.file) : null, pages: [newPage(0)] });
    if (job.kind === 'pdf') void countPages(job);
  } else patchJob(id, (j) => ({ pages: j.pages.map((p) => (p.status === 'error' ? { ...p, status: 'queued', error: null } : p)) }));
  void pump();
}

/** Reads the pages of a PDF from their pictures, also those that have text of their own. */
export function readOwnTextPages(id: string) {
  patchJob(id, (j) => ({ pages: j.pages.map((p) => (p.source === 'pdf' ? { ...p, status: 'queued', forceOcr: true, edited: null } : p)) }));
  void pump();
}

export function retryModel() {
  set({ model: { phase: 'idle' } });
  void pump();
}

/** Stops reading: the page being read and those waiting. */
export function stop() {
  if (reading !== null) worker?.postMessage({ type: 'stop', id: reading } satisfies OcrRequest);
  set({ jobs: state.jobs.map((j) => ({ ...j, pages: j.pages.map((p) => (p.status === 'queued' || p.status === 'running' ? { ...p, status: 'error', progress: null, error: 'Stopped.' } : p)) })) });
}

/** Text typed over a page's text (null puts back what was read). */
export const editPage = (id: string, index: number, text: string | null) => patchPage(id, index, { edited: text });

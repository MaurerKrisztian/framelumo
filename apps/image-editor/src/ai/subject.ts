/**
 * The subject of the open picture, as a mask the editor can use (Subject and Background masks,
 * Remove background). Found once per picture with on-device AI and kept as a picture asset, so
 * every mask made from it shares one run of the model.
 */
import { addAsset, assets, type Doc } from '../editor/doc';
import type { SegmentRequest, SegmentResponse } from './segment.worker';

export interface SubjectProgress {
  stage: 'download' | 'detect';
  /** 0–1 while downloading (when the size is known). */
  fraction?: number;
  device?: 'webgpu' | 'wasm';
}

/** Longest side the model gets; the mask is soft-edged and scaled up on the GPU. */
const MAX_SIDE = 2048;

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, { resolve: (m: { mask: Uint8Array; width: number; height: number }) => void; reject: (e: Error) => void }>();
let listener: ((p: SubjectProgress) => void) | null = null;
let device: 'webgpu' | 'wasm' | undefined;

function ensureWorker(): Worker {
  if (worker) return worker;
  const w = new Worker(new URL('./segment.worker.ts', import.meta.url), { type: 'module' });
  w.onmessage = (e: MessageEvent<SegmentResponse>) => {
    const m = e.data;
    if (m.type === 'download') listener?.({ stage: 'download', fraction: m.total ? m.loaded / m.total : undefined });
    else if (m.type === 'ready') {
      device = m.device;
      listener?.({ stage: 'detect', device });
    } else if (m.type === 'mask') {
      pending.get(m.id)?.resolve(m);
      pending.delete(m.id);
    } else if (m.type === 'error') {
      pending.get(m.id)?.reject(new Error(friendly(m.message)));
      pending.delete(m.id);
    }
  };
  w.onerror = (e) => {
    const err = new Error(e.message || 'The AI stopped. The picture may be too large for this device.');
    for (const p of pending.values()) p.reject(err);
    pending.clear();
    w.terminate();
    worker = null;
  };
  worker = w;
  return w;
}

function friendly(message: string): string {
  if (/fetch|network|Failed to load|404|403/i.test(message)) return 'The AI model couldn’t be downloaded. Check your internet connection and try again (it is needed once).';
  return `The AI couldn’t find the subject: ${message}`;
}

/** A test hook: development builds can stand in for the model (it can't be downloaded offline). */
type FakeSegment = (img: ImageBitmap) => Promise<{ mask: Uint8Array; width: number; height: number }>;
const fake = (): FakeSegment | undefined => (import.meta.env.DEV ? (globalThis as { __framelumoFakeSegment?: FakeSegment }).__framelumoFakeSegment : undefined);

async function runModel(img: ImageBitmap | HTMLCanvasElement): Promise<{ mask: Uint8Array; width: number; height: number }> {
  const s = Math.min(1, MAX_SIDE / Math.max(img.width, img.height));
  const bitmap = await createImageBitmap(img, { resizeWidth: Math.max(1, Math.round(img.width * s)), resizeHeight: Math.max(1, Math.round(img.height * s)), resizeQuality: 'high' });
  const stand = fake();
  if (stand) return stand(bitmap);
  const w = ensureWorker();
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    w.postMessage({ type: 'segment', id, bitmap } satisfies SegmentRequest, [bitmap]);
  });
}

/** Subject masks found so far, by the picture they belong to. */
const found = new Map<string, string>();
const running = new Map<string, Promise<string>>();

/** The subject mask asset of this picture if it was found before (no AI run). */
export function knownSubject(doc: Doc): string | null {
  const id = found.get(doc.source);
  return id && assets.has(id) ? id : null;
}

/**
 * The asset id of the picture's subject mask (white = subject), finding it the first time.
 * `onProgress` reports the model download and the detection.
 */
export function findSubject(doc: Doc, onProgress?: (p: SubjectProgress) => void): Promise<string> {
  const known = knownSubject(doc);
  if (known) return Promise.resolve(known);
  const source = doc.source;
  const img = assets.get(source);
  if (!img) return Promise.reject(new Error('The picture is no longer open.'));
  listener = onProgress ?? null;
  if (device) onProgress?.({ stage: 'detect', device });
  let job = running.get(source);
  if (!job) {
    job = (async () => {
      const { mask, width, height } = await runModel(img);
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d')!;
      const data = ctx.createImageData(width, height);
      for (let i = 0; i < mask.length; i++) {
        const v = mask[i];
        data.data[i * 4] = v;
        data.data[i * 4 + 1] = v;
        data.data[i * 4 + 2] = v;
        data.data[i * 4 + 3] = 255;
      }
      ctx.putImageData(data, 0, 0);
      const id = addAsset(canvas);
      found.set(source, id);
      return id;
    })().finally(() => running.delete(source));
    running.set(source, job);
  }
  return job;
}

/** Remembers a mask restored from a saved edit as the picture's subject. */
export function rememberSubject(source: string, maskAsset: string) {
  found.set(source, maskAsset);
}

/** Share of the picture the subject covers (0–1), from its mask: to warn when nothing was found. */
export function subjectCoverage(maskAsset: string): number {
  const img = assets.get(maskAsset);
  if (!img) return 0;
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0, 64, 64);
  const d = ctx.getImageData(0, 0, 64, 64).data;
  let sum = 0;
  for (let i = 0; i < d.length; i += 4) sum += d[i];
  return sum / (255 * 64 * 64);
}

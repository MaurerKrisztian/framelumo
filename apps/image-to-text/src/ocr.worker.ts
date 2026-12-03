/// <reference lib="webworker" />
/**
 * Reads the text in pictures on this device, with PaddleOCR's models in ONNX Runtime: text
 * detection and recognition on the graphics card when there is one (WebGPU), the two small
 * orientation classifiers and everything without a graphics card on the processor (WebAssembly).
 * The models are downloaded once and kept for offline use; pictures never leave the device.
 */
import * as ort from 'onnxruntime-web/webgpu';
// Bundle the ONNX Runtime binary with the app instead of loading it from a CDN.
import ortMjs from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url';
import ortWasm from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';
import { findGpu, GPU_POWER_PREFERENCE } from '@framelumo/media/gpu';
import { loadModel } from '@framelumo/media/models';
import { DET, DOC_ORIENTATION, LANGS, TEXTLINE, type LangId, type ModelFile, type Quality } from './engine/models';
import { readPage, type Models, type OcrPage, type Progress } from './engine/pipeline';
import type { Raster } from './engine/raster';
import { ctcLabels, parseCharacterDict } from './engine/rec';

ort.env.wasm.wasmPaths = { mjs: ortMjs, wasm: ortWasm };
ort.env.logLevel = 'error';
if (ort.env.webgpu) ort.env.webgpu.powerPreference = GPU_POWER_PREFERENCE;

export type Device = 'webgpu' | 'wasm';

export type OcrRequest =
  | { type: 'load'; lang: LangId; quality: Quality; preferGpu: boolean }
  /** Reads a picture (the worker closes the bitmap). */
  | { type: 'read'; id: number; image: ImageBitmap }
  | { type: 'stop'; id: number };

export type OcrResponse =
  | { type: 'download'; loaded: number; total: number }
  | { type: 'ready'; lang: LangId; quality: Quality; device: Device }
  | { type: 'progress'; id: number; progress: Progress }
  | { type: 'result'; id: number; page: OcrPage; ms: number }
  | { type: 'error'; id?: number; message: string };

const scope = self as unknown as DedicatedWorkerGlobalScope;
const post = (m: OcrResponse) => scope.postMessage(m);

/** Longest side pictures are resized to for finding text. */
const DET_MAX_SIDE = 2560;

interface Loaded {
  lang: LangId;
  quality: Quality;
  device: Device;
  det: ort.InferenceSession;
  rec: ort.InferenceSession;
  textline: ort.InferenceSession;
  doc: ort.InferenceSession;
  labels: string[];
  rtl: boolean;
}

let current: Loaded | null = null;
/** Sessions by device and model, so changing the language only loads the new text model. */
const sessions = new Map<string, Promise<ort.InferenceSession>>();

// Download progress over all the files a language needs.
const downloads = new Map<string, { loaded: number; total: number }>();
function reportDownload() {
  let loaded = 0;
  let total = 0;
  for (const d of downloads.values()) {
    loaded += d.loaded;
    total += d.total;
  }
  post({ type: 'download', loaded, total });
}

async function fetchFile(url: string, mb: number): Promise<Uint8Array<ArrayBuffer>> {
  let reported = false;
  const bytes = await loadModel(url, {
    onProgress: (loaded, total) => {
      downloads.set(url, { loaded, total: total || mb * 1e6 });
      reported = true;
      reportDownload();
    },
  });
  if (reported) {
    downloads.set(url, { loaded: bytes.length, total: bytes.length });
    reportDownload();
  }
  return bytes;
}

/**
 * Sessions are created one at a time (the files still download together): ONNX Runtime sets up its
 * WebAssembly runtime with the first session, and a WebGPU and a WebAssembly session started at
 * once both try to, which fails ("multiple calls to initWasm()").
 */
let creating: Promise<unknown> = Promise.resolve();
function createSession(bytes: Uint8Array<ArrayBuffer>, device: Device): Promise<ort.InferenceSession> {
  const next = creating.then(() => ort.InferenceSession.create(bytes, { executionProviders: [device], graphOptimizationLevel: 'all', logSeverityLevel: 3 }));
  creating = next.catch(() => {});
  return next;
}

function session(file: ModelFile, device: Device): Promise<ort.InferenceSession> {
  const key = `${device} ${file.url}`;
  let s = sessions.get(key);
  if (!s) {
    s = fetchFile(file.url, file.mb).then((bytes) => createSession(bytes, device));
    s.catch(() => sessions.get(key) === s && sessions.delete(key));
    sessions.set(key, s);
  }
  return s;
}

/** Releases the sessions the current setup doesn't use (another language's text model). */
async function releaseUnused(keep: Loaded) {
  const used = new Set([keep.det, keep.rec, keep.textline, keep.doc]);
  for (const [key, s] of sessions) {
    const sess = await s.catch(() => null);
    if (sess && used.has(sess)) continue;
    sessions.delete(key);
    await sess?.release().catch(() => {});
  }
}

async function setUp(lang: LangId, quality: Quality, device: Device): Promise<Loaded> {
  const rec = LANGS[lang].rec[quality];
  downloads.clear();
  const [det, recSession, textline, doc, config] = await Promise.all([
    session(DET[quality], device),
    session(rec, device),
    // The classifiers are tiny: on the processor they cost a few milliseconds and no copies to the graphics card.
    session(TEXTLINE, 'wasm'),
    session(DOC_ORIENTATION, 'wasm'),
    fetchFile(rec.config, 0.05),
  ]);
  const labels = ctcLabels(parseCharacterDict(new TextDecoder().decode(config)));
  return { lang, quality, device, det, rec: recSession, textline, doc, labels, rtl: !!LANGS[lang].rtl };
}

async function load(lang: LangId, quality: Quality, preferGpu: boolean) {
  if (current && current.lang === lang && current.quality === quality && (preferGpu || current.device === 'wasm')) {
    post({ type: 'ready', lang, quality, device: current.device });
    return;
  }
  let next: Loaded | null = null;
  if (preferGpu && (await findGpu())) {
    try {
      next = await setUp(lang, quality, 'webgpu');
    } catch (e) {
      if (e instanceof Error && /download/i.test(e.message)) throw e;
      console.warn('[ocr] WebGPU failed, using WebAssembly', e);
    }
  }
  next ??= await setUp(lang, quality, 'wasm');
  current = next;
  await releaseUnused(next);
  post({ type: 'ready', lang, quality, device: next.device });
}

/** After the graphics card failed while reading: the same models on the processor. */
async function fallBack(): Promise<Loaded> {
  const c = current!;
  const next = await setUp(c.lang, c.quality, 'wasm');
  current = next;
  await releaseUnused(next);
  post({ type: 'ready', lang: next.lang, quality: next.quality, device: 'wasm' });
  return next;
}

async function run(s: ort.InferenceSession, input: Float32Array<ArrayBuffer>, dims: number[]): Promise<ort.Tensor> {
  const out = await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', input, dims) });
  return out[s.outputNames[0]];
}

function models(c: Loaded): Models {
  return {
    det: async (input, w, h) => (await run(c.det, input, [1, 3, h, w])).data as Float32Array,
    rec: async (input, n, w) => {
      const t = await run(c.rec, input, [n, 3, 48, w]);
      return { data: t.data as Float32Array, steps: t.dims[1], classes: t.dims[2] };
    },
    textline: async (input, n) => (await run(c.textline, input, [n, 3, 80, 160])).data as Float32Array,
    docOrientation: async (input) => (await run(c.doc, input, [1, 3, 224, 224])).data as Float32Array,
  };
}

const stops = new Map<number, AbortController>();

/**
 * The picture's pixels. A transparent picture (text on nothing) is put on a background the text
 * stands out from: white under dark text, black under light text.
 */
function toRaster(image: ImageBitmap): Raster {
  const { width, height } = image;
  const ctx = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(image, 0, 0);
  image.close();
  const data = ctx.getImageData(0, 0, width, height).data;
  let clear = 0;
  let light = 0;
  let solid = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 250) clear++;
    if (data[i + 3] > 128) {
      solid++;
      if (data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114 > 140) light++;
    }
  }
  if (clear) {
    const bg = solid && light > solid / 2 ? 0 : 255;
    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3] / 255;
      data[i] = data[i] * a + bg * (1 - a);
      data[i + 1] = data[i + 1] * a + bg * (1 - a);
      data[i + 2] = data[i + 2] * a + bg * (1 - a);
      data[i + 3] = 255;
    }
  }
  return { width, height, data };
}

async function read(id: number, image: ImageBitmap) {
  if (!current) {
    image.close();
    throw new Error('The text models are not loaded.');
  }
  const stop = stops.get(id) ?? new AbortController();
  stops.set(id, stop);
  const started = performance.now();
  const raster = toRaster(image);
  const attempt = (c: Loaded) =>
    readPage(raster, models(c), {
      det: DET[c.quality].options,
      maxSide: DET_MAX_SIDE,
      labels: c.labels,
      rtl: c.rtl,
      batch: c.device === 'webgpu' ? 16 : 8,
      onProgress: (progress) => post({ type: 'progress', id, progress }),
      signal: stop.signal,
    });
  try {
    let page: OcrPage;
    try {
      page = await attempt(current);
    } catch (e) {
      if (current.device !== 'webgpu' || (e as Error)?.name === 'AbortError') throw e;
      // Some graphics cards and drivers fail while running (often out of memory): carry on with the processor.
      console.warn('[ocr] WebGPU failed while reading, retrying with WebAssembly', e);
      page = await attempt(await fallBack());
    }
    post({ type: 'result', id, page, ms: performance.now() - started });
  } finally {
    stops.delete(id);
  }
}

// One request at a time, in order: sessions aren't re-entrant. Stopping is answered at once.
let queue: Promise<void> = Promise.resolve();

scope.onmessage = (e: MessageEvent<OcrRequest>) => {
  const msg = e.data;
  if (msg.type === 'stop') {
    const c = stops.get(msg.id) ?? new AbortController();
    c.abort();
    stops.set(msg.id, c);
    return;
  }
  queue = queue.then(async () => {
    try {
      if (msg.type === 'load') await load(msg.lang, msg.quality, msg.preferGpu);
      else await read(msg.id, msg.image);
    } catch (err) {
      const stopped = (err as Error)?.name === 'AbortError';
      post({ type: 'error', id: msg.type === 'read' ? msg.id : undefined, message: stopped ? 'Stopped.' : String((err as Error)?.message ?? err) });
    }
  });
};

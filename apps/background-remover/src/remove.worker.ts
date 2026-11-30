/// <reference lib="webworker" />
/**
 * Background-removal worker: runs a segmentation model with Transformers.js on this device
 * (WebGPU when available, WebAssembly otherwise) and returns the subject mask at the image's own
 * resolution. Only the model weights are downloaded (once, then cached); images never leave.
 */
import { env, pipeline, RawImage, type ProgressInfo } from '@huggingface/transformers';
// Bundle the ONNX Runtime binary with the app instead of loading it from a CDN.
import ortMjs from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url';
import ortWasm from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';
import { MODELS, type Device, type ModelId } from './models';

env.allowLocalModels = false;
env.backends.onnx.wasm!.wasmPaths = { mjs: ortMjs, wasm: ortWasm };

export type RemoveRequest =
  | { type: 'load'; model: ModelId; preferGpu: boolean }
  | { type: 'segment'; id: number; bitmap: ImageBitmap };

export type RemoveResponse =
  | { type: 'download'; loaded: number; total: number }
  | { type: 'ready'; device: Device }
  | { type: 'mask'; id: number; mask: Uint8Array; width: number; height: number; ms: number }
  | { type: 'error'; id?: number; message: string };

const scope = self as unknown as DedicatedWorkerGlobalScope;
const post = (m: RemoveResponse, transfer: Transferable[] = []) => scope.postMessage(m, transfer);

type Segmenter = (image: RawImage) => Promise<RawImage | RawImage[]>;

let segmenter: (Segmenter & { dispose?: () => Promise<void> }) | null = null;
let loaded: { model: ModelId; device: Device } | null = null;

async function gpuInfo(): Promise<{ ok: boolean; f16: boolean }> {
  try {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<{ features: Set<string> } | null> } }).gpu;
    const adapter = gpu ? await gpu.requestAdapter() : null;
    return { ok: !!adapter, f16: !!adapter?.features.has('shader-f16') };
  } catch {
    return { ok: false, f16: false };
  }
}

async function create(model: ModelId, device: Device, f16: boolean) {
  const info = MODELS[model];
  const dtype = device === 'webgpu' ? (info.gpu.dtype === 'fp16' && f16 ? 'fp16' : 'fp32') : info.cpu.dtype;
  const p = await pipeline('background-removal', info.repo, {
    device,
    dtype: dtype as never,
    progress_callback: (e: ProgressInfo) => {
      if (e.status === 'progress_total') post({ type: 'download', loaded: e.loaded, total: e.total });
    },
  });
  return p as unknown as Segmenter & { dispose?: () => Promise<void> };
}

async function load(model: ModelId, preferGpu: boolean) {
  if (segmenter && loaded?.model === model && (preferGpu || loaded.device === 'wasm')) {
    post({ type: 'ready', device: loaded.device });
    return;
  }
  await segmenter?.dispose?.();
  segmenter = null;
  loaded = null;
  const gpu = preferGpu ? await gpuInfo() : { ok: false, f16: false };
  if (gpu.ok) {
    try {
      segmenter = await create(model, 'webgpu', gpu.f16);
      loaded = { model, device: 'webgpu' };
      post({ type: 'ready', device: 'webgpu' });
      return;
    } catch (e) {
      console.warn('[bg] WebGPU failed, using WebAssembly', e);
    }
  }
  segmenter = await create(model, 'wasm', false);
  loaded = { model, device: 'wasm' };
  post({ type: 'ready', device: 'wasm' });
}

/** The alpha channel of the cut-out image: 0 = background, 255 = subject. */
function alphaOf(img: RawImage): Uint8Array {
  const n = img.width * img.height;
  const out = new Uint8Array(n);
  const data = img.data as Uint8Array | Uint8ClampedArray;
  if (img.channels === 4) for (let i = 0; i < n; i++) out[i] = data[i * 4 + 3];
  else if (img.channels === 1) out.set(data.subarray(0, n));
  else throw new Error(`Unexpected mask with ${img.channels} channels`);
  return out;
}

/** Pixels of a (correctly oriented) bitmap as a Transformers.js image. */
function toRawImage(bitmap: ImageBitmap): RawImage {
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas 2D is not available.');
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return new RawImage(data, width, height, 4);
}

async function segment(id: number, bitmap: ImageBitmap) {
  if (!segmenter || !loaded) throw new Error('Model not loaded');
  const started = performance.now();
  const image = toRawImage(bitmap);
  let out: RawImage | RawImage[];
  try {
    out = await segmenter(image);
  } catch (e) {
    if (loaded.device !== 'webgpu') throw e;
    // Some GPUs/drivers fail at inference time: retry on the CPU.
    console.warn('[bg] WebGPU inference failed, retrying with WebAssembly', e);
    const model = loaded.model;
    await segmenter.dispose?.();
    segmenter = await create(model, 'wasm', false);
    loaded = { model, device: 'wasm' };
    post({ type: 'ready', device: 'wasm' });
    out = await segmenter(image);
  }
  const result = Array.isArray(out) ? out[0] : out;
  const mask = alphaOf(result);
  post({ type: 'mask', id, mask, width: result.width, height: result.height, ms: performance.now() - started }, [mask.buffer]);
}

scope.onmessage = async (e: MessageEvent<RemoveRequest>) => {
  const msg = e.data;
  try {
    if (msg.type === 'load') await load(msg.model, msg.preferGpu);
    else if (msg.type === 'segment') await segment(msg.id, msg.bitmap);
  } catch (err) {
    post({ type: 'error', id: msg.type === 'segment' ? msg.id : undefined, message: String((err as Error)?.message ?? err) });
  }
};

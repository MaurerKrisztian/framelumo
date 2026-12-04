/// <reference lib="webworker" />
/**
 * Finds the main subject of a picture (people, pets, products, objects) with a segmentation model
 * run by Transformers.js on this device: on the graphics card (WebGPU) when there is one, else on
 * the processor (WebAssembly). Only the model is downloaded, once (it is the Background Remover's
 * "Everything" model, so it is shared with that tool's cache); pictures never leave the device.
 */
import { env, pipeline, RawImage, type ProgressInfo } from '@huggingface/transformers';
// Bundle the ONNX Runtime binary with the app instead of loading it from a CDN.
import ortMjs from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url';
import ortWasm from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';
import { findGpu, GPU_POWER_PREFERENCE } from '@framelumo/media/gpu';
import { SUBJECT_MODEL } from './model';

env.allowLocalModels = false;
env.backends.onnx.wasm!.wasmPaths = { mjs: ortMjs, wasm: ortWasm };
if (env.backends.onnx.webgpu) env.backends.onnx.webgpu.powerPreference = GPU_POWER_PREFERENCE;

export type SegmentRequest = { type: 'segment'; id: number; bitmap: ImageBitmap };

export type SegmentResponse =
  | { type: 'download'; loaded: number; total: number }
  | { type: 'ready'; device: 'webgpu' | 'wasm' }
  | { type: 'mask'; id: number; mask: Uint8Array; width: number; height: number }
  | { type: 'error'; id: number; message: string };

const scope = self as unknown as DedicatedWorkerGlobalScope;
const post = (m: SegmentResponse, transfer: Transferable[] = []) => scope.postMessage(m, transfer);

type Segmenter = ((image: RawImage) => Promise<RawImage | RawImage[]>) & { dispose?: () => Promise<void> };

let segmenter: Segmenter | null = null;
let device: 'webgpu' | 'wasm' | null = null;

async function create(d: 'webgpu' | 'wasm', f16: boolean): Promise<Segmenter> {
  const dtype = d === 'webgpu' ? (f16 ? 'fp16' : 'fp32') : SUBJECT_MODEL.cpuDtype;
  const p = await pipeline('background-removal', SUBJECT_MODEL.repo, {
    device: d,
    dtype: dtype as never,
    progress_callback: (e: ProgressInfo) => {
      if (e.status === 'progress_total') post({ type: 'download', loaded: e.loaded, total: e.total });
    },
  });
  return p as unknown as Segmenter;
}

async function load(): Promise<Segmenter> {
  if (segmenter) return segmenter;
  const gpu = await findGpu();
  if (gpu) {
    try {
      segmenter = await create('webgpu', !!gpu.f16);
      device = 'webgpu';
      post({ type: 'ready', device });
      return segmenter;
    } catch (e) {
      console.warn('[editor] WebGPU failed, using WebAssembly', e);
    }
  }
  segmenter = await create('wasm', false);
  device = 'wasm';
  post({ type: 'ready', device });
  return segmenter;
}

function toRawImage(bitmap: ImageBitmap): RawImage {
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas 2D is not available.');
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return new RawImage(data, width, height, 4);
}

/** The cut-out's alpha: 0 = background, 255 = subject. */
function alphaOf(img: RawImage): Uint8Array {
  const n = img.width * img.height;
  const out = new Uint8Array(n);
  const data = img.data as Uint8Array | Uint8ClampedArray;
  if (img.channels === 4) for (let i = 0; i < n; i++) out[i] = data[i * 4 + 3];
  else if (img.channels === 1) out.set(data.subarray(0, n));
  else throw new Error(`Unexpected mask with ${img.channels} channels`);
  return out;
}

async function segment(id: number, bitmap: ImageBitmap) {
  const image = toRawImage(bitmap);
  let run = await load();
  let out: RawImage | RawImage[];
  try {
    out = await run(image);
  } catch (e) {
    if (device !== 'webgpu') throw e;
    // Some GPUs fail at inference time: retry on the processor.
    console.warn('[editor] WebGPU inference failed, retrying with WebAssembly', e);
    await segmenter?.dispose?.();
    segmenter = run = await create('wasm', false);
    device = 'wasm';
    post({ type: 'ready', device });
    out = await run(image);
  }
  const result = Array.isArray(out) ? out[0] : out;
  const mask = alphaOf(result);
  post({ type: 'mask', id, mask, width: result.width, height: result.height }, [mask.buffer]);
}

scope.onmessage = async (e: MessageEvent<SegmentRequest>) => {
  const msg = e.data;
  try {
    await segment(msg.id, msg.bitmap);
  } catch (err) {
    post({ type: 'error', id: msg.id, message: String((err as Error)?.message ?? err) });
  }
};

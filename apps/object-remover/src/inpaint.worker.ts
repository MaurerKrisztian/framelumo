/// <reference lib="webworker" />
/**
 * Fills in painted-over areas with LaMa running on this device (ONNX Runtime: WebGPU when there is
 * a graphics card, WebAssembly otherwise). The page sends a 512×512 crop and its mask; only the
 * model is downloaded (once), pictures never leave the device.
 */
import * as ort from 'onnxruntime-web/webgpu';
// Bundle the ONNX Runtime binary with the app instead of loading it from a CDN.
import ortMjs from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url';
import ortWasm from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';
import { findGpu, GPU_POWER_PREFERENCE } from '@framelumo/media/gpu';
import { loadModel } from '@framelumo/media/models';
import { MODEL, type Device } from './model';

ort.env.wasm.wasmPaths = { mjs: ortMjs, wasm: ortWasm };
if (ort.env.webgpu) ort.env.webgpu.powerPreference = GPU_POWER_PREFERENCE;

export type InpaintRequest =
  | { type: 'load'; preferGpu: boolean }
  | { type: 'inpaint'; id: number; image: Float32Array<ArrayBuffer>; mask: Float32Array<ArrayBuffer> };

export type InpaintResponse =
  | { type: 'download'; loaded: number; total: number }
  | { type: 'loading' }
  | { type: 'ready'; device: Device }
  | { type: 'result'; id: number; image: Float32Array; ms: number }
  | { type: 'error'; id?: number; message: string };

const scope = self as unknown as DedicatedWorkerGlobalScope;
const post = (m: InpaintResponse, transfer: Transferable[] = []) => scope.postMessage(m, transfer);

let current: { session: ort.InferenceSession; device: Device } | null = null;
let bytes: Uint8Array<ArrayBuffer> | null = null;

async function create(device: Device) {
  bytes ??= await loadModel(MODEL.url, { onProgress: (loaded, total) => post({ type: 'download', loaded, total: total || MODEL.bytes }) });
  post({ type: 'loading' });
  // The int4/int8 weights are turned back into fp32 once, when the session is made.
  return ort.InferenceSession.create(bytes, { executionProviders: [device], graphOptimizationLevel: 'all', extra: { session: { disable_quant_qdq: '1' } } });
}

async function load(preferGpu: boolean) {
  if (current && (preferGpu || current.device === 'wasm')) {
    post({ type: 'ready', device: current.device });
    return;
  }
  await current?.session.release().catch(() => {});
  current = null;
  if (preferGpu && (await findGpu())) {
    try {
      current = { session: await create('webgpu'), device: 'webgpu' };
      post({ type: 'ready', device: 'webgpu' });
      return;
    } catch (e) {
      console.warn('[eraser] WebGPU failed, using WebAssembly', e);
    }
  }
  current = { session: await create('wasm'), device: 'wasm' };
  post({ type: 'ready', device: 'wasm' });
}

async function inpaint(id: number, image: Float32Array<ArrayBuffer>, mask: Float32Array<ArrayBuffer>) {
  if (!current) throw new Error('The model is not loaded.');
  const started = performance.now();
  const S = MODEL.size;
  const feeds = { image: new ort.Tensor('float32', image, [1, 3, S, S]), mask: new ort.Tensor('float32', mask, [1, 1, S, S]) };
  let out: Float32Array;
  try {
    out = (await current.session.run(feeds)).output.data as Float32Array;
  } catch (e) {
    if (current.device !== 'webgpu') throw e;
    console.warn('[eraser] WebGPU inference failed, retrying with WebAssembly', e);
    await current.session.release().catch(() => {});
    current = { session: await create('wasm'), device: 'wasm' };
    post({ type: 'ready', device: 'wasm' });
    out = (await current.session.run(feeds)).output.data as Float32Array;
  }
  const copy = out.slice();
  post({ type: 'result', id, image: copy, ms: performance.now() - started }, [copy.buffer]);
}

// One request at a time, in order.
let queue: Promise<void> = Promise.resolve();

scope.onmessage = (e: MessageEvent<InpaintRequest>) => {
  const msg = e.data;
  queue = queue.then(async () => {
    try {
      if (msg.type === 'load') await load(msg.preferGpu);
      else await inpaint(msg.id, msg.image, msg.mask);
    } catch (err) {
      post({ type: 'error', id: msg.type === 'inpaint' ? msg.id : undefined, message: String((err as Error)?.message ?? err) });
    }
  });
};

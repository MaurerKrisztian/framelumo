/// <reference lib="webworker" />
/**
 * Speech-to-text worker: runs Whisper (ONNX) with Transformers.js entirely on this device.
 * WebGPU is used when available, otherwise WebAssembly on the CPU. Only the model weights are
 * downloaded (once, then cached by the browser); audio never leaves the device.
 */
import { env, pipeline, type AutomaticSpeechRecognitionPipeline, type ProgressInfo } from '@huggingface/transformers';
// Bundle the ONNX Runtime binary with the app instead of loading it from a CDN.
import ortMjs from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url';
import ortWasm from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';

env.allowLocalModels = false;
env.backends.onnx.wasm!.wasmPaths = { mjs: ortMjs, wasm: ortWasm };

export type WhisperDevice = 'webgpu' | 'wasm';

export type WhisperRequest =
  | { type: 'load'; model: string; preferGpu: boolean }
  | { type: 'transcribe'; id: number; audio: Float32Array; language: string | null; task: 'transcribe' | 'translate' };

export type WhisperResponse =
  | { type: 'download'; loaded: number; total: number }
  | { type: 'ready'; device: WhisperDevice }
  | { type: 'result'; id: number; words: { text: string; start: number; end: number }[] }
  | { type: 'error'; id?: number; message: string };

const scope = self as unknown as DedicatedWorkerGlobalScope;
const post = (m: WhisperResponse) => scope.postMessage(m);

let asr: AutomaticSpeechRecognitionPipeline | null = null;
let loaded: { model: string; device: WhisperDevice } | null = null;

async function gpuInfo(): Promise<{ ok: boolean; f16: boolean }> {
  try {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<{ features: Set<string> } | null> } }).gpu;
    const adapter = gpu ? await gpu.requestAdapter() : null;
    return { ok: !!adapter, f16: !!adapter?.features.has('shader-f16') };
  } catch {
    return { ok: false, f16: false };
  }
}

async function create(model: string, device: WhisperDevice, f16: boolean): Promise<AutomaticSpeechRecognitionPipeline> {
  const dtype =
    device === 'webgpu'
      ? f16
        ? { encoder_model: 'fp16', decoder_model_merged: 'q4f16' }
        : { encoder_model: 'fp32', decoder_model_merged: 'q4' }
      : { encoder_model: 'q8', decoder_model_merged: 'q8' };
  const p = await pipeline('automatic-speech-recognition', model, {
    device,
    dtype: dtype as never,
    progress_callback: (info: ProgressInfo) => {
      if (info.status === 'progress_total') post({ type: 'download', loaded: info.loaded, total: info.total });
    },
  });
  return p as AutomaticSpeechRecognitionPipeline;
}

async function load(model: string, preferGpu: boolean) {
  if (asr && loaded?.model === model) {
    post({ type: 'ready', device: loaded.device });
    return;
  }
  await asr?.dispose?.();
  asr = null;
  const gpu = preferGpu ? await gpuInfo() : { ok: false, f16: false };
  if (gpu.ok) {
    try {
      asr = await create(model, 'webgpu', gpu.f16);
      loaded = { model, device: 'webgpu' };
      post({ type: 'ready', device: 'webgpu' });
      return;
    } catch (e) {
      console.warn('[whisper] WebGPU failed, using WebAssembly', e);
    }
  }
  asr = await create(model, 'wasm', false);
  loaded = { model, device: 'wasm' };
  post({ type: 'ready', device: 'wasm' });
}

async function transcribe(id: number, audio: Float32Array, language: string | null, task: 'transcribe' | 'translate') {
  if (!asr || !loaded) throw new Error('Model not loaded');
  const run = () =>
    asr!(audio, {
      return_timestamps: 'word',
      ...(language ? { language } : {}),
      task,
    });
  let out;
  try {
    out = await run();
  } catch (e) {
    if (loaded.device !== 'webgpu') throw e;
    // Some GPUs/drivers fail at inference time: retry on the CPU.
    console.warn('[whisper] WebGPU inference failed, retrying with WebAssembly', e);
    const model = loaded.model;
    await asr.dispose?.();
    asr = await create(model, 'wasm', false);
    loaded = { model, device: 'wasm' };
    post({ type: 'ready', device: 'wasm' });
    out = await run();
  }
  const result = (Array.isArray(out) ? out[0] : out) as { text: string; chunks?: { text: string; timestamp: [number, number | null] }[] };
  const words = (result.chunks ?? []).map((c) => ({
    text: c.text,
    start: c.timestamp[0] ?? 0,
    end: c.timestamp[1] ?? c.timestamp[0] ?? 0,
  }));
  post({ type: 'result', id, words });
}

scope.onmessage = async (e: MessageEvent<WhisperRequest>) => {
  const msg = e.data;
  try {
    if (msg.type === 'load') await load(msg.model, msg.preferGpu);
    else if (msg.type === 'transcribe') await transcribe(msg.id, msg.audio, msg.language, msg.task);
  } catch (err) {
    post({ type: 'error', id: msg.type === 'transcribe' ? msg.id : undefined, message: String((err as Error)?.message ?? err) });
  }
};

/// <reference lib="webworker" />
/**
 * Upscales pictures with Real-ESRGAN on this device (ONNX Runtime: WebGPU when there is a graphics
 * card, WebAssembly otherwise). The picture is processed in tiles with a margin of context around
 * each, so any size works and no seams show; transparency is scaled separately and put back. Only
 * the model is downloaded (once); pictures never leave the device.
 */
import * as ort from 'onnxruntime-web/webgpu';
// Bundle the ONNX Runtime binary with the app instead of loading it from a CDN.
import ortMjs from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url';
import ortWasm from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';
import { findGpu, GPU_POWER_PREFERENCE } from '@framelumo/media/gpu';
import { loadModel } from '@framelumo/media/models';
import { MAX_OUTPUT_PIXELS, MODELS, type Device, type ModelId, type Scale } from './models';

ort.env.wasm.wasmPaths = { mjs: ortMjs, wasm: ortWasm };
if (ort.env.webgpu) ort.env.webgpu.powerPreference = GPU_POWER_PREFERENCE;

export type UpscaleRequest =
  | { type: 'load'; model: ModelId; preferGpu: boolean }
  | { type: 'upscale'; id: number; bitmap: ImageBitmap; scale: Scale };

export type UpscaleResponse =
  | { type: 'download'; loaded: number; total: number }
  | { type: 'ready'; model: ModelId; device: Device }
  | { type: 'progress'; id: number; done: number; total: number }
  | { type: 'result'; id: number; png: Blob; width: number; height: number; ms: number }
  | { type: 'error'; id?: number; message: string };

const scope = self as unknown as DedicatedWorkerGlobalScope;
const post = (m: UpscaleResponse) => scope.postMessage(m);

/** Pixels of context around each tile (Real-ESRGAN uses 10). */
const PAD = 12;
const FACTOR = 4;

let current: { model: ModelId; device: Device; session: ort.InferenceSession } | null = null;

async function create(model: ModelId, device: Device) {
  const bytes = await loadModel(MODELS[model].url, { onProgress: (loaded, total) => post({ type: 'download', loaded, total: total || MODELS[model].mb * 1e6 }) });
  return ort.InferenceSession.create(bytes, { executionProviders: [device], graphOptimizationLevel: 'all' });
}

async function load(model: ModelId, preferGpu: boolean) {
  if (current && current.model === model && (preferGpu || current.device === 'wasm')) {
    post({ type: 'ready', model, device: current.device });
    return;
  }
  await current?.session.release().catch(() => {});
  current = null;
  if (preferGpu && (await findGpu())) {
    try {
      current = { model, device: 'webgpu', session: await create(model, 'webgpu') };
      post({ type: 'ready', model, device: 'webgpu' });
      return;
    } catch (e) {
      console.warn('[upscale] WebGPU failed, using WebAssembly', e);
    }
  }
  current = { model, device: 'wasm', session: await create(model, 'wasm') };
  post({ type: 'ready', model, device: 'wasm' });
}

async function infer(input: Float32Array<ArrayBuffer>, w: number, h: number): Promise<Float32Array> {
  const c = current!;
  const run = async () => {
    const out = await c.session.run({ [c.session.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, h, w]) });
    return out[c.session.outputNames[0]].data as Float32Array;
  };
  try {
    return await run();
  } catch (e) {
    if (c.device !== 'webgpu') throw e;
    // Some GPUs and drivers fail at run time (often out of memory): carry on with the processor.
    console.warn('[upscale] WebGPU inference failed, retrying with WebAssembly', e);
    await c.session.release().catch(() => {});
    current = { model: c.model, device: 'wasm', session: await create(c.model, 'wasm') };
    post({ type: 'ready', model: c.model, device: 'wasm' });
    return infer(input, w, h);
  }
}

const clamp255 = (v: number) => (v <= 0 ? 0 : v >= 1 ? 255 : Math.round(v * 255));

async function upscale(id: number, bitmap: ImageBitmap, scale: Scale) {
  if (!current) throw new Error('The model is not loaded.');
  const started = performance.now();
  const W = bitmap.width;
  const H = bitmap.height;
  const OW = W * scale;
  const OH = H * scale;
  if (OW * OH > MAX_OUTPUT_PIXELS) throw new Error(`The result would be ${OW}×${OH} pixels, too large for the browser. Choose 2× or a smaller picture.`);

  const src = new OffscreenCanvas(W, H).getContext('2d', { willReadFrequently: true })!;
  src.drawImage(bitmap, 0, 0);
  bitmap.close();
  const pixels = src.getImageData(0, 0, W, H).data;
  let transparent = false;
  for (let i = 3; i < pixels.length; i += 4) {
    if (pixels[i] < 255) {
      transparent = true;
      break;
    }
  }

  const out = new Uint8ClampedArray(OW * OH * 4);
  const tile = Math.max(32, Math.min(MODELS[current.model].tile[current.device], Math.max(W, H)));
  const cols = Math.ceil(W / tile);
  const rows = Math.ceil(H / tile);
  const total = cols * rows;
  let done = 0;
  post({ type: 'progress', id, done, total });

  for (let ty = 0; ty < rows; ty++) {
    for (let tx = 0; tx < cols; tx++) {
      // The tile, and the input around it with up to PAD pixels of context on each side.
      const x0 = tx * tile;
      const y0 = ty * tile;
      const x1 = Math.min(W, x0 + tile);
      const y1 = Math.min(H, y0 + tile);
      const ix0 = Math.max(0, x0 - PAD);
      const iy0 = Math.max(0, y0 - PAD);
      const ix1 = Math.min(W, x1 + PAD);
      const iy1 = Math.min(H, y1 + PAD);
      const iw = ix1 - ix0;
      const ih = iy1 - iy0;
      const plane = iw * ih;
      const input = new Float32Array(3 * plane);
      for (let y = 0; y < ih; y++) {
        for (let x = 0; x < iw; x++) {
          const p = ((iy0 + y) * W + ix0 + x) * 4;
          const q = y * iw + x;
          input[q] = pixels[p] / 255;
          input[plane + q] = pixels[p + 1] / 255;
          input[2 * plane + q] = pixels[p + 2] / 255;
        }
      }
      const res = await infer(input, iw, ih);
      const rw = iw * FACTOR;
      const rplane = rw * ih * FACTOR;
      // Copy the tile (without its context) into the result; 2× averages each 2×2 block.
      const step = FACTOR / scale;
      const ox0 = (x0 - ix0) * FACTOR;
      const oy0 = (y0 - iy0) * FACTOR;
      const tw = (x1 - x0) * scale;
      const th = (y1 - y0) * scale;
      for (let y = 0; y < th; y++) {
        for (let x = 0; x < tw; x++) {
          let r = 0;
          let g = 0;
          let b = 0;
          for (let dy = 0; dy < step; dy++) {
            const row = (oy0 + y * step + dy) * rw + ox0 + x * step;
            for (let dx = 0; dx < step; dx++) {
              r += res[row + dx];
              g += res[rplane + row + dx];
              b += res[2 * rplane + row + dx];
            }
          }
          const n = step * step;
          const o = ((y0 * scale + y) * OW + x0 * scale + x) * 4;
          out[o] = clamp255(r / n);
          out[o + 1] = clamp255(g / n);
          out[o + 2] = clamp255(b / n);
          out[o + 3] = 255;
        }
      }
      done++;
      post({ type: 'progress', id, done, total });
    }
  }

  const canvas = new OffscreenCanvas(OW, OH);
  const ctx = canvas.getContext('2d')!;
  ctx.putImageData(new ImageData(out, OW, OH), 0, 0);
  if (transparent) {
    // Transparency isn't part of the model: scale the alpha channel smoothly and put it back.
    const alpha = new OffscreenCanvas(W, H);
    const actx = alpha.getContext('2d')!;
    const a = new ImageData(W, H);
    for (let i = 0; i < W * H; i++) {
      const v = pixels[i * 4 + 3];
      a.data[i * 4] = v;
      a.data[i * 4 + 1] = v;
      a.data[i * 4 + 2] = v;
      a.data[i * 4 + 3] = 255;
    }
    actx.putImageData(a, 0, 0);
    const big = new OffscreenCanvas(OW, OH).getContext('2d', { willReadFrequently: true })!;
    big.imageSmoothingQuality = 'high';
    big.drawImage(alpha, 0, 0, OW, OH);
    const scaled = big.getImageData(0, 0, OW, OH).data;
    const final = ctx.getImageData(0, 0, OW, OH);
    for (let i = 0; i < OW * OH; i++) final.data[i * 4 + 3] = scaled[i * 4];
    ctx.putImageData(final, 0, 0);
  }
  const png = await canvas.convertToBlob({ type: 'image/png' });
  post({ type: 'result', id, png, width: OW, height: OH, ms: performance.now() - started });
}

// One request at a time, in order: the session isn't re-entrant.
let queue: Promise<void> = Promise.resolve();

scope.onmessage = (e: MessageEvent<UpscaleRequest>) => {
  const msg = e.data;
  queue = queue.then(async () => {
    try {
      if (msg.type === 'load') await load(msg.model, msg.preferGpu);
      else await upscale(msg.id, msg.bitmap, msg.scale);
    } catch (err) {
      post({ type: 'error', id: msg.type === 'upscale' ? msg.id : undefined, message: String((err as Error)?.message ?? err) });
    }
  });
};

/** The upscaling models (Real-ESRGAN, BSD-3-Clause). No DOM use: the worker imports it. */

export type ModelId = 'fast' | 'photo';
export type Device = 'webgpu' | 'wasm';

export interface ModelInfo {
  label: string;
  hint: string;
  /** ONNX export of the official weights, pinned to a revision. */
  url: string;
  mb: number;
  /** Tile edge (input pixels) per device: bigger is faster but needs more memory. */
  tile: Record<Device, number>;
  /** Very slow without a graphics card. */
  heavy?: boolean;
}

const REPO = 'https://huggingface.co/jonathanst29/tinier-upscale-models/resolve/899dc1e4b22bbf1955c2f1739c085edc080cb366';

export const MODELS: Record<ModelId, ModelInfo> = {
  fast: {
    label: 'Fast',
    hint: 'Real-ESRGAN general v3: sharp and quick, good for most photos, screenshots and drawings.',
    url: `${REPO}/realesr-general-x4v3.onnx`,
    mb: 5,
    tile: { webgpu: 384, wasm: 192 },
  },
  photo: {
    label: 'Best detail',
    hint: 'Real-ESRGAN x4plus: the most natural detail on photos. Best with a graphics card.',
    url: `${REPO}/realesrgan-x4plus.onnx`,
    mb: 67,
    tile: { webgpu: 256, wasm: 128 },
    heavy: true,
  },
};

export const isModelId = (v: unknown): v is ModelId => v === 'fast' || v === 'photo';

/** The models make 4× pictures; 2× is the 4× result scaled down, as Real-ESRGAN's own `outscale` does. */
export type Scale = 2 | 4;

/** Largest result, in pixels (a bigger canvas runs browsers out of memory). */
export const MAX_OUTPUT_PIXELS = 64_000_000;

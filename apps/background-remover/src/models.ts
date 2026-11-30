/** Background-removal models offered in the UI (all permissively licensed, downloaded once and cached). */

export type ModelId = 'people' | 'general' | 'detail';
export type Device = 'webgpu' | 'wasm';

export interface ModelInfo {
  repo: string;
  label: string;
  hint: string;
  /** Weights to load per device (Transformers.js dtype) and their approximate download size in MB. */
  gpu: { dtype: 'fp32' | 'fp16'; f16Mb: number; f32Mb: number };
  cpu: { dtype: 'fp32' | 'q8' | 'uint8'; mb: number };
  /** Needs a GPU to be practical. */
  heavy?: boolean;
  license: string;
}

export const MODELS: Record<ModelId, ModelInfo> = {
  people: {
    repo: 'Xenova/modnet',
    label: 'People',
    hint: 'Portraits and selfies. Fastest, smallest download.',
    gpu: { dtype: 'fp32', f16Mb: 26, f32Mb: 26 },
    // The 8-bit version (7 MB) leaves visible blotches; full precision is still small.
    cpu: { dtype: 'fp32', mb: 26 },
    license: 'Apache-2.0',
  },
  general: {
    repo: 'onnx-community/ormbg-ONNX',
    label: 'Everything',
    hint: 'Products, pets, cars, objects and people.',
    gpu: { dtype: 'fp16', f16Mb: 88, f32Mb: 176 },
    cpu: { dtype: 'q8', mb: 44 },
    license: 'Apache-2.0',
  },
  detail: {
    repo: 'onnx-community/BiRefNet_lite-ONNX',
    label: 'Fine detail',
    hint: 'Hair, fur and fine edges. Best with a graphics card.',
    gpu: { dtype: 'fp16', f16Mb: 115, f32Mb: 224 },
    cpu: { dtype: 'fp32', mb: 224 },
    heavy: true,
    license: 'MIT',
  },
};

export const isModelId = (v: unknown): v is ModelId => v === 'people' || v === 'general' || v === 'detail';

/** True when the model's weights were downloaded before (Transformers.js keeps them in Cache Storage). */
export async function isModelCached(id: ModelId): Promise<boolean> {
  try {
    if (typeof caches === 'undefined') return false;
    const cache = await caches.open('transformers-cache');
    const repo = MODELS[id].repo;
    return (await cache.keys()).some((r) => r.url.includes(`/${repo}/`) && r.url.endsWith('.onnx'));
  } catch {
    return false;
  }
}

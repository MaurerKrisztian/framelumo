/** Speech models and languages offered in the UI. */

export type ModelSize = 'tiny' | 'base' | 'small';

export interface ModelInfo {
  id: string;
  label: string;
  /** Approximate download size in MB. */
  mb: number;
  hint: string;
}

export const MODELS: Record<ModelSize, ModelInfo> = {
  tiny: { id: 'onnx-community/whisper-tiny_timestamped', label: 'Fast', mb: 41, hint: 'Quick, good for clear English' },
  base: { id: 'onnx-community/whisper-base_timestamped', label: 'Balanced', mb: 77, hint: 'Better accuracy, still fast' },
  small: { id: 'onnx-community/whisper-small_timestamped', label: 'Accurate', mb: 249, hint: 'Best for other languages; slow without a GPU' },
};

export const isModelSize = (v: unknown): v is ModelSize => v === 'tiny' || v === 'base' || v === 'small';

export const LANGUAGES: { code: string | null; name: string }[] = [
  { code: null, name: 'Auto-detect' },
  { code: 'en', name: 'English' },
  { code: 'hu', name: 'Hungarian' },
  { code: 'de', name: 'German' },
  { code: 'fr', name: 'French' },
  { code: 'es', name: 'Spanish' },
  { code: 'it', name: 'Italian' },
  { code: 'pt', name: 'Portuguese' },
  { code: 'nl', name: 'Dutch' },
  { code: 'pl', name: 'Polish' },
  { code: 'cs', name: 'Czech' },
  { code: 'sk', name: 'Slovak' },
  { code: 'ro', name: 'Romanian' },
  { code: 'uk', name: 'Ukrainian' },
  { code: 'ru', name: 'Russian' },
  { code: 'tr', name: 'Turkish' },
  { code: 'el', name: 'Greek' },
  { code: 'sv', name: 'Swedish' },
  { code: 'da', name: 'Danish' },
  { code: 'no', name: 'Norwegian' },
  { code: 'fi', name: 'Finnish' },
  { code: 'hr', name: 'Croatian' },
  { code: 'sr', name: 'Serbian' },
  { code: 'bg', name: 'Bulgarian' },
  { code: 'ja', name: 'Japanese' },
  { code: 'zh', name: 'Chinese' },
  { code: 'ko', name: 'Korean' },
  { code: 'ar', name: 'Arabic' },
  { code: 'he', name: 'Hebrew' },
  { code: 'hi', name: 'Hindi' },
  { code: 'id', name: 'Indonesian' },
  { code: 'vi', name: 'Vietnamese' },
  { code: 'th', name: 'Thai' },
];

/** Name of the Cache Storage bucket Transformers.js keeps model files in. */
const CACHE_NAME = 'transformers-cache';

/** True when the model's weights were downloaded before (so the next run starts quickly, even offline). */
export async function isModelCached(size: ModelSize): Promise<boolean> {
  try {
    if (typeof caches === 'undefined') return false;
    const cache = await caches.open(CACHE_NAME);
    const id = MODELS[size].id;
    const keys = await cache.keys();
    return keys.some((r) => r.url.includes(`/${id}/`) && r.url.endsWith('.onnx'));
  } catch {
    return false;
  }
}

/** True when this browser has WebGPU (speech recognition runs much faster on the GPU). */
export async function hasWebGpu(): Promise<boolean> {
  try {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
    return !!(gpu && (await gpu.requestAdapter()));
  } catch {
    return false;
  }
}

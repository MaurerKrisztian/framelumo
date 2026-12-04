/** The model that finds the subject (the Background Remover's "Everything" model, shared cache). */
export const SUBJECT_MODEL = {
  repo: 'onnx-community/ormbg-ONNX',
  cpuDtype: 'q8' as const,
  /** Approximate download, MB: on the processor / on the graphics card. */
  cpuMb: 44,
  gpuMb: 88,
  license: 'Apache-2.0',
};

/** True when the model's weights were downloaded before (by this tool or the Background Remover). */
export async function isSubjectModelCached(): Promise<boolean> {
  try {
    if (typeof caches === 'undefined') return false;
    const cache = await caches.open('transformers-cache');
    return (await cache.keys()).some((r) => r.url.includes(`/${SUBJECT_MODEL.repo}/`) && r.url.endsWith('.onnx'));
  } catch {
    return false;
  }
}

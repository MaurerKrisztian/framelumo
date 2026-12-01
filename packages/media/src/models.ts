/**
 * AI model files for tools that run ONNX Runtime directly (not through Transformers.js, which keeps
 * its own cache): downloaded once with progress, kept in Cache Storage under `framelumo-models`
 * (the home page counts it under "AI models" and can free it), and read from there afterwards, so
 * the tools work offline. No DOM use: workers import it.
 */

export const MODEL_CACHE = 'framelumo-models';

/** True when the model at `url` was downloaded before. */
export async function isModelCached(url: string): Promise<boolean> {
  try {
    if (typeof caches === 'undefined') return false;
    const cache = await caches.open(MODEL_CACHE);
    return !!(await cache.match(url));
  } catch {
    return false;
  }
}

export interface LoadModelOptions {
  /** Bytes downloaded so far and in total (total is 0 when the server doesn't say). */
  onProgress?: (loaded: number, total: number) => void;
  signal?: AbortSignal;
}

/**
 * The model file's bytes: from the cache, or downloaded (and cached) the first time. Hugging Face
 * and Google's model storage allow downloads from any page (CORS).
 */
export async function loadModel(url: string, opts: LoadModelOptions = {}): Promise<Uint8Array<ArrayBuffer>> {
  let cache: Cache | null = null;
  try {
    if (typeof caches !== 'undefined') {
      cache = await caches.open(MODEL_CACHE);
      const hit = await cache.match(url);
      if (hit) return new Uint8Array(await hit.arrayBuffer());
    }
  } catch {
    cache = null;
  }

  let res: Response;
  try {
    res = await fetch(url, { signal: opts.signal });
  } catch (e) {
    if (opts.signal?.aborted) throw e;
    throw new Error('The AI model couldn’t be downloaded. Check your internet connection and try again.');
  }
  if (!res.ok) throw new Error(`The AI model couldn’t be downloaded (HTTP ${res.status}). Try again later.`);
  const total = Number(res.headers.get('content-length')) || 0;
  let bytes: Uint8Array<ArrayBuffer>;
  if (res.body) {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let loaded = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      loaded += value.length;
      opts.onProgress?.(loaded, total);
    }
    bytes = new Uint8Array(loaded);
    let at = 0;
    for (const c of chunks) {
      bytes.set(c, at);
      at += c.length;
    }
  } else bytes = new Uint8Array(await res.arrayBuffer());
  if (total && bytes.length !== total) throw new Error('The AI model download was cut short. Try again.');

  // Keep a copy for next time (and offline use). Failing to store it isn't fatal.
  await cache?.put(url, new Response(bytes.slice(), { headers: { 'content-type': 'application/octet-stream', 'content-length': String(bytes.length) } })).catch((e) => console.warn('[models] could not cache the model', e));
  return bytes;
}

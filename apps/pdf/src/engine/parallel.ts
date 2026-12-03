/**
 * Runs `fn` on every item, at most `n` at a time, and returns the results in the items' order.
 * Used where one item's slow part runs elsewhere (a worker, the image decoder, the GPU), so the next
 * item can start meanwhile: drawing pages, re-encoding pictures, reading text. After a failure or
 * when `signal` is aborted, no new items are started.
 */
export async function mapAtOnce<T, R>(items: readonly T[], n: number, fn: (item: T, index: number) => Promise<R>, signal?: AbortSignal): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  let failed = false;
  const lane = async () => {
    while (next < items.length && !failed) {
      if (signal?.aborted) throw new DOMException('Canceled', 'AbortError');
      const i = next++;
      try {
        out[i] = await fn(items[i], i);
      } catch (e) {
        failed = true;
        throw e;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(n, items.length)) }, lane));
  return out;
}

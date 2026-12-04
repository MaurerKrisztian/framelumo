/// <reference lib="webworker" />
import { trackRange, type RangeJob } from './track';

declare const self: DedicatedWorkerGlobalScope;

self.onmessage = async (e: MessageEvent<RangeJob>) => {
  try {
    const r = await trackRange(e.data, (t) => self.postMessage({ type: 'progress', t }));
    self.postMessage({ type: 'done', result: r }, [r.times.buffer, r.dx.buffer, r.dy.buffer, r.da.buffer, r.ds.buffer, r.lost.buffer] as ArrayBuffer[]);
  } catch (err) {
    self.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};

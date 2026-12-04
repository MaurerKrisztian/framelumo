/**
 * Measures how the camera moves through a whole video. The video is split into stretches that
 * Web Workers measure side by side (each decodes its own stretch), so long videos take a fraction
 * of the time on a computer with several cores.
 */
import { abortError, type MediaInfo } from '@framelumo/media';
import type { Analysis } from './path';
import type { RangeJob, RangeResult } from './track';

/** Longest side of the frames that are measured. */
const ANALYSIS_SIZE = 480;
/** Shortest stretch worth its own worker, in seconds. */
const MIN_STRETCH = 4;

/** Size of the measured frames for a video (even numbers, same shape). */
export function analysisSize(width: number, height: number): { width: number; height: number } {
  const k = Math.min(1, ANALYSIS_SIZE / Math.max(width, height));
  return { width: Math.max(32, Math.round((width * k) / 2) * 2), height: Math.max(32, Math.round((height * k) / 2) * 2) };
}

function workerCount(duration: number): number {
  const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4;
  return Math.max(1, Math.min(4, Math.floor(cores / 2), Math.floor(duration / MIN_STRETCH)));
}

let workersBroken = false;

function runInWorker(job: RangeJob, onProgress: (t: number) => void, signal: AbortSignal): Promise<RangeResult> {
  return new Promise((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL('./analyze.worker.ts', import.meta.url), { type: 'module' });
    } catch (e) {
      reject(e);
      return;
    }
    let started = false;
    const stop = () => {
      worker.terminate();
      signal.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      stop();
      reject(abortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    worker.onmessage = (e: MessageEvent<{ type: 'progress'; t: number } | { type: 'done'; result: RangeResult } | { type: 'error'; message: string }>) => {
      started = true;
      const m = e.data;
      if (m.type === 'progress') onProgress(m.t);
      else if (m.type === 'done') {
        stop();
        resolve(m.result);
      } else {
        stop();
        reject(new Error(m.message));
      }
    };
    // A worker that can't load (old browser, blocked script) fails before saying anything.
    worker.onerror = (e) => {
      e.preventDefault();
      stop();
      if (!started) workersBroken = true;
      reject(new Error(started ? e.message || 'The analysis stopped.' : 'worker-failed'));
    };
    worker.postMessage(job);
  });
}

async function runHere(job: RangeJob, onProgress: (t: number) => void, signal: AbortSignal): Promise<RangeResult> {
  const { trackRange } = await import('./track');
  return trackRange(job, onProgress, signal);
}

export async function analyzeMotion(file: File, info: MediaInfo, run: { onProgress?: (fraction: number) => void; signal?: AbortSignal } = {}): Promise<Analysis> {
  const v = info.video;
  if (!v) throw new Error('This file has no video.');
  const size = analysisSize(v.width, v.height);
  const duration = Math.max(info.duration, 0.001);
  const start = info.startTime;
  const parts = workersBroken ? 1 : workerCount(duration);
  const inner = new AbortController();
  const forward = () => inner.abort();
  run.signal?.addEventListener('abort', forward, { once: true });
  const reached = new Array<number>(parts).fill(0);
  const report = (i: number, t: number, from: number, to: number) => {
    reached[i] = Math.min(1, Math.max(0, (t - from) / (to - from)));
    run.onProgress?.(reached.reduce((s, r) => s + r, 0) / parts);
  };
  // Each stretch also decodes the frames just before it, to measure its first frame from them.
  const overlap = 3 / Math.max(1, v.fps || 30);
  const jobs: RangeJob[] = Array.from({ length: parts }, (_, i) => {
    const emitFrom = i === 0 ? start : start + (duration * i) / parts;
    const to = i === parts - 1 ? Infinity : start + (duration * (i + 1)) / parts;
    return { file, from: i === 0 ? start : emitFrom - overlap, to, emitFrom, startTime: start, ...size };
  });
  try {
    const measure = async (job: RangeJob, i: number) => {
      const to = Number.isFinite(job.to) ? job.to : start + duration;
      const progress = (t: number) => report(i, t, job.emitFrom, to);
      if (!workersBroken) {
        try {
          return await runInWorker(job, progress, inner.signal);
        } catch (e) {
          if ((e as Error).message !== 'worker-failed') throw e;
        }
      }
      return runHere(job, progress, inner.signal);
    };
    const results = await Promise.all(jobs.map(measure));
    if (run.signal?.aborted) throw abortError();
    return merge(results, v.width, v.height);
  } catch (e) {
    inner.abort();
    throw run.signal?.aborted ? abortError() : e;
  } finally {
    run.signal?.removeEventListener('abort', forward);
  }
}

function merge(parts: RangeResult[], width: number, height: number): Analysis {
  const n = parts.reduce((s, p) => s + p.times.length, 0);
  if (n < 2) throw new Error('This video is too short to stabilize.');
  const an: Analysis = {
    width,
    height,
    times: new Float64Array(n),
    dx: new Float32Array(n),
    dy: new Float32Array(n),
    da: new Float32Array(n),
    ds: new Float32Array(n),
    lost: new Uint8Array(n),
  };
  let o = 0;
  for (const p of parts) {
    an.times.set(p.times, o);
    an.dx.set(p.dx, o);
    an.dy.set(p.dy, o);
    an.da.set(p.da, o);
    an.ds.set(p.ds, o);
    an.lost.set(p.lost, o);
    o += p.times.length;
  }
  return an;
}

/** Share of frames whose move couldn't be measured. */
export function lostShare(an: Analysis): number {
  let lost = 0;
  for (let i = 1; i < an.lost.length; i++) lost += an.lost[i];
  return an.lost.length > 1 ? lost / (an.lost.length - 1) : 0;
}

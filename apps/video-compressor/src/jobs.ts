/**
 * The file queue: adding and probing files, running them one by one with the chosen settings,
 * progress, cancelling and results. A tiny external store read with useSyncExternalStore.
 */
import { useSyncExternalStore } from 'react';
import {
  convertMedia,
  convertToSize,
  formatDuration,
  isAbortError,
  MediaReadError,
  probe,
  videoThumbnail,
  videoToGif,
  type ConvertJob,
  type ConvertProgress,
  type MediaInfo,
} from '@framelumo/media';
import { planJob, type JobPlan, type Trim } from './plan';
import type { Settings } from './settings';

export type JobStatus = 'probing' | 'ready' | 'queued' | 'running' | 'done' | 'error';

export interface JobResult {
  file: File;
  plan: JobPlan;
  /** Settings the result was made with (to tell when it's outdated). */
  key: string;
  warnings: string[];
  /** For size limits: whether the result is under the limit. */
  fits: boolean | null;
  attempts: number;
  elapsed: number;
  release(): Promise<void>;
}

export interface Job {
  id: string;
  file: File;
  info: MediaInfo | null;
  thumb: string | null;
  trim: Trim | null;
  status: JobStatus;
  progress: number;
  speed: number;
  eta: number | null;
  attempt: number;
  result: JobResult | null;
  error: string | null;
}

interface State {
  jobs: Job[];
  running: boolean;
}

let state: State = { jobs: [], running: false };
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

function setState(next: Partial<State>) {
  state = { ...state, ...next };
  emit();
}

function patchJob(id: string, patch: Partial<Job>) {
  state = { ...state, jobs: state.jobs.map((j) => (j.id === id ? { ...j, ...patch } : j)) };
  emit();
}

export const getJobs = () => state.jobs;
export const isRunning = () => state.running;
export const useJobsState = () => useSyncExternalStore(subscribe, () => state);

/** Identifies the settings + trim a result was made with. */
export const resultKey = (s: Settings, trim: Trim | null) => JSON.stringify([s, trim]);

let nextId = 1;
const controllers = new Map<string, AbortController>();

// ---------------------------------------------------------------------------
// Adding files
// ---------------------------------------------------------------------------

let probeChain: Promise<void> = Promise.resolve();

export function addFiles(files: File[]): void {
  const added: Job[] = files.map((file) => ({
    id: `j${nextId++}`,
    file,
    info: null,
    thumb: null,
    trim: null,
    status: 'probing',
    progress: 0,
    speed: 0,
    eta: null,
    attempt: 0,
    result: null,
    error: null,
  }));
  setState({ jobs: [...state.jobs, ...added] });
  // Probe one file at a time: reading headers is quick, and order stays predictable.
  for (const job of added) {
    probeChain = probeChain.then(async () => {
      if (!state.jobs.some((j) => j.id === job.id)) return;
      try {
        const info = await probe(job.file);
        patchJob(job.id, { info, status: 'ready' });
        if (info.video?.canDecode) {
          const blob = await videoThumbnail(job.file, { width: 240 });
          if (blob && state.jobs.some((j) => j.id === job.id)) patchJob(job.id, { thumb: URL.createObjectURL(blob) });
        }
      } catch (e) {
        const message = e instanceof MediaReadError ? e.message : `Couldn't read "${job.file.name}": ${(e as Error)?.message ?? e}`;
        patchJob(job.id, { status: 'error', error: message });
      }
    });
  }
}

export function removeJob(id: string): void {
  const job = state.jobs.find((j) => j.id === id);
  if (!job) return;
  controllers.get(id)?.abort();
  if (job.thumb) URL.revokeObjectURL(job.thumb);
  void job.result?.release();
  setState({ jobs: state.jobs.filter((j) => j.id !== id) });
}

export function clearJobs(): void {
  for (const j of [...state.jobs]) removeJob(j.id);
}

export function setTrim(id: string, trim: Trim | null): void {
  patchJob(id, { trim });
}

// ---------------------------------------------------------------------------
// Running
// ---------------------------------------------------------------------------

/** Jobs that would run if the user pressed Start now. */
export function pendingJobs(settings: Settings): Job[] {
  return state.jobs.filter((j) => j.info && (j.status === 'ready' || j.status === 'queued' || (j.status === 'done' && j.result?.key !== resultKey(settings, j.trim)) || (j.status === 'error' && j.info)));
}

export function cancelJob(id: string): void {
  controllers.get(id)?.abort();
  const job = state.jobs.find((j) => j.id === id);
  if (job?.status === 'queued') patchJob(id, { status: job.result ? 'done' : 'ready' });
}

export function cancelAll(): void {
  for (const j of state.jobs) if (j.status === 'queued') patchJob(j.id, { status: j.result ? 'done' : 'ready' });
  for (const c of controllers.values()) c.abort();
}

async function keepAwake(): Promise<() => void> {
  try {
    const lock = await (navigator as Navigator & { wakeLock?: { request(type: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock?.request('screen');
    return () => void lock?.release().catch(() => {});
  } catch {
    return () => {};
  }
}

async function runJob(job: Job, settings: Settings): Promise<void> {
  const info = job.info!;
  const plan = planJob(info, settings, job.trim);
  if (plan.error) {
    patchJob(job.id, { status: 'error', error: plan.error });
    return;
  }
  const controller = new AbortController();
  controllers.set(job.id, controller);
  const previous = job.result;
  patchJob(job.id, { status: 'running', progress: 0, speed: 0, eta: null, attempt: 1, error: null });
  const onProgress = (p: ConvertProgress) => patchJob(job.id, { progress: p.progress, speed: p.speed, eta: p.eta });
  const started = performance.now();
  try {
    let result: Omit<JobResult, 'key' | 'plan'>;
    if (plan.gif) {
      const file = await videoToGif(
        job.file,
        { ...plan.gif, trim: job.trim, startTime: info.startTime, filename: plan.filename },
        { onProgress, signal: controller.signal },
      );
      result = { file, warnings: [], fits: null, attempts: 1, elapsed: (performance.now() - started) / 1000, release: async () => {} };
    } else {
      const convertJob: ConvertJob = {
        file: job.file,
        format: plan.format as ConvertJob['format'],
        filename: plan.filename,
        trim: job.trim,
        startTime: info.startTime,
        duration: info.duration,
        video: plan.video,
        audio: plan.audio,
      };
      if (plan.maxBytes && plan.video && plan.video.bitrate) {
        const r = await convertToSize(convertJob, plan.maxBytes, plan.duration, {
          onProgress,
          signal: controller.signal,
          onAttempt: (attempt) => patchJob(job.id, { attempt, progress: 0, eta: null }),
        });
        result = { ...r };
      } else {
        const r = await convertMedia(convertJob, { onProgress, signal: controller.signal });
        result = { ...r, fits: plan.maxBytes ? r.file.size <= plan.maxBytes : null, attempts: 1 };
      }
    }
    await previous?.release();
    patchJob(job.id, { status: 'done', progress: 1, result: { ...result, plan, key: resultKey(settings, job.trim) } });
  } catch (e) {
    if (isAbortError(e)) {
      patchJob(job.id, { status: previous ? 'done' : 'ready', progress: 0, attempt: 0 });
    } else {
      console.error(e);
      const message = (e as Error)?.message ?? String(e);
      patchJob(job.id, { status: 'error', error: humanError(message, info), progress: 0 });
    }
  } finally {
    controllers.delete(job.id);
  }
}

function humanError(message: string, info: MediaInfo): string {
  if (/QuotaExceeded|quota/i.test(message)) return 'Your device ran out of storage space for the output. Free up some space and try again.';
  if (/memory|allocation/i.test(message)) return `Your browser ran out of memory (${formatDuration(info.duration)} of video). Try a lower resolution or trim the clip.`;
  return message;
}

/** Runs every pending job in order with the given settings. */
export async function runQueue(settings: Settings): Promise<void> {
  if (state.running) return;
  const queue = pendingJobs(settings);
  if (!queue.length) return;
  for (const j of queue) patchJob(j.id, { status: 'queued', error: null });
  setState({ running: true });
  const release = await keepAwake();
  try {
    for (;;) {
      const next = state.jobs.find((j) => j.status === 'queued');
      if (!next) break;
      await runJob(next, settings);
    }
  } finally {
    release();
    setState({ running: false });
  }
}

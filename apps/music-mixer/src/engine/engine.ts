/**
 * The page's handle on the engine: opens songs in the engine worker, analyses them in a small pool
 * of workers, plays the mix through the audio worklet (play, pause, seek, the playhead) and streams
 * rendered blocks of an export back to the page for encoding.
 */
import type { Planes } from './dsp';
import { Player } from './player';
import type { AnalysisMessage, EngineMessage, EngineRequest, WorkletReport } from './protocol';
import type { AudioFileInfo } from './source';
import type { Analysis, Plan } from './types';

export const abortError = () => new DOMException('Canceled', 'AbortError');

interface Call {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
}

interface ExportHandlers {
  chunk: (planes: Planes, frame: number) => void;
  done: () => void;
  failed: (error: string) => void;
}

/** Rate the plan is built at before the audio output exists (most devices run at 48 kHz). */
const DEFAULT_RATE = 48000;

export class MixEngine {
  private readonly worker: Worker;
  private readonly calls = new Map<number, Call>();
  private nextCall = 1;
  readonly player = new Player();
  private readonly pool = new AnalysisPool();
  private plan: Plan | null = null;
  private epoch = 0;
  private startFrame = 0;
  private endFrame: number | null = null;
  private pausedAt = 0;
  private rate = DEFAULT_RATE;
  private listeners = new Set<() => void>();
  private jobs = new Map<number, ExportHandlers>();
  private nextJob = 1;
  private suspendTimer = 0;
  playing = false;
  buffering = false;
  /** A song stopped decoding part way (a damaged file). */
  onFileError: ((id: string, error: string) => void) | null = null;

  constructor() {
    this.worker = new Worker(new URL('./engine.worker.ts', import.meta.url), { type: 'module', name: 'mixer-engine' });
    this.worker.onmessage = (e: MessageEvent<EngineMessage>) => this.onMessage(e.data);
    this.player.onReport = (r) => this.onReport(r);
  }

  /** Sample rate the playback plan must be built at. */
  get sampleRate(): number {
    return this.rate;
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit() {
    for (const fn of this.listeners) fn();
  }

  private send(m: EngineRequest, transfer: Transferable[] = []) {
    this.worker.postMessage(m, transfer);
  }

  private call<T>(m: EngineRequest, transfer: Transferable[] = []): Promise<T> {
    const call = this.nextCall++;
    return new Promise<T>((resolve, reject) => {
      this.calls.set(call, { resolve: resolve as (v: unknown) => void, reject });
      this.worker.postMessage({ ...m, call }, transfer);
    });
  }

  private onMessage(m: EngineMessage) {
    if ('re' in m) {
      const c = this.calls.get(m.re);
      this.calls.delete(m.re);
      if (!c) return;
      if (m.ok) c.resolve(m.value);
      else c.reject(new Error(m.error));
      return;
    }
    switch (m.ev) {
      case 'buffering':
        this.buffering = m.on && this.playing;
        this.emit();
        break;
      case 'end':
        if (m.epoch === this.epoch) this.endFrame = m.frame;
        break;
      case 'file-error':
        this.onFileError?.(m.id, m.error);
        break;
      case 'chunk':
        this.jobs.get(m.job)?.chunk(m.planes, m.frame);
        break;
      case 'done':
        this.jobs.get(m.job)?.done();
        break;
      case 'failed':
        this.jobs.get(m.job)?.failed(m.error);
        break;
    }
  }

  private onReport(r: WorkletReport) {
    if (!this.playing || r.epoch !== this.epoch || this.endFrame === null) return;
    // The last block has played out.
    if (r.starved || r.frame >= this.endFrame) {
      this.playing = false;
      this.buffering = false;
      this.pausedAt = 0;
      this.scheduleSuspend();
      this.emit();
    }
  }

  // -------------------------------------------------------------------------
  // Files
  // -------------------------------------------------------------------------

  /** Opens a song for playback and export. */
  open(id: string, file: Blob): Promise<AudioFileInfo> {
    return this.call<AudioFileInfo>({ op: 'open', id, file });
  }

  close(id: string): Promise<void> {
    return this.call<void>({ op: 'close', id });
  }

  /** Works out tempo, beats, key, loudness and the waveform (in a worker; several songs at once). */
  analyze(file: Blob, onProgress?: (f: number) => void, signal?: AbortSignal): Promise<{ analysis: Analysis; info: AudioFileInfo }> {
    return this.pool.run(file, onProgress, signal);
  }

  // -------------------------------------------------------------------------
  // Playback
  // -------------------------------------------------------------------------

  /** Uses a new plan (built at `sampleRate`); while playing, the change is heard within a moment. */
  setPlan(plan: Plan | null, limiter: boolean) {
    this.plan = plan;
    if (plan) this.send({ op: 'plan', plan, limiter });
    else if (this.playing) this.pause();
  }

  /** Starts playing at `at` seconds (or where it stopped). Call from a click the first time. */
  async play(at?: number) {
    window.clearTimeout(this.suspendTimer);
    const ctx = await this.player.start((port) => this.send({ op: 'port', port }, [port]));
    if (ctx.sampleRate !== this.rate) {
      // The listeners build the plan again at the device's rate (and call setPlan) right away.
      this.rate = ctx.sampleRate;
      this.emit();
    }
    await this.player.resume();
    const plan = this.plan;
    if (!plan) return;
    const from = Math.max(0, Math.min(at ?? this.pausedAt, plan.duration - 0.05));
    this.epoch++;
    this.player.setEpoch(this.epoch);
    this.startFrame = Math.round(from * plan.sampleRate);
    this.endFrame = null;
    this.pausedAt = from;
    this.send({ op: 'play', epoch: this.epoch, frame: this.startFrame });
    this.playing = true;
    this.emit();
  }

  pause() {
    if (!this.playing) return;
    this.pausedAt = this.position;
    this.playing = false;
    this.buffering = false;
    this.epoch++;
    this.player.setEpoch(this.epoch);
    this.send({ op: 'stop' });
    this.scheduleSuspend();
    this.emit();
  }

  toggle(at?: number) {
    if (this.playing) this.pause();
    else void this.play(at);
  }

  /** Moves the playhead (and keeps playing if it was). */
  seek(seconds: number) {
    const s = Math.max(0, Math.min(seconds, this.plan?.duration ?? seconds));
    if (this.playing) void this.play(s);
    else {
      this.pausedAt = s;
      this.emit();
    }
  }

  /** The playhead in seconds (what the listener hears right now). */
  get position(): number {
    if (!this.playing || !this.plan) return this.pausedAt;
    const f = this.player.heardFrame(this.epoch);
    if (f === null) return this.startFrame / this.plan.sampleRate;
    return Math.max(this.startFrame, f) / this.plan.sampleRate;
  }

  set volume(v: number) {
    this.player.volume = v;
  }

  get volume(): number {
    return this.player.volume;
  }

  private scheduleSuspend() {
    window.clearTimeout(this.suspendTimer);
    // After the fade-out; a suspended output uses no power.
    this.suspendTimer = window.setTimeout(() => {
      if (!this.playing) void this.player.suspend();
    }, 400);
  }

  // -------------------------------------------------------------------------
  // Export
  // -------------------------------------------------------------------------

  /**
   * Renders frames [from, to) of a plan in blocks, calling `onChunk` for each in order (awaited, so
   * a slow encoder slows the renderer down rather than piling up memory).
   */
  render(plan: Plan, limiter: boolean, from: number, to: number, onChunk: (planes: Planes, frame: number) => Promise<void>, signal?: AbortSignal): Promise<void> {
    const job = this.nextJob++;
    return new Promise<void>((resolve, reject) => {
      let chain = Promise.resolve();
      let over = false;
      const finish = (e?: unknown) => {
        if (over) return;
        over = true;
        this.jobs.delete(job);
        signal?.removeEventListener('abort', onAbort);
        if (e) {
          this.send({ op: 'cancel', job });
          reject(e);
        } else resolve();
      };
      const onAbort = () => finish(abortError());
      signal?.addEventListener('abort', onAbort, { once: true });
      this.jobs.set(job, {
        chunk: (planes, frame) => {
          chain = chain
            .then(() => (over ? undefined : onChunk(planes, frame)))
            .then(() => this.send({ op: 'ack', job }))
            .catch((e) => finish(e));
        },
        done: () => void chain.then(() => finish()),
        failed: (error) => finish(new Error(error)),
      });
      this.send({ op: 'export', job, plan, limiter, from, to });
      if (signal?.aborted) onAbort();
    });
  }

  dispose() {
    this.worker.terminate();
    this.pool.dispose();
    void this.player.close();
  }
}

// ---------------------------------------------------------------------------
// Analysis
// ---------------------------------------------------------------------------

interface AnalysisJob {
  id: number;
  file: Blob;
  onProgress?: (f: number) => void;
  resolve: (r: { analysis: Analysis; info: AudioFileInfo }) => void;
  reject: (e: Error) => void;
  signal?: AbortSignal;
}

interface PoolWorker {
  worker: Worker;
  job: AnalysisJob | null;
}

/** A few analysis workers (each decodes one song at a time). */
class AnalysisPool {
  private workers: PoolWorker[] = [];
  private queue: AnalysisJob[] = [];
  private nextId = 1;
  private readonly size = Math.max(1, Math.min(3, Math.floor((navigator.hardwareConcurrency || 2) / 2)));

  run(file: Blob, onProgress?: (f: number) => void, signal?: AbortSignal) {
    return new Promise<{ analysis: Analysis; info: AudioFileInfo }>((resolve, reject) => {
      if (signal?.aborted) return reject(abortError());
      const job: AnalysisJob = { id: this.nextId++, file, onProgress, resolve, reject, signal };
      signal?.addEventListener('abort', () => this.cancel(job), { once: true });
      this.queue.push(job);
      this.next();
    });
  }

  private cancel(job: AnalysisJob) {
    const i = this.queue.indexOf(job);
    if (i >= 0) this.queue.splice(i, 1);
    const w = this.workers.find((x) => x.job === job);
    if (w) {
      // Stop decoding at once: the worker is replaced.
      w.worker.terminate();
      this.workers.splice(this.workers.indexOf(w), 1);
    }
    job.reject(abortError());
    this.next();
  }

  private spawn(): PoolWorker {
    const w: PoolWorker = { worker: new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module', name: 'mixer-analysis' }), job: null };
    w.worker.onmessage = (e: MessageEvent<AnalysisMessage>) => {
      const m = e.data;
      const job = w.job;
      if (!job || m.id !== job.id) return;
      if ('progress' in m) {
        job.onProgress?.(m.progress);
        return;
      }
      w.job = null;
      if ('error' in m) job.reject(new Error(m.error));
      else job.resolve({ analysis: m.analysis, info: m.info });
      this.next();
    };
    w.worker.onerror = (e) => {
      const job = w.job;
      w.job = null;
      w.worker.terminate();
      this.workers.splice(this.workers.indexOf(w), 1);
      job?.reject(new Error(e.message || 'The analysis stopped unexpectedly.'));
      this.next();
    };
    this.workers.push(w);
    return w;
  }

  private next() {
    while (this.queue.length) {
      const idle = this.workers.find((w) => !w.job) ?? (this.workers.length < this.size ? this.spawn() : null);
      if (!idle) return;
      const job = this.queue.shift()!;
      idle.job = job;
      idle.worker.postMessage({ id: job.id, file: job.file });
    }
  }

  dispose() {
    for (const w of this.workers) w.worker.terminate();
    this.workers = [];
    for (const j of this.queue) j.reject(abortError());
    this.queue = [];
  }
}

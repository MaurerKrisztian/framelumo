/**
 * The page's side of the archive worker. Jobs run one at a time in the worker; each reports
 * progress and settles with its result. Canceling a 7-Zip job restarts the worker (7-Zip can't be
 * interrupted), after which the open archive is opened again on the next request.
 */
import type { ArchiveInfo, CreateItem, CreateOptions, CreateResult, ErrorCode, Request, Response } from './protocol';

export class ArchiveError extends Error {
  constructor(
    message: string,
    readonly code: ErrorCode,
  ) {
    super(message);
  }
}

export interface Progress {
  fraction: number | null;
  label: string;
}

interface Pending {
  resolve: (r: Response) => void;
  reject: (e: ArchiveError) => void;
  onProgress?: (p: Progress) => void;
  onFile?: (path: string, file: File) => void;
}

type JobRequest = Request extends infer R ? (R extends { id: number } ? Omit<R, 'id'> : never) : never;

export interface Job<T> {
  id: number;
  promise: Promise<T>;
}

class ArchiveClient {
  private worker: Worker | null = null;
  private pending = new Map<number, Pending>();
  private nextId = 1;
  /** What the worker has open, to open it again after a restart. */
  private opened: { file: File; password: string | null } | null = null;
  private workerHasArchive = false;

  private ensure(): Worker {
    if (this.worker) return this.worker;
    const w = new Worker(new URL('./archive.worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<Response>) => {
      const m = e.data;
      const p = this.pending.get(m.id);
      if (!p) return;
      if (m.type === 'progress') p.onProgress?.({ fraction: m.fraction, label: m.label });
      else if (m.type === 'file') p.onFile?.(m.path, m.file);
      else {
        this.pending.delete(m.id);
        if (m.type === 'error') p.reject(new ArchiveError(m.message, m.code));
        else p.resolve(m);
      }
    };
    w.onerror = (e) => this.restart(new ArchiveError(e.message || 'The archive engine stopped. The archive may be too large for this device.', 'other'));
    this.worker = w;
    this.workerHasArchive = false;
    return w;
  }

  private restart(err: ArchiveError) {
    this.worker?.terminate();
    this.worker = null;
    this.workerHasArchive = false;
    const all = [...this.pending.values()];
    this.pending.clear();
    for (const p of all) p.reject(err);
  }

  private send<T>(req: JobRequest, handlers: Omit<Pending, 'resolve' | 'reject'>, pick: (r: Response) => T): Job<T> {
    const w = this.ensure();
    const id = this.nextId++;
    const promise = new Promise<T>((resolve, reject) => {
      this.pending.set(id, { ...handlers, resolve: (r) => resolve(pick(r)), reject });
      w.postMessage({ ...req, id } as Request);
    });
    return { id, promise };
  }

  /** Jobs made of two steps (open again, then extract): which step is running now. */
  private aliases = new Map<number, () => number>();

  /** Stops a job. Jobs inside 7-Zip can't stop midway: then the worker is restarted. */
  cancel(jobId: number) {
    const id = this.aliases.get(jobId)?.() ?? jobId;
    if (!this.pending.has(id)) return;
    this.worker?.postMessage({ id: this.nextId++, type: 'abort', target: id } satisfies Request);
    const w = this.worker;
    setTimeout(() => {
      if (this.pending.has(id) && this.worker === w) this.restart(new ArchiveError('Canceled.', 'canceled'));
    }, 600);
  }

  create(items: CreateItem[], options: CreateOptions, onProgress: (p: Progress) => void): Job<CreateResult> {
    return this.send({ type: 'create', items, options }, { onProgress }, (r) => (r as Extract<Response, { type: 'created' }>).result);
  }

  open(file: File, password: string | null, onProgress: (p: Progress) => void): Job<ArchiveInfo> {
    this.opened = { file, password };
    const job = this.send({ type: 'open', file, password }, { onProgress }, (r) => (r as Extract<Response, { type: 'opened' }>).info);
    job.promise.then(
      () => (this.workerHasArchive = true),
      () => {},
    );
    return job;
  }

  /** Re-opens the archive in a restarted worker before running `make`. */
  private withArchive<T>(make: () => Job<T>, onProgress: (p: Progress) => void): Job<T> {
    if (this.workerHasArchive || !this.opened) return make();
    // Open again first, then run the job; both under one id for canceling.
    const reopen = this.open(this.opened.file, this.opened.password, onProgress);
    let inner: Job<T> | null = null;
    const promise = reopen.promise.then(() => {
      inner = make();
      return inner.promise;
    });
    const job: Job<T> = { id: reopen.id, promise };
    // Canceling the job cancels whichever step is running.
    this.aliases.set(job.id, () => (inner ? (inner as Job<T>).id : reopen.id));
    promise.then(
      () => this.aliases.delete(job.id),
      () => this.aliases.delete(job.id),
    );
    return job;
  }

  extract(paths: string[] | null, opts: { password: string | null; to?: FileSystemDirectoryHandle | null; onProgress: (p: Progress) => void; onFile?: (path: string, file: File) => void }): Job<number> {
    return this.withArchive(
      () => this.send({ type: 'extract', paths, password: opts.password, to: opts.to ?? null }, { onProgress: opts.onProgress, onFile: opts.onFile }, (r) => (r as Extract<Response, { type: 'done' }>).count),
      opts.onProgress,
    );
  }

  /** Repacks the open archive into another format (e.g. RAR → ZIP). */
  repack(options: CreateOptions, password: string | null, onProgress: (p: Progress) => void): Job<CreateResult> {
    return this.withArchive(() => this.send({ type: 'repack', options, password }, { onProgress }, (r) => (r as Extract<Response, { type: 'created' }>).result), onProgress);
  }

  close() {
    this.opened = null;
    if (this.worker && this.workerHasArchive) this.send({ type: 'close' }, {}, () => null).promise.catch(() => {});
    this.workerHasArchive = false;
  }
}

export const archives = new ArchiveClient();

/** Extracts one file of the open archive. */
export function extractOne(path: string, password: string | null, onProgress: (p: Progress) => void = () => {}): Job<File> {
  let found: File | null = null;
  const job = archives.extract([path], { password, onProgress, onFile: (_p, f) => (found = f) });
  return {
    id: job.id,
    promise: job.promise.then(() => {
      if (!found) throw new ArchiveError('That file couldn’t be found in the archive.', 'other');
      return found;
    }),
  };
}

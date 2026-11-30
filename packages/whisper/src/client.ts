/** Main-thread client for the Whisper worker: loads a model, transcribes audio, and can be stopped at any time. */
import type { Word } from './captions';
import type { WhisperDevice, WhisperRequest, WhisperResponse } from './whisper.worker';

export type { WhisperDevice };

export class WhisperClient {
  private worker: Worker | null = null;
  private pending = new Map<number, { resolve: (w: Word[]) => void; reject: (e: Error) => void }>();
  private loadWaiter: { resolve: (d: WhisperDevice) => void; reject: (e: Error) => void } | null = null;
  private onDownload: ((loaded: number, total: number) => void) | null = null;
  private nextId = 1;
  device: WhisperDevice | null = null;

  private ensure(): Worker {
    if (this.worker) return this.worker;
    const w = new Worker(new URL('./whisper.worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<WhisperResponse>) => {
      const m = e.data;
      if (m.type === 'download') this.onDownload?.(m.loaded, m.total);
      else if (m.type === 'ready') {
        this.device = m.device;
        this.loadWaiter?.resolve(m.device);
        this.loadWaiter = null;
      } else if (m.type === 'result') {
        this.pending.get(m.id)?.resolve(m.words);
        this.pending.delete(m.id);
      } else if (m.type === 'error') {
        const err = new Error(m.message);
        if (m.id !== undefined) {
          this.pending.get(m.id)?.reject(err);
          this.pending.delete(m.id);
        } else {
          this.loadWaiter?.reject(err);
          this.loadWaiter = null;
        }
      }
    };
    w.onerror = (e) => this.failAll(new Error(e.message || 'Speech recognition worker crashed'));
    this.worker = w;
    return w;
  }

  private failAll(err: Error) {
    this.loadWaiter?.reject(err);
    this.loadWaiter = null;
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }

  /** Loads a model (downloading it the first time). Resolves with the device it runs on. */
  load(model: string, preferGpu: boolean, onDownload: (loaded: number, total: number) => void): Promise<WhisperDevice> {
    const w = this.ensure();
    this.onDownload = onDownload;
    return new Promise((resolve, reject) => {
      this.loadWaiter = { resolve, reject };
      w.postMessage({ type: 'load', model, preferGpu } satisfies WhisperRequest);
    });
  }

  /** Transcribes ≤ 30 s of 16 kHz mono audio. The buffer is transferred to the worker. */
  transcribe(audio: Float32Array, language: string | null, task: 'transcribe' | 'translate'): Promise<Word[]> {
    const w = this.ensure();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      w.postMessage({ type: 'transcribe', id, audio, language, task } satisfies WhisperRequest, [audio.buffer]);
    });
  }

  /** Stops any running work immediately (the model reloads from the browser cache next time). */
  terminate() {
    this.worker?.terminate();
    this.worker = null;
    this.device = null;
    this.failAll(new DOMException('Canceled', 'AbortError'));
  }
}

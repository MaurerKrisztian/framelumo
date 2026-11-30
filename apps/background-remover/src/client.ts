/** Main-thread client for the background-removal worker. */
import type { Device, ModelId } from './models';
import type { RemoveRequest, RemoveResponse } from './remove.worker';

export interface Mask {
  data: Uint8Array;
  width: number;
  height: number;
}

export class RemoverClient {
  private worker: Worker | null = null;
  private pending = new Map<number, { resolve: (m: Mask & { ms: number }) => void; reject: (e: Error) => void }>();
  private loadWaiter: { resolve: (d: Device) => void; reject: (e: Error) => void } | null = null;
  private onDownload: ((loaded: number, total: number) => void) | null = null;
  private nextId = 1;
  device: Device | null = null;
  model: ModelId | null = null;

  private ensure(): Worker {
    if (this.worker) return this.worker;
    const w = new Worker(new URL('./remove.worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<RemoveResponse>) => {
      const m = e.data;
      if (m.type === 'download') this.onDownload?.(m.loaded, m.total);
      else if (m.type === 'ready') {
        this.device = m.device;
        this.loadWaiter?.resolve(m.device);
        this.loadWaiter = null;
      } else if (m.type === 'mask') {
        this.pending.get(m.id)?.resolve({ data: m.mask, width: m.width, height: m.height, ms: m.ms });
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
    w.onerror = (e) => this.failAll(new Error(e.message || 'The AI worker crashed. The image may be too large for this device.'));
    this.worker = w;
    return w;
  }

  private failAll(err: Error) {
    this.loadWaiter?.reject(err);
    this.loadWaiter = null;
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
    this.worker?.terminate();
    this.worker = null;
    this.model = null;
  }

  load(model: ModelId, preferGpu: boolean, onDownload: (loaded: number, total: number) => void): Promise<Device> {
    const w = this.ensure();
    this.onDownload = onDownload;
    return new Promise<Device>((resolve, reject) => {
      this.loadWaiter = { resolve, reject };
      w.postMessage({ type: 'load', model, preferGpu } satisfies RemoveRequest);
    }).then((d) => {
      this.model = model;
      return d;
    });
  }

  /** Finds the subject; the bitmap is transferred to the worker (pass a copy if you still need it). */
  segment(bitmap: ImageBitmap): Promise<Mask & { ms: number }> {
    const w = this.ensure();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      w.postMessage({ type: 'segment', id, bitmap } satisfies RemoveRequest, [bitmap]);
    });
  }

  terminate() {
    this.failAll(new DOMException('Canceled', 'AbortError'));
    this.device = null;
  }
}

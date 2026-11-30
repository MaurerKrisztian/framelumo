/**
 * Thumbnail + waveform cache backed by the media worker.
 */
import type { ID } from '../core/types';
import { media } from './media-manager';
import type { WorkerRequest, WorkerResponse } from './media.worker';

export const PEAKS_RATE = 200; // buckets per second
const MAX_THUMBS = 1800;

export interface PeaksData {
  rate: number;
  /** min/max pairs per level; level 0 = PEAKS_RATE buckets/s, level k = 2^k aggregation. */
  levels: Float32Array[];
  filled: number;
  done: boolean;
}

type Listener = () => void;

class PreviewService {
  private worker: Worker | null = null;
  private opened = new Set<ID>();
  private thumbs = new Map<string, ImageBitmap>();
  private thumbIndex = new Map<ID, number[]>(); // sorted times per asset (for nearest lookups)
  private pendingThumbs = new Map<ID, { times: Set<number>; keyOnly: boolean; height: number }>();
  private inflight = new Map<ID, Set<number>>();
  private flushTimer: number | null = null;
  private peaks = new Map<ID, PeaksData>();
  private peaksRequested = new Set<ID>();
  private listeners = new Set<Listener>();
  private notifyQueued = false;
  version = 0;

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private notify() {
    this.version++;
    if (this.notifyQueued) return;
    this.notifyQueued = true;
    requestAnimationFrame(() => {
      this.notifyQueued = false;
      for (const l of this.listeners) l();
    });
  }

  private getWorker(): Worker {
    if (!this.worker) {
      this.worker = new Worker(new URL('./media.worker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = (e: MessageEvent<WorkerResponse>) => this.onMessage(e.data);
    }
    return this.worker;
  }

  private send(msg: WorkerRequest) {
    this.getWorker().postMessage(msg);
  }

  private ensureOpen(id: ID): boolean {
    if (this.opened.has(id)) return true;
    const a = media.get(id);
    if (!a || !a.file || a.status !== 'ready' || a.meta.kind === 'image') return false;
    if (!a.input) return false; // fallback-only assets are handled on the main thread
    this.send({ type: 'open', assetId: id, file: a.file, startOffset: a.meta.startOffset });
    this.opened.add(id);
    return true;
  }

  forget(id: ID) {
    if (this.opened.has(id)) this.send({ type: 'close', assetId: id });
    this.opened.delete(id);
    for (const t of this.thumbIndex.get(id) ?? []) {
      const key = `${id}@${t}`;
      this.thumbs.get(key)?.close();
      this.thumbs.delete(key);
    }
    this.thumbIndex.delete(id);
    this.peaks.delete(id);
    this.peaksRequested.delete(id);
  }

  private onMessage(msg: WorkerResponse) {
    switch (msg.type) {
      case 'thumb': {
        const key = `${msg.assetId}@${msg.time}`;
        this.thumbs.get(key)?.close();
        this.thumbs.set(key, msg.bitmap);
        const idx = this.thumbIndex.get(msg.assetId) ?? [];
        insertSorted(idx, msg.time);
        this.thumbIndex.set(msg.assetId, idx);
        this.inflight.get(msg.assetId)?.delete(msg.time);
        this.evict();
        this.notify();
        break;
      }
      case 'thumbs-done':
        this.inflight.delete(msg.assetId);
        break;
      case 'peaks': {
        const levels = buildLevels(msg.peaks, msg.filled);
        this.peaks.set(msg.assetId, { rate: PEAKS_RATE, levels, filled: msg.filled, done: msg.done });
        this.notify();
        break;
      }
      case 'error':
        console.warn('[previews]', msg.assetId, msg.message);
        this.inflight.delete(msg.assetId);
        break;
    }
  }

  private evict() {
    if (this.thumbs.size <= MAX_THUMBS) return;
    const excess = this.thumbs.size - MAX_THUMBS;
    let i = 0;
    for (const [key, bmp] of this.thumbs) {
      if (i++ >= excess) break;
      bmp.close();
      this.thumbs.delete(key);
      const [assetId, t] = splitKey(key);
      const idx = this.thumbIndex.get(assetId);
      if (idx) {
        const j = idx.indexOf(t);
        if (j >= 0) idx.splice(j, 1);
      }
    }
  }

  /** Exact cached thumbnail for asset-relative time t (quantised by the caller). */
  getThumb(id: ID, t: number): ImageBitmap | undefined {
    const bmp = this.thumbs.get(`${id}@${t}`);
    if (bmp) {
      // Refresh LRU position.
      const key = `${id}@${t}`;
      this.thumbs.delete(key);
      this.thumbs.set(key, bmp);
    }
    return bmp;
  }

  /** Closest cached thumbnail (used while the exact one is loading). */
  getNearestThumb(id: ID, t: number): ImageBitmap | undefined {
    const idx = this.thumbIndex.get(id);
    if (!idx || !idx.length) return undefined;
    let lo = 0;
    let hi = idx.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (idx[mid] <= t) lo = mid;
      else hi = mid;
    }
    const best = Math.abs(idx[lo] - t) <= Math.abs(idx[hi] - t) ? idx[lo] : idx[hi];
    return this.thumbs.get(`${id}@${best}`);
  }

  /** Queue thumbnails; requests are coalesced and sent to the worker on the next tick. */
  requestThumbs(id: ID, times: number[], keyOnly: boolean, height: number) {
    if (!this.ensureOpen(id)) return;
    const inflight = this.inflight.get(id);
    const missing = times.filter((t) => !this.thumbs.has(`${id}@${t}`) && !inflight?.has(t));
    if (!missing.length) return;
    let p = this.pendingThumbs.get(id);
    if (!p || p.keyOnly !== keyOnly || p.height !== height) {
      p = { times: new Set(), keyOnly, height };
      this.pendingThumbs.set(id, p);
    }
    for (const t of missing) p.times.add(t);
    if (this.flushTimer === null) this.flushTimer = window.setTimeout(() => this.flushThumbs(), 60);
  }

  private flushThumbs() {
    this.flushTimer = null;
    for (const [id, p] of this.pendingThumbs) {
      const times = [...p.times];
      if (!times.length) continue;
      // The latest request replaces whatever the worker had queued for this asset.
      this.inflight.set(id, new Set(times));
      this.send({ type: 'thumbs', assetId: id, times, keyOnly: p.keyOnly, height: p.height });
    }
    this.pendingThumbs.clear();
  }

  getPeaks(id: ID): PeaksData | undefined {
    const p = this.peaks.get(id);
    if (!p && !this.peaksRequested.has(id)) this.requestPeaks(id);
    return p;
  }

  requestPeaks(id: ID) {
    if (this.peaksRequested.has(id)) return;
    const a = media.get(id);
    if (!a || a.status !== 'ready' || !a.meta.hasAudio) return;
    this.peaksRequested.add(id);
    if (a.fallbackAudio) {
      void this.peaksFromBuffer(id, a.fallbackAudio);
      return;
    }
    if (!this.ensureOpen(id)) return;
    this.send({ type: 'peaks', assetId: id, rate: PEAKS_RATE });
  }

  /** Main-thread peaks for assets decoded with decodeAudioData. */
  private async peaksFromBuffer(id: ID, buf: AudioBuffer) {
    const total = Math.ceil(buf.duration * PEAKS_RATE) + 1;
    const out = new Float32Array(total * 2);
    const per = buf.sampleRate / PEAKS_RATE;
    const chans = Math.min(2, buf.numberOfChannels);
    for (let ch = 0; ch < chans; ch++) {
      const data = buf.getChannelData(ch);
      for (let b = 0; b < total; b++) {
        const s = Math.floor(b * per);
        const e = Math.min(data.length, Math.floor((b + 1) * per));
        let mn = out[b * 2];
        let mx = out[b * 2 + 1];
        for (let i = s; i < e; i++) {
          const v = data[i];
          if (v < mn) mn = v;
          if (v > mx) mx = v;
        }
        out[b * 2] = mn;
        out[b * 2 + 1] = mx;
        if (b % 20000 === 0) await new Promise((r) => setTimeout(r, 0));
      }
    }
    this.peaks.set(id, { rate: PEAKS_RATE, levels: buildLevels(out, total), filled: total, done: true });
    this.notify();
  }
}

function buildLevels(base: Float32Array, filled: number): Float32Array[] {
  const levels: Float32Array[] = [base];
  let prev = base;
  let n = filled;
  while (n > 64 && levels.length < 14) {
    const m = Math.ceil(n / 2);
    const next = new Float32Array(m * 2);
    for (let i = 0; i < m; i++) {
      const a = i * 2;
      const b = Math.min(n - 1, a + 1);
      next[i * 2] = Math.min(prev[a * 2], prev[b * 2]);
      next[i * 2 + 1] = Math.max(prev[a * 2 + 1], prev[b * 2 + 1]);
    }
    levels.push(next);
    prev = next;
    n = m;
  }
  return levels;
}

/** Peak amplitude (0..1) over asset time range [t0, t1). */
export function peakRange(p: PeaksData, t0: number, t1: number): [number, number] {
  const b0 = t0 * p.rate;
  const b1 = t1 * p.rate;
  const span = Math.max(1, b1 - b0);
  let level = Math.max(0, Math.min(p.levels.length - 1, Math.floor(Math.log2(span))));
  const arr = p.levels[level];
  const scale = 1 << level;
  const s = Math.max(0, Math.floor(b0 / scale));
  const e = Math.min(arr.length / 2, Math.max(s + 1, Math.ceil(b1 / scale)));
  let mn = 0;
  let mx = 0;
  for (let i = s; i < e; i++) {
    const a = arr[i * 2];
    const b = arr[i * 2 + 1];
    if (a < mn) mn = a;
    if (b > mx) mx = b;
  }
  return [mn, mx];
}

function insertSorted(arr: number[], v: number) {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] < v) lo = mid + 1;
    else hi = mid;
  }
  if (arr[lo] !== v) arr.splice(lo, 0, v);
}

function splitKey(key: string): [ID, number] {
  const i = key.lastIndexOf('@');
  return [key.slice(0, i), Number(key.slice(i + 1))];
}

export const previews = new PreviewService();

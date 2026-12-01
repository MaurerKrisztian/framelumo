/**
 * The spectrogram: how much of each frequency there is over time, as colours.
 *
 * Spectra are computed in a worker, one per pixel column at the current zoom (or one per 1/16 of
 * a window when zoomed in further), and cached by their place on the timeline, so scrolling only
 * computes the columns that come into view and an edit only recomputes from the changed point on.
 * Columns appear as they arrive; while new ones are missing (after zooming), the previous picture
 * is shown stretched to the new zoom.
 */
import { read, type Doc } from '../engine/doc';
import { byteToDb } from '../engine/fft';
import type { SpectroRequest, SpectroResponse } from '../engine/spectro.worker';
import type { SpecSettings } from '../store';
import type { ViewState } from '../store';

/** Lowest frequency shown on the logarithmic scale. */
export const MIN_FREQ = 30;
const BATCH = 128;
const MAX_IN_FLIGHT = 2;
/** Spectra kept per channel (about 1 kB each at the default detail). */
const CACHE_LIMIT = 16000;

/** The inferno colour map (perceptually even, readable from silence to loud). */
const INFERNO: [number, number, number][] = [
  [0, 0, 4],
  [22, 11, 57],
  [66, 10, 104],
  [106, 23, 110],
  [147, 38, 103],
  [188, 55, 84],
  [221, 81, 58],
  [243, 120, 25],
  [252, 165, 10],
  [246, 215, 70],
  [252, 255, 164],
];

function makeLut(range: number): Uint32Array {
  const lut = new Uint32Array(256);
  for (let b = 0; b < 256; b++) {
    const t = Math.min(1, Math.max(0, (byteToDb(b) + range) / range));
    const x = t * (INFERNO.length - 1);
    const i = Math.min(INFERNO.length - 2, Math.floor(x));
    const f = x - i;
    const [r0, g0, b0] = INFERNO[i];
    const [r1, g1, b1] = INFERNO[i + 1];
    const r = Math.round(r0 + (r1 - r0) * f);
    const g = Math.round(g0 + (g1 - g0) * f);
    const bl = Math.round(b0 + (b1 - b0) * f);
    lut[b] = (255 << 24) | (bl << 16) | (g << 8) | r; // RGBA bytes, little-endian
  }
  return lut;
}

/** Frequency at a height t (0 = top, 1 = bottom) of a lane. */
export function freqAt(t: number, scale: SpecSettings['scale'], sampleRate: number): number {
  const nyquist = sampleRate / 2;
  return scale === 'log' ? MIN_FREQ * Math.pow(nyquist / MIN_FREQ, 1 - t) : nyquist * (1 - t);
}

/** Height (0 = top, 1 = bottom) of a frequency in a lane. */
export function heightOf(freq: number, scale: SpecSettings['scale'], sampleRate: number): number {
  const nyquist = sampleRate / 2;
  return scale === 'log' ? 1 - Math.log(freq / MIN_FREQ) / Math.log(nyquist / MIN_FREQ) : 1 - freq / nyquist;
}

interface RowMap {
  /** Per pixel row: the bins it covers (the loudest is shown), or one bin and a blend with the next. */
  lo: Int32Array;
  hi: Int32Array;
  frac: Float32Array;
}

function rowMap(h: number, scale: SpecSettings['scale'], sampleRate: number, size: number): RowMap {
  const bins = size / 2;
  const binHz = sampleRate / size;
  const lo = new Int32Array(h);
  const hi = new Int32Array(h);
  const frac = new Float32Array(h);
  for (let y = 0; y < h; y++) {
    const top = freqAt(y / h, scale, sampleRate) / binHz;
    const bottom = freqAt((y + 1) / h, scale, sampleRate) / binHz;
    if (top - bottom >= 1) {
      lo[y] = Math.max(0, Math.min(bins - 1, Math.ceil(bottom)));
      hi[y] = Math.max(lo[y], Math.min(bins - 1, Math.floor(top)));
    } else {
      const center = Math.max(0, Math.min(bins - 1, (top + bottom) / 2));
      lo[y] = Math.floor(center);
      hi[y] = lo[y];
      frac[y] = center - lo[y];
    }
  }
  return { lo, hi, frac };
}

/** Frame where two versions of a document first differ (their length when one continues the other). */
function firstChange(a: Doc, b: Doc): number {
  const n = Math.min(a.segments.length, b.segments.length);
  for (let i = 0; i < n; i++) {
    const x = a.segments[i];
    const y = b.segments[i];
    if (x.block === y.block && x.offset === y.offset && x.length === y.length) continue;
    return a.starts[i] + (x.block === y.block && x.offset === y.offset ? Math.min(x.length, y.length) : 0);
  }
  return Math.min(a.length, b.length);
}

interface Job {
  id: number;
  key: string;
  doc: Doc;
  js: number[];
}

interface Area {
  top: number;
  height: number;
}

export class SpectroView {
  private worker: Worker | null = null;
  private seq = 0;
  private queue: Job[] = [];
  private inFlight = new Map<number, Job>();
  private pending = new Set<number>();
  /** Per channel: spectrum of column j (centred at (j + 0.5)·hop). */
  private caches: Map<number, Uint8Array>[] = [];
  private key = '';
  private doc: Doc | null = null;
  private docVersion = 0;
  private size = 2048;
  private hop = 1;
  private notifyRaf = 0;
  // Painting
  private lut: Uint32Array | null = null;
  private lutRange = 0;
  private rows = new Map<string, RowMap>();
  private scratch: HTMLCanvasElement | null = null;
  private img: ImageData | null = null;
  private paintKey = '';
  /** Per pixel column: the spectrum to show, and how much of the next one to blend in. */
  private colJ = new Int32Array(0);
  private colW = new Float32Array(0);
  /** The spectra the view needs (both of a blended pair). */
  private need = new Int32Array(0);
  private needCount = 0;
  private painted = new Uint8Array(0);
  private snap: { canvas: HTMLCanvasElement; start: number; fppDev: number; docVersion: number; look: string } | null = null;

  constructor(private readonly onData: () => void) {}

  /** Stops the worker and forgets everything (the view starts over if it is drawn again). */
  dispose() {
    this.worker?.terminate();
    this.worker = null;
    cancelAnimationFrame(this.notifyRaf);
    this.notifyRaf = 0;
    this.caches = [];
    this.queue = [];
    this.inFlight.clear();
    this.pending.clear();
    this.doc = null;
    this.key = '';
    this.paintKey = '';
    this.snap = null;
  }

  private ensureWorker(): Worker {
    if (!this.worker) {
      const w = new Worker(new URL('../engine/spectro.worker.ts', import.meta.url), { type: 'module' });
      w.onmessage = (e: MessageEvent<SpectroResponse>) => this.onResult(e.data);
      w.onerror = (e) => {
        e.preventDefault();
        console.warn('[spectrogram]', e.message);
      };
      this.worker = w;
    }
    return this.worker;
  }

  /** Keeps the cache in step with the document and the column spacing. */
  private sync(doc: Doc, size: number, hop: number) {
    if (doc !== this.doc) {
      const prev = this.doc;
      this.doc = doc;
      this.docVersion++;
      this.queue = [];
      this.pending.clear();
      if (!prev || prev.channels !== doc.channels || prev.sampleRate !== doc.sampleRate) {
        this.caches = Array.from({ length: doc.channels }, () => new Map());
      } else {
        // Keep the columns that end before the first change.
        const changed = firstChange(prev, doc);
        const half = this.size / 2;
        for (const cache of this.caches) for (const j of cache.keys()) if ((j + 0.5) * this.hop + half > changed) cache.delete(j);
      }
    }
    const key = `${size}/${hop}`;
    if (key !== this.key) {
      this.key = key;
      this.size = size;
      this.hop = hop;
      this.caches = Array.from({ length: doc.channels }, () => new Map());
      this.queue = [];
      this.pending.clear();
    }
  }

  /** The audio for a batch of columns, per channel, and where each column's window starts in it. */
  private gather(job: Job): { channels: Float32Array[]; starts: Int32Array } {
    const doc = job.doc;
    const size = this.size;
    const starts = job.js.map((j) => Math.round((j + 0.5) * this.hop - size / 2));
    const first = starts[0];
    const last = starts[starts.length - 1];
    const span = last + size - first;
    if (span <= starts.length * size) {
      // Overlapping windows: one stretch of audio.
      const a = Math.max(0, first);
      const b = Math.min(doc.length, last + size);
      const planes = b > a ? read(doc, a, b) : [];
      const channels = Array.from({ length: doc.channels }, (_, c) => {
        const data = new Float32Array(span);
        if (planes[c]) data.set(planes[c], a - first);
        return data;
      });
      return { channels, starts: Int32Array.from(starts, (s) => s - first) };
    }
    // Far apart (zoomed out): each window on its own.
    const channels = Array.from({ length: doc.channels }, () => new Float32Array(starts.length * size));
    starts.forEach((s, i) => {
      const a = Math.max(0, s);
      const b = Math.min(doc.length, s + size);
      if (b <= a) return;
      const planes = read(doc, a, b);
      for (let c = 0; c < doc.channels; c++) channels[c].set(planes[c], i * size + (a - s));
    });
    return { channels, starts: Int32Array.from(starts, (_, i) => i * size) };
  }

  private pump() {
    while (this.inFlight.size < MAX_IN_FLIGHT && this.queue.length) {
      const job = this.queue.shift()!;
      job.id = ++this.seq;
      const { channels, starts } = this.gather(job);
      this.inFlight.set(job.id, job);
      const req: SpectroRequest = { id: job.id, size: this.size, channels, starts };
      this.ensureWorker().postMessage(req, [...channels.map((c) => c.buffer), starts.buffer]);
    }
  }

  private onResult({ id, spectra }: SpectroResponse) {
    const job = this.inFlight.get(id);
    this.inFlight.delete(id);
    if (job && job.key === this.key && job.doc === this.doc) {
      const bins = this.size / 2;
      job.js.forEach((j, i) => {
        spectra.forEach((s, c) => this.caches[c]?.set(j, s.subarray(i * bins, (i + 1) * bins)));
        this.pending.delete(j);
      });
      // Forget the oldest columns when the cache grows too big.
      for (const cache of this.caches) {
        if (cache.size <= CACHE_LIMIT) continue;
        let drop = cache.size - CACHE_LIMIT * 0.75;
        for (const j of cache.keys()) {
          if (drop-- <= 0) break;
          cache.delete(j);
        }
      }
      if (!this.notifyRaf)
        this.notifyRaf = requestAnimationFrame(() => {
          this.notifyRaf = 0;
          this.onData();
        });
    }
    this.pump();
  }

  /** Asks for the columns that aren't cached or on their way (the visible ones, newest view first). */
  private request(js: Int32Array, count: number) {
    const cache = this.caches[0];
    if (!cache) return;
    for (const job of this.queue) for (const j of job.js) this.pending.delete(j);
    this.queue = [];
    let batch: number[] = [];
    let last = Number.NaN;
    for (let i = 0; i < count; i++) {
      const j = js[i];
      if (j === last || j < 0) continue;
      last = j;
      if (cache.has(j) || this.pending.has(j)) continue;
      this.pending.add(j);
      batch.push(j);
      if (batch.length === BATCH) {
        this.queue.push({ id: 0, key: this.key, doc: this.doc!, js: batch });
        batch = [];
      }
    }
    if (batch.length) this.queue.push({ id: 0, key: this.key, doc: this.doc!, js: batch });
    this.pump();
  }

  /**
   * Draws the spectrogram of every channel into `area` (device pixels) of `ctx`, which is `W`
   * pixels wide. Missing columns are requested and drawn when they arrive (`onData`).
   */
  draw(ctx: CanvasRenderingContext2D, W: number, doc: Doc, view: ViewState, dpr: number, area: Area, settings: SpecSettings) {
    const size = settings.size;
    const fppDev = view.fpp / dpr;
    // Column spacing: one per pixel, but no closer than 1/16 of a window, on a 4-steps-per-octave
    // grid so smooth zooming doesn't start over at every step.
    const hop = Math.pow(2, Math.round(Math.log2(Math.max(fppDev, size / 16)) * 4) / 4);
    this.sync(doc, size, hop);

    const xEnd = Math.max(0, Math.min(W, Math.ceil((doc.length - view.start) / fppDev)));
    const channels = doc.channels;
    const laneH = Math.floor(area.height / channels);
    const look = `${settings.scale}/${settings.range}/${size}/${laneH}/${channels}`;
    const paintKey = `${this.key}/${this.docVersion}/${view.start}/${fppDev}/${W}/${area.height}/${look}`;

    if (paintKey !== this.paintKey) {
      this.paintKey = paintKey;
      if (!this.scratch) this.scratch = document.createElement('canvas');
      if (this.scratch.width !== W || this.scratch.height !== area.height) {
        this.scratch.width = W;
        this.scratch.height = area.height;
      }
      if (!this.img || this.img.width !== W || this.img.height !== area.height) this.img = new ImageData(W, Math.max(1, area.height));
      else new Uint32Array(this.img.data.buffer).fill(0);
      if (this.colJ.length !== W) {
        this.colJ = new Int32Array(W);
        this.colW = new Float32Array(W);
        this.need = new Int32Array(W * 2);
        this.painted = new Uint8Array(W);
      } else this.painted.fill(0);
      const jMax = Math.ceil(doc.length / hop - 0.5) - 1;
      // Zoomed in further than the spectra are apart: blend neighbours, so it stays smooth.
      const blend = hop > 2 * fppDev;
      let n = 0;
      for (let i = 0; i < W; i++) {
        const u = (view.start + (i + 0.5) * fppDev) / hop - (blend ? 0.5 : 0);
        let j = Math.floor(u);
        let w = blend ? u - j : 0;
        if (j < 0) {
          j = 0;
          w = 0;
        }
        if (j >= jMax) w = 0;
        const ok = i < xEnd && j <= jMax;
        this.colJ[i] = ok ? Math.min(j, jMax) : -1;
        this.colW[i] = ok ? w : 0;
        if (ok) {
          if (!n || this.need[n - 1] !== this.colJ[i]) this.need[n++] = this.colJ[i];
          if (w > 0) this.need[n++] = this.colJ[i] + 1;
        }
      }
      this.needCount = n;
    }
    this.request(this.need, this.needCount);

    if (this.lutRange !== settings.range || !this.lut) {
      this.lut = makeLut(settings.range);
      this.lutRange = settings.range;
    }
    const rowKey = `${laneH}/${settings.scale}/${doc.sampleRate}/${size}`;
    let map = this.rows.get(rowKey);
    if (!map) {
      if (this.rows.size > 8) this.rows.clear();
      map = rowMap(laneH, settings.scale, doc.sampleRate, size);
      this.rows.set(rowKey, map);
    }

    // Paint the columns whose spectra are here and not painted yet.
    const img = this.img!;
    const px = new Uint32Array(img.data.buffer);
    const lut = this.lut;
    const bins = size / 2;
    let missing = 0;
    let x0 = W;
    let x1 = -1;
    /** The level for pixel row y from spectrum s: the loudest bin in the row, or a blend of two. */
    const level = (s: Uint8Array, y: number): number => {
      const lo = map.lo[y];
      const hi = map.hi[y];
      if (hi > lo) {
        let v = s[lo];
        for (let k = lo + 1; k <= hi; k++) if (s[k] > v) v = s[k];
        return v;
      }
      const a = s[lo];
      return a + (s[lo + 1 < bins ? lo + 1 : lo] - a) * map.frac[y];
    };
    for (let i = 0; i < xEnd; i++) {
      if (this.painted[i]) continue;
      const j = this.colJ[i];
      if (j < 0) continue;
      const w = this.colW[i];
      const first = this.caches.map((c) => c.get(j));
      const second = w > 0 ? this.caches.map((c) => c.get(j + 1)) : first;
      if (first.some((s) => !s) || second.some((s) => !s)) {
        missing++;
        continue;
      }
      for (let c = 0; c < channels; c++) {
        const s0 = first[c]!;
        const s1 = second[c]!;
        const base = c * laneH;
        for (let y = 0; y < laneH; y++) {
          const v0 = level(s0, y);
          const v = w > 0 ? v0 + (level(s1, y) - v0) * w : v0;
          px[(base + y) * W + i] = lut[v | 0];
        }
      }
      this.painted[i] = 1;
      if (i < x0) x0 = i;
      if (i > x1) x1 = i;
    }
    const scratch = this.scratch!;
    const sctx = scratch.getContext('2d')!;
    if (x1 >= x0) sctx.putImageData(img, 0, 0, x0, 0, x1 - x0 + 1, area.height);

    // While columns are missing, show the last full picture stretched to the new zoom.
    const snap = this.snap;
    if (missing && snap && snap.docVersion === this.docVersion && snap.look === look) {
      const dx = (snap.start - view.start) / fppDev;
      const dw = (snap.canvas.width * snap.fppDev) / fppDev;
      ctx.drawImage(snap.canvas, dx, area.top, dw, snap.canvas.height);
    }
    ctx.drawImage(scratch, 0, area.top);
    if (!missing && xEnd > 0) {
      if (!this.snap || this.snap.canvas.width !== W || this.snap.canvas.height !== area.height) {
        const canvas = document.createElement('canvas');
        canvas.width = W;
        canvas.height = area.height;
        this.snap = { canvas, start: 0, fppDev: 1, docVersion: 0, look: '' };
      }
      const s = this.snap;
      const c2 = s.canvas.getContext('2d')!;
      c2.clearRect(0, 0, W, area.height);
      c2.drawImage(scratch, 0, 0);
      s.start = view.start;
      s.fppDev = fppDev;
      s.docVersion = this.docVersion;
      s.look = look;
    }
  }

  /** True while columns of the current view are still being computed. */
  get busy(): boolean {
    return this.queue.length > 0 || this.inFlight.size > 0;
  }
}

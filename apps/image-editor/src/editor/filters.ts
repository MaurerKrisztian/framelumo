/**
 * Filter looks: tone curves per channel, saturation, black-and-white, split toning, plus a few
 * adjustments (grain, vignette…) added on top of the user's own. The curves become a 256-entry
 * lookup texture, so any look costs the same on the GPU.
 */
import type { Adjust } from './doc';

type Pt = [number, number];

export interface FilterDef {
  id: string;
  name: string;
  curves?: { rgb?: Pt[]; r?: Pt[]; g?: Pt[]; b?: Pt[] };
  /** Saturation multiplier (1 = unchanged). */
  sat?: number;
  /** Black and white amount (0–1). */
  mono?: number;
  /** Colour added in the shadows and the highlights (−0.2…0.2 per channel). */
  shadows?: [number, number, number];
  highlights?: [number, number, number];
  /** Added to the user's adjustments (scaled by the filter strength). */
  adjust?: Partial<Adjust>;
}

export const FILTERS: FilterDef[] = [
  { id: 'none', name: 'Original' },
  { id: 'vivid', name: 'Vivid', sat: 1.35, curves: { rgb: [[0, 0], [64, 56], [192, 206], [255, 255]] } },
  { id: 'airy', name: 'Airy', sat: 0.95, curves: { rgb: [[0, 22], [128, 152], [255, 255]] }, highlights: [0.015, 0.01, 0] },
  { id: 'golden', name: 'Golden', sat: 1.08, curves: { r: [[0, 0], [128, 142], [255, 255]], g: [[0, 0], [128, 132], [255, 252]], b: [[0, 0], [128, 110], [255, 232]] } },
  { id: 'arctic', name: 'Arctic', sat: 0.95, curves: { r: [[0, 0], [128, 116], [255, 242]], b: [[0, 12], [128, 144], [255, 255]] } },
  { id: 'cinematic', name: 'Cinematic', sat: 1.08, curves: { rgb: [[0, 8], [64, 54], [192, 206], [255, 248]] }, shadows: [-0.05, 0.02, 0.07], highlights: [0.07, 0.02, -0.06] },
  { id: 'film', name: 'Film', sat: 0.9, curves: { rgb: [[0, 22], [64, 70], [128, 134], [192, 200], [255, 242]], r: [[0, 6], [255, 255]], b: [[0, 22], [255, 232]] }, adjust: { grain: 18 } },
  { id: 'matte', name: 'Matte', sat: 0.85, curves: { rgb: [[0, 42], [60, 72], [190, 198], [255, 236]] } },
  { id: 'instant', name: 'Instant', sat: 0.85, curves: { rgb: [[0, 30], [128, 140], [255, 240]], b: [[0, 40], [255, 222]] }, highlights: [0.03, 0.015, 0], adjust: { vignette: -12 } },
  { id: 'summer', name: 'Summer', sat: 1.25, curves: { rgb: [[0, 0], [128, 140], [255, 255]], r: [[0, 0], [128, 136], [255, 255]], b: [[0, 0], [128, 120], [255, 242]] } },
  { id: 'autumn', name: 'Autumn', sat: 1.15, curves: { r: [[0, 4], [128, 146], [255, 255]], g: [[0, 0], [128, 126], [255, 245]], b: [[0, 0], [128, 100], [255, 220]] } },
  { id: 'forest', name: 'Forest', sat: 1.05, curves: { r: [[0, 0], [128, 120], [255, 245]], g: [[0, 6], [128, 138], [255, 255]], b: [[0, 4], [128, 124], [255, 240]] }, shadows: [-0.02, 0.03, 0] },
  { id: 'ocean', name: 'Ocean', sat: 1.1, curves: { r: [[0, 0], [128, 114], [255, 240]], g: [[0, 4], [128, 132], [255, 255]], b: [[0, 14], [128, 146], [255, 255]] } },
  { id: 'rose', name: 'Rose', sat: 0.95, curves: { r: [[0, 12], [128, 142], [255, 255]], g: [[0, 0], [128, 120], [255, 242]], b: [[0, 12], [128, 134], [255, 250]] } },
  { id: 'pastel', name: 'Pastel', sat: 0.7, curves: { rgb: [[0, 44], [128, 152], [255, 250]] }, highlights: [0.02, 0, 0.02] },
  { id: 'retro', name: 'Retro', sat: 0.9, curves: { r: [[0, 22], [128, 146], [255, 255]], g: [[0, 10], [128, 132], [255, 245]], b: [[0, 32], [128, 108], [255, 200]] }, adjust: { fade: 15 } },
  { id: 'vintage', name: 'Vintage', sat: 0.78, curves: { rgb: [[0, 28], [128, 128], [255, 226]], r: [[0, 28], [255, 255]], g: [[0, 10], [255, 240]], b: [[0, 40], [255, 200]] }, adjust: { vignette: -25, grain: 12 } },
  { id: 'chrome', name: 'Chrome', sat: 1.2, curves: { rgb: [[0, 0], [70, 58], [190, 210], [255, 255]] }, highlights: [0, 0.01, 0.03] },
  { id: 'dramatic', name: 'Dramatic', sat: 0.85, curves: { rgb: [[0, 0], [70, 44], [180, 212], [255, 255]] }, adjust: { clarity: 25, vignette: -20 } },
  { id: 'moody', name: 'Moody', sat: 0.72, curves: { rgb: [[0, 12], [80, 62], [180, 170], [255, 230]] }, shadows: [-0.02, 0.01, 0.05], adjust: { vignette: -30 } },
  { id: 'lomo', name: 'Lomo', sat: 1.4, curves: { rgb: [[0, 0], [64, 48], [192, 214], [255, 255]] }, adjust: { vignette: -45 } },
  { id: 'bw', name: 'B&W', mono: 1, curves: { rgb: [[0, 0], [64, 60], [192, 198], [255, 255]] } },
  { id: 'noir', name: 'Noir', mono: 1, curves: { rgb: [[0, 0], [50, 26], [128, 128], [200, 228], [255, 255]] }, adjust: { vignette: -20 } },
  { id: 'silver', name: 'Silver', mono: 1, curves: { rgb: [[0, 26], [128, 140], [255, 246]] } },
  { id: 'sepia', name: 'Sepia', mono: 1, curves: { r: [[0, 22], [128, 156], [255, 255]], g: [[0, 10], [128, 130], [255, 240]], b: [[0, 0], [128, 96], [255, 210]] } },
];

export const FILTER_MAP: Record<string, FilterDef> = Object.fromEntries(FILTERS.map((f) => [f.id, f]));
export const filterDef = (id: string): FilterDef => FILTER_MAP[id] ?? FILTERS[0];

/** Monotone cubic interpolation (Fritsch–Carlson) through the points, sampled at 0…255. */
export function curveTable(points: Pt[] | undefined): Float32Array {
  const out = new Float32Array(256);
  if (!points || points.length < 2) {
    for (let i = 0; i < 256; i++) out[i] = i / 255;
    return out;
  }
  const pts = [...points].sort((a, b) => a[0] - b[0]);
  const n = pts.length;
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const d = new Array<number>(n - 1);
  for (let i = 0; i < n - 1; i++) d[i] = (ys[i + 1] - ys[i]) / Math.max(1e-6, xs[i + 1] - xs[i]);
  const m = new Array<number>(n);
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) {
      m[i] = 0;
      m[i + 1] = 0;
      continue;
    }
    const a = m[i] / d[i];
    const b = m[i + 1] / d[i];
    const s = a * a + b * b;
    if (s > 9) {
      const t = 3 / Math.sqrt(s);
      m[i] = t * a * d[i];
      m[i + 1] = t * b * d[i];
    }
  }
  let seg = 0;
  for (let x = 0; x < 256; x++) {
    let y: number;
    if (x <= xs[0]) y = ys[0];
    else if (x >= xs[n - 1]) y = ys[n - 1];
    else {
      while (seg < n - 2 && x > xs[seg + 1]) seg++;
      const h = xs[seg + 1] - xs[seg];
      const t = (x - xs[seg]) / h;
      const t2 = t * t;
      const t3 = t2 * t;
      y = (2 * t3 - 3 * t2 + 1) * ys[seg] + (t3 - 2 * t2 + t) * h * m[seg] + (-2 * t3 + 3 * t2) * ys[seg + 1] + (t3 - t2) * h * m[seg + 1];
    }
    out[x] = Math.min(1, Math.max(0, y / 255));
  }
  return out;
}

/** The filter's curves as RGBA bytes for a 256×1 texture (master curve, then each channel's). */
export function curveLut(f: FilterDef): Uint8Array {
  const master = curveTable(f.curves?.rgb);
  const r = curveTable(f.curves?.r);
  const g = curveTable(f.curves?.g);
  const b = curveTable(f.curves?.b);
  const at = (table: Float32Array, v: number) => {
    const x = v * 255;
    const i = Math.min(254, Math.floor(x));
    const t = x - i;
    return table[i] * (1 - t) + table[i + 1] * t;
  };
  const lut = new Uint8Array(256 * 4);
  for (let i = 0; i < 256; i++) {
    const v = master[i];
    lut[i * 4] = Math.round(at(r, v) * 255);
    lut[i * 4 + 1] = Math.round(at(g, v) * 255);
    lut[i * 4 + 2] = Math.round(at(b, v) * 255);
    lut[i * 4 + 3] = 255;
  }
  return lut;
}

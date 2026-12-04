/**
 * Brush strokes of masks, turned into pixels the GPU reads. A mask's strokes are stamped as soft
 * round dabs into a canvas the size of the picture (at most 2048 px on its long side; masks are
 * soft, so that is plenty): red holds what was painted in, green what was painted out. Dabs
 * combine with "lighten" (the maximum), so overlapping dabs and strokes never build up: a stroke
 * paints at its flow, however often it crosses itself, like a brush at 100% flow.
 *
 * Painting is incremental: the stroke being drawn is stamped as the pointer moves, and only the
 * changed region is uploaded to the GPU. Undo, or a stroke from a saved edit, redraws from the
 * strokes, which gives exactly the same pixels because dab positions depend only on the path.
 */
import type { Mask, MaskStroke } from './doc';

const MAX_SIDE = 2048;
const SPRITE = 256;

export interface DirtyRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface MaskRaster {
  /** Unique per raster (a new one after the picture size changed). */
  key: string;
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  /** Raster pixels per source pixel. */
  scale: number;
  /** Increases on every change. */
  version: number;
  /** Changes since `dirtyFrom` (a version the GPU has), for partial uploads. */
  dirtyFrom: number;
  dirty: DirtyRect | null;
  /** The GPU calls this once it has uploaded `version`. */
  ack(version: number): void;
}

interface RasterState extends MaskRaster {
  ctx: CanvasRenderingContext2D;
  srcW: number;
  srcH: number;
  /** Strokes stamped in, in order. */
  drawn: MaskStroke[];
}

/** How far a stroke has been stamped: points done and the distance to the next dab. */
const progress = new WeakMap<MaskStroke, { next: number; carry: number }>();

const rasters = new Map<string, RasterState>();
let rasterCounter = 0;
let versionCounter = 0;
/** Bumped on any raster change (the canvas uses it to know it must redraw). */
export let maskPixelsVersion = 0;

let live: { maskId: string; stroke: MaskStroke } | null = null;

/** Starts showing a stroke as it is drawn (not yet in the document). */
export function beginLiveStroke(maskId: string, stroke: MaskStroke) {
  live = { maskId, stroke };
  maskPixelsVersion++;
}

/** The live stroke got more points. */
export function touchLiveStroke() {
  maskPixelsVersion++;
}

/** Stops showing the live stroke (it was committed to the document, or cancelled). */
export function endLiveStroke() {
  live = null;
  maskPixelsVersion++;
}

export const liveStrokeMask = () => live?.maskId ?? null;

function bump(r: RasterState) {
  r.version = ++versionCounter;
  maskPixelsVersion++;
}

function grow(r: RasterState, x: number, y: number, w: number, h: number) {
  const x0 = Math.max(0, Math.floor(x));
  const y0 = Math.max(0, Math.floor(y));
  const x1 = Math.min(r.width, Math.ceil(x + w));
  const y1 = Math.min(r.height, Math.ceil(y + h));
  if (x1 <= x0 || y1 <= y0) return;
  const d = r.dirty;
  if (!d) r.dirty = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  else {
    const nx = Math.min(d.x, x0);
    const ny = Math.min(d.y, y0);
    r.dirty = { x: nx, y: ny, w: Math.max(d.x + d.w, x1) - nx, h: Math.max(d.y + d.h, y1) - ny };
  }
}

function create(srcW: number, srcH: number): RasterState {
  const scale = Math.min(1, MAX_SIDE / Math.max(srcW, srcH));
  const width = Math.max(1, Math.round(srcW * scale));
  const height = Math.max(1, Math.round(srcH * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false })!;
  const r: RasterState = {
    key: `mask-raster-${++rasterCounter}`,
    canvas,
    ctx,
    width,
    height,
    scale,
    version: ++versionCounter,
    dirtyFrom: 0,
    dirty: null,
    srcW,
    srcH,
    drawn: [],
    ack(version: number) {
      if (version !== r.version) return;
      r.dirtyFrom = version;
      r.dirty = null;
    },
  };
  clear(r);
  return r;
}

function clear(r: RasterState) {
  r.ctx.globalCompositeOperation = 'source-over';
  r.ctx.fillStyle = '#000';
  r.ctx.fillRect(0, 0, r.width, r.height);
  r.drawn = [];
  // Everything changed: the GPU must take the whole canvas.
  r.dirtyFrom = -1;
  r.dirty = { x: 0, y: 0, w: r.width, h: r.height };
  bump(r);
}

// ---------------------------------------------------------------------------
// Dabs
// ---------------------------------------------------------------------------

const sprites = new Map<string, [HTMLCanvasElement, HTMLCanvasElement]>();

/** The falloff of a dab: full inside the hard core, then a smooth edge. */
export function dabFalloff(r: number, hardness: number): number {
  const core = Math.min(0.98, Math.max(0, hardness));
  if (r <= core) return 1;
  if (r >= 1) return 0;
  const t = (r - core) / (1 - core);
  return 1 - t * t * (3 - 2 * t);
}

/**
 * Two dab images per brush: one combined with "lighten" raises its channel, the other combined
 * with "darken" lowers the opposite channel (painting in clears earlier painting out, and back).
 */
function spritesFor(mode: MaskStroke['mode'], hardness: number, flow: number): [HTMLCanvasElement, HTMLCanvasElement] {
  const key = `${mode}:${hardness.toFixed(2)}:${flow.toFixed(2)}`;
  const hit = sprites.get(key);
  if (hit) return hit;
  const make = (bg: string, color: (v: number) => string) => {
    const c = document.createElement('canvas');
    c.width = c.height = SPRITE;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, SPRITE, SPRITE);
    const half = SPRITE / 2;
    const g = ctx.createRadialGradient(half, half, 0, half, half, half - 1);
    for (let i = 0; i <= 24; i++) {
      const r = i / 24;
      g.addColorStop(r, color(flow * dabFalloff(r, hardness)));
    }
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(half, half, half - 1, 0, Math.PI * 2);
    ctx.fill();
    return c;
  };
  const b = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255);
  const pair: [HTMLCanvasElement, HTMLCanvasElement] =
    mode === 'add'
      ? [make('#000', (v) => `rgb(${b(v)},0,0)`), make('#fff', (v) => `rgb(255,${b(1 - v)},255)`)]
      : [make('#000', (v) => `rgb(0,${b(v)},0)`), make('#fff', (v) => `rgb(${b(1 - v)},255,255)`)];
  if (sprites.size > 24) sprites.clear();
  sprites.set(key, pair);
  return pair;
}

/** Distance between dabs, in source pixels. */
const spacingOf = (s: MaskStroke, scale: number) => Math.max(0.6 / scale, s.size * 0.1);

/** Stamps the part of a stroke not stamped yet. */
function stamp(r: RasterState, s: MaskStroke) {
  const pts = s.points;
  if (pts.length < 2) return;
  let p = progress.get(s);
  const [up, down] = spritesFor(s.mode, s.hardness, s.flow);
  const ctx = r.ctx;
  const k = r.scale;
  const d = Math.max(1, s.size * k);
  let dabs = 0;
  const dab = (x: number, y: number) => {
    dabs++;
    const px = x * k - d / 2;
    const py = y * k - d / 2;
    ctx.globalCompositeOperation = 'lighten';
    ctx.drawImage(up, px, py, d, d);
    ctx.globalCompositeOperation = 'darken';
    ctx.drawImage(down, px, py, d, d);
    grow(r, px - 1, py - 1, d + 2, d + 2);
  };
  const spacing = spacingOf(s, k);
  if (!p) {
    dab(pts[0], pts[1]);
    p = { next: 2, carry: spacing };
  }
  let carry = p.carry;
  let i = p.next;
  for (; i + 1 < pts.length; i += 2) {
    const ax = pts[i - 2];
    const ay = pts[i - 1];
    const bx = pts[i];
    const by = pts[i + 1];
    const len = Math.hypot(bx - ax, by - ay);
    let t = carry;
    while (t <= len) {
      dab(ax + ((bx - ax) * t) / len, ay + ((by - ay) * t) / len);
      t += spacing;
    }
    carry = t - len;
  }
  progress.set(s, { next: i, carry });
  ctx.globalCompositeOperation = 'source-over';
  if (dabs) bump(r);
}

/** Draws a stroke from its start (a fresh progress), whatever was stamped of it before. */
function stampFresh(r: RasterState, s: MaskStroke) {
  progress.delete(s);
  stamp(r, s);
}

/**
 * The mask's brush pixels, up to date with its strokes (and the stroke being drawn, if it is
 * this mask's), or null when it has none.
 */
export function maskRaster(mask: Mask, srcW: number, srcH: number): MaskRaster | null {
  const liveStroke = live?.maskId === mask.id ? live.stroke : null;
  const strokes = mask.strokes;
  let r = rasters.get(mask.id);
  if (!strokes.length && !liveStroke) {
    if (r && r.drawn.length) clear(r);
    return null;
  }
  if (!r || r.srcW !== srcW || r.srcH !== srcH) {
    r = create(srcW, srcH);
    rasters.set(mask.id, r);
  }
  // Strokes already stamped in must be the start of the mask's strokes; otherwise (undo, a
  // cancelled stroke) start over.
  const target = liveStroke && !strokes.includes(liveStroke) ? [...strokes, liveStroke] : strokes;
  let same = r.drawn.length <= target.length;
  for (let i = 0; same && i < r.drawn.length; i++) same = r.drawn[i] === target[i];
  if (!same) clear(r);
  if (r.drawn.length && r.drawn[r.drawn.length - 1] !== target[r.drawn.length - 1]) clear(r);
  // The last stamped stroke may have grown (it was live); the rest are new.
  const start = Math.max(0, r.drawn.length - 1);
  for (let i = start; i < target.length; i++) {
    const s = target[i];
    if (i >= r.drawn.length) {
      stampFresh(r, s);
      r.drawn.push(s);
    } else stamp(r, s);
  }
  return r;
}

/** Forgets the pixels of masks that are gone (a new picture). */
export function pruneRasters(keep: Set<string>) {
  for (const id of [...rasters.keys()]) if (!keep.has(id)) rasters.delete(id);
}

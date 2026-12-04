/**
 * Putting a picture together: the GPU renders the base picture, Canvas 2D draws the layers on top.
 * Used for the export (full size) and for previews sent to agents; the on-screen canvas uses the
 * same pieces with its own view.
 */
import { ADJUST_SPECS, assets, getState, isLocalNeutral, isNeutralCurves, isNeutralMix, outputSize, type Adjust, type Curves, type Doc } from './doc';
import { curveLut, filterDef } from './filters';
import { loadFontsFor } from './fonts';
import { GlRenderer, type MaskJob, type RenderJob, type TextureInput } from './gl';
import { maskPixelsVersion, maskRaster, pruneRasters } from './masks';
import { imageToOutput, invert, type Affine } from './geometry';
import { drawLayers, transformScale } from './layers';

let renderer: GlRenderer | null = null;
let rendererSource: string | null = null;
/** Increases on every GPU render, so the screen knows when its last frame was overwritten. */
export let renderGeneration = 0;

export function getRenderer(): GlRenderer {
  renderer ??= new GlRenderer();
  return renderer;
}

/** Largest picture side the GPU takes. */
export const maxTextureSize = () => getRenderer().maxTexture;

function rendererFor(doc: Doc): GlRenderer {
  const r = getRenderer();
  if (rendererSource !== doc.source) {
    const img = assets.get(doc.source);
    if (img) r.setSource(img);
    rendererSource = doc.source;
  }
  return r;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** The user's adjustments plus the filter's own (scaled by the filter strength), within range. */
export function effectiveAdjust(doc: Doc): Adjust {
  const f = filterDef(doc.filter.id);
  if (!f.adjust || f.id === 'none') return doc.adjust;
  const out = { ...doc.adjust };
  for (const spec of ADJUST_SPECS) {
    const add = f.adjust[spec.key];
    if (add) out[spec.key] = clamp(out[spec.key] + add * doc.filter.amount, spec.min, spec.max);
  }
  return out;
}

let curveCounter = 0;
const curveLuts = new WeakMap<Curves, { key: string; lut: Uint8Array }>();
function curvesJob(c: Curves): RenderJob['curves'] {
  if (isNeutralCurves(c)) return null;
  let hit = curveLuts.get(c);
  if (!hit) {
    hit = { key: `curves${++curveCounter}`, lut: curveLut({ id: 'user', name: '', curves: c }) };
    curveLuts.set(c, hit);
  }
  return hit;
}

/** An AI mask picture as a GPU texture input. */
function assetTexture(id: string): TextureInput | null {
  const img = assets.get(id);
  return img ? { key: id, source: img, width: img.width, height: img.height } : null;
}

/** What the GPU needs for the document's masks; `overlay` is the id of a mask to tint. */
let prunedFor: Doc['masks'] | null = null;

/** Drops the brush pixels of masks that neither the document nor its undo history has. */
function pruneMaskPixels(doc: Doc) {
  if (prunedFor === doc.masks) return;
  prunedFor = doc.masks;
  const s = getState();
  const keep = new Set<string>();
  for (const d of [doc, ...(s.doc ? [s.doc, ...s.past, ...s.future] : [])]) for (const m of d.masks) keep.add(m.id);
  pruneRasters(keep);
}

export function maskJobs(doc: Doc, overlay: string | null = null): MaskJob[] {
  pruneMaskPixels(doc);
  const jobs: MaskJob[] = [];
  for (const m of doc.masks) {
    if (m.hidden) continue;
    const tint = m.id === overlay;
    if (isLocalNeutral(m.adjust) && !tint) continue;
    const raster = maskRaster(m, doc.srcW, doc.srcH);
    const job: MaskJob = { kind: m.kind, invert: m.invert, adjust: m.adjust, overlay: tint };
    if (raster) job.refine = { key: raster.key, source: raster.canvas, width: raster.width, height: raster.height, version: raster.version, dirtyFrom: raster.dirtyFrom, dirty: raster.dirty, ack: raster.ack };
    if (m.kind === 'subject') {
      const shape = assetTexture(m.asset);
      if (!shape) continue;
      job.shape = shape;
    } else if (m.kind === 'radial') job.radial = { x: m.x, y: m.y, rx: m.rx, ry: m.ry, rotation: m.rotation, feather: m.feather / 100 };
    else if (m.kind === 'linear') job.linear = { x0: m.x0, y0: m.y0, x1: m.x1, y1: m.y1 };
    else if (!raster) continue;
    jobs.push(job);
  }
  return jobs;
}

/** Everything the base picture depends on, to compare with `sameBaseKey` (cheap: by identity). */
export function baseKey(doc: Doc, extra: unknown[] = []): unknown[] {
  return [doc.source, doc.geometry, doc.adjust, doc.filter, doc.output, doc.masks, doc.curves, doc.mix, doc.cutout, maskPixelsVersion, ...extra];
}

export function sameBaseKey(a: unknown[] | null, b: unknown[]): boolean {
  if (!a || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * Renders the base picture (no layers) for a view: `view` maps render pixels to image space.
 * Returns the GPU canvas; copy from it before rendering anything else.
 */
export function renderBase(doc: Doc, width: number, height: number, view: Affine, original = false, opts: { overlay?: string | null; masks?: boolean } = {}): HTMLCanvasElement {
  const r = rendererFor(doc);
  const out = outputSize(doc);
  r.render({
    geometry: doc.geometry,
    srcW: doc.srcW,
    srcH: doc.srcH,
    adjust: effectiveAdjust(doc),
    filter: filterDef(doc.filter.id),
    filterAmount: doc.filter.amount,
    curves: curvesJob(doc.curves),
    mix: isNeutralMix(doc.mix) ? null : { hue: doc.mix.hue.map((v) => v / 100), sat: doc.mix.sat.map((v) => v / 100), lum: doc.mix.lum.map((v) => v / 100) },
    cutout: doc.cutout ? assetTexture(doc.cutout) : null,
    masks: opts.masks === false ? [] : maskJobs(doc, opts.overlay ?? null),
    width,
    height,
    view,
    outW: out.w,
    outH: out.h,
    original,
  });
  renderGeneration++;
  return r.canvas;
}

/**
 * The finished picture at its export size (or scaled to fit `maxSide`), with every layer.
 * `background` fills transparent areas (e.g. white for JPG).
 */
export async function renderOutput(doc: Doc, opts: { maxSide?: number; background?: string | null } = {}): Promise<HTMLCanvasElement> {
  await loadFontsFor(doc.layers);
  const full = outputSize(doc);
  const s = opts.maxSide ? Math.min(1, opts.maxSide / Math.max(full.w, full.h)) : 1;
  const limit = maxTextureSize();
  const fit = Math.min(1, limit / Math.max(full.w * s, full.h * s));
  const w = Math.max(1, Math.round(full.w * s * fit));
  const h = Math.max(1, Math.round(full.h * s * fit));
  const crop = doc.geometry.crop;
  const toOut = imageToOutput(crop, w, h);
  const base = renderBase(doc, w, h, invert(toOut));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  if (opts.background) {
    ctx.fillStyle = opts.background;
    ctx.fillRect(0, 0, w, h);
  }
  ctx.drawImage(base, 0, 0);
  ctx.setTransform(toOut[0], toOut[1], toOut[2], toOut[3], toOut[4], toOut[5]);
  ctx.beginPath();
  ctx.rect(crop.x, crop.y, crop.w, crop.h);
  ctx.clip();
  drawLayers(ctx, doc.layers, { scale: transformScale(toOut) });
  return canvas;
}

export const canvasToBlob = (canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> =>
  new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('The picture could not be encoded.'))), type, quality));

/** A small JPEG of the result (for agents and thumbnails). */
export async function previewBlob(doc: Doc, maxSide = 768): Promise<Blob> {
  return canvasToBlob(await renderOutput(doc, { maxSide, background: '#ffffff' }), 'image/jpeg', 0.85);
}

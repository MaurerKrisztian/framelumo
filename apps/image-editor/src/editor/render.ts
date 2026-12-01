/**
 * Putting a picture together: the GPU renders the base picture, Canvas 2D draws the layers on top.
 * Used for the export (full size) and for previews sent to agents; the on-screen canvas uses the
 * same pieces with its own view.
 */
import { ADJUST_SPECS, assets, outputSize, type Adjust, type Doc } from './doc';
import { filterDef } from './filters';
import { loadFontsFor } from './fonts';
import { GlRenderer } from './gl';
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

/**
 * Renders the base picture (no layers) for a view: `view` maps render pixels to image space.
 * Returns the GPU canvas; copy from it before rendering anything else.
 */
export function renderBase(doc: Doc, width: number, height: number, view: Affine, original = false): HTMLCanvasElement {
  const r = rendererFor(doc);
  const out = outputSize(doc);
  r.render({
    geometry: doc.geometry,
    srcW: doc.srcW,
    srcH: doc.srcH,
    adjust: effectiveAdjust(doc),
    filter: filterDef(doc.filter.id),
    filterAmount: doc.filter.amount,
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

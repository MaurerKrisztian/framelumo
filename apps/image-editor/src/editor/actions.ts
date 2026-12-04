/** Editing actions shared by the buttons and the WebMCP tools. */
import { autoAdjust, measure } from './auto';
import {
  addAsset,
  addLayer,
  getState,
  loadDoc,
  newDoc,
  newLayerId,
  setAdjust,
  type Doc,
  type ImageLayer,
  type StickerLayer,
  type TextLayer,
} from './doc';
import { loadFont } from './fonts';
import { chain, invert, scale, translate } from './geometry';
import { toolUnit } from './options';
import { maxTextureSize, renderBase } from './render';
import type { TextStyle } from './text-styles';

/** Decodes an image file upright (EXIF), scaled down when it is larger than the GPU can take. */
export async function decodeImage(file: Blob & { name?: string }): Promise<{ bitmap: ImageBitmap; scaled: boolean }> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image', premultiplyAlpha: 'none', colorSpaceConversion: 'default' });
  } catch {
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      // SVGs without a size get a sensible one.
      const w = img.naturalWidth || 1200;
      const h = img.naturalHeight || 1200;
      bitmap = await createImageBitmap(img, { resizeWidth: w, resizeHeight: h, premultiplyAlpha: 'none' });
    } catch {
      const heic = /hei[cf]/i.test(file.type) || /\.hei[cf]$/i.test(file.name ?? '');
      throw new Error(heic ? 'This browser can’t open HEIC photos. Try Safari, or export them as JPG first.' : 'This image could not be opened. Try a JPG, PNG, WebP or AVIF.');
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  const max = maxTextureSize();
  if (bitmap.width <= max && bitmap.height <= max) return { bitmap, scaled: false };
  const s = max / Math.max(bitmap.width, bitmap.height);
  const smaller = await createImageBitmap(bitmap, { resizeWidth: Math.floor(bitmap.width * s), resizeHeight: Math.floor(bitmap.height * s), resizeQuality: 'high', premultiplyAlpha: 'none' });
  bitmap.close();
  return { bitmap: smaller, scaled: true };
}

/** Opens a picture for editing (replacing the current one). */
export async function openImage(file: File): Promise<{ scaled: boolean }> {
  const { bitmap, scaled } = await decodeImage(file);
  const id = addAsset(bitmap, file);
  loadDoc(newDoc(id, bitmap.width, bitmap.height), file.name || 'image');
  return { scaled };
}

/** Starts a blank canvas of `w`×`h` filled with `background` (or transparent). */
export function newCanvas(w: number, h: number, background: string | null, name = 'design') {
  const max = maxTextureSize();
  const W = Math.max(16, Math.min(max, Math.round(w)));
  const H = Math.max(16, Math.min(max, Math.round(h)));
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  if (background) {
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, W, H);
  }
  const id = addAsset(c);
  loadDoc(newDoc(id, W, H, true), name);
}

function center(doc: Doc): [number, number] {
  const c = doc.geometry.crop;
  return [c.x + c.w / 2, c.y + c.h / 2];
}

/** Adds a text layer (centred, or at `at` in image space) and selects it. */
export function addText(style: TextStyle, text = 'Your text', at?: [number, number]): TextLayer | null {
  const doc = getState().doc;
  if (!doc) return null;
  const [x, y] = at ?? center(doc);
  const { sizeRel, ...rest } = style;
  const layer: TextLayer = {
    ...rest,
    id: newLayerId(),
    type: 'text',
    name: text.split('\n')[0].slice(0, 40) || 'Text',
    text,
    x,
    y,
    rotation: 0,
    size: Math.max(6, Math.round(sizeRel * toolUnit(doc))),
    boxWidth: null,
  };
  void loadFont(layer.font, layer.weight);
  addLayer(layer);
  return layer;
}

/** Adds an emoji sticker. */
export function addSticker(emoji: string, at?: [number, number], size?: number): StickerLayer | null {
  const doc = getState().doc;
  if (!doc) return null;
  const [x, y] = at ?? center(doc);
  const s = size ?? Math.round(Math.min(doc.geometry.crop.w, doc.geometry.crop.h) * 0.2);
  const layer: StickerLayer = { id: newLayerId(), type: 'sticker', name: 'Sticker', emoji, x, y, w: s, h: s, rotation: 0, opacity: 1 };
  addLayer(layer);
  return layer;
}

/** Adds a picture (a logo, a photo) as a layer, half the size of the visible area. */
export async function addImageLayer(file: Blob & { name?: string }, opts: { at?: [number, number]; width?: number } = {}): Promise<ImageLayer | null> {
  const doc = getState().doc;
  if (!doc) return null;
  const { bitmap } = await decodeImage(file);
  const c = doc.geometry.crop;
  const fit = Math.min((c.w * 0.5) / bitmap.width, (c.h * 0.5) / bitmap.height);
  const w = opts.width ?? bitmap.width * fit;
  const h = (w / bitmap.width) * bitmap.height;
  const [x, y] = opts.at ?? center(doc);
  const layer: ImageLayer = { id: newLayerId(), type: 'image', name: (file.name ?? 'Picture').replace(/\.[^.]+$/, '').slice(0, 40) || 'Picture', asset: addAsset(bitmap, file), x, y, w, h, rotation: 0, opacity: 1 };
  addLayer(layer);
  return layer;
}

/** Measures the visible picture and sets adjustments that fix its light and colour. */
export function autoEnhance(): boolean {
  const doc = getState().doc;
  if (!doc) return false;
  const c = doc.geometry.crop;
  const s = Math.min(1, 256 / Math.max(c.w, c.h));
  const w = Math.max(1, Math.round(c.w * s));
  const h = Math.max(1, Math.round(c.h * s));
  const view = invert(chain(scale(s), translate(-c.x, -c.y)));
  const base = renderBase(doc, w, h, view, true);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(base, 0, 0);
  const stats = measure(ctx.getImageData(0, 0, w, h).data);
  setAdjust(autoAdjust(stats));
  return true;
}

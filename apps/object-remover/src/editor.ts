/**
 * Getting a painted-over area into the model and the model's fill back into the picture:
 * a square crop around the area with room for context, scaled to 512×512 for LaMa, and the fill
 * scaled back and blended in only where the paint was (with a soft rim), so the rest of the
 * picture keeps its full resolution.
 */
import { MODEL } from './model';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Grows `r` to include the circle at (x, y) with radius `rad`. */
export function extend(r: Rect | null, x: number, y: number, rad: number): Rect {
  const x0 = x - rad;
  const y0 = y - rad;
  const x1 = x + rad;
  const y1 = y + rad;
  if (!r) return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  const nx0 = Math.min(r.x, x0);
  const ny0 = Math.min(r.y, y0);
  return { x: nx0, y: ny0, w: Math.max(r.x + r.w, x1) - nx0, h: Math.max(r.y + r.h, y1) - ny0 };
}

/**
 * The part of the picture the model sees: the painted area with as much context again around it
 * (at least 48 px), square where the picture allows, inside the picture.
 */
export function cropAround(painted: Rect, W: number, H: number): Rect {
  const b = {
    x: clamp(painted.x, 0, W),
    y: clamp(painted.y, 0, H),
    w: 0,
    h: 0,
  };
  b.w = clamp(painted.x + painted.w, 0, W) - b.x;
  b.h = clamp(painted.y + painted.h, 0, H) - b.y;
  const margin = Math.max(48, 0.6 * Math.max(b.w, b.h));
  const side = Math.max(b.w, b.h) + 2 * margin;
  const w = Math.min(Math.max(side, Math.min(MODEL.size, W)), W);
  const h = Math.min(Math.max(side, Math.min(MODEL.size, H)), H);
  const x = clamp(b.x + b.w / 2 - w / 2, 0, W - w);
  const y = clamp(b.y + b.h / 2 - h / 2, 0, H - h);
  const rx = Math.floor(x);
  const ry = Math.floor(y);
  return { x: rx, y: ry, w: Math.min(W - rx, Math.ceil(w)), h: Math.min(H - ry, Math.ceil(h)) };
}

/**
 * The model's inputs for `crop`: the picture as planar RGB in 0..1, and the mask (1 = fill in),
 * both 512×512. The mask is grown by a few pixels: soft brush edges count as part of the hole, or
 * the object's outline would bleed into the fill.
 */
export function prepare(image: CanvasImageSource, mask: CanvasImageSource, crop: Rect): { image: Float32Array<ArrayBuffer>; mask: Float32Array<ArrayBuffer>; painted: number } {
  const S = MODEL.size;
  const c = new OffscreenCanvas(S, S).getContext('2d', { willReadFrequently: true })!;
  c.imageSmoothingQuality = 'high';
  c.drawImage(image, crop.x, crop.y, crop.w, crop.h, 0, 0, S, S);
  const px = c.getImageData(0, 0, S, S).data;
  const plane = S * S;
  const img = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) {
    img[i] = px[i * 4] / 255;
    img[plane + i] = px[i * 4 + 1] / 255;
    img[2 * plane + i] = px[i * 4 + 2] / 255;
  }
  const m = new OffscreenCanvas(S, S).getContext('2d', { willReadFrequently: true })!;
  m.filter = 'blur(3px)';
  m.drawImage(mask, crop.x, crop.y, crop.w, crop.h, 0, 0, S, S);
  const mp = m.getImageData(0, 0, S, S).data;
  const out = new Float32Array(plane);
  let painted = 0;
  for (let i = 0; i < plane; i++) {
    if (mp[i * 4 + 3] > 6) {
      out[i] = 1;
      painted++;
    }
  }
  return { image: img, mask: out, painted };
}

/**
 * Blends the model's 512×512 fill (planar RGB in 0..255) into `target` over `crop`, only where
 * the mask is painted, with a soft rim so no edge shows.
 */
export function composite(target: CanvasRenderingContext2D, fill: Float32Array, mask: CanvasImageSource, crop: Rect) {
  const S = MODEL.size;
  const plane = S * S;
  const data = new ImageData(S, S);
  for (let i = 0; i < plane; i++) {
    data.data[i * 4] = fill[i];
    data.data[i * 4 + 1] = fill[plane + i];
    data.data[i * 4 + 2] = fill[2 * plane + i];
    data.data[i * 4 + 3] = 255;
  }
  const small = new OffscreenCanvas(S, S);
  small.getContext('2d')!.putImageData(data, 0, 0);
  const patch = new OffscreenCanvas(crop.w, crop.h);
  const p = patch.getContext('2d')!;
  p.imageSmoothingQuality = 'high';
  p.drawImage(small, 0, 0, S, S, 0, 0, crop.w, crop.h);
  // The painted area at full strength, plus a feathered rim about as wide as the mask was grown.
  const feather = Math.max(2, (3 * crop.w) / S);
  const soft = new OffscreenCanvas(crop.w, crop.h);
  const s = soft.getContext('2d')!;
  s.filter = `blur(${feather.toFixed(1)}px)`;
  s.drawImage(mask, crop.x, crop.y, crop.w, crop.h, 0, 0, crop.w, crop.h);
  s.filter = 'none';
  s.drawImage(mask, crop.x, crop.y, crop.w, crop.h, 0, 0, crop.w, crop.h);
  p.globalCompositeOperation = 'destination-in';
  p.drawImage(soft, 0, 0);
  target.drawImage(patch, crop.x, crop.y);
}

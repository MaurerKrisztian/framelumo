/**
 * Puts the cut-out subject on its new background. The mask comes from the model at the image's
 * resolution; everything here is canvas drawing, so changing the look is instant.
 */
import type { Mask } from './client';

export type Backdrop = 'transparent' | 'color' | 'blur' | 'image';
export type OutFormat = 'png' | 'webp' | 'jpeg';

export interface Look {
  backdrop: Backdrop;
  color: string;
  /** Background blur strength, 1..10. */
  blur: number;
  /** Edge softness in pixels at 1000 px (scaled with the image), 0..10. */
  feather: number;
  /** Crop to the subject with this much padding (% of the subject's size), or -1 to keep the frame. */
  crop: number;
  format: OutFormat;
}

export const DEFAULT_LOOK: Look = { backdrop: 'transparent', color: '#ffffff', blur: 5, feather: 1, crop: -1, format: 'png' };

export const FORMAT_INFO: Record<OutFormat, { label: string; ext: string; mime: string }> = {
  png: { label: 'PNG', ext: 'png', mime: 'image/png' },
  webp: { label: 'WebP', ext: 'webp', mime: 'image/webp' },
  jpeg: { label: 'JPG', ext: 'jpg', mime: 'image/jpeg' },
};

export function sanitizeLook(l: Partial<Look>): Look {
  const d = DEFAULT_LOOK;
  const num = (v: unknown, lo: number, hi: number, f: number) => (typeof v === 'number' && isFinite(v) ? Math.min(hi, Math.max(lo, v)) : f);
  return {
    backdrop: (['transparent', 'color', 'blur', 'image'] as const).includes(l.backdrop as Backdrop) ? (l.backdrop as Backdrop) : d.backdrop,
    color: typeof l.color === 'string' && /^#[0-9a-f]{6}$/i.test(l.color) ? l.color : d.color,
    blur: num(l.blur, 1, 10, d.blur),
    feather: num(l.feather, 0, 10, d.feather),
    crop: num(l.crop, -1, 50, d.crop),
    format: (['png', 'webp', 'jpeg'] as const).includes(l.format as OutFormat) ? (l.format as OutFormat) : d.format,
  };
}

type AnyCanvas = HTMLCanvasElement | OffscreenCanvas;
type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

function canvas(w: number, h: number): AnyCanvas {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function ctx2d(c: AnyCanvas): Ctx {
  const ctx = c.getContext('2d') as Ctx | null;
  if (!ctx) throw new Error('Canvas 2D is not available.');
  return ctx;
}

const maskCache = new WeakMap<Uint8Array, AnyCanvas>();

/** The mask as a canvas whose alpha is the subject (cached per mask). */
function maskCanvas(mask: Mask): AnyCanvas {
  const hit = maskCache.get(mask.data);
  if (hit) return hit;
  const c = canvas(mask.width, mask.height);
  const img = new ImageData(mask.width, mask.height);
  for (let i = 0; i < mask.data.length; i++) img.data[i * 4 + 3] = mask.data[i];
  ctx2d(c).putImageData(img, 0, 0);
  maskCache.set(mask.data, c);
  return c;
}

/** Bounding box of the subject in mask pixels, or null when nothing was found. */
export function subjectBox(mask: Mask, threshold = 24): { x: number; y: number; w: number; h: number } | null {
  let minX = mask.width;
  let minY = mask.height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < mask.height; y++) {
    const row = y * mask.width;
    for (let x = 0; x < mask.width; x++) {
      if (mask.data[row + x] > threshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  return maxX < 0 ? null : { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

/** Share of the image that is subject (0..1), to warn when nothing was found. */
export function coverage(mask: Mask): number {
  let n = 0;
  for (let i = 0; i < mask.data.length; i++) if (mask.data[i] > 127) n++;
  return n / Math.max(1, mask.data.length);
}

function drawCover(ctx: Ctx, img: CanvasImageSource & { width: number; height: number }, w: number, h: number) {
  const s = Math.max(w / img.width, h / img.height);
  const dw = img.width * s;
  const dh = img.height * s;
  ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
}

/**
 * Renders the result. `scale` < 1 renders a smaller preview (the composition is identical).
 * Returns the canvas; encode it with `encodeCanvas`.
 */
export function compose(source: ImageBitmap, mask: Mask, look: Look, background: ImageBitmap | null, scale = 1): AnyCanvas {
  const W = source.width;
  const H = source.height;
  // Region of the source to output (crop to subject with padding).
  let rx = 0;
  let ry = 0;
  let rw = W;
  let rh = H;
  if (look.crop >= 0) {
    const box = subjectBox(mask);
    if (box) {
      const sx = W / mask.width;
      const sy = H / mask.height;
      const pad = (Math.max(box.w * sx, box.h * sy) * look.crop) / 100;
      rx = Math.max(0, Math.floor(box.x * sx - pad));
      ry = Math.max(0, Math.floor(box.y * sy - pad));
      rw = Math.min(W, Math.ceil((box.x + box.w) * sx + pad)) - rx;
      rh = Math.min(H, Math.ceil((box.y + box.h) * sy + pad)) - ry;
    }
  }
  const ow = Math.max(1, Math.round(rw * scale));
  const oh = Math.max(1, Math.round(rh * scale));
  const k = ow / rw; // source px → output px

  // Soft mask at output size (feather scales with the image so previews match the export).
  const m = canvas(ow, oh);
  const mc = ctx2d(m);
  const feather = (look.feather * Math.max(W, H)) / 1000;
  if (feather > 0.2) mc.filter = `blur(${(feather * k).toFixed(2)}px)`;
  mc.imageSmoothingQuality = 'high';
  mc.drawImage(maskCanvas(mask), (rx / W) * mask.width, (ry / H) * mask.height, (rw / W) * mask.width, (rh / H) * mask.height, 0, 0, ow, oh);
  mc.filter = 'none';

  // Subject: the source, kept where the mask is.
  const subject = canvas(ow, oh);
  const sc = ctx2d(subject);
  sc.imageSmoothingQuality = 'high';
  sc.drawImage(source, rx, ry, rw, rh, 0, 0, ow, oh);
  sc.globalCompositeOperation = 'destination-in';
  sc.drawImage(m, 0, 0);

  // Output: backdrop, then the subject.
  const out = canvas(ow, oh);
  const oc = ctx2d(out);
  oc.imageSmoothingQuality = 'high';
  if (look.backdrop === 'color' || (look.format === 'jpeg' && look.backdrop === 'transparent')) {
    oc.fillStyle = look.color;
    oc.fillRect(0, 0, ow, oh);
  } else if (look.backdrop === 'blur') {
    const r = ((look.blur * Math.max(ow, oh)) / 160).toFixed(1);
    oc.filter = `blur(${r}px)`;
    // Draw a little larger so the blur doesn't fade at the edges.
    const grow = Number(r) * 2;
    oc.drawImage(source, rx, ry, rw, rh, -grow, -grow, ow + grow * 2, oh + grow * 2);
    oc.filter = 'none';
  } else if (look.backdrop === 'image' && background) {
    drawCover(oc, background, ow, oh);
  }
  oc.drawImage(subject, 0, 0);
  return out;
}

export async function encodeCanvas(c: AnyCanvas, format: OutFormat): Promise<Blob> {
  const type = FORMAT_INFO[format].mime;
  const quality = format === 'png' ? undefined : 0.92;
  if (typeof OffscreenCanvas !== 'undefined' && c instanceof OffscreenCanvas) return c.convertToBlob({ type, quality });
  return new Promise<Blob>((resolve, reject) => (c as HTMLCanvasElement).toBlob((b) => (b ? resolve(b) : reject(new Error('The image could not be saved.'))), type, quality));
}

/** Signatures and initials: made once, kept on this device (never sent anywhere), placed as often as needed. */
import type { RGB } from '../engine/stamp';

export type Role = 'signature' | 'initials';

export type Signature =
  | {
      id: string;
      role: Role;
      kind: 'ink';
      /** Strokes as x, y, x, y…, scaled so the signature is 1 wide and `ratio` high. */
      paths: number[][];
      ratio: number;
      color: RGB;
      /** Line width, as a share of the signature's width. */
      width: number;
    }
  | { id: string; role: Role; kind: 'image'; dataUrl: string; ratio: number };

const KEY = 'framelumo.pdf.signatures';
const MAX = 8;

export function loadSignatures(): Signature[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(v) ? (v as Signature[]).filter((s) => s && (s.kind === 'ink' || s.kind === 'image')) : [];
  } catch {
    return [];
  }
}

export function saveSignatures(list: Signature[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list.slice(0, MAX)));
  } catch {
    // Storage full or blocked: the signature still works for this session.
  }
}

/** Strokes in pixels → a stored ink signature (trimmed and scaled to a width of 1). */
export function inkSignature(strokes: number[][], color: RGB, lineWidth: number, role: Role): Signature | null {
  const pts = strokes.filter((s) => s.length >= 2);
  if (!pts.length) return null;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const p of pts) {
    for (let i = 0; i < p.length; i += 2) {
      x0 = Math.min(x0, p[i]);
      x1 = Math.max(x1, p[i]);
      y0 = Math.min(y0, p[i + 1]);
      y1 = Math.max(y1, p[i + 1]);
    }
  }
  // Room for the line's thickness, so nothing is cut off.
  const pad = lineWidth / 2;
  x0 -= pad;
  y0 -= pad;
  x1 += pad;
  y1 += pad;
  const w = Math.max(1, x1 - x0);
  const h = Math.max(1, y1 - y0);
  return {
    id: crypto.randomUUID?.() ?? String(Date.now()),
    role,
    kind: 'ink',
    paths: pts.map((p) => p.map((v, i) => (i % 2 ? (v - y0) / w : (v - x0) / w))),
    ratio: h / w,
    color,
    width: lineWidth / w,
  };
}

/** Crops a canvas to what is drawn on it (alpha above a threshold); null when it is empty. */
export function trimCanvas(src: HTMLCanvasElement, pad = 4): HTMLCanvasElement | null {
  const ctx = src.getContext('2d', { willReadFrequently: true })!;
  const { width: w, height: h } = src;
  const px = ctx.getImageData(0, 0, w, h).data;
  let x0 = w;
  let y0 = h;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (px[(y * w + x) * 4 + 3] > 12) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) return null;
  x0 = Math.max(0, x0 - pad);
  y0 = Math.max(0, y0 - pad);
  x1 = Math.min(w - 1, x1 + pad);
  y1 = Math.min(h - 1, y1 + pad);
  const out = document.createElement('canvas');
  out.width = x1 - x0 + 1;
  out.height = y1 - y0 + 1;
  out.getContext('2d')!.drawImage(src, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
  return out;
}

/** A typed signature in a handwriting font, as a transparent PNG. */
export function typedSignature(text: string, family: string, color: string, role: Role): Signature | null {
  const size = 140;
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d')!;
  ctx.font = `${size}px ${family}`;
  const w = Math.ceil(ctx.measureText(text).width + size);
  c.width = Math.min(4000, w);
  c.height = Math.round(size * 1.9);
  ctx.font = `${size}px ${family}`;
  ctx.fillStyle = color;
  ctx.textBaseline = 'middle';
  ctx.fillText(text, size / 2, c.height / 2);
  const t = trimCanvas(c, 6);
  if (!t) return null;
  return { id: crypto.randomUUID?.() ?? String(Date.now()), role, kind: 'image', dataUrl: t.toDataURL('image/png'), ratio: t.height / t.width };
}

/** A photo or scan of a signature: the paper made see-through, trimmed, as a PNG. */
export async function uploadedSignature(file: Blob, removeBackground: boolean, role: Role): Promise<Signature | null> {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(bmp.width * k));
  c.height = Math.max(1, Math.round(bmp.height * k));
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  if (removeBackground) {
    const img = ctx.getImageData(0, 0, c.width, c.height);
    const px = img.data;
    for (let i = 0; i < px.length; i += 4) {
      const lum = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
      // Paper (light) becomes clear; ink keeps its colour, fading out smoothly near the paper's tone.
      const a = Math.max(0, Math.min(1, (215 - lum) / 70));
      px[i + 3] = Math.round(px[i + 3] * a);
    }
    ctx.putImageData(img, 0, 0);
  }
  const t = trimCanvas(c, 4);
  if (!t) return null;
  return { id: crypto.randomUUID?.() ?? String(Date.now()), role, kind: 'image', dataUrl: t.toDataURL('image/png'), ratio: t.height / t.width };
}

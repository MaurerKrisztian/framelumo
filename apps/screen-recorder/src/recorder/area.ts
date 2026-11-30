/**
 * Geometry for recording part of the screen. Areas are stored as fractions (0..1) of the captured
 * frame, so they stay on the same part of a window when it is resized while recording. Aspect ratios
 * are in real pixels, so a 16:9 area stays 16:9 whatever the shape of the screen.
 */

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Size {
  width: number;
  height: number;
}

export type AspectPreset = 'free' | '16:9' | '9:16' | '1:1' | '4:3';

export const ASPECTS: Record<AspectPreset, number | null> = { free: null, '16:9': 16 / 9, '9:16': 9 / 16, '1:1': 1, '4:3': 4 / 3 };

/** Which part of the selection is being dragged. */
export type Handle = 'move' | 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

export const DEFAULT_AREA: Rect = { x: 0.1, y: 0.1, w: 0.8, h: 0.8 };

/** Smallest area, in pixels of the captured frame. */
export const MIN_SIZE = 64;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

export const isRect = (v: unknown): v is Rect => {
  const r = v as Rect;
  return !!r && [r.x, r.y, r.w, r.h].every((n) => typeof n === 'number' && isFinite(n)) && r.w > 0 && r.h > 0 && r.x >= 0 && r.y >= 0 && r.x + r.w <= 1.0001 && r.y + r.h <= 1.0001;
};

const toFraction = (x: number, y: number, w: number, h: number, s: Size): Rect => ({ x: x / s.width, y: y / s.height, w: w / s.width, h: h / s.height });

/** Size in pixels of the area within a frame of size `s` (even numbers, as encoders need). */
export function areaPixels(r: Rect, s: Size): Size {
  return { width: even(r.w * s.width), height: even(r.h * s.height) };
}

/** Scales (w, h) down so it fits the frame and up to the minimum size, keeping its shape. */
function fitSize(w: number, h: number, s: Size): [number, number] {
  const down = Math.min(1, s.width / w, s.height / h);
  w *= down;
  h *= down;
  const up = Math.max(1, MIN_SIZE / w, MIN_SIZE / h);
  return [Math.min(s.width, w * up), Math.min(s.height, h * up)];
}

/** Keeps an area inside the frame and at least the minimum size. */
export function clampArea(r: Rect, s: Size): Rect {
  const [w, h] = fitSize(r.w * s.width, r.h * s.height, s);
  const x = clamp(r.x * s.width, 0, s.width - w);
  const y = clamp(r.y * s.height, 0, s.height - h);
  return toFraction(x, y, w, h, s);
}

/**
 * A new area drawn from point `a` (where the drag started) to point `b`, both as fractions.
 * With an aspect ratio, the box follows the pointer's larger extent. Returns null when the drag
 * was too short to mean anything (a click).
 */
export function areaFromPoints(a: { x: number; y: number }, b: { x: number; y: number }, s: Size, aspect: number | null): Rect | null {
  const ax = clamp(a.x, 0, 1) * s.width;
  const ay = clamp(a.y, 0, 1) * s.height;
  const bx = clamp(b.x, 0, 1) * s.width;
  const by = clamp(b.y, 0, 1) * s.height;
  const dirX = bx >= ax ? 1 : -1;
  const dirY = by >= ay ? 1 : -1;
  let w = Math.abs(bx - ax);
  let h = Math.abs(by - ay);
  if (w < 8 && h < 8) return null;
  if (aspect) {
    if (w / Math.max(h, 1e-6) > aspect) h = w / aspect;
    else w = h * aspect;
  }
  // Don't run past the frame edge in the drag direction.
  const roomX = dirX > 0 ? s.width - ax : ax;
  const roomY = dirY > 0 ? s.height - ay : ay;
  const shrink = Math.min(1, roomX / w, roomY / h);
  w *= shrink;
  h *= shrink;
  [w, h] = fitSize(w, h, s);
  const x = clamp(dirX > 0 ? ax : ax - w, 0, s.width - w);
  const y = clamp(dirY > 0 ? ay : ay - h, 0, s.height - h);
  return toFraction(x, y, w, h, s);
}

/** Moves or resizes `start` by (dx, dy) fractions of the frame, dragging `handle`. */
export function dragArea(start: Rect, handle: Handle, dx: number, dy: number, s: Size, aspect: number | null): Rect {
  const W = s.width;
  const H = s.height;
  const x0 = start.x * W;
  const y0 = start.y * H;
  const w0 = start.w * W;
  const h0 = start.h * H;
  if (handle === 'move') {
    return toFraction(clamp(x0 + dx * W, 0, W - w0), clamp(y0 + dy * H, 0, H - h0), w0, h0, s);
  }
  let left = x0;
  let top = y0;
  let right = x0 + w0;
  let bottom = y0 + h0;
  if (handle.includes('w')) left = clamp(left + dx * W, 0, right - MIN_SIZE);
  if (handle.includes('e')) right = clamp(right + dx * W, left + MIN_SIZE, W);
  if (handle.includes('n')) top = clamp(top + dy * H, 0, bottom - MIN_SIZE);
  if (handle.includes('s')) bottom = clamp(bottom + dy * H, top + MIN_SIZE, H);
  let w = right - left;
  let h = bottom - top;
  if (!aspect) return toFraction(left, top, w, h, s);

  // Keep the shape: an edge drives the other side; a corner follows the larger change.
  const sideways = handle === 'e' || handle === 'w';
  const upDown = handle === 'n' || handle === 's';
  if (sideways) h = w / aspect;
  else if (upDown) w = h * aspect;
  else if (w / h > aspect) h = w / aspect;
  else w = h * aspect;
  [w, h] = fitSize(w, h, s);
  // Anchor the side or corner opposite the handle; edges stay centred on the other axis.
  const x = handle.includes('w') ? right - w : handle.includes('e') ? left : x0 + w0 / 2 - w / 2;
  const y = handle.includes('n') ? bottom - h : handle.includes('s') ? top : y0 + h0 / 2 - h / 2;
  return toFraction(clamp(x, 0, W - w), clamp(y, 0, H - h), w, h, s);
}

/** Reshapes an area to an aspect ratio around its centre, keeping roughly the same size. */
export function fitAspect(r: Rect, aspect: number | null, s: Size): Rect {
  if (!aspect) return r;
  const cx = (r.x + r.w / 2) * s.width;
  const cy = (r.y + r.h / 2) * s.height;
  const area = r.w * s.width * r.h * s.height;
  let w = Math.sqrt(area * aspect);
  let h = w / aspect;
  [w, h] = fitSize(w, h, s);
  return toFraction(clamp(cx - w / 2, 0, s.width - w), clamp(cy - h / 2, 0, s.height - h), w, h, s);
}

/** Moves an area by (dx, dy) fractions, staying inside the frame (keyboard nudges). */
export function nudgeArea(r: Rect, dx: number, dy: number): Rect {
  return { ...r, x: clamp(r.x + dx, 0, 1 - r.w), y: clamp(r.y + dy, 0, 1 - r.h) };
}

/**
 * Coordinates "as the page is shown": tools place things on what the user sees (pdf.js draws pages
 * with their crop box and /Rotate applied), while PDF content lives in the page's own user space.
 *
 * View space: origin at the top-left corner of the visible page, x to the right, y down, in points
 * (what pdf.js gives at scale 1). Upright space is the same with y up (origin bottom-left), which is
 * how pdf-lib draws. `uprightMatrix` turns upright space into user space, so text and images drawn
 * through it appear upright on rotated pages too.
 */
import { concatTransformationMatrix, popGraphicsState, pushGraphicsState, type PDFPage } from '@cantoo/pdf-lib';

export type Matrix = [number, number, number, number, number, number];

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PageGeometry {
  /** The crop box (what is shown) in user space. */
  box: Rect;
  /** Clockwise page rotation: 0, 90, 180 or 270. */
  rotation: 0 | 90 | 180 | 270;
  /** Size of the page as shown. */
  width: number;
  height: number;
}

export function normalizeRotation(deg: number): 0 | 90 | 180 | 270 {
  const r = ((Math.round(deg / 90) * 90) % 360 + 360) % 360;
  return r as 0 | 90 | 180 | 270;
}

export function pageGeometry(page: PDFPage): PageGeometry {
  const crop = page.getCropBox();
  const media = page.getMediaBox();
  // The crop box is clipped to the media box (as viewers do).
  const x0 = Math.max(crop.x, media.x);
  const y0 = Math.max(crop.y, media.y);
  const x1 = Math.min(crop.x + crop.width, media.x + media.width);
  const y1 = Math.min(crop.y + crop.height, media.y + media.height);
  const box = x1 > x0 && y1 > y0 ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } : media;
  const rotation = normalizeRotation(page.getRotation().angle);
  const sideways = rotation === 90 || rotation === 270;
  return { box, rotation, width: sideways ? box.height : box.width, height: sideways ? box.width : box.height };
}

/** Upright space (origin bottom-left of the visible page, y up) → user space. */
export function uprightMatrix(g: PageGeometry): Matrix {
  const { x, y, width, height } = g.box;
  switch (g.rotation) {
    case 90:
      return [0, 1, -1, 0, x + width, y];
    case 180:
      return [-1, 0, 0, -1, x + width, y + height];
    case 270:
      return [0, -1, 1, 0, x, y + height];
    default:
      return [1, 0, 0, 1, x, y];
  }
}

export function applyMatrix(m: Matrix, px: number, py: number): [number, number] {
  return [m[0] * px + m[2] * py + m[4], m[1] * px + m[3] * py + m[5]];
}

/** A rectangle in view space (y down) → the same rectangle in user space. */
export function viewRectToUser(g: PageGeometry, r: Rect): Rect {
  const m = uprightMatrix(g);
  const [ax, ay] = applyMatrix(m, r.x, g.height - r.y);
  const [bx, by] = applyMatrix(m, r.x + r.width, g.height - r.y - r.height);
  return { x: Math.min(ax, bx), y: Math.min(ay, by), width: Math.abs(bx - ax), height: Math.abs(by - ay) };
}

/**
 * Runs `draw` with upright space in effect: anything pdf-lib draws in it lands where it appears on
 * the visible page, upright. pdf-lib wraps the page's own content in q/Q, so its state can't leak.
 */
export function drawUpright(page: PDFPage, draw: (g: PageGeometry) => void): void {
  const g = pageGeometry(page);
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...uprightMatrix(g)));
  try {
    draw(g);
  } finally {
    page.pushOperators(popGraphicsState());
  }
}

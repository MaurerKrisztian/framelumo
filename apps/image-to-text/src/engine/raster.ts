/**
 * Pixels for the OCR engine: an RGBA picture in memory, turned upright, and sampled into the float
 * tensors the models read. PaddleOCR's models were trained on OpenCV's BGR channel order, so the
 * tensors are BGR. Plain loops over typed arrays: the same code runs in the worker and in tests.
 */
import { squareToQuad, type Quad, type Turn } from './geometry';

/** A picture: `data` holds RGBA bytes, row by row. */
export interface Raster {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

/** The picture turned clockwise by `turn` degrees. */
export function rotateRaster(r: Raster, turn: Turn): Raster {
  if (turn === 0) return r;
  const { width: w, height: h, data } = r;
  const W = turn === 180 ? w : h;
  const H = turn === 180 ? h : w;
  const src = new Uint32Array(data.buffer, data.byteOffset, w * h);
  const out = new Uint32Array(W * H);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let i: number;
      if (turn === 90) i = x * W + (h - 1 - y);
      else if (turn === 180) i = (h - 1 - y) * W + (w - 1 - x);
      else i = (w - 1 - x) * W + y;
      out[i] = src[row + x];
    }
  }
  return { width: W, height: H, data: new Uint8ClampedArray(out.buffer) };
}

const DET_MEAN = [0.485, 0.456, 0.406];
const DET_STD = [0.229, 0.224, 0.225];

/**
 * The detection model's input: the picture resized to `w`×`h` (bilinear), as BGR planes
 * normalized with ImageNet's mean and deviation.
 */
export function detTensor(r: Raster, w: number, h: number): Float32Array<ArrayBuffer> {
  const out = new Float32Array(3 * w * h);
  const plane = w * h;
  const { width: sw, height: sh, data } = r;
  const sx = sw / w;
  const sy = sh / h;
  // Per channel (B, G, R): value = (byte / 255 - mean) / std = byte * k + c.
  const k = [1 / (255 * DET_STD[0]), 1 / (255 * DET_STD[1]), 1 / (255 * DET_STD[2])];
  const c = [-DET_MEAN[0] / DET_STD[0], -DET_MEAN[1] / DET_STD[1], -DET_MEAN[2] / DET_STD[2]];
  // Shrinking a lot (a big photo): average several samples per output pixel instead of one.
  const ss = Math.max(1, Math.min(3, Math.round(Math.max(sx, sy))));
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r0 = 0;
      let g0 = 0;
      let b0 = 0;
      for (let j = 0; j < ss; j++) {
        // Pixel centres, as OpenCV's resize aligns them.
        const fy = Math.min(sh - 1, Math.max(0, (y + (j + 0.5) / ss) * sy - 0.5));
        const y0 = fy | 0;
        const y1 = Math.min(sh - 1, y0 + 1);
        const ty = fy - y0;
        for (let i = 0; i < ss; i++) {
          const fx = Math.min(sw - 1, Math.max(0, (x + (i + 0.5) / ss) * sx - 0.5));
          const x0 = fx | 0;
          const x1 = Math.min(sw - 1, x0 + 1);
          const tx = fx - x0;
          const p00 = (y0 * sw + x0) * 4;
          const p01 = (y0 * sw + x1) * 4;
          const p10 = (y1 * sw + x0) * 4;
          const p11 = (y1 * sw + x1) * 4;
          const w00 = (1 - tx) * (1 - ty);
          const w01 = tx * (1 - ty);
          const w10 = (1 - tx) * ty;
          const w11 = tx * ty;
          r0 += data[p00] * w00 + data[p01] * w01 + data[p10] * w10 + data[p11] * w11;
          g0 += data[p00 + 1] * w00 + data[p01 + 1] * w01 + data[p10 + 1] * w10 + data[p11 + 1] * w11;
          b0 += data[p00 + 2] * w00 + data[p01 + 2] * w01 + data[p10 + 2] * w10 + data[p11 + 2] * w11;
        }
      }
      const n = ss * ss;
      const o = y * w + x;
      out[o] = (b0 / n) * k[0] + c[0];
      out[plane + o] = (g0 / n) * k[1] + c[1];
      out[2 * plane + o] = (r0 / n) * k[2] + c[2];
    }
  }
  return out;
}

/** How a sampled crop is normalized: text recognition (to -1…1) or the orientation classifiers (ImageNet). */
export type Norm = 'rec' | 'cls';

/**
 * Samples the box `quad` of the picture (its first edge along the text) into `outW`×`outH`
 * pixels of a CHW tensor whose rows are `stride` wide, starting at float `offset`. Shrinking
 * averages a few samples per pixel; enlarging is bilinear. Outside the picture, edges repeat.
 */
export function sampleQuad(r: Raster, quad: Quad, outW: number, outH: number, dst: Float32Array, stride: number, rows: number, offset: number, norm: Norm) {
  const map = squareToQuad(quad);
  const { width: sw, height: sh, data } = r;
  const plane = stride * rows;
  // Source pixels per output pixel along each side, for the number of samples to average.
  const along = Math.hypot(quad[1][0] - quad[0][0], quad[1][1] - quad[0][1]) / outW;
  const across = Math.hypot(quad[3][0] - quad[0][0], quad[3][1] - quad[0][1]) / outH;
  const su = Math.max(1, Math.min(4, Math.round(along)));
  const sv = Math.max(1, Math.min(4, Math.round(across)));
  const n = su * sv;
  let k0: number, k1: number, k2: number, c0: number, c1: number, c2: number;
  if (norm === 'rec') {
    k0 = k1 = k2 = 2 / 255;
    c0 = c1 = c2 = -1;
  } else {
    k0 = 1 / (255 * DET_STD[0]);
    k1 = 1 / (255 * DET_STD[1]);
    k2 = 1 / (255 * DET_STD[2]);
    c0 = -DET_MEAN[0] / DET_STD[0];
    c1 = -DET_MEAN[1] / DET_STD[1];
    c2 = -DET_MEAN[2] / DET_STD[2];
  }
  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      let rr = 0;
      let gg = 0;
      let bb = 0;
      for (let j = 0; j < sv; j++) {
        const v = (y + (j + 0.5) / sv) / outH;
        for (let i = 0; i < su; i++) {
          const u = (x + (i + 0.5) / su) / outW;
          const [px, py] = map(u, v);
          // Pixel centres sit at +0.5.
          const fx = Math.min(sw - 1, Math.max(0, px - 0.5));
          const fy = Math.min(sh - 1, Math.max(0, py - 0.5));
          const x0 = fx | 0;
          const y0 = fy | 0;
          const x1 = Math.min(sw - 1, x0 + 1);
          const y1 = Math.min(sh - 1, y0 + 1);
          const tx = fx - x0;
          const ty = fy - y0;
          const p00 = (y0 * sw + x0) * 4;
          const p01 = (y0 * sw + x1) * 4;
          const p10 = (y1 * sw + x0) * 4;
          const p11 = (y1 * sw + x1) * 4;
          const w00 = (1 - tx) * (1 - ty);
          const w01 = tx * (1 - ty);
          const w10 = (1 - tx) * ty;
          const w11 = tx * ty;
          rr += data[p00] * w00 + data[p01] * w01 + data[p10] * w10 + data[p11] * w11;
          gg += data[p00 + 1] * w00 + data[p01 + 1] * w01 + data[p10 + 1] * w10 + data[p11 + 1] * w11;
          bb += data[p00 + 2] * w00 + data[p01 + 2] * w01 + data[p10 + 2] * w10 + data[p11 + 2] * w11;
        }
      }
      const o = offset + y * stride + x;
      dst[o] = (bb / n) * k0 + c0;
      dst[plane + o] = (gg / n) * k1 + c1;
      dst[2 * plane + o] = (rr / n) * k2 + c2;
    }
  }
}

/**
 * The document orientation model's input: the picture with its short side resized to 256 and
 * the middle 224×224 cut out (as the model was trained).
 */
export function docOrientationTensor(r: Raster): Float32Array<ArrayBuffer> {
  const scale = 256 / Math.min(r.width, r.height);
  const w = r.width * scale;
  const h = r.height * scale;
  const x0 = Math.floor((w - 224) / 2) / scale;
  const y0 = Math.floor((h - 224) / 2) / scale;
  const side = 224 / scale;
  const out = new Float32Array(3 * 224 * 224);
  sampleQuad(
    r,
    [
      [x0, y0],
      [x0 + side, y0],
      [x0 + side, y0 + side],
      [x0, y0 + side],
    ],
    224,
    224,
    out,
    224,
    224,
    0,
    'cls',
  );
  return out;
}

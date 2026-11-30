/**
 * Canvas 2D fallback compositor for browsers/devices where WebGL2 is unavailable (blocklisted
 * GPUs, VMs, hardware acceleration disabled). It renders the same scene with the same geometry.
 *
 * Supported: transforms, crop, fit, opacity, blend modes, all linear colour adjustments and
 * filter looks (via an SVG feColorMatrix), blur, blurred background, vignette, transitions and
 * text. Not supported (need per-pixel shaders): chroma key, sharpen, grain, highlights/shadows.
 */
import type { VideoSample } from 'mediabunny';
import { FILTER_MAP } from '../core/presets';
import type { SceneLayer } from '../core/scene';
import { layerBox, parseColor, type ICompositor, type LayerRect, type RenderParams } from './compositor';
import { renderText } from './text-render';

type Ctx = CanvasRenderingContext2D;
type M = number[]; // 3x4 row-major affine colour matrix

const ID: M = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
const mul = (a: M, b: M): M => {
  const o = new Array(12).fill(0);
  for (let r = 0; r < 3; r++)
    for (let c = 0; c < 4; c++) {
      let v = 0;
      for (let k = 0; k < 3; k++) v += a[r * 4 + k] * b[k * 4 + c];
      if (c === 3) v += a[r * 4 + 3];
      o[r * 4 + c] = v;
    }
  return o;
};
const scale = (r: number, g: number, b: number): M => [r, 0, 0, 0, 0, g, 0, 0, 0, 0, b, 0];
const offset = (v: number): M => [1, 0, 0, v, 0, 1, 0, v, 0, 0, 1, v];
const sat = (s: number): M => {
  const lr = 0.2126 * (1 - s);
  const lg = 0.7152 * (1 - s);
  const lb = 0.0722 * (1 - s);
  return [lr + s, lg, lb, 0, lr, lg + s, lb, 0, lr, lg, lb + s, 0];
};
const hue = (deg: number): M => {
  const a = (deg * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  // Same matrix as the WebGL shader (column-major there, row-major here).
  return [
    0.299 + 0.701 * c + 0.168 * s, 0.587 - 0.587 * c + 0.33 * s, 0.114 - 0.114 * c - 0.497 * s, 0,
    0.299 - 0.299 * c - 0.328 * s, 0.587 + 0.413 * c + 0.035 * s, 0.114 - 0.114 * c + 0.292 * s, 0,
    0.299 - 0.3 * c + 1.25 * s, 0.587 - 0.588 * c - 1.05 * s, 0.114 + 0.886 * c - 0.203 * s, 0,
  ];
};
const lerp = (a: M, b: M, t: number): M => a.map((v, i) => v + (b[i] - v) * t);

/** Builds the combined colour matrix of a layer, mirroring the shader's linear steps. */
function colorMatrix(layer: SceneLayer | null, fade: { amount: number; color: [number, number, number] }): M | null {
  let m = ID;
  let touched = false;
  const then = (n: M) => {
    m = mul(n, m);
    touched = true;
  };
  if (layer) {
    const a = layer.clip.adjust;
    if (a.exposure) then(scale(2 ** a.exposure, 2 ** a.exposure, 2 ** a.exposure));
    if (a.temperature || a.tint) then(scale(1 + a.temperature * 0.12, 1 + a.tint * 0.08, 1 - a.temperature * 0.12));
    if (a.brightness) then(offset(a.brightness * 0.3));
    if (a.contrast) {
      const k = 1 + a.contrast;
      then([k, 0, 0, 0.5 * (1 - k), 0, k, 0, 0.5 * (1 - k), 0, 0, k, 0.5 * (1 - k)]);
    }
    if (a.saturation) then(sat(1 + a.saturation));
    if (a.hue) then(hue(a.hue));
    const f = layer.clip.filter ? FILTER_MAP[layer.clip.filter.id] : null;
    if (f && layer.clip.filter!.intensity > 0) then(lerp(ID, f.matrix, layer.clip.filter!.intensity));
  }
  if (fade.amount > 0) {
    const k = 1 - fade.amount;
    then([k, 0, 0, fade.color[0] * fade.amount, 0, k, 0, fade.color[1] * fade.amount, 0, 0, k, fade.color[2] * fade.amount]);
  }
  return touched ? m : null;
}

// SVG filter registry (filters referenced by url() only work on DOM canvases).
const SVG_NS = 'http://www.w3.org/2000/svg';
let svgRoot: SVGSVGElement | null = null;
const filterIds = new Map<string, string>();
let filterSeq = 0;

function filterUrl(m: M): string {
  const values = [
    m[0], m[1], m[2], 0, m[3],
    m[4], m[5], m[6], 0, m[7],
    m[8], m[9], m[10], 0, m[11],
    0, 0, 0, 1, 0,
  ]
    .map((v) => (Math.abs(v) < 1e-6 ? '0' : v.toFixed(5)))
    .join(' ');
  let id = filterIds.get(values);
  if (!id) {
    if (!svgRoot) {
      svgRoot = document.createElementNS(SVG_NS, 'svg');
      svgRoot.setAttribute('width', '0');
      svgRoot.setAttribute('height', '0');
      svgRoot.setAttribute('aria-hidden', 'true');
      svgRoot.style.position = 'absolute';
      svgRoot.style.pointerEvents = 'none';
      document.body.appendChild(svgRoot);
    }
    id = `qcf${++filterSeq}`;
    const f = document.createElementNS(SVG_NS, 'filter');
    f.id = id;
    f.setAttribute('color-interpolation-filters', 'sRGB');
    const cm = document.createElementNS(SVG_NS, 'feColorMatrix');
    cm.setAttribute('type', 'matrix');
    cm.setAttribute('values', values);
    f.appendChild(cm);
    svgRoot.appendChild(f);
    filterIds.set(values, id);
    if (filterIds.size > 200) {
      const [k, oldId] = filterIds.entries().next().value as [string, string];
      filterIds.delete(k);
      svgRoot.querySelector(`#${oldId}`)?.remove();
    }
  }
  return `url(#${id})`;
}

const BLEND: Record<string, GlobalCompositeOperation> = {
  normal: 'source-over',
  multiply: 'multiply',
  screen: 'screen',
  add: 'lighter',
  lighten: 'lighten',
};

interface Src {
  image: CanvasImageSource | null;
  /** Raw (unrotated) size of `image`. */
  rawW: number;
  rawH: number;
  dispW: number;
  dispH: number;
  rotation: number;
  srcFlip: boolean;
  solid: string | null;
  natural?: { w: number; h: number };
}

export class Canvas2DCompositor implements ICompositor {
  readonly canvas: HTMLCanvasElement | OffscreenCanvas;
  readonly backend = 'canvas2d' as const;
  private ctx: Ctx;
  lastRects: LayerRect[] = [];
  private supportsUrlFilter: boolean;

  constructor(canvas: HTMLCanvasElement | OffscreenCanvas) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d', { alpha: false }) as Ctx | null;
    if (!ctx) throw new Error('Canvas 2D is not available.');
    this.ctx = ctx;
    this.supportsUrlFilter = typeof document !== 'undefined' && typeof HTMLCanvasElement !== 'undefined' && canvas instanceof HTMLCanvasElement;
  }

  setSize(w: number, h: number) {
    w = Math.max(2, Math.round(w));
    h = Math.max(2, Math.round(h));
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
  }

  releaseClip() {}
  dispose() {}

  private source(layer: SceneLayer, p: RenderParams, outScale: number): Src | null {
    switch (layer.kind) {
      case 'color':
        return { image: null, rawW: 1, rawH: 1, dispW: p.projectWidth, dispH: p.projectHeight, rotation: 0, srcFlip: false, solid: layer.clip.color };
      case 'image': {
        const img = layer.assetId ? p.getImage(layer.assetId) : null;
        if (!img) return null;
        return { image: img, rawW: img.width, rawH: img.height, dispW: img.width, dispH: img.height, rotation: 0, srcFlip: false, solid: null };
      }
      case 'text': {
        if (!layer.clip.textStyle) return null;
        const r = renderText(layer.clip.text, layer.clip.textStyle, (p.projectHeight / 1080) * outScale, layer.textChars);
        return {
          image: r.canvas as CanvasImageSource,
          rawW: r.width,
          rawH: r.height,
          dispW: r.width,
          dispH: r.height,
          rotation: 0,
          srcFlip: false,
          solid: null,
          natural: { w: r.width / outScale, h: r.height / outScale },
        };
      }
      case 'video': {
        const s: VideoSample | null = p.getVideoFrame(layer);
        if (!s) return null;
        let img: CanvasImageSource;
        try {
          img = s.toCanvasImageSource() as CanvasImageSource;
        } catch {
          return null;
        }
        const rot = s.rotation ?? 0;
        const swap = rot === 90 || rot === 270;
        return {
          image: img,
          rawW: swap ? s.displayHeight : s.displayWidth,
          rawH: swap ? s.displayWidth : s.displayHeight,
          dispW: s.displayWidth,
          dispH: s.displayHeight,
          rotation: rot,
          srcFlip: !!s.flip,
          solid: null,
        };
      }
    }
  }

  /** Draws the full (uncropped) display image into rect (x, y, w, h) in the current transform. */
  private drawDisplay(src: Src, x: number, y: number, w: number, h: number) {
    const ctx = this.ctx;
    if (src.solid) {
      ctx.fillStyle = src.solid;
      ctx.fillRect(x, y, w, h);
      return;
    }
    if (!src.image) return;
    if (!src.rotation && !src.srcFlip) {
      ctx.drawImage(src.image, x, y, w, h);
      return;
    }
    ctx.save();
    ctx.translate(x + w / 2, y + h / 2);
    if (src.srcFlip) ctx.scale(-1, 1);
    ctx.rotate((src.rotation * Math.PI) / 180);
    const swap = src.rotation === 90 || src.rotation === 270;
    const rw = swap ? h : w;
    const rh = swap ? w : h;
    ctx.drawImage(src.image, -rw / 2, -rh / 2, rw, rh);
    ctx.restore();
  }

  private filterFor(layer: SceneLayer | null, blurPx: number, fade: { amount: number; color: [number, number, number] }, extra = ''): string {
    const parts: string[] = [];
    if (this.supportsUrlFilter) {
      const m = colorMatrix(layer, fade);
      if (m) parts.push(filterUrl(m));
    } else if (fade.amount > 0 && fade.color[0] + fade.color[1] + fade.color[2] < 1.5) {
      parts.push(`brightness(${1 - fade.amount})`);
    }
    if (blurPx > 0.3) parts.push(`blur(${blurPx.toFixed(1)}px)`);
    if (extra) parts.push(extra);
    return parts.length ? parts.join(' ') : 'none';
  }

  private applyMask(layer: SceneLayer, W: number, H: number) {
    const ctx = this.ctx;
    const p = layer.maskProgress;
    if (layer.maskType === 'none') return;
    ctx.beginPath();
    switch (layer.maskType) {
      case 'wipe-left':
        ctx.rect(W * (1 - p), 0, W * p, H);
        break;
      case 'wipe-right':
        ctx.rect(0, 0, W * p, H);
        break;
      case 'wipe-up':
        ctx.rect(0, H * (1 - p), W, H * p);
        break;
      case 'wipe-down':
        ctx.rect(0, 0, W, H * p);
        break;
      case 'circle':
        ctx.arc(W / 2, H / 2, (p * Math.hypot(W, H)) / 2, 0, Math.PI * 2);
        break;
    }
    ctx.clip();
  }

  render(p: RenderParams): LayerRect[] {
    const ctx = this.ctx;
    const W = this.canvas.width;
    const H = this.canvas.height;
    const PW = p.projectWidth;
    const PH = p.projectHeight;
    const k = W / PW; // project px -> output px
    const rects: LayerRect[] = [];
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.filter = 'none';
    const bg = parseColor(p.background);
    ctx.fillStyle = `rgb(${bg[0] * 255},${bg[1] * 255},${bg[2] * 255})`;
    ctx.fillRect(0, 0, W, H);
    ctx.imageSmoothingQuality = 'high';

    for (const layer of p.layers) {
      const src = this.source(layer, p, k);
      if (!src) continue;
      const box = layerBox(layer, src.dispW, src.dispH, src.natural, PW, PH);
      rects.push({ clipId: layer.clip.id, cx: box.cx, cy: box.cy, w: box.w, h: box.h, rotation: layer.rotation });
      const fade = { amount: layer.fadeAmount, color: layer.fadeColor };

      ctx.save();
      this.applyMask(layer, W, H);

      if (layer.bgBlur && (layer.kind === 'video' || layer.kind === 'image')) {
        const coverS = Math.max(PW / box.cropW, PH / box.cropH);
        const bw = box.cropW * coverS * k;
        const bh = box.cropH * coverS * k;
        ctx.save();
        ctx.globalAlpha = layer.opacity;
        ctx.filter = this.filterFor(layer, 0.045 * H, { amount: 0.25, color: [0, 0, 0] });
        // Full display image so that the crop region covers the canvas.
        const fw = bw / (box.crop[2] - box.crop[0]);
        const fh = bh / (box.crop[3] - box.crop[1]);
        this.drawDisplay(src, W / 2 - bw / 2 - box.crop[0] * fw, H / 2 - bh / 2 - box.crop[1] * fh, fw, fh);
        ctx.restore();
      }

      ctx.globalCompositeOperation = BLEND[layer.clip.blend] ?? 'source-over';
      ctx.globalAlpha = Math.max(0, Math.min(1, layer.opacity));
      ctx.translate(box.cx * k, box.cy * k);
      ctx.rotate((layer.rotation * Math.PI) / 180);
      ctx.scale(layer.flipH ? -1 : 1, layer.flipV ? -1 : 1);
      const w = box.w * k;
      const h = box.h * k;
      // Clip to the cropped box, then draw the whole display image offset by the crop.
      ctx.beginPath();
      ctx.rect(-w / 2, -h / 2, w, h);
      ctx.clip();
      const blurAmt = Math.max(layer.clip.adjust.blur, layer.extraBlur);
      ctx.filter = this.filterFor(layer, blurAmt * 0.06 * H, fade);
      const fw = w / (box.crop[2] - box.crop[0]);
      const fh = h / (box.crop[3] - box.crop[1]);
      this.drawDisplay(src, -w / 2 - box.crop[0] * fw, -h / 2 - box.crop[1] * fh, fw, fh);

      const vig = layer.clip.adjust.vignette;
      if (vig > 0 && layer.kind !== 'text') {
        ctx.filter = 'none';
        ctx.globalCompositeOperation = 'source-atop';
        const r = Math.hypot(w, h) / 2;
        const g = ctx.createRadialGradient(0, 0, r * 0.25, 0, 0, r * 1.05);
        g.addColorStop(0, 'rgba(0,0,0,0)');
        g.addColorStop(1, `rgba(0,0,0,${Math.min(1, vig * 0.95)})`);
        ctx.fillStyle = g;
        ctx.fillRect(-w / 2, -h / 2, w, h);
      }
      ctx.restore();
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.filter = 'none';
    this.lastRects = rects;
    return rects;
  }
}

/**
 * Drawing layers (text, shapes, freehand drawings, stickers, pictures, redactions) with Canvas 2D,
 * in image space: the caller sets the context's transform from image space to its pixels. The
 * same code draws the preview and the export.
 */
import { getStroke } from 'perfect-freehand';
import { assets, type DrawLayer, type Layer, type RedactLayer, type ShapeLayer, type StickerLayer, type Stroke, type TextLayer } from './doc';
import { cssFont, EMOJI_FONT } from './fonts';
import { apply, bounds, DEG, type Affine } from './geometry';

type Ctx = CanvasRenderingContext2D;

// ---------------------------------------------------------------------------
// Text layout
// ---------------------------------------------------------------------------

export interface TextLayout {
  lines: string[];
  widths: number[];
  /** Box size (text plus label padding). */
  w: number;
  h: number;
  lineH: number;
  padX: number;
  padY: number;
}

let measureCtx: Ctx | null = null;
function measurer(): Ctx {
  if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d')!;
  return measureCtx;
}

const layoutCache = new Map<string, TextLayout>();

function setTextStyle(ctx: Ctx, l: TextLayer) {
  ctx.font = cssFont(l.font, l.weight, l.size, l.italic);
  if ('letterSpacing' in ctx) (ctx as Ctx & { letterSpacing: string }).letterSpacing = `${(l.spacing * l.size).toFixed(2)}px`;
}

/** Lines, line widths and box size of a text layer (cached). */
export function layoutText(l: TextLayer): TextLayout {
  const text = l.uppercase ? l.text.toUpperCase() : l.text;
  const key = [text, l.font, l.weight, l.italic, l.size, l.spacing, l.lineHeight, l.boxWidth, !!l.bg].join('\u0001');
  const hit = layoutCache.get(key);
  if (hit) return hit;
  const ctx = measurer();
  setTextStyle(ctx, l);
  const width = (s: string) => ctx.measureText(s).width;
  const lines: string[] = [];
  for (const para of (text || ' ').split('\n')) {
    if (!l.boxWidth) {
      lines.push(para);
      continue;
    }
    const words = para.split(/(\s+)/).filter((w) => w.length);
    let line = '';
    for (const word of words) {
      const next = line + word;
      if (!line || width(next.trimEnd()) <= l.boxWidth) {
        line = next;
        continue;
      }
      lines.push(line.trimEnd());
      line = word.trimStart();
      // A single word wider than the box is broken up.
      while (line && width(line) > l.boxWidth) {
        let cut = line.length - 1;
        while (cut > 1 && width(line.slice(0, cut)) > l.boxWidth) cut--;
        lines.push(line.slice(0, cut));
        line = line.slice(cut);
      }
    }
    lines.push(line.trimEnd());
  }
  const widths = lines.map((s) => width(s));
  const lineH = l.size * l.lineHeight;
  const padX = l.bg ? l.size * 0.45 : 0;
  const padY = l.bg ? l.size * 0.22 : 0;
  const textW = Math.max(l.boxWidth ?? 0, ...widths, l.size * 0.3);
  const out: TextLayout = { lines, widths, w: textW + padX * 2, h: lines.length * lineH + padY * 2, lineH, padX, padY };
  if (layoutCache.size > 400) layoutCache.clear();
  layoutCache.set(key, out);
  return out;
}

/** Clears cached measurements (after a web font has loaded). */
export function invalidateTextLayouts() {
  layoutCache.clear();
}

// ---------------------------------------------------------------------------
// Boxes and hit testing
// ---------------------------------------------------------------------------

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
}

/** The layer's box in image space (centre, size, rotation). */
export function layerBox(l: Layer): Box {
  if (l.type === 'text') {
    const t = layoutText(l);
    return { x: l.x, y: l.y, w: t.w, h: t.h, rotation: l.rotation };
  }
  if (l.type === 'shape' && (l.shape === 'line' || l.shape === 'arrow')) return { x: l.x, y: l.y, w: l.w, h: Math.max(l.strokeWidth * (l.shape === 'arrow' ? 3.2 : 1), 1), rotation: l.rotation };
  return { x: l.x, y: l.y, w: l.w, h: l.h, rotation: l.rotation };
}

/** Topmost visible, unlocked layer under the point (image space); `pad` widens thin layers. */
export function hitLayer(layers: Layer[], px: number, py: number, pad: number): Layer | null {
  for (let i = layers.length - 1; i >= 0; i--) {
    const l = layers[i];
    if (l.hidden || l.locked) continue;
    const b = layerBox(l);
    const [u, v] = apply([Math.cos(-b.rotation * DEG), Math.sin(-b.rotation * DEG), -Math.sin(-b.rotation * DEG), Math.cos(-b.rotation * DEG), 0, 0], px - b.x, py - b.y);
    const thin = l.type === 'shape' && (l.shape === 'line' || l.shape === 'arrow');
    if (Math.abs(u) <= b.w / 2 + pad && Math.abs(v) <= b.h / 2 + (thin ? pad * 1.5 : pad)) return l;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Drawing
// ---------------------------------------------------------------------------

export interface DrawOptions {
  /** Device pixels per image pixel (for shadows, which canvas doesn't scale). */
  scale: number;
  /** Layers to leave out (e.g. the text being typed in place). */
  skip?: string | null;
}

function drawText(ctx: Ctx, l: TextLayer, scale: number) {
  const t = layoutText(l);
  const top = -t.h / 2 + t.padY;
  const left = -t.w / 2 + t.padX;
  const inner = t.w - t.padX * 2;
  if (l.bg) {
    ctx.fillStyle = l.bg;
    ctx.beginPath();
    ctx.roundRect(-t.w / 2, -t.h / 2, t.w, t.h, Math.min(t.h / 2, l.size * 0.28));
    ctx.fill();
  }
  setTextStyle(ctx, l);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;
  const shadow = l.shadow > 0;
  const setShadow = (on: boolean) => {
    ctx.shadowColor = on ? l.shadowColor : 'transparent';
    ctx.shadowBlur = on ? l.shadow * l.size * scale : 0;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = on ? l.shadow * l.size * 0.35 * scale : 0;
  };
  t.lines.forEach((line, i) => {
    const w = t.widths[i];
    const x = l.align === 'left' ? left : l.align === 'right' ? left + inner - w : left + (inner - w) / 2;
    // Centre of the line, nudged down a little: 'middle' sits slightly high for capitals.
    const y = top + (i + 0.5) * t.lineH + l.size * 0.04;
    if (l.stroke > 0) {
      setShadow(shadow);
      ctx.strokeStyle = l.strokeColor;
      ctx.lineWidth = l.stroke * l.size * 2;
      ctx.strokeText(line, x, y);
      setShadow(false);
    } else setShadow(shadow);
    ctx.fillStyle = l.color;
    ctx.fillText(line, x, y);
    setShadow(false);
  });
}

function starPath(ctx: Ctx, w: number, h: number, points = 5, inner = 0.45) {
  ctx.beginPath();
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 ? inner : 1;
    const a = -Math.PI / 2 + (i * Math.PI) / points;
    const x = Math.cos(a) * r * (w / 2);
    const y = Math.sin(a) * r * (h / 2) + h * 0.04;
    if (i) ctx.lineTo(x, y);
    else ctx.moveTo(x, y);
  }
  ctx.closePath();
}

function heartPath(ctx: Ctx, w: number, h: number) {
  const x = -w / 2;
  const y = -h / 2;
  ctx.beginPath();
  ctx.moveTo(0, y + h * 0.28);
  ctx.bezierCurveTo(0, y + h * 0.05, x + w * 0.05, y, x + w * 0.05, y + h * 0.3);
  ctx.bezierCurveTo(x + w * 0.05, y + h * 0.58, x + w * 0.35, y + h * 0.75, 0, y + h);
  ctx.bezierCurveTo(x + w * 0.65, y + h * 0.75, x + w * 0.95, y + h * 0.58, x + w * 0.95, y + h * 0.3);
  ctx.bezierCurveTo(x + w * 0.95, y, 0, y + h * 0.05, 0, y + h * 0.28);
  ctx.closePath();
}

function bubblePath(ctx: Ctx, w: number, h: number) {
  const bh = h * 0.78;
  const x = -w / 2;
  const y = -h / 2;
  const r = Math.min(bh / 2, w / 2, Math.min(w, bh) * 0.3);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + bh, r);
  ctx.arcTo(x + w, y + bh, x, y + bh, r);
  ctx.lineTo(x + w * 0.38, y + bh);
  ctx.lineTo(x + w * 0.2, y + h);
  ctx.lineTo(x + w * 0.24, y + bh);
  ctx.arcTo(x, y + bh, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawShape(ctx: Ctx, l: ShapeLayer) {
  const { w, h } = l;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  if (l.shape === 'line' || l.shape === 'arrow') {
    const sw = Math.max(0.5, l.strokeWidth);
    const color = l.stroke ?? l.fill ?? '#ffffff';
    const head = l.shape === 'arrow' ? Math.min(w * 0.45, sw * 3.6) : 0;
    ctx.strokeStyle = color;
    ctx.lineWidth = sw;
    ctx.beginPath();
    ctx.moveTo(-w / 2, 0);
    ctx.lineTo(w / 2 - head * 0.6, 0);
    ctx.stroke();
    if (head) {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(w / 2, 0);
      ctx.lineTo(w / 2 - head, -head * 0.62);
      ctx.lineTo(w / 2 - head * 0.78, 0);
      ctx.lineTo(w / 2 - head, head * 0.62);
      ctx.closePath();
      ctx.fill();
      ctx.lineWidth = Math.max(0.5, sw * 0.35);
      ctx.strokeStyle = color;
      ctx.stroke();
    }
    return;
  }
  ctx.beginPath();
  if (l.shape === 'rect') ctx.roundRect(-w / 2, -h / 2, w, h, Math.max(0, Math.min(0.5, l.radius)) * Math.min(w, h));
  else if (l.shape === 'ellipse') ctx.ellipse(0, 0, Math.max(0.1, w / 2), Math.max(0.1, h / 2), 0, 0, Math.PI * 2);
  else if (l.shape === 'triangle') {
    ctx.moveTo(0, -h / 2);
    ctx.lineTo(w / 2, h / 2);
    ctx.lineTo(-w / 2, h / 2);
    ctx.closePath();
  } else if (l.shape === 'star') starPath(ctx, w, h);
  else if (l.shape === 'heart') heartPath(ctx, w, h);
  else if (l.shape === 'bubble') bubblePath(ctx, w, h);
  if (l.fill) {
    ctx.fillStyle = l.fill;
    ctx.fill();
  }
  if (l.stroke && l.strokeWidth > 0) {
    ctx.strokeStyle = l.stroke;
    ctx.lineWidth = l.strokeWidth;
    ctx.stroke();
  }
}

/** Outline polygon of a brush stroke (perfect-freehand), in the stroke's coordinates. */
export function strokeOutline(s: Stroke): number[][] {
  const pts: number[][] = [];
  for (let i = 0; i + 2 < s.points.length; i += 3) pts.push([s.points[i], s.points[i + 1], s.points[i + 2]]);
  const pressured = pts.some((p) => p[2] !== 0.5);
  const flat = s.kind !== 'pen';
  return getStroke(pts, {
    size: s.size,
    thinning: flat ? 0 : 0.55,
    smoothing: 0.55,
    streamline: s.kind === 'highlighter' ? 0.7 : 0.45,
    simulatePressure: !flat && !pressured,
    last: true,
    start: { cap: true },
    end: { cap: true },
  });
}

function fillOutline(ctx: Ctx, outline: number[][]) {
  if (outline.length < 2) return;
  ctx.beginPath();
  ctx.moveTo(outline[0][0], outline[0][1]);
  for (let i = 1; i < outline.length; i++) {
    const [x0, y0] = outline[i];
    const [x1, y1] = outline[(i + 1) % outline.length];
    ctx.quadraticCurveTo(x0, y0, (x0 + x1) / 2, (y0 + y1) / 2);
  }
  ctx.closePath();
  ctx.fill();
}

const outlineCache = new WeakMap<Stroke, number[][]>();
function cachedOutline(s: Stroke): number[][] {
  let o = outlineCache.get(s);
  if (!o) {
    o = strokeOutline(s);
    outlineCache.set(s, o);
  }
  return o;
}

function drawStrokes(ctx: Ctx, strokes: Stroke[]) {
  for (const s of strokes) {
    ctx.save();
    ctx.fillStyle = s.kind === 'eraser' ? '#000' : s.color;
    ctx.globalAlpha *= s.kind === 'highlighter' ? s.opacity * 0.45 : s.opacity;
    if (s.kind === 'eraser') ctx.globalCompositeOperation = 'destination-out';
    else if (s.kind === 'highlighter') ctx.globalCompositeOperation = 'multiply';
    fillOutline(ctx, cachedOutline(s));
    ctx.restore();
  }
}

let scratch: HTMLCanvasElement | null = null;
function scratchCanvas(w: number, h: number): CanvasRenderingContext2D {
  scratch ??= document.createElement('canvas');
  if (scratch.width < w || scratch.height < h) {
    scratch.width = Math.max(scratch.width, w);
    scratch.height = Math.max(scratch.height, h);
  }
  const c = scratch.getContext('2d')!;
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.clearRect(0, 0, w, h);
  return c;
}

function drawFreehand(ctx: Ctx, l: DrawLayer) {
  const sx = l.bw > 0 ? l.w / l.bw : 1;
  const sy = l.bh > 0 ? l.h / l.bh : 1;
  ctx.scale(sx, sy);
  if (!l.strokes.some((s) => s.kind === 'eraser')) {
    drawStrokes(ctx, l.strokes);
    return;
  }
  // The eraser must only affect this layer: draw it on its own first.
  const m = ctx.getTransform();
  const pad = Math.max(...l.strokes.map((s) => s.size)) + 2;
  const corners: [number, number][] = [
    [-l.bw / 2 - pad, -l.bh / 2 - pad],
    [l.bw / 2 + pad, -l.bh / 2 - pad],
    [l.bw / 2 + pad, l.bh / 2 + pad],
    [-l.bw / 2 - pad, l.bh / 2 + pad],
  ].map(([x, y]) => [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f] as [number, number]);
  const box = bounds(corners);
  const x0 = Math.max(0, Math.floor(box.x));
  const y0 = Math.max(0, Math.floor(box.y));
  const x1 = Math.min(ctx.canvas.width, Math.ceil(box.x + box.w));
  const y1 = Math.min(ctx.canvas.height, Math.ceil(box.y + box.h));
  if (x1 <= x0 || y1 <= y0) return;
  const off = scratchCanvas(x1 - x0, y1 - y0);
  off.setTransform(m.a, m.b, m.c, m.d, m.e - x0, m.f - y0);
  drawStrokes(off, l.strokes);
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(scratch!, 0, 0, x1 - x0, y1 - y0, x0, y0, x1 - x0, y1 - y0);
  ctx.restore();
}

function drawSticker(ctx: Ctx, l: StickerLayer) {
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  let size = l.h * 0.86;
  ctx.font = `${size}px ${EMOJI_FONT}`;
  const mw = ctx.measureText(l.emoji).width;
  if (mw > l.w * 0.98) {
    size *= (l.w * 0.98) / mw;
    ctx.font = `${size}px ${EMOJI_FONT}`;
  }
  ctx.fillText(l.emoji, 0, l.h * 0.04);
}

function shapePath(ctx: Ctx, shape: 'rect' | 'ellipse', w: number, h: number) {
  ctx.beginPath();
  if (shape === 'ellipse') ctx.ellipse(0, 0, w / 2, h / 2, 0, 0, Math.PI * 2);
  else ctx.rect(-w / 2, -h / 2, w, h);
}

function drawRedact(ctx: Ctx, l: RedactLayer, scale: number) {
  if (l.mode === 'solid') {
    shapePath(ctx, l.shape, l.w, l.h);
    ctx.fillStyle = l.color;
    ctx.fill();
    return;
  }
  const m = ctx.getTransform();
  const device = (x: number, y: number): [number, number] => [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f];
  const radius = l.mode === 'blur' ? Math.max(2, (l.strength / 100) * Math.min(l.w, l.h) * 0.25) * scale : 0;
  const margin = radius * 2;
  const box = bounds([device(-l.w / 2, -l.h / 2), device(l.w / 2, -l.h / 2), device(l.w / 2, l.h / 2), device(-l.w / 2, l.h / 2)]);
  const W = ctx.canvas.width;
  const H = ctx.canvas.height;
  const x0 = Math.max(0, Math.floor(box.x - margin));
  const y0 = Math.max(0, Math.floor(box.y - margin));
  const x1 = Math.min(W, Math.ceil(box.x + box.w + margin));
  const y1 = Math.min(H, Math.ceil(box.y + box.h + margin));
  const bw = x1 - x0;
  const bh = y1 - y0;
  if (bw <= 0 || bh <= 0) return;

  ctx.save();
  shapePath(ctx, l.shape, l.w, l.h);
  ctx.clip();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  if (l.mode === 'pixelate') {
    // Blocks of a fixed size in the picture, so the preview and the export look the same.
    const block = Math.max(2, (4 + (l.strength / 100) * Math.min(l.w, l.h) * 0.22) * scale);
    const tw = Math.max(1, Math.round(bw / block));
    const th = Math.max(1, Math.round(bh / block));
    const small = scratchCanvas(tw, th);
    small.imageSmoothingEnabled = true;
    small.imageSmoothingQuality = 'high';
    small.drawImage(ctx.canvas, x0, y0, bw, bh, 0, 0, tw, th);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(scratch!, 0, 0, tw, th, x0, y0, bw, bh);
  } else {
    const f = Math.max(1, radius / 4);
    const tw = Math.max(1, Math.round(bw / f));
    const th = Math.max(1, Math.round(bh / f));
    const small = scratchCanvas(tw + 2, th + 2);
    small.imageSmoothingEnabled = true;
    small.imageSmoothingQuality = 'high';
    if ('filter' in small) small.filter = `blur(${(radius / f).toFixed(2)}px)`;
    small.drawImage(ctx.canvas, x0, y0, bw, bh, 1, 1, tw, th);
    if ('filter' in small) small.filter = 'none';
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(scratch!, 1, 1, tw, th, x0, y0, bw, bh);
  }
  ctx.restore();
}

/** Draws one layer; the context's transform maps image space to its pixels. */
export function drawLayer(ctx: Ctx, l: Layer, opts: DrawOptions) {
  if (l.hidden || l.opacity <= 0) return;
  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, l.opacity));
  ctx.globalCompositeOperation = !l.blend || l.blend === 'normal' ? 'source-over' : l.blend;
  ctx.translate(l.x, l.y);
  if (l.rotation) ctx.rotate(l.rotation * DEG);
  switch (l.type) {
    case 'text':
      drawText(ctx, l, opts.scale);
      break;
    case 'shape':
      drawShape(ctx, l);
      break;
    case 'draw':
      drawFreehand(ctx, l);
      break;
    case 'image': {
      const img = assets.get(l.asset);
      if (img) {
        if (l.flipX) ctx.scale(-1, 1);
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, -l.w / 2, -l.h / 2, l.w, l.h);
      }
      break;
    }
    case 'sticker':
      drawSticker(ctx, l);
      break;
    case 'redact':
      drawRedact(ctx, l, opts.scale);
      break;
  }
  ctx.restore();
}

/** Draws the layers in order (bottom first). */
export function drawLayers(ctx: Ctx, layers: Layer[], opts: DrawOptions) {
  for (const l of layers) if (l.id !== opts.skip) drawLayer(ctx, l, opts);
}

/** Device pixels per unit of the context's current transform. */
export const transformScale = (m: Affine | DOMMatrix): number => {
  const [a, b, c, d] = Array.isArray(m) ? m : [m.a, m.b, m.c, m.d];
  return Math.sqrt(Math.abs(a * d - b * c));
};

/**
 * Turns strokes drawn in image space into a draw layer whose points are relative to its centre
 * (so it can be moved, scaled and rotated like any other layer).
 */
export function normalizeStrokes(strokes: Stroke[]): { x: number; y: number; bw: number; bh: number; strokes: Stroke[] } {
  const pts: [number, number][] = [];
  for (const s of strokes) for (let i = 0; i + 2 < s.points.length; i += 3) pts.push([s.points[i], s.points[i + 1]]);
  const b = bounds(pts.length ? pts : [[0, 0]]);
  const pad = Math.max(1, ...strokes.map((s) => s.size / 2));
  const bw = Math.max(1, b.w + pad * 2);
  const bh = Math.max(1, b.h + pad * 2);
  const cx = b.x + b.w / 2;
  const cy = b.y + b.h / 2;
  return {
    x: cx,
    y: cy,
    bw,
    bh,
    strokes: strokes.map((s) => {
      const points = s.points.slice();
      for (let i = 0; i + 2 < points.length; i += 3) {
        points[i] -= cx;
        points[i + 1] -= cy;
      }
      return { ...s, points };
    }),
  };
}

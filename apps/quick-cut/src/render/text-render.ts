/**
 * Renders text clips to a canvas (later uploaded as a GPU texture). Results are cached by
 * content + style + scale so text is only re-rasterised when something actually changes.
 */
import type { TextStyle } from '../core/types';

export interface TextRaster {
  canvas: HTMLCanvasElement | OffscreenCanvas;
  width: number;
  height: number;
  key: string;
}

const cache = new Map<string, TextRaster>();
const MAX_CACHE = 80;
const fontLoads = new Map<string, Promise<void>>();
let onFontLoaded: (() => void) | null = null;

/** Called once a web font finishes loading so the preview can re-render. */
export function setFontLoadedCallback(fn: () => void) {
  onFontLoaded = fn;
}

function fontSpec(style: TextStyle, px: number): string {
  const fam = /[\s\d]/.test(style.fontFamily) ? `"${style.fontFamily}"` : style.fontFamily;
  return `${style.italic ? 'italic ' : ''}${style.fontWeight} ${px}px ${fam}, "Inter Variable", system-ui, sans-serif`;
}

function fontReady(style: TextStyle): boolean {
  if (typeof document === 'undefined' || !('fonts' in document)) return true;
  const spec = fontSpec(style, 40);
  try {
    if (document.fonts.check(spec)) return true;
  } catch {
    return true;
  }
  if (!fontLoads.has(spec)) {
    fontLoads.set(
      spec,
      document.fonts
        .load(spec)
        .then(() => {
          for (const k of [...cache.keys()]) if (k.includes(style.fontFamily)) cache.delete(k);
          onFontLoaded?.();
        })
        .catch(() => {}),
    );
  }
  return false;
}

/** Ensures all fonts are loaded (used before exporting). */
export async function loadFonts(styles: TextStyle[]): Promise<void> {
  if (typeof document === 'undefined' || !('fonts' in document)) return;
  await Promise.all(styles.map((s) => document.fonts.load(fontSpec(s, 40)).catch(() => {})));
  cache.clear();
}

function makeCanvas(w: number, h: number): HTMLCanvasElement | OffscreenCanvas {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function hexToRgba(hex: string, alpha: number): string {
  let h = hex.replace('#', '');
  if (h.length === 3) h = h.split('').map((x) => x + x).join('');
  const n = parseInt(h.slice(0, 6), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

function roundRect(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/**
 * @param scale output pixels per "1080p pixel" (canvasHeight / 1080 * renderScale)
 * @param chars number of visible characters (typewriter), Infinity for all
 */
export function renderText(text: string, style: TextStyle, scale: number, chars = Infinity): TextRaster {
  const ready = fontReady(style);
  const content = style.uppercase ? text.toUpperCase() : text;
  const visible = isFinite(chars) ? Math.max(0, Math.floor(chars)) : Infinity;
  const key = `${content}|${JSON.stringify(style)}|${scale.toFixed(4)}|${visible}|${ready ? 1 : 0}`;
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }

  const px = Math.max(1, style.fontSize * scale);
  const measureCanvas = makeCanvas(1, 1);
  const mctx = measureCanvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
  mctx.font = fontSpec(style, px);
  const spacing = style.letterSpacing * scale;
  if ('letterSpacing' in mctx) (mctx as CanvasRenderingContext2D).letterSpacing = `${spacing}px`;
  const lines = (content || ' ').split('\n');
  const widths = lines.map((l) => Math.ceil(mctx.measureText(l || ' ').width));
  const lineH = px * style.lineHeight;
  const blockW = Math.max(1, ...widths);
  const blockH = Math.max(lineH, lineH * lines.length);
  const bgPad = style.bgOpacity > 0 ? style.bgPadding * scale : 0;
  const stroke = style.strokeWidth * scale;
  const shadow = style.shadowBlur > 0 ? (style.shadowBlur * 1.5 + style.shadowOffset) * scale : 0;
  const pad = Math.ceil(Math.max(bgPad, stroke) + shadow + 4 * scale);
  const w = Math.min(8192, Math.ceil(blockW + pad * 2));
  const h = Math.min(8192, Math.ceil(blockH + pad * 2));
  const canvas = makeCanvas(w, h);
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
  ctx.font = fontSpec(style, px);
  if ('letterSpacing' in ctx) (ctx as CanvasRenderingContext2D).letterSpacing = `${spacing}px`;
  ctx.textBaseline = 'middle';

  if (style.bgOpacity > 0) {
    ctx.fillStyle = hexToRgba(style.bgColor, style.bgOpacity);
    roundRect(ctx, pad - bgPad, pad - bgPad, blockW + bgPad * 2, blockH + bgPad * 2, style.bgRadius * scale);
    ctx.fill();
  }

  let remaining = visible;
  lines.forEach((line, i) => {
    let drawn = line;
    if (isFinite(remaining)) {
      const glyphs = [...line];
      drawn = glyphs.slice(0, Math.max(0, remaining)).join('');
      remaining -= glyphs.length + 1; // newline counts as a character
    }
    if (!drawn) return;
    const lw = widths[i];
    let x = pad;
    if (style.align === 'center') x = pad + (blockW - lw) / 2;
    else if (style.align === 'right') x = pad + blockW - lw;
    const y = pad + lineH * (i + 0.5);
    ctx.textAlign = 'left';
    if (stroke > 0) {
      ctx.save();
      ctx.lineJoin = 'round';
      ctx.miterLimit = 2;
      ctx.lineWidth = stroke * 2;
      ctx.strokeStyle = style.strokeColor;
      if (style.shadowBlur > 0) {
        ctx.shadowColor = style.shadowColor;
        ctx.shadowBlur = style.shadowBlur * scale;
        ctx.shadowOffsetY = style.shadowOffset * scale;
      }
      ctx.strokeText(drawn, x, y);
      ctx.restore();
    }
    ctx.save();
    if (style.shadowBlur > 0 && stroke <= 0) {
      ctx.shadowColor = style.shadowColor;
      ctx.shadowBlur = style.shadowBlur * scale;
      ctx.shadowOffsetY = style.shadowOffset * scale;
    }
    ctx.fillStyle = style.color;
    ctx.fillText(drawn, x, y);
    ctx.restore();
  });

  const raster: TextRaster = { canvas, width: w, height: h, key };
  cache.set(key, raster);
  if (cache.size > MAX_CACHE) {
    const first = cache.keys().next().value;
    if (first !== undefined) cache.delete(first);
  }
  return raster;
}

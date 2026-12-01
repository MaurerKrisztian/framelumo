/** Settings of the drawing tools (kept between sessions) and sizes relative to the picture. */
import type { BrushKind, Doc, RedactMode, ShapeKind } from './doc';

export interface BrushOptions {
  kind: BrushKind;
  color: string;
  /** 1–100, relative to the picture (see `toolUnit`). */
  size: number;
  opacity: number;
}

export interface ShapeOptions {
  kind: ShapeKind;
  fill: string | null;
  stroke: string | null;
  /** 0–100, relative to the picture. */
  strokeWidth: number;
}

export interface RedactOptions {
  mode: RedactMode;
  shape: 'rect' | 'ellipse';
  strength: number;
}

export interface ToolOptions {
  brush: BrushOptions;
  shape: ShapeOptions;
  redact: RedactOptions;
  /** Crop aspect ratio (w/h), or null for free. */
  cropAspect: number | null;
}

export const DEFAULT_OPTIONS: ToolOptions = {
  brush: { kind: 'pen', color: '#ff3b5c', size: 12, opacity: 1 },
  shape: { kind: 'rect', fill: null, stroke: '#ffd60a', strokeWidth: 8 },
  redact: { mode: 'pixelate', shape: 'rect', strength: 50 },
  cropAspect: null,
};

/** One "size unit" of the tools in image pixels: a thousandth of the picture's shorter side. */
export function toolUnit(doc: Doc): number {
  return Math.max(0.25, Math.min(doc.geometry.crop.w, doc.geometry.crop.h) / 1000);
}

/** Brush size in image pixels. */
export const brushPx = (doc: Doc, size: number) => Math.max(1, size * toolUnit(doc));

export const SWATCHES = ['#ffffff', '#000000', '#ff3b5c', '#ff9500', '#ffd60a', '#34c759', '#00c7be', '#0a84ff', '#5e5ce6', '#bf5af2', '#ff2d92', '#8e8e93'];

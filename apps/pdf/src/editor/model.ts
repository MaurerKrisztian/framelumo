/** What the editor works with: the engine's objects (engine/edit.ts) with ids, and how they move. */
import type { EditObj, InkObj, TextObj } from '../engine/edit';
import type { FontSpec } from '../engine/fonts';
import type { Rect } from '../engine/space';
import type { RGB } from '../engine/stamp';

export type EdObj = EditObj & { id: string };

export type Tool = 'select' | 'text' | 'edit-text' | 'draw' | 'highlight' | 'rect' | 'ellipse' | 'line' | 'arrow' | 'whiteout';

let seq = 0;
export const newId = () => `o${(++seq).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export const textHeight = (o: Pick<TextObj, 'text' | 'size' | 'lineHeight'>) => Math.max(1, o.text.split('\n').length) * o.size * o.lineHeight;

/** The box an object fills, in view space. */
export function bboxOf(o: EditObj): Rect {
  switch (o.type) {
    case 'text':
      return { x: o.x, y: o.y, width: Math.max(o.width, o.size * 0.5), height: textHeight(o) };
    case 'image':
    case 'rect':
    case 'ellipse':
      return { x: o.x, y: o.y, width: o.width, height: o.height };
    case 'line':
    case 'arrow':
      return { x: Math.min(o.x1, o.x2), y: Math.min(o.y1, o.y2), width: Math.abs(o.x2 - o.x1), height: Math.abs(o.y2 - o.y1) };
    case 'ink': {
      let x0 = Infinity;
      let y0 = Infinity;
      let x1 = -Infinity;
      let y1 = -Infinity;
      for (const p of o.paths) {
        for (let i = 0; i < p.length; i += 2) {
          x0 = Math.min(x0, p[i]);
          x1 = Math.max(x1, p[i]);
          y0 = Math.min(y0, p[i + 1]);
          y1 = Math.max(y1, p[i + 1]);
        }
      }
      return x0 === Infinity ? { x: 0, y: 0, width: 0, height: 0 } : { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
    }
  }
}

/** The object moved and resized from box `a` to box `b`. */
export function fit<T extends EditObj>(o: T, a: Rect, b: Rect): T {
  const sx = a.width > 0.01 ? b.width / a.width : 1;
  const sy = a.height > 0.01 ? b.height / a.height : 1;
  const X = (x: number) => b.x + (x - a.x) * sx;
  const Y = (y: number) => b.y + (y - a.y) * sy;
  switch (o.type) {
    case 'text': {
      // Text keeps its shape: the size follows the height. The cover stays where the old text was.
      const k = sy;
      return { ...o, x: b.x, y: b.y, size: Math.max(2, o.size * k), width: o.width * k };
    }
    case 'image':
    case 'rect':
    case 'ellipse':
      return { ...o, x: b.x, y: b.y, width: Math.max(1, b.width), height: Math.max(1, b.height) };
    case 'line':
    case 'arrow':
      return { ...o, x1: X(o.x1), y1: Y(o.y1), x2: X(o.x2), y2: Y(o.y2) };
    case 'ink': {
      const ink = o as InkObj;
      const k = Math.sqrt(Math.abs(sx * sy)) || 1;
      return { ...o, paths: ink.paths.map((p) => p.map((v, i) => (i % 2 ? Y(v) : X(v)))), strokeWidth: Math.max(0.3, ink.strokeWidth * (sx === 1 && sy === 1 ? 1 : k)) } as T;
    }
  }
  return o;
}

/** Moves an object by (dx, dy). */
export function moveBy<T extends EditObj>(o: T, dx: number, dy: number): T {
  const b = bboxOf(o);
  return fit(o, b, { ...b, x: b.x + dx, y: b.y + dy });
}

/** Whether resizing should keep the width:height ratio. */
export const keepsRatio = (o: EditObj) => o.type === 'image' || o.type === 'text' || o.type === 'ink';

export interface Styles {
  text: { font: FontSpec; size: number; color: RGB; align: TextObj['align'] };
  draw: { color: RGB; width: number };
  shape: { stroke: RGB; fill: RGB | null; width: number };
  highlight: { color: RGB };
}

export const DEFAULT_STYLES: Styles = {
  text: { font: { family: 'sans' }, size: 14, color: [0, 0, 0], align: 'left' },
  draw: { color: [0.11, 0.3, 0.85], width: 2 },
  shape: { stroke: [0.88, 0.11, 0.28], fill: null, width: 2 },
  highlight: { color: [1, 0.89, 0.2] },
};

/** The engine's objects, without the editor's ids and with images numbered as sent. */
export function forEngine(objects: EdObj[], imageIndex: Map<number, number>): EditObj[] {
  return objects
    .filter((o) => (o.type === 'text' ? o.text.trim() || o.cover : true))
    .map((o) => {
      const { id: _id, ...rest } = o;
      void _id;
      if (rest.type === 'image') return { ...rest, image: imageIndex.get(rest.image) ?? 0 };
      return rest as EditObj;
    });
}

/** A check mark or a cross as ink, `size` points wide, with its top-left corner at (x, y). */
export function markInk(kind: 'check' | 'cross', page: number, x: number, y: number, size: number, color: RGB): EdObj {
  const pts = kind === 'check' ? [[0.05, 0.55, 0.38, 0.88, 0.95, 0.12]] : [[0.1, 0.1, 0.9, 0.9], [0.9, 0.1, 0.1, 0.9]];
  return {
    id: newId(),
    type: 'ink',
    page,
    paths: pts.map((p) => p.map((v, i) => (i % 2 ? y + v * size : x + v * size))),
    stroke: color,
    strokeWidth: Math.max(1, size * 0.12),
  };
}

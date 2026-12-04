import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type PointerEvent as ReactPointerEvent } from 'react';
import {
  addLayer,
  endMerge,
  getState,
  imageSize,
  newLayerId,
  select,
  setCrop,
  updateLayer,
  updateMask,
  type Doc,
  type DrawLayer,
  type EditorState,
  type Layer,
  type Mask,
  type MaskStroke,
  type RedactLayer,
  type ShapeLayer,
  type Stroke,
} from '../editor/doc';
import { onFontLoaded } from '../editor/fonts';
import { apply, boxCorners, chain, constrainRect, DEG, invert, multiply, rotate, scale, sourceToImage, translate, type Affine, type Rect } from '../editor/geometry';
import { drawLayers, hitLayer, invalidateTextLayouts, layerBox, normalizeStrokes, strokeOutline, transformScale } from '../editor/layers';
import { brushPx, toolUnit, type ToolOptions } from '../editor/options';
import { baseKey, getRenderer, renderBase, renderGeneration, sameBaseKey } from '../editor/render';
import { beginLiveStroke, endLiveStroke, touchLiveStroke } from '../editor/masks';
import type { PaintMode } from './MaskPanel';

export interface StageController {
  fit(): void;
  zoomBy(factor: number): void;
  zoomTo(zoom: number): void;
}

interface Cam {
  zoom: number;
  cx: number;
  cy: number;
}

type HandleId = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
const HANDLE_SIGN: Record<HandleId, [number, number]> = { nw: [-1, -1], n: [0, -1], ne: [1, -1], e: [1, 0], se: [1, 1], s: [0, 1], sw: [-1, 1], w: [-1, 0] };
const HANDLE_CURSOR: Record<HandleId, string> = { nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize', n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize' };

type Drag =
  | { kind: 'pan'; startX: number; startY: number; cam: Cam }
  | { kind: 'move'; layerId: string; start: [number, number]; orig: Layer; key: string }
  | { kind: 'scale'; layerId: string; handle: HandleId; orig: Layer; key: string }
  | { kind: 'rotate'; layerId: string; startAngle: number; orig: Layer; key: string }
  | { kind: 'endpoint'; layerId: string; end: 0 | 1; orig: ShapeLayer; key: string }
  | { kind: 'draw'; stroke: Stroke }
  | { kind: 'create'; layerId: string; start: [number, number]; key: string; moved: boolean }
  | { kind: 'crop'; handle: HandleId | 'move'; orig: Rect; start: [number, number]; key: string }
  | { kind: 'pinch'; startDist: number; startMid: [number, number]; cam: Cam }
  | { kind: 'mask-paint'; maskId: string; stroke: MaskStroke }
  | { kind: 'mask-handle'; maskId: string; handle: string; orig: Mask; start: [number, number]; key: string };

interface Props {
  state: EditorState & { doc: Doc };
  options: ToolOptions;
  compare: boolean;
  controller: MutableRefObject<StageController | null>;
  onZoom: (zoom: number) => void;
  /** A click with the text tool on an empty spot (image space). */
  onCanvasText: (x: number, y: number) => void;
  onEditText: (id: string) => void;
  /** The draw layer strokes go into (kept while the draw tool stays on). */
  drawLayerRef: MutableRefObject<string | null>;
  /** Masks tool: painting the selected mask in or out. */
  paint: PaintMode;
  /** The mask to tint red (to show where it acts), or null. */
  overlay: string | null;
}

let dragCounter = 0;

function checker(ctx: CanvasRenderingContext2D, dpr: number): CanvasPattern | null {
  const s = Math.round(8 * dpr);
  const c = document.createElement('canvas');
  c.width = c.height = s * 2;
  const x = c.getContext('2d')!;
  x.fillStyle = '#2a2d38';
  x.fillRect(0, 0, s * 2, s * 2);
  x.fillStyle = '#3a3e4c';
  x.fillRect(0, 0, s, s);
  x.fillRect(s, s, s, s);
  return ctx.createPattern(c, 'repeat');
}

/** Points of an ellipse (source space) for drawing it after any affine transform. */
function ellipsePath(m: Affine, x: number, y: number, rx: number, ry: number, rotation: number, k = 1): string {
  const r = rotation * DEG;
  const c = Math.cos(r);
  const s = Math.sin(r);
  let d = '';
  for (let i = 0; i <= 72; i++) {
    const t = (i / 72) * Math.PI * 2;
    const ex = Math.cos(t) * rx * k;
    const ey = Math.sin(t) * ry * k;
    const [px, py] = apply(m, x + ex * c - ey * s, y + ex * s + ey * c);
    d += `${i ? 'L' : 'M'}${px.toFixed(1)} ${py.toFixed(1)}`;
  }
  return `${d}Z`;
}

export function Stage({ state, options, compare, controller, onZoom, onCanvasText, onEditText, drawLayerRef, paint: maskPaint, overlay }: Props) {
  const { doc, tool, selected } = state;
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [manual, setManual] = useState<Cam | null>(null);
  const [guides, setGuides] = useState<{ x: number | null; y: number | null }>({ x: null, y: null });
  const [hover, setHover] = useState<[number, number] | null>(null);
  const [spaceDown, setSpaceDown] = useState(false);
  const drag = useRef<Drag | null>(null);
  const pointers = useRef(new Map<number, [number, number]>());
  const live = useRef<Stroke | null>(null);
  const frame = useRef(0);
  const lastBase = useRef<{ key: unknown[]; gen: number } | null>(null);
  const [fontTick, setFontTick] = useState(0);

  const cropping = tool === 'crop';
  const masking = tool === 'mask' && !compare;
  const activeMask = masking ? (doc.masks.find((m) => m.id === state.mask) ?? null) : null;
  const img = imageSize(doc);
  // Masks live in source space.
  const srcToImg = useMemo(() => sourceToImage(doc.srcW, doc.srcH, doc.geometry), [doc.srcW, doc.srcH, doc.geometry]);
  const imgToSrc = useMemo(() => invert(srcToImg), [srcToImg]);
  const region: Rect = cropping ? { x: 0, y: 0, w: img.w, h: img.h } : doc.geometry.crop;

  // A new picture starts fitted.
  useEffect(() => setManual(null), [doc.source]);

  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setSize({ w: Math.round(entry.contentRect.width), h: Math.round(entry.contentRect.height) }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(
    () =>
      onFontLoaded(() => {
        invalidateTextLayouts();
        setFontTick((t) => t + 1);
      }),
    [],
  );

  const pad = size.w < 600 ? 14 : 32;
  const fitCam: Cam = useMemo(() => {
    const z = Math.min((size.w - pad * 2) / Math.max(1, region.w), (size.h - pad * 2) / Math.max(1, region.h));
    return { zoom: Math.max(0.01, isFinite(z) && z > 0 ? z : 1), cx: region.x + region.w / 2, cy: region.y + region.h / 2 };
  }, [size.w, size.h, pad, region.x, region.y, region.w, region.h]);
  const cam = manual ?? fitCam;
  const toCss: Affine = useMemo(() => chain(translate(size.w / 2, size.h / 2), scale(cam.zoom), translate(-cam.cx, -cam.cy)), [size.w, size.h, cam.zoom, cam.cx, cam.cy]);
  const fromCss = useMemo(() => invert(toCss), [toCss]);

  useEffect(() => onZoom(cam.zoom), [cam.zoom, onZoom]);

  // Camera controls for the toolbar.
  const camRef = useRef({ cam, size, fitCam });
  camRef.current = { cam, size, fitCam };
  useEffect(() => {
    const zoomAround = (zoom: number, cssX?: number, cssY?: number) => {
      const { cam: c, size: s } = camRef.current;
      const z = Math.min(32, Math.max(0.02, zoom));
      const px = cssX ?? s.w / 2;
      const py = cssY ?? s.h / 2;
      // Keep the image point under (px, py) where it is.
      const ix = c.cx + (px - s.w / 2) / c.zoom;
      const iy = c.cy + (py - s.h / 2) / c.zoom;
      setManual({ zoom: z, cx: ix - (px - s.w / 2) / z, cy: iy - (py - s.h / 2) / z });
    };
    controller.current = {
      fit: () => setManual(null),
      zoomBy: (f) => zoomAround(camRef.current.cam.zoom * f),
      zoomTo: (z) => zoomAround(z),
    };
    zoomAroundRef.current = zoomAround;
  }, [controller]);
  const zoomAroundRef = useRef<(zoom: number, x?: number, y?: number) => void>(() => {});

  // ---------------------------------------------------------------------------
  // Drawing
  // ---------------------------------------------------------------------------

  const patternRef = useRef<{ dpr: number; pattern: CanvasPattern | null } | null>(null);

  const paint = () => {
    frame.current = 0;
    const canvas = canvasRef.current;
    if (!canvas || size.w < 2 || size.h < 2) return;
    const dpr = Math.min(2.5, window.devicePixelRatio || 1);
    const W = Math.round(size.w * dpr);
    const H = Math.round(size.h * dpr);
    if (canvas.width !== W || canvas.height !== H) {
      canvas.width = W;
      canvas.height = H;
      lastBase.current = null;
    }
    const ctx = canvas.getContext('2d')!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const toDev = chain(scale(dpr), toCss);
    const [x0, y0] = apply(toDev, region.x, region.y);
    const [x1, y1] = apply(toDev, region.x + region.w, region.y + region.h);

    if (!patternRef.current || patternRef.current.dpr !== dpr) patternRef.current = { dpr, pattern: checker(ctx, dpr) };
    ctx.save();
    ctx.beginPath();
    ctx.rect(x0, y0, x1 - x0, y1 - y0);
    ctx.clip();
    ctx.fillStyle = patternRef.current.pattern ?? '#2a2d38';
    ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
    // The picture: the GPU frame is reused while only layers change.
    const key = baseKey(doc, [compare, W, H, toDev.join(','), overlay]);
    try {
      let base: HTMLCanvasElement;
      if (!lastBase.current || !sameBaseKey(lastBase.current.key, key) || lastBase.current.gen !== renderGeneration) {
        base = renderBase(doc, W, H, invert(toDev), compare, { overlay });
        lastBase.current = { key, gen: renderGeneration };
      } else base = getRenderer().canvas;
      ctx.drawImage(base, 0, 0);
    } catch (e) {
      console.error('[editor] render failed', e);
    }
    ctx.restore();

    ctx.save();
    ctx.setTransform(toDev[0], toDev[1], toDev[2], toDev[3], toDev[4], toDev[5]);
    if (!cropping) {
      ctx.beginPath();
      ctx.rect(region.x, region.y, region.w, region.h);
      ctx.clip();
    }
    if (!compare) drawLayers(ctx, doc.layers, { scale: transformScale(toDev) });
    const stroke = live.current;
    if (stroke && stroke.points.length >= 3) {
      ctx.save();
      ctx.globalAlpha = stroke.kind === 'eraser' ? 0.35 : stroke.kind === 'highlighter' ? stroke.opacity * 0.45 : stroke.opacity;
      ctx.fillStyle = stroke.kind === 'eraser' ? '#ffffff' : stroke.color;
      if (stroke.kind === 'highlighter') ctx.globalCompositeOperation = 'multiply';
      const outline = strokeOutline(stroke);
      if (outline.length > 1) {
        ctx.beginPath();
        ctx.moveTo(outline[0][0], outline[0][1]);
        for (let i = 1; i < outline.length; i++) ctx.lineTo(outline[i][0], outline[i][1]);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    }
    ctx.restore();
  };

  const requestPaint = () => {
    if (!frame.current) frame.current = requestAnimationFrame(() => paintRef.current());
  };
  // Keep the latest closure for rAF.
  const paintRef = useRef(paint);
  paintRef.current = paint;
  useLayoutEffect(() => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => paintRef.current());
  });
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  void fontTick;

  // ---------------------------------------------------------------------------
  // Pointer input
  // ---------------------------------------------------------------------------

  const toImage = (clientX: number, clientY: number): [number, number] => {
    const r = wrapRef.current!.getBoundingClientRect();
    return apply(fromCss, clientX - r.left, clientY - r.top);
  };
  const cssPoint = (clientX: number, clientY: number): [number, number] => {
    const r = wrapRef.current!.getBoundingClientRect();
    return [clientX - r.left, clientY - r.top];
  };

  const unit = toolUnit(doc);
  const hitPad = 6 / cam.zoom;

  const startPinch = () => {
    const pts = [...pointers.current.values()];
    if (pts.length < 2) return;
    const [a, b] = pts;
    drag.current = { kind: 'pinch', startDist: Math.hypot(a[0] - b[0], a[1] - b[1]), startMid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], cam: { ...cam } };
    live.current = null;
  };

  const snapMove = (l: Layer, x: number, y: number): [number, number] => {
    const c = doc.geometry.crop;
    const t = 7 / cam.zoom;
    const b = layerBox({ ...l, x, y } as Layer);
    let gx: number | null = null;
    let gy: number | null = null;
    const xs = [c.x + c.w / 2, c.x + b.w / 2, c.x + c.w - b.w / 2];
    const ys = [c.y + c.h / 2, c.y + b.h / 2, c.y + c.h - b.h / 2];
    const lineX = [c.x + c.w / 2, c.x, c.x + c.w];
    const lineY = [c.y + c.h / 2, c.y, c.y + c.h];
    if (l.rotation % 90 === 0) {
      for (let i = 0; i < xs.length; i++)
        if (Math.abs(x - xs[i]) < t) {
          x = xs[i];
          gx = lineX[i];
          break;
        }
      for (let i = 0; i < ys.length; i++)
        if (Math.abs(y - ys[i]) < t) {
          y = ys[i];
          gy = lineY[i];
          break;
        }
    } else {
      if (Math.abs(x - xs[0]) < t) {
        x = xs[0];
        gx = lineX[0];
      }
      if (Math.abs(y - ys[0]) < t) {
        y = ys[0];
        gy = lineY[0];
      }
    }
    setGuides({ x: gx, y: gy });
    return [x, y];
  };

  const newShape = (at: [number, number]): ShapeLayer | RedactLayer => {
    if (tool === 'redact') {
      return { id: newLayerId(), type: 'redact', name: options.redact.mode === 'blur' ? 'Blur' : options.redact.mode === 'solid' ? 'Cover' : 'Pixelate', x: at[0], y: at[1], rotation: 0, opacity: 1, mode: options.redact.mode, shape: options.redact.shape, w: 1, h: 1, strength: options.redact.strength, color: '#000000' };
    }
    const s = options.shape;
    const line = s.kind === 'line' || s.kind === 'arrow';
    return {
      id: newLayerId(),
      type: 'shape',
      name: { rect: 'Rectangle', ellipse: 'Ellipse', line: 'Line', arrow: 'Arrow', triangle: 'Triangle', star: 'Star', heart: 'Heart', bubble: 'Speech bubble' }[s.kind],
      x: at[0],
      y: at[1],
      rotation: 0,
      opacity: 1,
      shape: s.kind,
      w: 1,
      h: 1,
      fill: line ? null : s.fill,
      stroke: line ? (s.stroke ?? s.fill ?? '#ffffff') : s.stroke,
      strokeWidth: Math.max(1, s.strokeWidth * unit),
      radius: s.kind === 'rect' ? 0.08 : 0,
    };
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.button !== 1) return;
    // The canvas takes the keyboard back from a field (so Delete and the arrows act on layers),
    // and the browser's own focus and text-selection handling is skipped.
    const focused = document.activeElement as HTMLElement | null;
    if (focused?.closest?.('input, textarea, select, [contenteditable="true"]')) focused.blur();
    e.preventDefault();
    const el = wrapRef.current!;
    el.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, cssPoint(e.clientX, e.clientY));
    if (pointers.current.size >= 2) {
      // Second finger: switch whatever was happening to pinch-zoom.
      if (drag.current?.kind === 'draw') live.current = null;
      startPinch();
      requestPaint();
      return;
    }
    const p = toImage(e.clientX, e.clientY);
    const handleEl = (e.target as Element).closest<SVGElement>('[data-handle]');
    const handle = handleEl?.dataset.handle;
    const key = `drag${++dragCounter}`;

    if (e.button === 1 || spaceDown) {
      drag.current = { kind: 'pan', startX: e.clientX, startY: e.clientY, cam: { ...cam } };
      return;
    }

    if (masking) {
      const sp = apply(imgToSrc, p[0], p[1]);
      if (activeMask && handle?.startsWith('mk-')) {
        drag.current = { kind: 'mask-handle', maskId: activeMask.id, handle, orig: activeMask, start: sp, key };
        return;
      }
      if (activeMask && (maskPaint !== 'off' || activeMask.kind === 'brush')) {
        const b = options.maskBrush;
        const base = maskPaint === 'off' ? 'add' : maskPaint;
        const stroke: MaskStroke = { mode: e.altKey ? (base === 'add' ? 'erase' : 'add') : base, size: brushPx(doc, b.size), hardness: 1 - b.softness / 100, flow: b.flow / 100, points: [sp[0], sp[1]] };
        drag.current = { kind: 'mask-paint', maskId: activeMask.id, stroke };
        beginLiveStroke(activeMask.id, stroke);
        requestPaint();
        return;
      }
      if (activeMask?.kind === 'radial') {
        const r = activeMask.rotation * DEG;
        const dx = sp[0] - activeMask.x;
        const dy = sp[1] - activeMask.y;
        const u = (dx * Math.cos(r) + dy * Math.sin(r)) / activeMask.rx;
        const v = (-dx * Math.sin(r) + dy * Math.cos(r)) / activeMask.ry;
        if (u * u + v * v <= 1) {
          drag.current = { kind: 'mask-handle', maskId: activeMask.id, handle: 'mk-move', orig: activeMask, start: sp, key };
          return;
        }
      }
      drag.current = { kind: 'pan', startX: e.clientX, startY: e.clientY, cam: { ...cam } };
      return;
    }

    if (cropping) {
      if (handle && handle in HANDLE_SIGN) drag.current = { kind: 'crop', handle: handle as HandleId, orig: doc.geometry.crop, start: p, key };
      else {
        const c = doc.geometry.crop;
        if (p[0] >= c.x && p[0] <= c.x + c.w && p[1] >= c.y && p[1] <= c.y + c.h) drag.current = { kind: 'crop', handle: 'move', orig: c, start: p, key };
        else drag.current = { kind: 'pan', startX: e.clientX, startY: e.clientY, cam: { ...cam } };
      }
      return;
    }

    const sel = doc.layers.find((l) => l.id === selected) ?? null;
    if (sel && handle) {
      if (handle === 'rot') {
        drag.current = { kind: 'rotate', layerId: sel.id, startAngle: Math.atan2(p[1] - sel.y, p[0] - sel.x), orig: sel, key };
        return;
      }
      if ((handle === 'p0' || handle === 'p1') && sel.type === 'shape') {
        drag.current = { kind: 'endpoint', layerId: sel.id, end: handle === 'p0' ? 0 : 1, orig: sel, key };
        return;
      }
      if (handle in HANDLE_SIGN) {
        drag.current = { kind: 'scale', layerId: sel.id, handle: handle as HandleId, orig: sel, key };
        return;
      }
    }

    if (tool === 'draw') {
      const b = options.brush;
      live.current = { kind: b.kind, color: b.color, size: brushPx(doc, b.size), opacity: b.opacity, points: [p[0], p[1], e.pointerType === 'pen' ? e.pressure || 0.5 : 0.5] };
      drag.current = { kind: 'draw', stroke: live.current };
      requestPaint();
      return;
    }

    const hit = hitLayer(doc.layers, p[0], p[1], hitPad);
    if (hit && (tool !== 'shape' && tool !== 'redact' ? true : hit.id === selected)) {
      select(hit.id);
      drag.current = { kind: 'move', layerId: hit.id, start: p, orig: hit, key };
      return;
    }

    if (tool === 'shape' || tool === 'redact') {
      const layer = newShape(p);
      addLayer(layer);
      drag.current = { kind: 'create', layerId: layer.id, start: p, key, moved: false };
      return;
    }

    // Clicking away from a text finishes with it (the next click adds another), and clicking beside
    // the picture never adds text: both just deselect, like the other tools.
    const onPicture = p[0] >= region.x && p[0] <= region.x + region.w && p[1] >= region.y && p[1] <= region.y + region.h;
    if (tool === 'text' && onPicture && sel?.type !== 'text') {
      onCanvasText(p[0], p[1]);
      return;
    }

    select(null);
    // Dragging the background pans when zoomed in.
    drag.current = { kind: 'pan', startX: e.clientX, startY: e.clientY, cam: { ...cam } };
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (pointers.current.has(e.pointerId)) pointers.current.set(e.pointerId, cssPoint(e.clientX, e.clientY));
    const d = drag.current;
    if ((tool === 'draw' || (masking && activeMask && (maskPaint !== 'off' || activeMask.kind === 'brush'))) && (!d || d.kind === 'mask-paint')) setHover(toImage(e.clientX, e.clientY));
    if (!d) return;
    const shift = e.shiftKey;

    if (d.kind === 'pinch') {
      const pts = [...pointers.current.values()];
      if (pts.length < 2) return;
      const [a, b] = pts;
      const dist = Math.hypot(a[0] - b[0], a[1] - b[1]);
      const mid: [number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const z = Math.min(32, Math.max(0.02, d.cam.zoom * (dist / Math.max(1, d.startDist))));
      // Image point under the starting midpoint stays under the moving midpoint.
      const ix = d.cam.cx + (d.startMid[0] - size.w / 2) / d.cam.zoom;
      const iy = d.cam.cy + (d.startMid[1] - size.h / 2) / d.cam.zoom;
      setManual({ zoom: z, cx: ix - (mid[0] - size.w / 2) / z, cy: iy - (mid[1] - size.h / 2) / z });
      return;
    }
    if (d.kind === 'pan') {
      setManual({ zoom: d.cam.zoom, cx: d.cam.cx - (e.clientX - d.startX) / d.cam.zoom, cy: d.cam.cy - (e.clientY - d.startY) / d.cam.zoom });
      return;
    }

    const p = toImage(e.clientX, e.clientY);

    if (d.kind === 'draw') {
      const events = 'getCoalescedEvents' in e.nativeEvent ? e.nativeEvent.getCoalescedEvents() : [];
      for (const ev of events.length ? events : [e.nativeEvent]) {
        const q = toImage(ev.clientX, ev.clientY);
        d.stroke.points.push(q[0], q[1], ev.pointerType === 'pen' ? ev.pressure || 0.5 : 0.5);
      }
      requestPaint();
      return;
    }

    if (d.kind === 'mask-paint') {
      const events = 'getCoalescedEvents' in e.nativeEvent ? e.nativeEvent.getCoalescedEvents() : [];
      for (const ev of events.length ? events : [e.nativeEvent]) {
        const q = apply(imgToSrc, ...toImage(ev.clientX, ev.clientY));
        d.stroke.points.push(q[0], q[1]);
      }
      touchLiveStroke();
      requestPaint();
      return;
    }

    if (d.kind === 'mask-handle') {
      const sp = apply(imgToSrc, p[0], p[1]);
      const o = d.orig;
      const dx = sp[0] - d.start[0];
      const dy = sp[1] - d.start[1];
      let patch: Partial<Mask> | null = null;
      if (o.kind === 'radial') {
        const r = o.rotation * DEG;
        const ex: [number, number] = [Math.cos(r), Math.sin(r)];
        const ey: [number, number] = [-Math.sin(r), Math.cos(r)];
        const rel: [number, number] = [sp[0] - o.x, sp[1] - o.y];
        const min = 4 / (cam.zoom || 1);
        if (d.handle === 'mk-move') patch = { x: o.x + dx, y: o.y + dy };
        else if (d.handle === 'mk-rx') {
          const rx = Math.max(min, Math.abs(rel[0] * ex[0] + rel[1] * ex[1]));
          patch = { rx, ...(shift ? { ry: (o.ry * rx) / o.rx } : {}) };
        } else if (d.handle === 'mk-ry') {
          const ry = Math.max(min, Math.abs(rel[0] * ey[0] + rel[1] * ey[1]));
          patch = { ry, ...(shift ? { rx: (o.rx * ry) / o.ry } : {}) };
        } else if (d.handle === 'mk-rot') {
          let deg = Math.atan2(rel[1], rel[0]) / DEG + 90;
          if (shift) deg = Math.round(deg / 15) * 15;
          deg = ((deg % 360) + 540) % 360 - 180;
          patch = { rotation: Math.round(deg * 10) / 10 };
        }
      } else if (o.kind === 'linear') {
        if (d.handle === 'mk-a') patch = { x0: o.x0 + dx, y0: o.y0 + dy };
        else if (d.handle === 'mk-b') patch = { x1: o.x1 + dx, y1: o.y1 + dy };
        else if (d.handle === 'mk-mid') patch = { x0: o.x0 + dx, y0: o.y0 + dy, x1: o.x1 + dx, y1: o.y1 + dy };
      }
      if (patch) updateMask(d.maskId, patch, d.key);
      return;
    }

    if (d.kind === 'crop') {
      const ar = options.cropAspect ?? (shift ? d.orig.w / d.orig.h : null);
      const o = d.orig;
      let next: Rect;
      if (d.handle === 'move') next = { ...o, x: o.x + p[0] - d.start[0], y: o.y + p[1] - d.start[1] };
      else {
        const [sx, sy] = HANDLE_SIGN[d.handle];
        const ax = sx < 0 ? o.x + o.w : o.x;
        const ay = sy < 0 ? o.y + o.h : o.y;
        const min = 24 / cam.zoom;
        let w = sx ? Math.max(min, (p[0] - ax) * sx) : o.w;
        let h = sy ? Math.max(min, (p[1] - ay) * sy) : o.h;
        if (ar) {
          if (sx && sy) {
            if (w / h > ar) h = w / ar;
            else w = h * ar;
          } else if (sx) h = w / ar;
          else w = h * ar;
        }
        const x = sx ? (sx > 0 ? ax : ax - w) : o.x + (o.w - w) / 2;
        const y = sy ? (sy > 0 ? ay : ay - h) : o.y + (o.h - h) / 2;
        next = { x, y, w, h };
      }
      const prev = getState().doc?.geometry.crop ?? o;
      setCrop(constrainRect(prev, next, img.w, img.h, doc.geometry.angle), d.key);
      return;
    }

    const layer = getState().doc?.layers.find((l) => l.id === ('layerId' in d ? d.layerId : ''));
    if (!layer) return;

    if (d.kind === 'move') {
      const [x, y] = snapMove(d.orig, d.orig.x + p[0] - d.start[0], d.orig.y + p[1] - d.start[1]);
      updateLayer(layer.id, { x, y }, d.key);
      return;
    }

    if (d.kind === 'rotate') {
      let deg = d.orig.rotation + (Math.atan2(p[1] - d.orig.y, p[0] - d.orig.x) - d.startAngle) / DEG;
      const step = shift ? 15 : 45;
      const snapped = Math.round(deg / step) * step;
      if (shift || Math.abs(deg - snapped) < 3) deg = snapped;
      deg = ((deg % 360) + 540) % 360 - 180;
      updateLayer(layer.id, { rotation: Math.round(deg * 10) / 10 }, d.key);
      return;
    }

    if (d.kind === 'endpoint') {
      const o = d.orig;
      const r = o.rotation * DEG;
      const ends: [number, number][] = [
        [o.x - (Math.cos(r) * o.w) / 2, o.y - (Math.sin(r) * o.w) / 2],
        [o.x + (Math.cos(r) * o.w) / 2, o.y + (Math.sin(r) * o.w) / 2],
      ];
      const fixed = ends[d.end === 0 ? 1 : 0];
      let q = p;
      let ang = Math.atan2(q[1] - fixed[1], q[0] - fixed[0]);
      if (shift) {
        ang = Math.round(ang / (15 * DEG)) * 15 * DEG;
        const len = Math.hypot(q[0] - fixed[0], q[1] - fixed[1]);
        q = [fixed[0] + Math.cos(ang) * len, fixed[1] + Math.sin(ang) * len];
      }
      const [a, b] = d.end === 0 ? [q, fixed] : [fixed, q];
      updateLayer(layer.id, { x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2, w: Math.max(1, Math.hypot(b[0] - a[0], b[1] - a[1])), rotation: Math.round((Math.atan2(b[1] - a[1], b[0] - a[0]) / DEG) * 10) / 10 } as Partial<Layer>, d.key);
      return;
    }

    if (d.kind === 'create') {
      d.moved = d.moved || Math.hypot(p[0] - d.start[0], p[1] - d.start[1]) * cam.zoom > 4;
      if (layer.type === 'shape' && (layer.shape === 'line' || layer.shape === 'arrow')) {
        let q = p;
        if (shift) {
          const ang = Math.round(Math.atan2(p[1] - d.start[1], p[0] - d.start[0]) / (15 * DEG)) * 15 * DEG;
          const len = Math.hypot(p[0] - d.start[0], p[1] - d.start[1]);
          q = [d.start[0] + Math.cos(ang) * len, d.start[1] + Math.sin(ang) * len];
        }
        updateLayer(layer.id, { x: (d.start[0] + q[0]) / 2, y: (d.start[1] + q[1]) / 2, w: Math.max(1, Math.hypot(q[0] - d.start[0], q[1] - d.start[1])), rotation: Math.round((Math.atan2(q[1] - d.start[1], q[0] - d.start[0]) / DEG) * 10) / 10 } as Partial<Layer>, d.key);
      } else {
        let w = Math.abs(p[0] - d.start[0]);
        let h = Math.abs(p[1] - d.start[1]);
        if (shift) w = h = Math.max(w, h);
        const x = d.start[0] + (Math.sign(p[0] - d.start[0]) * w) / 2;
        const y = d.start[1] + (Math.sign(p[1] - d.start[1]) * h) / 2;
        updateLayer(layer.id, { x, y, w: Math.max(1, w), h: Math.max(1, h) } as Partial<Layer>, d.key);
      }
      return;
    }

    if (d.kind === 'scale') {
      const o = d.orig;
      const b = layerBox(o);
      const [sx, sy] = HANDLE_SIGN[d.handle];
      const r = b.rotation * DEG;
      const [qx, qy] = apply(rotate(-r), p[0] - b.x, p[1] - b.y);
      const ax = -sx * (b.w / 2);
      const ay = -sy * (b.h / 2);
      const min = 8 / cam.zoom;
      const corner = sx !== 0 && sy !== 0;
      const keepAspect = corner && (o.type === 'text' || o.type === 'sticker' || (o.type === 'image' && !shift) || (o.type !== 'image' && shift));
      let w = sx ? Math.max(min, (qx - ax) * sx) : b.w;
      let h = sy ? Math.max(min, (qy - ay) * sy) : b.h;
      if (keepAspect) {
        // Project onto the diagonal so the corner follows the pointer smoothly.
        const dx = sx * b.w;
        const dy = sy * b.h;
        const f = Math.max(min / Math.max(b.w, b.h), ((qx - ax) * dx + (qy - ay) * dy) / (dx * dx + dy * dy));
        w = b.w * f;
        h = b.h * f;
      }
      const cxl = sx ? ax + (sx * w) / 2 : 0;
      const cyl = sy ? ay + (sy * h) / 2 : 0;
      const [ox, oy] = apply(rotate(r), cxl, cyl);
      const x = b.x + ox;
      const y = b.y + oy;
      let patch: Partial<Layer>;
      if (o.type === 'text') {
        if (corner) {
          const f = w / b.w;
          patch = { x, y, size: Math.max(2, o.size * f), boxWidth: o.boxWidth ? o.boxWidth * f : null };
        } else {
          const padX = o.bg ? o.size * 0.45 : 0;
          patch = { x, y, boxWidth: Math.max(o.size, w - padX * 2) };
        }
      } else if (o.type === 'sticker') {
        const s = Math.max(w, h);
        patch = { x, y, w: s, h: s };
      } else patch = { x, y, w, h } as Partial<Layer>;
      updateLayer(o.id, patch, d.key);
    }
  };

  const finishStroke = (stroke: Stroke) => {
    if (stroke.points.length < 3) return;
    if (stroke.points.length === 3) stroke.points.push(stroke.points[0] + 0.01, stroke.points[1] + 0.01, stroke.points[2]);
    const current = getState().doc;
    if (!current) return;
    const existing = current.layers.find((l): l is DrawLayer => l.id === drawLayerRef.current && l.type === 'draw');
    if (stroke.kind === 'eraser' && !existing) return;
    // Bring the layer's strokes back to image space, add the new one, and re-centre.
    const baked: Stroke[] = [];
    if (existing) {
      const sx = existing.bw ? existing.w / existing.bw : 1;
      const sy = existing.bh ? existing.h / existing.bh : 1;
      const m = chain(translate(existing.x, existing.y), rotate(existing.rotation * DEG), scale(sx, sy));
      const k = Math.sqrt(Math.abs(sx * sy));
      for (const s of existing.strokes) {
        const points = s.points.slice();
        for (let i = 0; i + 2 < points.length; i += 3) [points[i], points[i + 1]] = apply(m, points[i], points[i + 1]);
        baked.push({ ...s, points, size: s.size * k });
      }
    }
    const n = normalizeStrokes([...baked, stroke]);
    if (existing) {
      updateLayer(existing.id, { x: n.x, y: n.y, rotation: 0, bw: n.bw, bh: n.bh, w: n.bw, h: n.bh, strokes: n.strokes } as Partial<Layer>);
    } else {
      const layer: DrawLayer = { id: newLayerId(), type: 'draw', name: 'Drawing', x: n.x, y: n.y, rotation: 0, opacity: 1, strokes: n.strokes, bw: n.bw, bh: n.bh, w: n.bw, h: n.bh };
      addLayer(layer, { select: false });
      drawLayerRef.current = layer.id;
    }
  };

  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    pointers.current.delete(e.pointerId);
    const d = drag.current;
    if (d?.kind === 'pinch') {
      if (pointers.current.size < 2) drag.current = null;
      return;
    }
    drag.current = null;
    setGuides({ x: null, y: null });
    if (!d) return;
    if (d.kind === 'draw') {
      live.current = null;
      if (e.type !== 'pointercancel') finishStroke(d.stroke);
      requestPaint();
    } else if (d.kind === 'mask-paint') {
      const m = getState().doc?.masks.find((x) => x.id === d.maskId);
      if (m && e.type !== 'pointercancel') updateMask(m.id, { strokes: [...m.strokes, d.stroke] });
      endLiveStroke();
      requestPaint();
    } else if (d.kind === 'create') {
      const layer = getState().doc?.layers.find((l) => l.id === d.layerId);
      if (layer && !d.moved) {
        // A click instead of a drag: a default-sized shape at that point.
        const s = Math.min(doc.geometry.crop.w, doc.geometry.crop.h) * 0.22;
        if (layer.type === 'shape' && (layer.shape === 'line' || layer.shape === 'arrow')) updateLayer(layer.id, { w: s * 1.4 } as Partial<Layer>, d.key);
        else updateLayer(layer.id, { w: layer.type === 'redact' ? s * 1.2 : s, h: layer.type === 'redact' ? s * 0.5 : s } as Partial<Layer>, d.key);
      }
    }
    endMerge();
  };

  const onDoubleClick = (e: React.MouseEvent) => {
    if (cropping) return;
    const p = toImage(e.clientX, e.clientY);
    const hit = hitLayer(doc.layers, p[0], p[1], hitPad);
    if (hit?.type === 'text') onEditText(hit.id);
  };

  // Wheel: pinch-zoom on trackpads (ctrl+wheel) and zoom/pan with the mouse.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const { cam: c } = camRef.current;
      if (e.ctrlKey || e.metaKey || !e.deltaX) {
        if (e.ctrlKey || e.metaKey || e.deltaMode !== 0 || Math.abs(e.deltaY) >= 50) {
          const f = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0022) * (e.deltaMode === 1 ? 16 : 1));
          zoomAroundRef.current(c.zoom * f, e.clientX - r.left, e.clientY - r.top);
          return;
        }
      }
      setManual({ zoom: c.zoom, cx: c.cx + e.deltaX / c.zoom, cy: c.cy + e.deltaY / c.zoom });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  // Space held: drag to pan.
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || (e.target as HTMLElement | null)?.closest('input, textarea, select, [contenteditable="true"], button')) return;
      e.preventDefault();
      setSpaceDown(true);
    };
    const up = (e: KeyboardEvent) => e.code === 'Space' && setSpaceDown(false);
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  }, []);

  // ---------------------------------------------------------------------------
  // Overlays (selection box, crop frame)
  // ---------------------------------------------------------------------------

  const css = (x: number, y: number) => apply(toCss, x, y);
  const sel = !cropping && !compare && !masking ? (doc.layers.find((l) => l.id === selected && !l.hidden) ?? null) : null;

  let selection: React.ReactNode = null;
  if (sel) {
    const b = layerBox(sel);
    const isLine = sel.type === 'shape' && (sel.shape === 'line' || sel.shape === 'arrow');
    const corners = boxCorners(b.x, b.y, b.w, b.h, b.rotation).map(([x, y]) => css(x, y));
    const poly = corners.map((c) => c.join(',')).join(' ');
    const r = b.rotation * DEG;
    const handles: { id: string; at: [number, number]; cursor: string }[] = [];
    if (isLine) {
      handles.push({ id: 'p0', at: css(b.x - (Math.cos(r) * b.w) / 2, b.y - (Math.sin(r) * b.w) / 2), cursor: 'move' });
      handles.push({ id: 'p1', at: css(b.x + (Math.cos(r) * b.w) / 2, b.y + (Math.sin(r) * b.w) / 2), cursor: 'move' });
    } else if (!sel.locked) {
      const ids: HandleId[] = sel.type === 'text' ? ['nw', 'ne', 'se', 'sw', 'e', 'w'] : sel.type === 'sticker' ? ['nw', 'ne', 'se', 'sw'] : ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
      for (const id of ids) {
        const [sx, sy] = HANDLE_SIGN[id];
        const [lx, ly] = apply(rotate(r), (sx * b.w) / 2, (sy * b.h) / 2);
        // Cursor follows the rotation in 45° steps.
        const order: HandleId[] = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'];
        const turned = order[(order.indexOf(id) + Math.round(b.rotation / 45) + 8) % 8];
        handles.push({ id, at: css(b.x + lx, b.y + ly), cursor: HANDLE_CURSOR[turned] });
      }
    }
    const top = apply(rotate(r), 0, -b.h / 2);
    const topCss = css(b.x + top[0], b.y + top[1]);
    const dir = [Math.sin(r), -Math.cos(r)];
    const rot: [number, number] = [topCss[0] + dir[0] * 28, topCss[1] + dir[1] * 28];
    selection = (
      <g>
        {!isLine && <polygon className="ie-sel-box" points={poly} />}
        {!isLine && !sel.locked && (
          <>
            <line className="ie-sel-stem" x1={topCss[0]} y1={topCss[1]} x2={rot[0]} y2={rot[1]} />
            <circle className="ie-handle ie-handle-rot" data-handle="rot" cx={rot[0]} cy={rot[1]} r={7} style={{ cursor: 'grab' }} />
          </>
        )}
        {handles.map((h) => (
          <rect key={h.id} className="ie-handle" data-handle={h.id} x={h.at[0] - 6} y={h.at[1] - 6} width={12} height={12} rx={3} style={{ cursor: h.cursor }} />
        ))}
      </g>
    );
  }

  let cropUi: React.ReactNode = null;
  if (cropping) {
    const c = doc.geometry.crop;
    const [x0, y0] = css(c.x, c.y);
    const [x1, y1] = css(c.x + c.w, c.y + c.h);
    const w = x1 - x0;
    const h = y1 - y0;
    const handles: HandleId[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
    cropUi = (
      <g>
        <path className="ie-crop-shade" fillRule="evenodd" d={`M0 0H${size.w}V${size.h}H0Z M${x0} ${y0}H${x1}V${y1}H${x0}Z`} />
        <rect className="ie-crop-box" x={x0} y={y0} width={w} height={h} />
        {[1, 2].map((i) => (
          <g key={i} className="ie-crop-grid">
            <line x1={x0 + (w * i) / 3} y1={y0} x2={x0 + (w * i) / 3} y2={y1} />
            <line x1={x0} y1={y0 + (h * i) / 3} x2={x1} y2={y0 + (h * i) / 3} />
          </g>
        ))}
        {handles.map((id) => {
          const [sx, sy] = HANDLE_SIGN[id];
          const cx = x0 + ((sx + 1) / 2) * w;
          const cy = y0 + ((sy + 1) / 2) * h;
          const corner = sx !== 0 && sy !== 0;
          return corner ? (
            <g key={id} data-handle={id} style={{ cursor: HANDLE_CURSOR[id] }}>
              <rect className="ie-hit" x={cx - 16} y={cy - 16} width={32} height={32} />
              <path className="ie-crop-corner" d={`M${cx + sx * 2} ${cy - sy * 20}V${cy + sy * 2}H${cx - sx * 20}`} />
            </g>
          ) : (
            <rect key={id} className="ie-crop-edge" data-handle={id} x={cx - (sx ? 4 : 14)} y={cy - (sy ? 4 : 14)} width={sx ? 8 : 28} height={sy ? 8 : 28} rx={3} style={{ cursor: HANDLE_CURSOR[id] }} />
          );
        })}
      </g>
    );
  }

  // The selected mask's shape and handles.
  let maskUi: React.ReactNode = null;
  if (activeMask && (activeMask.kind === 'radial' || activeMask.kind === 'linear')) {
    const m = multiply(toCss, srcToImg);
    const at = (x: number, y: number) => apply(m, x, y);
    if (activeMask.kind === 'radial') {
      const o = activeMask;
      const r = o.rotation * DEG;
      const c = at(o.x, o.y);
      const px = at(o.x + Math.cos(r) * o.rx, o.y + Math.sin(r) * o.rx);
      const nx = at(o.x - Math.cos(r) * o.rx, o.y - Math.sin(r) * o.rx);
      const py = at(o.x - Math.sin(r) * o.ry, o.y + Math.cos(r) * o.ry);
      const ny = at(o.x + Math.sin(r) * o.ry, o.y - Math.cos(r) * o.ry);
      const len = Math.hypot(ny[0] - c[0], ny[1] - c[1]) || 1;
      const rot: [number, number] = [ny[0] + ((ny[0] - c[0]) / len) * 26, ny[1] + ((ny[1] - c[1]) / len) * 26];
      maskUi = (
        <g className="ie-mask-ui">
          <path className="ie-mask-shape" d={ellipsePath(m, o.x, o.y, o.rx, o.ry, o.rotation)} />
          {o.feather > 2 && <path className="ie-mask-feather" d={ellipsePath(m, o.x, o.y, o.rx, o.ry, o.rotation, Math.max(0.02, 1 - o.feather / 100))} />}
          <line className="ie-sel-stem" x1={ny[0]} y1={ny[1]} x2={rot[0]} y2={rot[1]} />
          <circle className="ie-handle ie-handle-rot" data-handle="mk-rot" cx={rot[0]} cy={rot[1]} r={7} style={{ cursor: 'grab' }} />
          {[
            ['mk-rx', px],
            ['mk-rx', nx],
            ['mk-ry', py],
            ['mk-ry', ny],
          ].map(([id, pt], i) => (
            <rect key={i} className="ie-handle" data-handle={id as string} x={(pt as number[])[0] - 6} y={(pt as number[])[1] - 6} width={12} height={12} rx={3} style={{ cursor: 'pointer' }} />
          ))}
          <circle className="ie-mask-pin" data-handle="mk-move" cx={c[0]} cy={c[1]} r={6} style={{ cursor: 'move' }} />
        </g>
      );
    } else {
      const o = activeMask;
      const a = at(o.x0, o.y0);
      const b = at(o.x1, o.y1);
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const l = Math.hypot(dx, dy) || 1;
      const nx = (-dy / l) * 4000;
      const ny = (dx / l) * 4000;
      const mid: [number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      maskUi = (
        <g className="ie-mask-ui">
          <line className="ie-mask-line" x1={a[0] - nx} y1={a[1] - ny} x2={a[0] + nx} y2={a[1] + ny} />
          <line className="ie-mask-line is-mid" x1={mid[0] - nx} y1={mid[1] - ny} x2={mid[0] + nx} y2={mid[1] + ny} />
          <line className="ie-mask-line is-end" x1={b[0] - nx} y1={b[1] - ny} x2={b[0] + nx} y2={b[1] + ny} />
          <line className="ie-sel-stem" x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} />
          <circle className="ie-handle" data-handle="mk-a" cx={a[0]} cy={a[1]} r={7} style={{ cursor: 'move' }} />
          <circle className="ie-handle" data-handle="mk-b" cx={b[0]} cy={b[1]} r={7} style={{ cursor: 'move' }} />
          <circle className="ie-mask-pin" data-handle="mk-mid" cx={mid[0]} cy={mid[1]} r={6} style={{ cursor: 'move' }} />
        </g>
      );
    }
  }
  const maskBrushOn = !!activeMask && (maskPaint !== 'off' || activeMask.kind === 'brush');
  const maskCursor =
    maskBrushOn && hover
      ? (() => {
          const [cx, cy] = css(hover[0], hover[1]);
          const r = Math.max(2, (brushPx(doc, options.maskBrush.size) * cam.zoom) / 2);
          const hard = 1 - options.maskBrush.softness / 100;
          return (
            <g>
              <circle className="ie-brush-cursor" cx={cx} cy={cy} r={r} />
              {hard < 0.97 && r > 6 && <circle className="ie-brush-cursor is-inner" cx={cx} cy={cy} r={Math.max(1, r * hard)} />}
              <line className="ie-brush-cursor" x1={cx - 4} y1={cy} x2={cx + 4} y2={cy} />
              {maskPaint !== 'erase' && <line className="ie-brush-cursor" x1={cx} y1={cy - 4} x2={cx} y2={cy + 4} />}
            </g>
          );
        })()
      : null;

  const guideUi =
    guides.x !== null || guides.y !== null ? (
      <g className="ie-guides">
        {guides.x !== null && <line x1={css(guides.x, 0)[0]} y1={0} x2={css(guides.x, 0)[0]} y2={size.h} />}
        {guides.y !== null && <line x1={0} y1={css(0, guides.y)[1]} x2={size.w} y2={css(0, guides.y)[1]} />}
      </g>
    ) : null;

  const brushCursor =
    tool === 'draw' && hover && !drag.current ? <circle className="ie-brush-cursor" cx={css(hover[0], hover[1])[0]} cy={css(hover[0], hover[1])[1]} r={Math.max(2, (brushPx(doc, options.brush.size) * cam.zoom) / 2)} /> : null;

  const cursor = spaceDown || drag.current?.kind === 'pan' ? 'grabbing' : tool === 'draw' || maskBrushOn ? 'none' : tool === 'text' ? 'text' : tool === 'shape' || tool === 'redact' ? 'crosshair' : 'default';

  return (
    <div
      ref={wrapRef}
      className="ie-stage"
      style={{ cursor }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onPointerLeave={() => setHover(null)}
      onDoubleClick={onDoubleClick}
      onContextMenu={(e) => e.preventDefault()}
    >
      <canvas ref={canvasRef} className="ie-canvas" aria-label="Picture being edited" role="img" />
      <svg className="ie-overlay" width={size.w} height={size.h}>
        {cropUi}
        {selection}
        {maskUi}
        {guideUi}
        {brushCursor}
        {maskCursor}
      </svg>
    </div>
  );
}


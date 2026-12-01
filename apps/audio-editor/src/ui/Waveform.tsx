import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { read, type Doc, type Marker, type Range } from '../engine/doc';
import { columns, makeColumns } from '../engine/peaks';
import { hz } from '../effects';
import { editor, useEditor, type SpecSettings, type ViewMode, type ViewState } from '../store';
import { freqAt, heightOf, MIN_FREQ, SpectroView } from './spectrogram';
import { formatClock, formatLength, rulerLabel, rulerStep } from './time';

export const RULER_H = 26;
/** How close (CSS px) the pointer must be to grab a selection edge. */
const EDGE = 7;

const COLORS = {
  ruler: '#0f1118',
  rulerText: '#8a91a5',
  tick: '#30364a',
  lane: '#0d0f16',
  laneSep: '#1d2130',
  center: 'rgba(255,255,255,0.10)',
  grid: 'rgba(255,255,255,0.035)',
  wave: '#5b9cf5',
  waveRms: '#8fbefb',
  waveSel: '#c3d8ff',
  waveSelRms: '#ffffff',
  selBg: 'rgba(96,165,250,0.20)',
  selEdge: '#93c5fd',
  highlight: 'rgba(244,63,94,0.26)',
  highlightEdge: 'rgba(251,113,133,0.8)',
  marker: '#fbbf24',
  label: '#0a0b10',
};

let cols = makeColumns(4096);

/** Where the waveform and the spectrogram go (CSS px from the top, below the ruler). */
export interface Areas {
  wave: [number, number] | null;
  spec: [number, number] | null;
}

export function areasFor(height: number, mode: ViewMode): Areas {
  if (mode === 'wave') return { wave: [RULER_H, height], spec: null };
  if (mode === 'spec') return { wave: null, spec: [RULER_H, height] };
  const split = RULER_H + Math.round((height - RULER_H) * 0.42);
  return { wave: [RULER_H, split], spec: [split, height] };
}

/** Frequencies labelled on the spectrogram's scale. */
function freqTicks(scale: SpecSettings['scale'], nyquist: number, laneCss: number): number[] {
  if (scale === 'log') return [50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000].filter((f) => f > MIN_FREQ * 1.3 && f < nyquist * 0.95);
  const step = [500, 1000, 2000, 2500, 5000, 10000].find((s) => (laneCss * s) / nyquist >= 22) ?? 10000;
  const out: number[] = [];
  for (let f = step; f < nyquist * 0.97; f += step) out.push(f);
  return out;
}

const kHz = (f: number) => (f >= 1000 ? `${f / 1000}k` : String(f));

/** Draws ruler, lanes, waveform, spectrogram, selection and highlights. Works in device pixels. */
function draw(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  dpr: number,
  doc: Doc,
  view: ViewState,
  sel: Range | null,
  highlight: Range[] | null,
  vzoom: number,
  markers: Marker[],
  areas: Areas,
  spectro: SpectroView,
  spec: SpecSettings,
) {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, W, H);
  const rate = doc.sampleRate;
  const fppDev = view.fpp / dpr;
  const xOf = (frame: number) => ((frame - view.start) / view.fpp) * dpr;
  const rulerH = Math.round(RULER_H * dpr);

  // ---- ruler
  ctx.fillStyle = COLORS.ruler;
  ctx.fillRect(0, 0, W, rulerH);
  const { major, minor } = rulerStep((view.fpp / rate) * 96);
  const t0 = view.start / rate;
  const t1 = (view.start + (W / dpr) * view.fpp) / rate;
  ctx.font = `${Math.round(10.5 * dpr)}px Inter Variable, system-ui, sans-serif`;
  ctx.textBaseline = 'top';
  ctx.fillStyle = COLORS.tick;
  for (let k = Math.floor(t0 / minor); k * minor <= t1 + minor; k++) {
    const t = k * minor;
    const isMajor = Math.abs(t / major - Math.round(t / major)) < 1e-6;
    const x = Math.round(xOf(t * rate));
    const len = (isMajor ? 9 : 4) * dpr;
    ctx.fillRect(x, rulerH - len, Math.max(1, Math.round(dpr)), len);
  }
  ctx.fillStyle = COLORS.rulerText;
  for (let k = Math.floor(t0 / major); k * major <= t1 + major; k++) {
    const t = k * major;
    if (t < 0) continue;
    const x = Math.round(xOf(t * rate));
    ctx.fillText(rulerLabel(t, major), x + 4 * dpr, 4 * dpr);
  }

  // ---- lanes
  const channels = doc.channels;
  const top = rulerH;
  ctx.fillStyle = COLORS.lane;
  ctx.fillRect(0, top, W, H - top);

  const xEnd = Math.min(W, Math.ceil(xOf(doc.length)));
  const selX0 = sel ? xOf(sel.start) : 0;
  const selX1 = sel ? xOf(sel.end) : 0;

  // ---- spectrogram (an opaque picture: the overlays go on top of it below)
  const specTop = areas.spec ? Math.round(areas.spec[0] * dpr) : 0;
  const specH = areas.spec ? Math.round(areas.spec[1] * dpr) - specTop : 0;
  if (areas.spec) spectro.draw(ctx, W, doc, view, dpr, { top: specTop, height: specH }, spec);

  // ---- waveform
  const waveTop = areas.wave ? Math.round(areas.wave[0] * dpr) : 0;
  const waveH = areas.wave ? Math.round(areas.wave[1] * dpr) - waveTop : 0;
  const laneH = waveH / channels;
  if (areas.wave && sel) {
    ctx.fillStyle = COLORS.selBg;
    ctx.fillRect(Math.max(0, selX0), waveTop, Math.min(W, selX1) - Math.max(0, selX0), waveH);
  }
  if (areas.wave && highlight) {
    ctx.fillStyle = COLORS.highlight;
    for (const r of highlight) {
      const a = xOf(r.start);
      const b = xOf(r.end);
      if (b < 0 || a > W) continue;
      ctx.fillRect(Math.max(0, a), waveTop, Math.max(1, Math.min(W, b) - Math.max(0, a)), waveH);
    }
  }

  for (let c = 0; areas.wave && c < channels; c++) {
    const y0 = waveTop + c * laneH;
    const mid = Math.round(y0 + laneH / 2);
    const amp = (laneH / 2 - 2 * dpr) * vzoom;
    // Grid: center line and the ±50 % lines.
    ctx.fillStyle = COLORS.grid;
    if (amp * 0.5 < laneH / 2) {
      ctx.fillRect(0, Math.round(mid - amp * 0.5), xEnd, 1);
      ctx.fillRect(0, Math.round(mid + amp * 0.5), xEnd, 1);
    }
    ctx.fillStyle = COLORS.center;
    ctx.fillRect(0, mid, xEnd, 1);
    if (c > 0) {
      ctx.fillStyle = COLORS.laneSep;
      ctx.fillRect(0, Math.round(y0), W, Math.max(1, Math.round(dpr)));
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, y0 + 1, W, laneH - 2);
    ctx.clip();
    if (view.fpp >= 1) {
      // One column per device pixel: min/max with the RMS inside.
      const n = Math.max(0, xEnd);
      if (cols.min.length < n) cols = makeColumns(n + 256);
      columns(doc, c, view.start, fppDev, n, cols);
      const lim = laneH / 2;
      for (let pass = 0; pass < 2; pass++) {
        for (let i = 0; i < n; i++) {
          if (!cols.has[i]) continue;
          const inSel = sel !== null && i + 1 > selX0 && i < selX1;
          if (pass === 0) {
            ctx.fillStyle = inSel ? COLORS.waveSel : COLORS.wave;
            const hi = Math.min(lim, cols.max[i] * amp);
            const lo = Math.max(-lim, cols.min[i] * amp);
            const yTop = Math.floor(mid - hi);
            const yBot = Math.ceil(mid - lo);
            ctx.fillRect(i, yTop, 1, Math.max(1, yBot - yTop));
          } else {
            const r = Math.min(lim, cols.rms[i] * amp);
            if (r < 1) continue;
            ctx.fillStyle = inSel ? COLORS.waveSelRms : COLORS.waveRms;
            ctx.fillRect(i, Math.floor(mid - r), 1, Math.max(1, Math.ceil(2 * r)));
          }
        }
      }
    } else {
      // Zoomed in to single samples: a line through them, with dots when there is room.
      const f0 = Math.max(0, Math.floor(view.start) - 1);
      const f1 = Math.min(doc.length, Math.ceil(view.start + (W / dpr) * view.fpp) + 2);
      const samples = read(doc, f0, f1)[c] ?? new Float32Array(0);
      ctx.strokeStyle = COLORS.wave;
      ctx.lineWidth = Math.max(1, dpr);
      ctx.beginPath();
      for (let i = 0; i < samples.length; i++) {
        const x = xOf(f0 + i);
        const y = mid - samples[i] * amp;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      if (1 / view.fpp >= 6) {
        const s = Math.max(2, Math.round(2.5 * dpr));
        for (let i = 0; i < samples.length; i++) {
          const x = xOf(f0 + i);
          const inSel = sel !== null && f0 + i >= sel.start && f0 + i < sel.end;
          ctx.fillStyle = inSel ? COLORS.waveSel : COLORS.waveRms;
          ctx.fillRect(Math.round(x - s / 2), Math.round(mid - samples[i] * amp - s / 2), s, s);
        }
      }
    }
    ctx.restore();
  }

  // ---- spectrogram overlays: selection, pauses, lane lines, frequency scale
  if (areas.spec) {
    const xs = Math.max(0, xEnd);
    if (sel) {
      // Outside the selection is dimmed, so the selected part stands out.
      ctx.fillStyle = 'rgba(5,6,10,0.55)';
      if (selX0 > 0) ctx.fillRect(0, specTop, Math.min(xs, selX0), specH);
      if (selX1 < xs) ctx.fillRect(Math.max(0, selX1), specTop, xs - Math.max(0, selX1), specH);
    }
    if (highlight) {
      ctx.fillStyle = 'rgba(244,63,94,0.32)';
      for (const r of highlight) {
        const a = xOf(r.start);
        const b = xOf(r.end);
        if (b < 0 || a > W) continue;
        ctx.fillRect(Math.max(0, a), specTop, Math.max(1, Math.min(W, b) - Math.max(0, a)), specH);
      }
    }
    const lane = Math.floor(specH / channels);
    const nyquist = doc.sampleRate / 2;
    ctx.font = `600 ${Math.round(10 * dpr)}px Inter Variable, system-ui, sans-serif`;
    ctx.textBaseline = 'middle';
    for (let c = 0; c < channels; c++) {
      const y0 = specTop + c * lane;
      if (c > 0) {
        ctx.fillStyle = COLORS.laneSep;
        ctx.fillRect(0, y0, W, Math.max(1, Math.round(dpr)));
      }
      if (lane < 60 * dpr) continue;
      for (const f of freqTicks(spec.scale, nyquist, lane / dpr)) {
        const y = Math.round(y0 + heightOf(f, spec.scale, doc.sampleRate) * lane);
        if (y < y0 + 8 * dpr || y > y0 + lane - 8 * dpr) continue;
        const label = kHz(f);
        const tw = ctx.measureText(label).width;
        ctx.fillStyle = 'rgba(10,11,16,0.62)';
        ctx.fillRect(0, y - 7 * dpr, tw + 14 * dpr, 14 * dpr);
        ctx.fillStyle = 'rgba(255,255,255,0.55)';
        ctx.fillRect(0, y, 4 * dpr, Math.max(1, Math.round(dpr)));
        ctx.fillStyle = 'rgba(236,238,244,0.85)';
        ctx.fillText(label, 7 * dpr, y + 0.5);
      }
    }
  }
  if (areas.wave && areas.spec) {
    ctx.fillStyle = COLORS.laneSep;
    ctx.fillRect(0, specTop - Math.max(1, Math.round(dpr)), W, Math.max(2, Math.round(2 * dpr)));
  }

  // ---- edges and labels
  if (highlight) {
    ctx.fillStyle = COLORS.highlightEdge;
    for (const r of highlight) {
      for (const f of [r.start, r.end]) {
        const x = Math.round(xOf(f));
        if (x >= 0 && x <= W) ctx.fillRect(x, top, 1, H - top);
      }
    }
  }
  if (sel) {
    ctx.fillStyle = COLORS.selEdge;
    const w = Math.max(1, Math.round(dpr));
    for (const x of [selX0, selX1]) if (x >= -1 && x <= W + 1) ctx.fillRect(Math.round(x), top, w, H - top);
    // Length of the selection, on top of it.
    const len = formatLength((sel.end - sel.start) / rate);
    ctx.font = `600 ${Math.round(11 * dpr)}px Inter Variable, system-ui, sans-serif`;
    const tw = ctx.measureText(len).width + 12 * dpr;
    const cx = (Math.max(0, selX0) + Math.min(W, selX1)) / 2;
    if (Math.min(W, selX1) - Math.max(0, selX0) > tw + 8 * dpr) {
      const bx = Math.round(cx - tw / 2);
      const by = top + 6 * dpr;
      ctx.fillStyle = COLORS.selEdge;
      ctx.beginPath();
      ctx.roundRect(bx, by, tw, 18 * dpr, 9 * dpr);
      ctx.fill();
      ctx.fillStyle = COLORS.label;
      ctx.textBaseline = 'middle';
      ctx.fillText(len, bx + 6 * dpr, by + 9 * dpr + 0.5);
    }
  }
  for (const m of markers) {
    const x = Math.round(xOf(m.frame));
    if (x < 0 || x > W) continue;
    ctx.fillStyle = COLORS.marker;
    ctx.fillRect(x, top, Math.max(1, Math.round(dpr)), H - top);
    ctx.beginPath();
    ctx.moveTo(x, rulerH - 10 * dpr);
    ctx.lineTo(x + 7 * dpr, rulerH - 5 * dpr);
    ctx.lineTo(x, rulerH);
    ctx.fill();
  }
  // Past the end of the audio.
  if (xEnd < W) {
    ctx.fillStyle = 'rgba(0,0,0,0.25)';
    ctx.fillRect(Math.max(0, xEnd), top, W - Math.max(0, xEnd), H - top);
  }
}

type Drag =
  | { kind: 'pending'; x: number; frame: number; pointer: number }
  | { kind: 'select'; anchor: number; pointer: number }
  | { kind: 'scrub'; pointer: number }
  | { kind: 'pinch' };

/** The main view: ruler, waveform and/or spectrogram lanes, selection, cursor and playhead. */
export function Waveform({ height }: { height: number }) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const headEl = useRef<HTMLDivElement>(null);
  const cursorEl = useRef<HTMLDivElement>(null);
  const doc = useEditor((s) => s.doc);
  const view = useEditor((s) => s.view);
  const selection = useEditor((s) => s.selection);
  const highlight = useEditor((s) => s.highlight);
  const vzoom = useEditor((s) => s.vzoom);
  const markers = useEditor((s) => s.markers);
  const cursor = useEditor((s) => s.cursor);
  const playing = useEditor((s) => s.playing);
  const mode = useEditor((s) => s.viewMode);
  const spec = useEditor((s) => s.spec);
  const [dpr, setDpr] = useState(() => Math.min(2, window.devicePixelRatio || 1));
  const [hover, setHover] = useState<string>('text');
  const [readout, setReadout] = useState<{ x: number; y: number; text: string } | null>(null);
  // New spectrogram columns arrive from the worker: draw again.
  const [specTick, setSpecTick] = useState(0);
  const spectro = useMemo(() => new SpectroView(() => setSpecTick((t) => t + 1)), []);
  useEffect(() => () => spectro.dispose(), [spectro]);
  const areas = useMemo(() => areasFor(height, mode), [height, mode]);
  const drag = useRef<Drag | null>(null);
  const touches = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ dist: number; mid: number; fpp: number; frame: number } | null>(null);
  const lastUser = useRef(0);
  const auto = useRef<{ raf: number; x: number } | null>(null);

  // Size: the view's width in CSS px follows the element.
  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      editor.setViewWidth(Math.max(1, Math.floor(el.clientWidth)));
      setDpr(Math.min(2, window.devicePixelRatio || 1));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Draw whenever something visible changes.
  useEffect(() => {
    const c = canvas.current;
    if (!c || !doc || view.width <= 0) return;
    const raf = requestAnimationFrame(() => {
      const W = Math.round(view.width * dpr);
      const H = Math.round(height * dpr);
      if (c.width !== W) c.width = W;
      if (c.height !== H) c.height = H;
      const ctx = c.getContext('2d');
      if (ctx) draw(ctx, W, H, dpr, doc, view, selection, highlight, vzoom, markers, areas, spectro, spec);
    });
    return () => cancelAnimationFrame(raf);
  }, [doc, view, selection, highlight, vzoom, markers, dpr, height, areas, spectro, spec, specTick]);

  // Cursor line (when not playing) and the moving playhead.
  useEffect(() => {
    const place = (el: HTMLDivElement | null, frame: number | null) => {
      if (!el) return;
      const v = editor.state.view;
      const x = frame === null ? -10 : (frame - v.start) / v.fpp;
      const visible = frame !== null && frame >= 0 && x >= -1 && x <= v.width + 1;
      el.style.transform = `translateX(${Math.round(x * 2) / 2}px)`;
      el.style.opacity = visible ? '1' : '0';
    };
    if (!playing) {
      place(headEl.current, null);
      place(cursorEl.current, selection ? null : cursor);
      return;
    }
    place(cursorEl.current, null);
    let raf = 0;
    const tick = () => {
      const pos = editor.position();
      place(headEl.current, pos >= 0 ? pos : null);
      // Follow the playhead unless the person just scrolled or zoomed.
      if (pos >= 0 && !drag.current && performance.now() - lastUser.current > 1500) editor.reveal(pos);
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [playing, cursor, selection, view]);

  // Wheel: zoom (scroll or pinch) and move (sideways scroll or Shift).
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!editor.state.doc) return;
      e.preventDefault();
      lastUser.current = performance.now();
      const rect = el.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1;
      const dx = e.deltaX * unit;
      const dy = e.deltaY * unit;
      const v = editor.state.view;
      if (e.ctrlKey || e.metaKey) editor.zoomAt(Math.exp(-dy * 0.01), x);
      else if (e.shiftKey) editor.setView(v.start + (dy || dx) * v.fpp);
      else if (Math.abs(dx) > Math.abs(dy)) editor.setView(v.start + dx * v.fpp);
      else editor.zoomAt(Math.exp(-dy * 0.0022), x);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const frameAt = (clientX: number) => {
    const rect = wrap.current!.getBoundingClientRect();
    const v = editor.state.view;
    return v.start + (clientX - rect.left) * v.fpp;
  };

  const edgeAt = (clientX: number): 'start' | 'end' | null => {
    const sel = editor.state.selection;
    if (!sel) return null;
    const rect = wrap.current!.getBoundingClientRect();
    const v = editor.state.view;
    const x = clientX - rect.left;
    const xs = (sel.start - v.start) / v.fpp;
    const xe = (sel.end - v.start) / v.fpp;
    const ds = Math.abs(x - xs);
    const de = Math.abs(x - xe);
    if (Math.min(ds, de) > EDGE) return null;
    return ds <= de ? 'start' : 'end';
  };

  // While dragging a selection past the left or right edge, the view scrolls along.
  const autoScroll = (clientX: number) => {
    const rect = wrap.current!.getBoundingClientRect();
    const x = clientX - rect.left;
    const over = x < 0 ? x : x > rect.width ? x - rect.width : 0;
    if (!over) {
      if (auto.current) cancelAnimationFrame(auto.current.raf);
      auto.current = null;
      return;
    }
    if (auto.current) {
      auto.current.x = clientX;
      return;
    }
    const step = () => {
      const a = auto.current;
      const d = drag.current;
      if (!a || !d || d.kind !== 'select') return;
      const r = wrap.current!.getBoundingClientRect();
      const ox = a.x < r.left ? a.x - r.left : a.x > r.right ? a.x - r.right : 0;
      if (!ox) return;
      const v = editor.state.view;
      editor.setView(v.start + ox * 0.35 * v.fpp);
      editor.select({ start: d.anchor, end: frameAt(a.x) });
      a.raf = requestAnimationFrame(step);
    };
    auto.current = { raf: requestAnimationFrame(step), x: clientX };
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!editor.state.doc) return;
    if (e.pointerType === 'touch') {
      touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touches.current.size === 2) {
        const [a, b] = [...touches.current.values()];
        const rect = wrap.current!.getBoundingClientRect();
        const mid = (a.x + b.x) / 2 - rect.left;
        const v = editor.state.view;
        pinch.current = { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, mid, fpp: v.fpp, frame: v.start + mid * v.fpp };
        drag.current = { kind: 'pinch' };
        return;
      }
    }
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const rect = wrap.current!.getBoundingClientRect();
    const y = e.clientY - rect.top;
    const frame = frameAt(e.clientX);
    if (y < RULER_H) {
      drag.current = { kind: 'scrub', pointer: e.pointerId };
      editor.setCursor(frame);
      return;
    }
    const sel = editor.state.selection;
    const edge = edgeAt(e.clientX);
    if (edge && sel) {
      drag.current = { kind: 'select', anchor: edge === 'start' ? sel.end : sel.start, pointer: e.pointerId };
      return;
    }
    if (e.shiftKey) {
      const anchor = sel ? (frame < (sel.start + sel.end) / 2 ? sel.end : sel.start) : editor.state.cursor;
      drag.current = { kind: 'select', anchor, pointer: e.pointerId };
      editor.select({ start: anchor, end: frame });
      return;
    }
    drag.current = { kind: 'pending', x: e.clientX, frame, pointer: e.pointerId };
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'touch' && touches.current.has(e.pointerId)) {
      touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (drag.current?.kind === 'pinch' && pinch.current && touches.current.size >= 2) {
        const [a, b] = [...touches.current.values()];
        const rect = wrap.current!.getBoundingClientRect();
        const p = pinch.current;
        const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
        const mid = (a.x + b.x) / 2 - rect.left;
        const fpp = p.fpp * (p.dist / dist);
        lastUser.current = performance.now();
        editor.setView(p.frame - mid * fpp, fpp);
        return;
      }
    }
    const d = drag.current;
    if (!d) {
      const rect = wrap.current?.getBoundingClientRect();
      if (!rect) return;
      const y = e.clientY - rect.top;
      setHover(y < RULER_H ? 'pointer' : edgeAt(e.clientX) ? 'ew-resize' : 'text');
      // Over the spectrogram: the frequency and time under the pointer.
      const docNow = editor.state.doc;
      if (areas.spec && docNow && y >= areas.spec[0] && y < areas.spec[1]) {
        const lane = (areas.spec[1] - areas.spec[0]) / docNow.channels;
        const t = ((y - areas.spec[0]) % lane) / lane;
        const frame = frameAt(e.clientX);
        if (frame >= 0 && frame <= docNow.length) {
          setReadout({ x: e.clientX - rect.left, y, text: `${hz(freqAt(t, spec.scale, docNow.sampleRate))} · ${formatClock(frame / docNow.sampleRate)}` });
          return;
        }
      }
      setReadout(null);
      return;
    }
    if ('pointer' in d && d.pointer !== e.pointerId) return;
    const frame = frameAt(e.clientX);
    if (d.kind === 'scrub') {
      editor.setCursor(frame);
    } else if (d.kind === 'pending') {
      if (Math.abs(e.clientX - d.x) > 3) {
        drag.current = { kind: 'select', anchor: d.frame, pointer: d.pointer };
        editor.select({ start: d.frame, end: frame });
      }
    } else if (d.kind === 'select') {
      editor.select({ start: d.anchor, end: frame });
      autoScroll(e.clientX);
    }
  };

  const end = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'touch') {
      touches.current.delete(e.pointerId);
      if (drag.current?.kind === 'pinch') {
        if (touches.current.size < 2) {
          drag.current = null;
          pinch.current = null;
        }
        return;
      }
    }
    const d = drag.current;
    drag.current = null;
    if (auto.current) cancelAnimationFrame(auto.current.raf);
    auto.current = null;
    if (d?.kind === 'pending' && e.type === 'pointerup') editor.setCursor(d.frame);
  };

  return (
    <div
      ref={wrap}
      className="ae-wave"
      style={{ height, cursor: hover }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onDoubleClick={(e) => {
        const rect = wrap.current!.getBoundingClientRect();
        if (e.clientY - rect.top >= RULER_H) editor.selectAll();
      }}
      onPointerLeave={() => {
        setHover('text');
        setReadout(null);
      }}
    >
      <canvas
        ref={canvas}
        style={{ width: '100%', height }}
        aria-label={`${mode === 'spec' ? 'Spectrogram' : mode === 'both' ? 'Waveform and spectrogram' : 'Waveform'}: drag to select, click to place the cursor`}
        role="img"
      />
      <div ref={cursorEl} className="ae-cursor" aria-hidden="true" />
      <div ref={headEl} className="ae-head" aria-hidden="true" />
      {readout && !drag.current && (
        <div className={`ae-readout${readout.x > (wrap.current?.clientWidth ?? 0) - 170 ? ' is-left' : ''}`} style={{ left: readout.x, top: readout.y }} aria-hidden="true">
          {readout.text}
        </div>
      )}
    </div>
  );
}

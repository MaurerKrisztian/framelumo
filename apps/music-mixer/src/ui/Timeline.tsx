/**
 * The whole mix at a glance: songs on two alternating lanes (so transitions show as overlaps), each
 * with its waveform shaped by its volume and bass curves, the transitions between them, the beat
 * grid when zoomed in, and the playhead. Click to play from a point, drag to scroll, wheel to zoom.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Maximize2, ZoomIn, ZoomOut } from 'lucide-react';
import { Button } from '@framelumo/ui';
import { EnvCursor, sourceAt, timeAt } from '../engine/timeline';
import { EQ_KILL, type Analysis, type MixTrack, type Placement, type Plan } from '../engine/types';
import { mixer, useMixer, type Selection } from '../store';
import { KIND_LABELS, formatTime, songColor } from './format';

const RULER = 20;
const LANE = 56;
const GAP = 16;
const PAD = 4;
const HEIGHT = RULER + PAD + LANE * 2 + GAP + PAD;
const laneY = (lane: number) => RULER + PAD + lane * (LANE + GAP);

interface View {
  start: number;
  span: number;
}

const TICKS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];

function drawBase(ctx: CanvasRenderingContext2D, w: number, plan: Plan, tracks: Map<string, { track: MixTrack; index: number }>, analyses: Record<string, Analysis>, view: View, selection: Selection) {
  const { start, span } = view;
  const X = (t: number) => ((t - start) / span) * w;
  const T = (x: number) => start + (x / w) * span;
  ctx.clearRect(0, 0, w, HEIGHT);

  // Ruler.
  const step = TICKS.find((s) => (s / span) * w >= 80) ?? 7200;
  ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = 'rgba(255,255,255,0.035)';
  ctx.fillRect(0, 0, w, RULER);
  const hours = plan.duration >= 3600;
  for (let t = Math.ceil(start / step) * step; t <= start + span; t += step) {
    const x = Math.round(X(t)) + 0.5;
    ctx.fillStyle = 'rgba(255,255,255,0.18)';
    ctx.fillRect(x, RULER - 6, 1, 6);
    ctx.fillStyle = 'rgba(255,255,255,0.5)';
    ctx.fillText(formatTime(t, hours), x + 4, RULER / 2);
  }
  // End of the mix.
  const endX = X(plan.duration);
  if (endX < w) {
    ctx.fillStyle = 'rgba(0,0,0,0.25)';
    ctx.fillRect(Math.max(0, endX), RULER, w - endX, HEIGHT - RULER);
  }

  // Transitions: a band across both lanes.
  plan.transitions.forEach((tr) => {
    const a = X(tr.start);
    const b = X(tr.end);
    if (b < 0 || a > w) return;
    const fromId = plan.placements[tr.from]?.id;
    const sel = selection?.kind === 'transition' && selection.id === fromId;
    ctx.fillStyle = sel ? 'rgba(245,158,11,0.16)' : 'rgba(255,255,255,0.05)';
    ctx.fillRect(a, RULER, Math.max(1, b - a), HEIGHT - RULER);
    if (sel) {
      ctx.strokeStyle = 'rgba(245,158,11,0.8)';
      ctx.lineWidth = 1;
      ctx.strokeRect(a + 0.5, RULER + 0.5, Math.max(1, b - a) - 1, HEIGHT - RULER - 1);
    }
    const label = KIND_LABELS[tr.kind] + (tr.synced && ['blend', 'bass', 'filter'].includes(tr.kind) ? ` · ${tr.bars}` : '');
    ctx.font = '10px system-ui, sans-serif';
    const tw = ctx.measureText(label).width;
    const mid = (a + b) / 2;
    const y = laneY(1) - GAP / 2;
    if (b - a > tw + 8 || sel) {
      ctx.fillStyle = sel ? 'rgba(245,158,11,0.95)' : 'rgba(255,255,255,0.55)';
      ctx.textAlign = 'center';
      ctx.fillText(label, Math.min(w - tw / 2 - 2, Math.max(tw / 2 + 2, mid)), y);
      ctx.textAlign = 'left';
    } else if (b - a < 3) {
      ctx.fillStyle = 'rgba(255,255,255,0.35)';
      ctx.fillRect(mid - 1, y - 3, 2, 6);
    }
  });

  // Songs.
  plan.placements.forEach((p, i) => {
    const info = tracks.get(p.id);
    if (!info) return;
    const a = analyses[info.track.fileKey];
    const color = songColor(info.index);
    const lane = i % 2;
    const y = laneY(lane);
    const x0 = X(p.start);
    const x1 = X(p.end);
    if (x1 < 0 || x0 > w) return;
    const sel = selection?.kind === 'song' && selection.id === p.id;
    const bx = Math.max(-2, x0);
    const bw = Math.min(w + 2, x1) - bx;
    ctx.globalAlpha = sel ? 0.22 : 0.12;
    ctx.fillStyle = color;
    roundRect(ctx, bx, y, bw, LANE, 5);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = color;
    ctx.globalAlpha = sel ? 1 : 0.45;
    ctx.lineWidth = sel ? 2 : 1;
    roundRect(ctx, bx + 0.5, y + 0.5, bw - 1, LANE - 1, 5);
    ctx.stroke();
    ctx.globalAlpha = 1;
    if (a) drawWave(ctx, p, a, color, X, T, w, y);
    drawBeats(ctx, p, X, T, w, y, span);
    // Title.
    const title = `${info.index + 1}  ${info.track.title || info.track.name}`;
    ctx.font = '600 11px system-ui, sans-serif';
    ctx.textBaseline = 'top';
    const tx = Math.max(x0, 0) + 6;
    const room = Math.min(x1, w) - tx - 4;
    if (room > 24) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(tx, y, room, 16);
      ctx.clip();
      ctx.fillStyle = 'rgba(10,11,16,0.55)';
      ctx.fillRect(tx - 3, y + 3, Math.min(room + 3, ctx.measureText(title).width + 6), 14);
      ctx.fillStyle = '#eceef4';
      ctx.fillText(title, tx, y + 4);
      ctx.restore();
    }
    ctx.textBaseline = 'middle';
  });
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, Math.max(0, w), h, Math.min(r, Math.abs(w) / 2));
}

/** The waveform (the whole sound faint, the bass bright), shaped by the volume and bass curves. */
function drawWave(ctx: CanvasRenderingContext2D, p: Placement, a: Analysis, color: string, X: (t: number) => number, T: (x: number) => number, w: number, y: number) {
  const { amp, low, rate } = a.wave;
  if (!amp.length) return;
  const vol = new EnvCursor(p.volume);
  const bass = new EnvCursor(p.low);
  const cy = y + LANE / 2 + 5;
  const half = (LANE - 18) / 2;
  const xa = Math.max(0, Math.floor(X(p.start)));
  const xb = Math.min(w, Math.ceil(X(p.end)));
  ctx.fillStyle = color;
  const outer = new Path2D();
  const inner = new Path2D();
  for (let x = xa; x < xb; x++) {
    const t0 = Math.max(p.start, T(x));
    const t1 = Math.min(p.end, T(x + 1));
    if (t1 <= t0) continue;
    const s0 = sourceAt(p.segs, t0);
    const s1 = sourceAt(p.segs, t1);
    let b0 = Math.floor(s0 * rate);
    let b1 = Math.floor(s1 * rate);
    if (b1 < b0) [b0, b1] = [b1, b0];
    b0 = Math.max(0, b0);
    b1 = Math.min(amp.length - 1, b1);
    if (b1 < b0) continue;
    let ma = 0;
    let ml = 0;
    for (let b = b0; b <= b1; b++) {
      if (amp[b] > ma) ma = amp[b];
      if (low[b] > ml) ml = low[b];
    }
    const tm = (t0 + t1) / 2;
    const g = Math.min(1.4, vol.at(tm) * p.gain);
    const db = bass.at(tm);
    const bg = db <= EQ_KILL ? 0 : Math.pow(10, db / 20);
    const ha = (ma / 255) * g * half;
    const hl = (ml / 255) * g * Math.min(1.4, bg) * half;
    if (ha > 0.3) outer.rect(x, cy - ha, 1, ha * 2);
    if (hl > 0.3) inner.rect(x, cy - hl, 1, hl * 2);
  }
  ctx.globalAlpha = 0.38;
  ctx.fill(outer);
  ctx.globalAlpha = 0.95;
  ctx.fill(inner);
  ctx.globalAlpha = 1;
}

/** Beat lines when zoomed in far enough to tell them apart (downbeats stronger). */
function drawBeats(ctx: CanvasRenderingContext2D, p: Placement, X: (t: number) => number, T: (x: number) => number, w: number, y: number, span: number) {
  if (!p.bpm) return;
  const beat = 60 / p.bpm;
  const pxPerBeat = (beat / span) * w;
  if (pxPerBeat < 7) return;
  const ta = Math.max(p.start, T(0));
  const tb = Math.min(p.end, T(w));
  if (tb <= ta) return;
  const sa = sourceAt(p.segs, ta);
  const sb = sourceAt(p.segs, tb);
  const k0 = Math.ceil((sa - p.anchor) / beat);
  const k1 = Math.floor((sb - p.anchor) / beat);
  for (let k = k0; k <= k1 && k - k0 < 4000; k++) {
    const t = timeAt(p.segs, p.anchor + k * beat);
    const x = Math.round(X(t)) + 0.5;
    const down = ((k % 4) + 4) % 4 === 0;
    ctx.fillStyle = down ? 'rgba(255,255,255,0.55)' : 'rgba(255,255,255,0.16)';
    ctx.fillRect(x, y + (down ? 2 : 18), 1, down ? LANE - 4 : LANE - 26);
  }
}

export function Timeline() {
  const plan = useMixer((s) => s.plan);
  const project = useMixer((s) => s.project);
  const analyses = useMixer((s) => s.analyses);
  const selection = useMixer((s) => s.selection);
  const playing = useMixer((s) => s.playing);
  const wrap = useRef<HTMLDivElement>(null);
  const base = useRef<HTMLCanvasElement>(null);
  const over = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0);
  const [zoom, setZoom] = useState<View | null>(null);
  const hover = useRef<number | null>(null);
  const redrawOverlay = useRef<() => void>(() => {});
  const duration = plan?.duration ?? 0;
  const view: View = zoom ?? { start: 0, span: Math.max(10, duration * 1.01) };
  const viewRef = useRef(view);
  viewRef.current = view;

  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(Math.floor(el.clientWidth)));
    ro.observe(el);
    setWidth(Math.floor(el.clientWidth));
    return () => ro.disconnect();
  }, []);

  /** Keeps a zoomed view inside the mix. */
  const clampView = useCallback(
    (v: View): View | null => {
      const max = Math.max(10, duration * 1.01);
      const span = Math.min(max, Math.max(4, v.span));
      if (span >= max - 1e-6) return null;
      return { span, start: Math.max(-span * 0.02, Math.min(v.start, duration - span * 0.98)) };
    },
    [duration],
  );

  // The songs, lanes and waveforms.
  useEffect(() => {
    const c = base.current;
    if (!c || !width) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.round(width * dpr);
    c.height = Math.round(HEIGHT * dpr);
    const ctx = c.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (!plan || !project) {
      ctx.clearRect(0, 0, width, HEIGHT);
      return;
    }
    const tracks = new Map(project.tracks.map((t, index) => [t.id, { track: t, index }]));
    drawBase(ctx, width, plan, tracks, analyses, view, selection);
  }, [plan, project, analyses, selection, width, view.start, view.span]); // eslint-disable-line react-hooks/exhaustive-deps

  // The playhead and the hover line, every frame while playing.
  useEffect(() => {
    const c = over.current;
    if (!c || !width) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.round(width * dpr);
    c.height = Math.round(HEIGHT * dpr);
    const ctx = c.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    let raf = 0;
    const draw = () => {
      const v = viewRef.current;
      const X = (t: number) => ((t - v.start) / v.span) * width;
      ctx.clearRect(0, 0, width, HEIGHT);
      const h = hover.current;
      if (h !== null) {
        const x = Math.round(X(h)) + 0.5;
        ctx.fillStyle = 'rgba(255,255,255,0.25)';
        ctx.fillRect(x, 0, 1, HEIGHT);
        const label = formatTime(h, duration >= 3600);
        ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
        const tw = ctx.measureText(label).width + 8;
        const lx = Math.min(width - tw, Math.max(0, x - tw / 2));
        ctx.fillStyle = 'rgba(32,35,46,0.95)';
        ctx.fillRect(lx, 1, tw, RULER - 3);
        ctx.fillStyle = '#eceef4';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, lx + 4, RULER / 2);
      }
      const pos = mixer.position;
      const x = Math.round(X(pos)) + 0.5;
      if (x >= -2 && x <= width + 2) {
        ctx.fillStyle = '#f59e0b';
        ctx.fillRect(x - 0.5, RULER - 2, 2, HEIGHT - RULER + 2);
        ctx.beginPath();
        ctx.moveTo(x - 5, 0);
        ctx.lineTo(x + 5, 0);
        ctx.lineTo(x + 0.5, 7);
        ctx.closePath();
        ctx.fill();
      }
      // Follow the playhead when zoomed in.
      if (playing && zoom && (pos > v.start + v.span * 0.92 || pos < v.start)) setZoom(clampView({ start: pos - v.span * 0.08, span: v.span }));
      if (playing) raf = requestAnimationFrame(draw);
    };
    draw();
    const unsub = mixer.engine.subscribe(() => !playing && draw());
    redrawOverlay.current = draw;
    return () => {
      cancelAnimationFrame(raf);
      unsub();
    };
  }, [width, playing, duration, zoom, clampView]);
  useEffect(() => redrawOverlay.current(), [view.start, view.span]);

  // Wheel: zoom around the pointer; sideways (or with Shift) scrolls.
  useEffect(() => {
    const el = over.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!duration) return;
      e.preventDefault();
      const v = viewRef.current;
      const rect = el.getBoundingClientRect();
      const x = e.clientX - rect.left;
      if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        const d = (e.shiftKey ? e.deltaY : e.deltaX) / rect.width;
        setZoom(clampView({ start: v.start + d * v.span, span: v.span }));
        return;
      }
      const at = v.start + (x / rect.width) * v.span;
      const span = v.span * Math.exp(e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0018));
      setZoom(clampView({ span, start: at - (x / rect.width) * span }));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [duration, clampView]);

  const drag = useRef<{ x: number; start: number; moved: boolean } | null>(null);
  const timeAtX = (clientX: number) => {
    const el = over.current!;
    const r = el.getBoundingClientRect();
    return view.start + ((clientX - r.left) / r.width) * view.span;
  };
  /** What is under the pointer: a song block, or the gap between the lanes where transitions are. */
  const hit = (clientX: number, clientY: number): Selection => {
    if (!plan) return null;
    const r = over.current!.getBoundingClientRect();
    const y = clientY - r.top;
    const t = timeAtX(clientX);
    const gapTop = laneY(0) + LANE;
    if (y >= gapTop - 4 && y <= laneY(1) + 4) {
      const tr = plan.transitions.find((x) => t >= x.start - 1 && t <= x.end + 1);
      if (tr) return { kind: 'transition', id: plan.placements[tr.from].id };
    }
    const lane = y < gapTop ? 0 : 1;
    const p = plan.placements.find((x, i) => i % 2 === lane && t >= x.start && t <= x.end);
    return p ? { kind: 'song', id: p.id } : null;
  };

  const zoomBy = (f: number) => {
    const pos = mixer.position;
    const center = pos >= view.start && pos <= view.start + view.span ? pos : view.start + view.span / 2;
    const span = view.span * f;
    setZoom(clampView({ span, start: center - (center - view.start) * f }));
  };

  return (
    <div className="mx-timeline fl-panel">
      <div className="mx-timeline-canvas" ref={wrap} style={{ height: HEIGHT }}>
        <canvas ref={base} style={{ width, height: HEIGHT }} aria-hidden="true" />
        <canvas
          ref={over}
          className="mx-timeline-over"
          style={{ width, height: HEIGHT }}
          role="slider"
          tabIndex={-1}
          aria-label="Mix timeline: click to play from a point"
          aria-valuemin={0}
          aria-valuemax={Math.round(duration)}
          aria-valuenow={0}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            (e.target as HTMLElement).setPointerCapture(e.pointerId);
            drag.current = { x: e.clientX, start: view.start, moved: false };
          }}
          onPointerMove={(e) => {
            const d = drag.current;
            if (d) {
              const dx = e.clientX - d.x;
              if (Math.abs(dx) > 3) d.moved = true;
              if (d.moved && zoom) setZoom(clampView({ start: d.start - (dx / width) * view.span, span: view.span }));
            }
            hover.current = timeAtX(e.clientX);
            if (!playing) redrawOverlay.current();
          }}
          onPointerLeave={() => {
            hover.current = null;
            if (!playing) redrawOverlay.current();
          }}
          onPointerUp={(e) => {
            const d = drag.current;
            drag.current = null;
            if (!d || d.moved) return;
            const sel = hit(e.clientX, e.clientY);
            if (sel) mixer.select(sel);
            mixer.seek(Math.max(0, Math.min(duration, timeAtX(e.clientX))));
          }}
          onDoubleClick={(e) => {
            const sel = hit(e.clientX, e.clientY);
            if (sel?.kind === 'transition') mixer.previewTransition(sel.id);
            else mixer.play(Math.max(0, Math.min(duration, timeAtX(e.clientX))));
          }}
        />
      </div>
      <div className="mx-timeline-tools">
        <span className="fl-faint">Click to listen from there · double-click a transition to hear it · scroll to zoom, drag to move</span>
        <Button variant="ghost" size="sm" iconOnly icon={<ZoomIn />} title="Zoom in (mouse wheel)" disabled={!duration} onClick={() => zoomBy(0.4)} />
        <Button variant="ghost" size="sm" iconOnly icon={<ZoomOut />} title="Zoom out" disabled={!zoom} onClick={() => zoomBy(2.5)} />
        <Button variant="ghost" size="sm" iconOnly icon={<Maximize2 />} title="Show the whole mix" disabled={!zoom} onClick={() => setZoom(null)} />
      </div>
    </div>
  );
}

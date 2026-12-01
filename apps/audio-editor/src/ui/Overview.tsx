import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { columns, makeColumns } from '../engine/peaks';
import { editor, useEditor } from '../store';

const H = 40;

/** The whole file in a strip, with the visible part as a box you can drag. */
export function Overview() {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const headEl = useRef<HTMLDivElement>(null);
  const doc = useEditor((s) => s.doc);
  const view = useEditor((s) => s.view);
  const selection = useEditor((s) => s.selection);
  const highlight = useEditor((s) => s.highlight);
  const playing = useEditor((s) => s.playing);
  const [width, setWidth] = useState(0);
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const drag = useRef<{ offset: number } | null>(null);

  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(Math.floor(el.clientWidth)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Peak envelope of the whole file, one value per device pixel.
  const env = useMemo(() => {
    if (!doc || width <= 0) return null;
    const n = Math.round(width * dpr);
    const out = new Float32Array(n);
    const cols = makeColumns(n);
    for (let c = 0; c < doc.channels; c++) {
      columns(doc, c, 0, Math.max(1e-6, doc.length / n), n, cols);
      for (let i = 0; i < n; i++) if (cols.has[i]) out[i] = Math.max(out[i], Math.abs(cols.min[i]), Math.abs(cols.max[i]));
    }
    return out;
  }, [doc, width, dpr]);

  useEffect(() => {
    const c = canvas.current;
    if (!c || !doc || !env) return;
    const W = env.length;
    const Hd = Math.round(H * dpr);
    c.width = W;
    c.height = Hd;
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, W, Hd);
    const xOf = (f: number) => (f / Math.max(1, doc.length)) * W;
    if (selection) {
      ctx.fillStyle = 'rgba(96,165,250,0.28)';
      ctx.fillRect(xOf(selection.start), 0, Math.max(1, xOf(selection.end) - xOf(selection.start)), Hd);
    }
    if (highlight) {
      ctx.fillStyle = 'rgba(244,63,94,0.45)';
      for (const r of highlight) ctx.fillRect(xOf(r.start), 0, Math.max(1, xOf(r.end) - xOf(r.start)), Hd);
    }
    const mid = Hd / 2;
    ctx.fillStyle = '#4b6ea8';
    for (let i = 0; i < W; i++) {
      const v = Math.sqrt(Math.min(1, env[i])) * (mid - 2);
      ctx.fillRect(i, Math.floor(mid - v), 1, Math.max(1, Math.ceil(v * 2)));
    }
    // The visible part.
    const x0 = xOf(view.start);
    const x1 = xOf(view.start + view.width * view.fpp);
    ctx.fillStyle = 'rgba(255,255,255,0.07)';
    ctx.fillRect(x0, 0, Math.max(2, x1 - x0), Hd);
    ctx.strokeStyle = 'rgba(147,197,253,0.9)';
    ctx.lineWidth = Math.max(1, dpr);
    ctx.strokeRect(Math.round(x0) + 0.5, 0.5 * dpr, Math.max(2, Math.round(x1 - x0) - 1), Hd - dpr);
  }, [doc, env, view, selection, highlight, dpr]);

  useEffect(() => {
    const el = headEl.current;
    if (!el) return;
    if (!playing) {
      el.style.opacity = '0';
      return;
    }
    let raf = 0;
    const tick = () => {
      const d = editor.state.doc;
      const pos = editor.position();
      if (d && pos >= 0) {
        el.style.opacity = '1';
        el.style.transform = `translateX(${(pos / Math.max(1, d.length)) * width}px)`;
      } else el.style.opacity = '0';
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [playing, width]);

  const frameAt = (clientX: number) => {
    const rect = wrap.current!.getBoundingClientRect();
    const d = editor.state.doc;
    return d ? ((clientX - rect.left) / Math.max(1, rect.width)) * d.length : 0;
  };

  return (
    <div
      ref={wrap}
      className="ae-overview"
      style={{ height: H }}
      title="Whole file: drag the box to move around, double-click to see everything"
      onPointerDown={(e) => {
        if (!doc || e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        const v = editor.state.view;
        const f = frameAt(e.clientX);
        const span = v.width * v.fpp;
        if (f >= v.start && f <= v.start + span) drag.current = { offset: f - v.start };
        else {
          drag.current = { offset: span / 2 };
          editor.setView(f - span / 2);
        }
      }}
      onPointerMove={(e) => {
        if (!drag.current) return;
        editor.setView(frameAt(e.clientX) - drag.current.offset);
      }}
      onPointerUp={() => (drag.current = null)}
      onPointerCancel={() => (drag.current = null)}
      onDoubleClick={() => editor.zoomFit()}
    >
      <canvas ref={canvas} style={{ width: '100%', height: H }} aria-hidden="true" />
      <div ref={headEl} className="ae-overview-head" aria-hidden="true" />
    </div>
  );
}

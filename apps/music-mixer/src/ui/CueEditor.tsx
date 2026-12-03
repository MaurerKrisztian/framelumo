/**
 * A song's whole waveform with its cue points: drag the in and out handles (they snap to the bars;
 * hold Alt to place them freely), click anywhere else to listen from there.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { sourceAt, timeAt } from '../engine/timeline';
import type { Analysis, Placement } from '../engine/types';
import { mixer, useMixer } from '../store';
import { formatPrecise } from './format';

const H = 72;

export function CueEditor({ a, p, cueIn, cueOut, bpm, anchor, color, onChange }: { a: Analysis; p: Placement | null; cueIn: number; cueOut: number; bpm: number | null; anchor: number; color: string; onChange: (cueIn: number, cueOut: number) => void }) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [w, setW] = useState(0);
  const [drag, setDrag] = useState<{ which: 'in' | 'out'; value: number } | null>(null);
  const playing = useMixer((s) => s.playing);
  const head = useRef<HTMLDivElement>(null);
  const dur = a.duration;
  const shownIn = drag?.which === 'in' ? drag.value : cueIn;
  const shownOut = drag?.which === 'out' ? drag.value : cueOut;

  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    setW(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const c = canvas.current;
    if (!c || !w) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.round(w * dpr);
    c.height = Math.round(H * dpr);
    const ctx = c.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, H);
    const { amp, low, rate } = a.wave;
    const n = amp.length;
    const mid = H / 2;
    for (let x = 0; x < w; x++) {
      const b0 = Math.floor(((x / w) * dur) * rate);
      const b1 = Math.max(b0, Math.floor((((x + 1) / w) * dur) * rate) - 1);
      let ma = 0;
      let ml = 0;
      for (let b = b0; b <= b1 && b < n; b++) {
        if (amp[b] > ma) ma = amp[b];
        if (low[b] > ml) ml = low[b];
      }
      const t = ((x + 0.5) / w) * dur;
      const inside = t >= shownIn && t <= shownOut;
      ctx.fillStyle = color;
      ctx.globalAlpha = inside ? 0.4 : 0.12;
      const ha = (ma / 255) * (mid - 4);
      ctx.fillRect(x, mid - ha, 1, ha * 2);
      ctx.globalAlpha = inside ? 0.95 : 0.2;
      const hl = (ml / 255) * (mid - 4);
      ctx.fillRect(x, mid - hl, 1, hl * 2);
    }
    ctx.globalAlpha = 1;
    // Bars, when there is room to tell them apart.
    if (bpm) {
      const bar = 240 / bpm;
      const px = (bar / dur) * w;
      const every = px >= 6 ? 1 : px >= 1.5 ? 4 : px * 16 >= 6 ? 16 : 0;
      if (every) {
        ctx.fillStyle = 'rgba(255,255,255,0.22)';
        const k0 = Math.ceil(-anchor / bar);
        for (let k = k0; anchor + k * bar <= dur; k++) {
          if (k % every) continue;
          const x = Math.round(((anchor + k * bar) / dur) * w) + 0.5;
          ctx.fillRect(x, (k / every) % 4 === 0 ? 0 : H - 8, 1, (k / every) % 4 === 0 ? 6 : 8);
        }
      }
    }
    // Outside the cue points: darker.
    ctx.fillStyle = 'rgba(10,11,16,0.45)';
    ctx.fillRect(0, 0, (shownIn / dur) * w, H);
    ctx.fillRect((shownOut / dur) * w, 0, w, H);
  }, [a, w, dur, shownIn, shownOut, bpm, anchor, color]);

  // Where the song is playing now.
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const el = head.current;
      if (el) {
        const pos = mixer.position;
        const visible = !!p && pos >= p.start && pos <= p.end;
        el.style.display = visible ? 'block' : 'none';
        if (visible) el.style.left = `${(sourceAt(p!.segs, pos) / dur) * 100}%`;
      }
      if (playing) raf = requestAnimationFrame(tick);
    };
    tick();
    const unsub = mixer.engine.subscribe(() => !playing && tick());
    return () => {
      cancelAnimationFrame(raf);
      unsub();
    };
  }, [p, dur, playing]);

  const timeOf = (clientX: number) => {
    const r = wrap.current!.getBoundingClientRect();
    return Math.max(0, Math.min(dur, ((clientX - r.left) / r.width) * dur));
  };
  const snap = (t: number, alt: boolean) => {
    if (!bpm || alt) return t;
    const bar = 240 / bpm;
    return Math.max(0, Math.min(dur, anchor + Math.round((t - anchor) / bar) * bar));
  };

  return (
    <div className="mx-cue">
      <div
        className="mx-cue-wave"
        ref={wrap}
        style={{ height: H }}
        onPointerDown={(e) => {
          const t = timeOf(e.clientX);
          const near = (v: number) => Math.abs(((v - t) / dur) * (w || 1)) < 10;
          const which = near(shownIn) ? 'in' : near(shownOut) ? 'out' : null;
          if (which) {
            (e.target as HTMLElement).setPointerCapture(e.pointerId);
            setDrag({ which, value: which === 'in' ? shownIn : shownOut });
          }
        }}
        onPointerMove={(e) => {
          if (!drag) return;
          let v = snap(timeOf(e.clientX), e.altKey);
          v = drag.which === 'in' ? Math.min(v, shownOut - 2) : Math.max(v, shownIn + 2);
          setDrag({ ...drag, value: v });
        }}
        onPointerUp={(e) => {
          if (drag) {
            onChange(drag.which === 'in' ? drag.value : cueIn, drag.which === 'out' ? drag.value : cueOut);
            setDrag(null);
            return;
          }
          // Listen from here (if that part plays in the mix).
          if (!p) return;
          const t = timeOf(e.clientX);
          const at = timeAt(p.segs, Math.max(p.srcIn, Math.min(p.srcOut, t)));
          mixer.play(Math.max(p.start, at));
        }}
      >
        <canvas ref={canvas} style={{ width: '100%', height: H }} aria-hidden="true" />
        <div className="mx-cue-handle is-in" style={{ left: `${(shownIn / dur) * 100}%` }} title="Where the song comes in (drag)" />
        <div className="mx-cue-handle is-out" style={{ left: `${(shownOut / dur) * 100}%` }} title="Where it goes out (drag)" />
        <div className="mx-cue-head" ref={head} />
      </div>
      <div className="mx-cue-times fl-num">
        <span>In {formatPrecise(shownIn)}</span>
        <span className="fl-faint">plays {formatPrecise(Math.max(0, shownOut - shownIn))}</span>
        <span>Out {formatPrecise(shownOut)}</span>
      </div>
    </div>
  );
}

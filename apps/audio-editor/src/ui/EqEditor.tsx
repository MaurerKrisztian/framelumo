import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { EFFECT_MAP, EQ_BANDS, EQ_KEYS, hz, type GraphEffect, type Params } from '../effects';

const H = 160;
const RANGE = 12;
const F_MIN = 20;
const F_MAX = 20000;
const PAD_X = 14;

const xOfFreq = (f: number, w: number) => PAD_X + (Math.log(f / F_MIN) / Math.log(F_MAX / F_MIN)) * (w - 2 * PAD_X);
const yOfDb = (db: number) => H / 2 - (db / (RANGE + 3)) * (H / 2 - 8);
const dbOfY = (y: number) => ((H / 2 - y) / (H / 2 - 8)) * (RANGE + 3);

/** The ten EQ bands as handles on the response curve: drag up or down, or use the arrow keys. */
export function EqEditor({ params, onChange, sampleRate }: { params: Params; onChange: (key: string, value: number) => void; sampleRate: number }) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(300);
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const drag = useRef<number | null>(null);

  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // The real response of the same filters the effect uses.
  const ctx = useMemo(() => new OfflineAudioContext(1, 128, sampleRate), [sampleRate]);
  const freqs = useMemo(() => {
    const n = 200;
    return Float32Array.from({ length: n }, (_, i) => F_MIN * Math.pow(F_MAX / F_MIN, i / (n - 1)));
  }, []);
  const curve = useMemo(() => (EFFECT_MAP.eq as GraphEffect).build(ctx, params).response?.(freqs) ?? new Float32Array(freqs.length), [ctx, params, freqs]);

  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    c.width = Math.round(width * dpr);
    c.height = Math.round(H * dpr);
    const g = c.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, width, H);
    // Grid.
    g.strokeStyle = 'rgba(255,255,255,0.06)';
    g.lineWidth = 1;
    for (const db of [-12, -6, 6, 12]) {
      g.beginPath();
      g.moveTo(0, Math.round(yOfDb(db)) + 0.5);
      g.lineTo(width, Math.round(yOfDb(db)) + 0.5);
      g.stroke();
    }
    for (const f of [100, 1000, 10000]) {
      const x = Math.round(xOfFreq(f, width)) + 0.5;
      g.beginPath();
      g.moveTo(x, 0);
      g.lineTo(x, H);
      g.stroke();
    }
    g.strokeStyle = 'rgba(255,255,255,0.18)';
    g.beginPath();
    g.moveTo(0, Math.round(yOfDb(0)) + 0.5);
    g.lineTo(width, Math.round(yOfDb(0)) + 0.5);
    g.stroke();
    g.fillStyle = 'rgba(165,171,188,0.7)';
    g.font = '10px Inter Variable, system-ui, sans-serif';
    g.fillText('+12', 3, yOfDb(12) - 3);
    g.fillText('−12', 3, yOfDb(-12) + 11);
    // Curve, filled towards 0 dB.
    const pts = Array.from(freqs, (f, i) => [xOfFreq(f, width), yOfDb(Math.max(-RANGE - 3, Math.min(RANGE + 3, curve[i])))] as const);
    const grad = g.createLinearGradient(0, 0, width, 0);
    grad.addColorStop(0, '#60a5fa');
    grad.addColorStop(1, '#f472b6');
    g.beginPath();
    g.moveTo(pts[0][0], yOfDb(0));
    for (const [x, y] of pts) g.lineTo(x, y);
    g.lineTo(pts[pts.length - 1][0], yOfDb(0));
    g.closePath();
    g.globalAlpha = 0.16;
    g.fillStyle = grad;
    g.fill();
    g.globalAlpha = 1;
    g.beginPath();
    pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    g.strokeStyle = grad;
    g.lineWidth = 2;
    g.stroke();
  }, [curve, width, dpr, freqs]);

  const setFromY = (i: number, clientY: number) => {
    const rect = wrap.current!.getBoundingClientRect();
    const db = Math.max(-RANGE, Math.min(RANGE, Math.round(dbOfY(clientY - rect.top) * 2) / 2));
    onChange(EQ_KEYS[i], db);
  };

  return (
    <div className="ae-eq">
      <div
        ref={wrap}
        className="ae-eq-graph"
        style={{ height: H }}
        onPointerDown={(e) => {
          const rect = wrap.current!.getBoundingClientRect();
          const x = e.clientX - rect.left;
          let best = 0;
          EQ_BANDS.forEach((f, i) => {
            if (Math.abs(xOfFreq(f, width) - x) < Math.abs(xOfFreq(EQ_BANDS[best], width) - x)) best = i;
          });
          drag.current = best;
          e.currentTarget.setPointerCapture(e.pointerId);
          setFromY(best, e.clientY);
        }}
        onPointerMove={(e) => drag.current !== null && setFromY(drag.current, e.clientY)}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
      >
        <canvas ref={canvas} style={{ width: '100%', height: H }} aria-hidden="true" />
        {EQ_BANDS.map((f, i) => {
          const v = Number(params[EQ_KEYS[i]]);
          return (
            <button
              key={f}
              type="button"
              className="ae-eq-handle"
              style={{ left: xOfFreq(f, width), top: yOfDb(v) }}
              role="slider"
              aria-label={`${hz(f)} band`}
              aria-valuemin={-RANGE}
              aria-valuemax={RANGE}
              aria-valuenow={v}
              aria-valuetext={`${v > 0 ? '+' : ''}${v} dB`}
              title={`${hz(f)}: ${v > 0 ? '+' : ''}${v} dB`}
              onPointerDown={(e) => e.preventDefault()}
              onKeyDown={(e) => {
                const step = e.key === 'PageUp' || e.key === 'PageDown' ? 3 : 0.5;
                const dir = e.key === 'ArrowUp' || e.key === 'ArrowRight' || e.key === 'PageUp' ? 1 : e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'PageDown' ? -1 : 0;
                if (e.key === 'Home' || e.key === '0') {
                  e.preventDefault();
                  onChange(EQ_KEYS[i], 0);
                  return;
                }
                if (!dir) return;
                e.preventDefault();
                onChange(EQ_KEYS[i], Math.max(-RANGE, Math.min(RANGE, v + dir * step)));
              }}
            />
          );
        })}
      </div>
      <div className="ae-eq-labels" aria-hidden="true">
        {EQ_BANDS.map((f) => (
          <span key={f} style={{ left: xOfFreq(f, width) }}>
            {f >= 1000 ? `${f / 1000}k` : f}
          </span>
        ))}
      </div>
    </div>
  );
}

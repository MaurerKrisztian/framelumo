import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from 'react';
import { formatDuration, formatTimePrecise } from '@framelumo/media';
import type { Plan } from './path';

/** Series colours (validated together on the app's dark surface: CVD ΔE 27.5, ≥ 3:1 contrast). */
const STEADY = '#338ced';
const SHAKY = '#e76624';

const HEIGHT = 118;
const PAD = { left: 46, right: 58, top: 10, bottom: 22 };
/** Points drawn per line at most (the shaky line keeps each stretch's extremes). */
const MAX_POINTS = 700;

interface Series {
  label: string;
  raw: Float32Array;
  steady: Float32Array;
}

/** Round tick values covering [lo, hi]. */
function ticks(lo: number, hi: number, count = 3, minStep = 0): number[] {
  const span = hi - lo || 1;
  const step0 = span / count;
  const mag = Math.pow(10, Math.floor(Math.log10(step0)));
  const step = Math.max(minStep, [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= step0) ?? 10 * mag);
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(Math.abs(v) < 1e-9 ? 0 : v);
  return out;
}

const px = (v: number) => `${Math.round(v)} px`;

/**
 * The camera's path through the video, shaky (as filmed) and steady (the result), for left–right
 * and up–down movement, with a playhead that follows the video. Click to jump there.
 */
export function PathChart({ plan, width, video }: { plan: Plan; width: number; video: RefObject<HTMLVideoElement | null> }) {
  const box = useRef<HTMLDivElement>(null);
  const [cw, setCw] = useState(600);
  const [hover, setHover] = useState<number | null>(null);
  const playheads = useRef<(SVGLineElement | null)[]>([]);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setCw(Math.max(260, el.clientWidth)));
    ro.observe(el);
    setCw(Math.max(260, el.clientWidth));
    return () => ro.disconnect();
  }, []);

  const series: Series[] = useMemo(() => {
    const scale = (a: Float32Array) => a.map((v) => v * width);
    return [
      { label: 'Left–right', raw: scale(plan.raw.x), steady: scale(plan.steady.x) },
      { label: 'Up–down', raw: scale(plan.raw.y), steady: scale(plan.steady.y) },
    ];
  }, [plan, width]);

  const n = plan.frames;
  const t0 = plan.times[0] ?? 0;
  const t1 = Math.max(t0 + 1e-3, plan.times[n - 1] ?? 1);
  const innerW = cw - PAD.left - PAD.right;
  const xAt = (t: number) => PAD.left + ((t - t0) / (t1 - t0)) * innerW;

  // The playhead follows the video while it plays.
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const t = video.current?.currentTime ?? 0;
      const x = xAt(Math.min(t1, Math.max(t0, t)));
      for (const line of playheads.current) {
        line?.setAttribute('x1', String(x));
        line?.setAttribute('x2', String(x));
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  });

  const indexAt = (clientX: number, el: Element) => {
    const r = el.getBoundingClientRect();
    const t = t0 + ((clientX - r.left - PAD.left) / innerW) * (t1 - t0);
    return plan.frameAt(Math.min(t1, Math.max(t0, t)));
  };
  const seek = (i: number) => {
    if (video.current) video.current.currentTime = plan.times[i];
  };
  const onKey = (e: KeyboardEvent) => {
    const step = Math.max(1, Math.round(n / 40));
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      setHover((h) => Math.min(n - 1, Math.max(0, (h ?? 0) + (e.key === 'ArrowRight' ? step : -step))));
    } else if (e.key === 'Enter' && hover !== null) seek(hover);
  };

  return (
    <div className="vt-stab-chart" ref={box}>
      <div className="vt-stab-legend" aria-hidden="true">
        <span>
          <i style={{ background: STEADY }} /> Steady (result)
        </span>
        <span>
          <i style={{ background: SHAKY }} /> Shaky (as filmed)
        </span>
      </div>
      {series.map((s, k) => (
        <Panel
          key={s.label}
          series={s}
          plan={plan}
          width={cw}
          xAt={xAt}
          hover={hover}
          last={k === series.length - 1}
          playhead={(el) => (playheads.current[k] = el)}
          onPointerMove={(e) => setHover(indexAt(e.clientX, e.currentTarget))}
          onPointerLeave={() => setHover(null)}
          onClick={(e) => seek(indexAt(e.clientX, e.currentTarget))}
          onKeyDown={onKey}
          onBlur={() => setHover(null)}
        />
      ))}
      <details className="vt-stab-table">
        <summary>Show the numbers</summary>
        <PathTable plan={plan} series={series} />
      </details>
    </div>
  );
}

function Panel({
  series,
  plan,
  width,
  xAt,
  hover,
  last,
  playhead,
  ...events
}: {
  series: Series;
  plan: Plan;
  width: number;
  xAt: (t: number) => number;
  hover: number | null;
  last: boolean;
  playhead: (el: SVGLineElement | null) => void;
  onPointerMove: (e: PointerEvent<SVGSVGElement>) => void;
  onPointerLeave: () => void;
  onClick: (e: PointerEvent<SVGSVGElement> | React.MouseEvent<SVGSVGElement>) => void;
  onKeyDown: (e: KeyboardEvent) => void;
  onBlur: () => void;
}) {
  const n = plan.frames;
  const { lo, hi, rawPath, steadyPath } = useMemo(() => {
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < n; i++) {
      lo = Math.min(lo, series.raw[i], series.steady[i]);
      hi = Math.max(hi, series.raw[i], series.steady[i]);
    }
    const pad = Math.max(2, (hi - lo) * 0.08);
    lo -= pad;
    hi += pad;
    const y = (v: number) => PAD.top + (1 - (v - lo) / (hi - lo)) * (HEIGHT - PAD.top - PAD.bottom);
    const buckets = Math.min(n, MAX_POINTS);
    let raw = '';
    let steady = '';
    for (let b = 0; b < buckets; b++) {
      const from = Math.floor((b * n) / buckets);
      const to = Math.max(from + 1, Math.floor(((b + 1) * n) / buckets));
      let mn = Infinity;
      let mx = -Infinity;
      let iMn = from;
      let iMx = from;
      for (let i = from; i < to; i++) {
        if (series.raw[i] < mn) [mn, iMn] = [series.raw[i], i];
        if (series.raw[i] > mx) [mx, iMx] = [series.raw[i], i];
      }
      const pts = iMn <= iMx ? [iMn, iMx] : [iMx, iMn];
      for (const i of iMn === iMx ? [iMn] : pts) raw += `${raw ? 'L' : 'M'}${xAt(plan.times[i]).toFixed(1)},${y(series.raw[i]).toFixed(1)}`;
      const m = (from + to - 1) >> 1;
      steady += `${steady ? 'L' : 'M'}${xAt(plan.times[m]).toFixed(1)},${y(series.steady[m]).toFixed(1)}`;
    }
    return { lo, hi, rawPath: raw, steadyPath: steady };
    // xAt depends only on the width and the plan.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [series, plan, width]);

  const y = (v: number) => PAD.top + (1 - (v - lo) / (hi - lo)) * (HEIGHT - PAD.top - PAD.bottom);
  const t0 = plan.times[0] ?? 0;
  const t1 = plan.times[n - 1] ?? 1;
  const timeTicks = ticks(t0, t1, Math.max(2, Math.floor(width / 110)), 1);
  const valueTicks = ticks(lo, hi, 3);

  // End labels name each line, nudged apart when they would overlap.
  let ys = y(series.steady[n - 1]);
  let yr = y(series.raw[n - 1]);
  if (Math.abs(ys - yr) < 13) {
    const mid = (ys + yr) / 2;
    const up = ys <= yr ? -1 : 1;
    ys = mid + up * 6.5;
    yr = mid - up * 6.5;
  }
  const xEnd = xAt(t1);
  const hx = hover !== null ? xAt(plan.times[hover]) : 0;

  return (
    <div className="vt-stab-panel">
      <div className="vt-stab-panel-title">{series.label}</div>
      <svg
        width={width}
        height={HEIGHT}
        role="img"
        tabIndex={0}
        aria-label={`${series.label} camera movement over time, shaky and steady. Use the arrow keys to read values, Enter to jump there.`}
        {...events}
      >
        {valueTicks.map((v) => (
          <g key={v}>
            <line x1={PAD.left} x2={width - PAD.right} y1={y(v)} y2={y(v)} className="vt-stab-grid" />
            <text x={PAD.left - 6} y={y(v)} className="vt-stab-tick" textAnchor="end" dominantBaseline="middle">
              {v}
            </text>
          </g>
        ))}
        {(last ? timeTicks : []).map((t) => (
          <text key={t} x={xAt(t)} y={HEIGHT - 5} className="vt-stab-tick" textAnchor="middle">
            {formatDuration(t)}
          </text>
        ))}
        <path d={rawPath} fill="none" stroke={SHAKY} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        <path d={steadyPath} fill="none" stroke={STEADY} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        <text x={xEnd + 6} y={ys} className="vt-stab-end" dominantBaseline="middle">
          Steady
        </text>
        <text x={xEnd + 6} y={yr} className="vt-stab-end" dominantBaseline="middle">
          Shaky
        </text>
        <line ref={playhead} y1={PAD.top} y2={HEIGHT - PAD.bottom} className="vt-stab-playhead" />
        {hover !== null && (
          <g pointerEvents="none">
            <line x1={hx} x2={hx} y1={PAD.top} y2={HEIGHT - PAD.bottom} className="vt-stab-cross" />
            <circle cx={hx} cy={y(series.raw[hover])} r={4} fill={SHAKY} className="vt-stab-dot" />
            <circle cx={hx} cy={y(series.steady[hover])} r={4} fill={STEADY} className="vt-stab-dot" />
          </g>
        )}
      </svg>
      {hover !== null && (
        <div className="vt-stab-tip" style={{ left: Math.min(width - 150, Math.max(0, hx + 10)) }} role="status">
          <div className="fl-dim">{formatTimePrecise(plan.times[hover])}</div>
          <div>
            <i style={{ background: STEADY }} />
            <strong>{px(series.steady[hover])}</strong> <span className="fl-dim">steady</span>
          </div>
          <div>
            <i style={{ background: SHAKY }} />
            <strong>{px(series.raw[hover])}</strong> <span className="fl-dim">shaky</span>
          </div>
        </div>
      )}
    </div>
  );
}

/** The same paths as numbers, twice a second. */
function PathTable({ plan, series }: { plan: Plan; series: Series[] }) {
  const rows = useMemo(() => {
    const n = plan.frames;
    const span = plan.times[n - 1] - plan.times[0];
    const step = Math.max(0.5, span / 240);
    const out: number[] = [];
    for (let t = plan.times[0]; t <= plan.times[n - 1] + 1e-9; t += step) out.push(plan.frameAt(t));
    return out;
  }, [plan]);
  return (
    <div className="vt-stab-table-wrap">
      <table>
        <thead>
          <tr>
            <th>Time</th>
            {series.map((s) => (
              <th key={s.label} colSpan={2}>
                {s.label}, shaky → steady
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((i) => (
            <tr key={i}>
              <td>{formatTimePrecise(plan.times[i])}</td>
              {series.map((s) => [<td key={`${s.label}r`}>{px(s.raw[i])}</td>, <td key={`${s.label}s`}>{px(s.steady[i])}</td>])}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

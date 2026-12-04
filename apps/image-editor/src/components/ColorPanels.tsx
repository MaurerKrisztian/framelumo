import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Segmented } from '@framelumo/ui';
import { CURVE_PRESETS, CURVES_DEFAULT, endMerge, IDENTITY_CURVE, isIdentityCurve, MAX_CURVE_POINTS, isNeutralMix, MIX_BANDS, MIX_DEFAULT, setCurves, setMix, type ColorMix, type CurveChannel, type CurvePoint, type Doc } from '../editor/doc';
import { curveTable } from '../editor/filters';
import { chain, invert, scale, translate } from '../editor/geometry';
import { renderBase } from '../editor/render';
import { Section, Slider } from './controls';

// ---------------------------------------------------------------------------
// Tone curve
// ---------------------------------------------------------------------------

const CHANNELS: { value: CurveChannel; label: string; color: string }[] = [
  { value: 'rgb', label: 'RGB', color: '#ffffff' },
  { value: 'r', label: 'Red', color: '#ff5a52' },
  { value: 'g', label: 'Green', color: '#3ddc6b' },
  { value: 'b', label: 'Blue', color: '#4a9dff' },
];


/** Histograms (luminance and per channel) of the edited picture, from a small render. */
function useHistogram(doc: Doc): Record<CurveChannel, Float32Array> | null {
  const [hist, setHist] = useState<Record<CurveChannel, Float32Array> | null>(null);
  // Everything except the curve itself, so dragging a point doesn't redo it.
  const deps = [doc.source, doc.geometry, doc.adjust, doc.filter, doc.mix, doc.masks, doc.cutout];
  useEffect(() => {
    const t = setTimeout(() => {
      try {
        const c = doc.geometry.crop;
        const s = Math.min(1, 200 / Math.max(c.w, c.h));
        const w = Math.max(1, Math.round(c.w * s));
        const h = Math.max(1, Math.round(c.h * s));
        const base = renderBase({ ...doc, curves: CURVES_DEFAULT }, w, h, invert(chain(scale(s), translate(-c.x, -c.y))));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
        ctx.drawImage(base, 0, 0);
        const d = ctx.getImageData(0, 0, w, h).data;
        const out = { rgb: new Float32Array(256), r: new Float32Array(256), g: new Float32Array(256), b: new Float32Array(256) };
        for (let i = 0; i < d.length; i += 4) {
          if (d[i + 3] < 128) continue;
          out.r[d[i]]++;
          out.g[d[i + 1]]++;
          out.b[d[i + 2]]++;
          out.rgb[Math.round(0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2])]++;
        }
        // Square-root scale, so a few huge bins don't flatten the rest.
        for (const k of ['rgb', 'r', 'g', 'b'] as const) {
          const a = out[k];
          let max = 0;
          for (let i = 0; i < 256; i++) max = Math.max(max, Math.sqrt(a[i]));
          for (let i = 0; i < 256; i++) a[i] = max ? Math.sqrt(a[i]) / max : 0;
        }
        setHist(out);
      } catch {
        setHist(null);
      }
    }, 180);
    return () => clearTimeout(t);
  }, deps); // the parts of the doc the histogram shows
  return hist;
}

export function CurvePanel({ doc }: { doc: Doc }) {
  const [channel, setChannel] = useState<CurveChannel>('rgb');
  const hist = useHistogram(doc);
  const points = doc.curves[channel];
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<{ index: number; key: string } | null>(null);
  const [active, setActive] = useState<number | null>(null);
  const color = CHANNELS.find((c) => c.value === channel)!.color;

  const path = useMemo(() => {
    const t = curveTable(points);
    let d = '';
    for (let x = 0; x < 256; x += 2) d += `${x ? 'L' : 'M'}${x} ${(255 - t[x] * 255).toFixed(1)}`;
    return `${d}L255 ${(255 - t[255] * 255).toFixed(1)}`;
  }, [points]);

  const histPath = useMemo(() => {
    const a = hist?.[channel];
    if (!a) return '';
    let d = 'M0 256';
    for (let x = 0; x < 256; x++) d += `L${x} ${(256 - a[x] * 200).toFixed(1)}`;
    return `${d}L255 256Z`;
  }, [hist, channel]);

  const set = (pts: CurvePoint[], merge?: string) => setCurves({ ...doc.curves, [channel]: pts }, merge);

  const toCurve = (e: { clientX: number; clientY: number }): [number, number] => {
    const r = svg.current!.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * 255, 255 - ((e.clientY - r.top) / r.height) * 255];
  };

  const onDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    e.preventDefault();
    const [x, y] = toCurve(e);
    const r = svg.current!.getBoundingClientRect();
    const tol = (12 / r.width) * 255;
    let index = points.findIndex(([px, py]) => Math.hypot(px - x, py - y) < tol);
    if (index < 0) {
      if (points.length >= MAX_CURVE_POINTS) return;
      const nx = Math.round(Math.min(254, Math.max(1, x)));
      if (points.some(([px]) => Math.abs(px - nx) < 3)) return;
      const t = curveTable(points);
      // Clicking near the curve adds a point on it; elsewhere, where the click was.
      const onCurve = Math.abs(t[nx] * 255 - y) < tol * 2;
      const ny = Math.round(Math.min(255, Math.max(0, onCurve ? t[nx] * 255 : y)));
      const next = [...points, [nx, ny] as CurvePoint].sort((a, b) => a[0] - b[0]);
      index = next.findIndex((p) => p[0] === nx);
      set(next);
    }
    svg.current!.setPointerCapture(e.pointerId);
    drag.current = { index, key: `curve:${channel}:${Date.now()}` };
    setActive(index);
  };

  const onMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const d = drag.current;
    if (!d) return;
    const [x, y] = toCurve(e);
    const pts = doc.curves[channel];
    const i = d.index;
    const last = pts.length - 1;
    // Middle points dragged far off the box are removed.
    if (i > 0 && i < last && (y < -28 || y > 283)) {
      set(pts.filter((_, j) => j !== i), d.key);
      drag.current = null;
      setActive(null);
      return;
    }
    const lo = i === 0 ? 0 : pts[i - 1][0] + 2;
    const hi = i === last ? 255 : pts[i + 1][0] - 2;
    const nx = Math.round(Math.min(hi, Math.max(lo, x)));
    const ny = Math.round(Math.min(255, Math.max(0, y)));
    set(pts.map((p, j) => (j === i ? [nx, ny] : p)), d.key);
  };

  const onUp = () => {
    drag.current = null;
    setActive(null);
    endMerge();
  };

  const onDouble = (e: React.MouseEvent<SVGSVGElement>) => {
    const [x, y] = toCurve(e);
    const r = svg.current!.getBoundingClientRect();
    const tol = (12 / r.width) * 255;
    const i = points.findIndex(([px, py]) => Math.hypot(px - x, py - y) < tol);
    if (i > 0 && i < points.length - 1) set(points.filter((_, j) => j !== i));
  };

  const changed = (c: CurveChannel) => !isIdentityCurve(doc.curves[c]);

  return (
    <>
      <Section
        title="Tone curve"
        aside={
          changed('rgb') || changed('r') || changed('g') || changed('b') ? (
            <button type="button" className="ie-link" onClick={() => setCurves(CURVES_DEFAULT)}>
              Reset all
            </button>
          ) : null
        }
      >
        <div className="ie-curve-channels" role="radiogroup" aria-label="Curve channel">
          {CHANNELS.map((c) => (
            <button key={c.value} type="button" role="radio" aria-checked={channel === c.value} className="ie-curve-channel" onClick={() => setChannel(c.value)}>
              <span className="ie-dot" style={{ background: c.color }} />
              {c.label}
              {changed(c.value) && <span className="ie-changed-dot" aria-label="changed" />}
            </button>
          ))}
        </div>
        <svg
          ref={svg}
          className="ie-curve"
          viewBox="-6 -6 267 267"
          role="img"
          aria-label={`${CHANNELS.find((c) => c.value === channel)!.label} tone curve. Click to add a point, drag to move it, double-click or drag it out to remove it.`}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          onDoubleClick={onDouble}
        >
          <rect x={0} y={0} width={255} height={255} className="ie-curve-bg" />
          {histPath && <path d={histPath} className="ie-curve-hist" style={{ fill: channel === 'rgb' ? undefined : color }} />}
          {[64, 128, 192].map((v) => (
            <g key={v} className="ie-curve-grid">
              <line x1={v} y1={0} x2={v} y2={255} />
              <line x1={0} y1={v} x2={255} y2={v} />
            </g>
          ))}
          <line x1={0} y1={255} x2={255} y2={0} className="ie-curve-base" />
          <path d={path} className="ie-curve-line" style={{ stroke: color }} />
          {points.map(([x, y], i) => (
            <circle key={i} cx={x} cy={255 - y} r={active === i ? 6 : 4.5} className={`ie-curve-pt${active === i ? ' is-on' : ''}`} />
          ))}
        </svg>
        <p className="ie-note">Click the curve to add a point and drag it: up brightens, down darkens. Double-click a point to remove it.</p>
        {channel === 'rgb' && (
          <div className="ie-chips">
            {CURVE_PRESETS.map((p) => (
              <button key={p.id} type="button" className="ie-chip" onClick={() => set(p.points)}>
                {p.label}
              </button>
            ))}
          </div>
        )}
        {channel !== 'rgb' && !isIdentityCurve(points) && (
          <button type="button" className="ie-link" onClick={() => set(IDENTITY_CURVE)}>
            Reset the {CHANNELS.find((c) => c.value === channel)!.label.toLowerCase()} curve
          </button>
        )}
      </Section>
    </>
  );
}

// ---------------------------------------------------------------------------
// Colour mixer
// ---------------------------------------------------------------------------

type MixProp = keyof ColorMix;

export function MixerPanel({ doc }: { doc: Doc }) {
  const [prop, setProp] = useState<MixProp>('sat');
  const mix = doc.mix;
  const update = (i: number, v: number, merge?: string) => setMix({ ...mix, [prop]: mix[prop].map((x, j) => (j === i ? v : x)) }, merge);
  return (
    <Section
      title="Colour mixer"
      aside={
        !isNeutralMix(mix) ? (
          <button type="button" className="ie-link" onClick={() => setMix(MIX_DEFAULT)}>
            Reset all
          </button>
        ) : null
      }
    >
      <Segmented<MixProp>
        label="Change"
        value={prop}
        onChange={setProp}
        options={[
          { value: 'hue', label: 'Hue' },
          { value: 'sat', label: 'Saturation' },
          { value: 'lum', label: 'Luminance' },
        ]}
      />
      <p className="ie-note">{prop === 'hue' ? 'Shift each colour towards its neighbours: greener leaves, a bluer sky, warmer skin.' : prop === 'sat' ? 'Make one colour stronger or calmer without touching the others.' : 'Make one colour lighter or darker: a deep blue sky, glowing autumn leaves.'}</p>
      {MIX_BANDS.map((b, i) => (
        <Slider
          key={b.id}
          label={
            <>
              <span className="ie-dot" style={{ background: b.color }} /> {b.label}
            </>
          }
          accent={b.color}
          value={mix[prop][i]}
          min={-100}
          max={100}
          onChange={(v) => update(i, v, `mix:${prop}:${i}`)}
          onReset={() => update(i, 0)}
        />
      ))}
    </Section>
  );
}

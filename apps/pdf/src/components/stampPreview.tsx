/** On-screen previews of watermarks and page numbers, laid out exactly as engine/stamp.ts draws them. */
import { useEffect, useState } from 'react';
import type { FontSpec } from '../engine/fonts';
import type { Spot } from '../engine/stamp';
import { cssFamily, loadFontFace } from '../lib/fonts';

let ctx: CanvasRenderingContext2D | null = null;

export const cssFont = (spec: FontSpec, size: number) => `${spec.italic ? 'italic ' : ''}${spec.bold ? '700' : '400'} ${size}px ${cssFamily(spec.family)}, sans-serif`;

/** Width of a line of text in points, with the same font the PDF gets. */
export function textWidth(text: string, spec: FontSpec, size: number): number {
  ctx ??= document.createElement('canvas').getContext('2d');
  if (!ctx) return text.length * size * 0.55;
  ctx.font = cssFont(spec, size);
  return ctx.measureText(text).width;
}

/** Re-renders once the font face of `spec` has loaded (so measurements are right). */
export function useFontFace(spec: FontSpec): boolean {
  const [ready, setReady] = useState(0);
  useEffect(() => {
    let alive = true;
    void loadFontFace(spec).then(() => alive && setReady((n) => n + 1), () => undefined);
    return () => {
      alive = false;
    };
  }, [spec.family, spec.bold, spec.italic]); // eslint-disable-line react-hooks/exhaustive-deps
  return ready > 0;
}

/** Centre of a w×h box turned `angle` degrees, placed at `spot` inside a pw×ph page (view space, y down). */
export function spotCenter(spot: Spot, pw: number, ph: number, w: number, h: number, angle: number, margin: number): [number, number] {
  const r = (angle * Math.PI) / 180;
  const bw = Math.abs(w * Math.cos(r)) + Math.abs(h * Math.sin(r));
  const bh = Math.abs(w * Math.sin(r)) + Math.abs(h * Math.cos(r));
  const [v, hz] = spot === 'center' ? ['middle', 'center'] : spot.split('-');
  const cx = hz === 'left' ? margin + bw / 2 : hz === 'right' ? pw - margin - bw / 2 : pw / 2;
  const cy = v === 'top' ? margin + bh / 2 : v === 'bottom' ? ph - margin - bh / 2 : ph / 2;
  return [cx, cy];
}

/** Lines of text centred on (cx, cy), turned counter-clockwise by `angle`, in SVG. */
export function SvgLines({ lines, cx, cy, size, spec, color, opacity, angle, w }: { lines: string[]; cx: number; cy: number; size: number; spec: FontSpec; color: string; opacity: number; angle: number; w: number }) {
  const lh = size * 1.15;
  const h = lines.length * lh;
  return (
    <g transform={`translate(${cx} ${cy}) rotate(${-angle})`} opacity={opacity} fill={color} style={{ font: cssFont(spec, size) }}>
      {lines.map((line, i) => (
        <text key={i} x={0} y={-h / 2 + (i + 1) * lh - (lh - size) / 2 - size * 0.22} textAnchor="middle" xmlSpace="preserve">
          {line}
        </text>
      ))}
      {/* Keeps the box size for the outline when there is no text yet. */}
      <rect x={-w / 2} y={-h / 2} width={w} height={h} fill="none" />
    </g>
  );
}

/** A 3×3 grid of buttons for choosing where on the page. */
export function SpotPicker({ value, onChange, spots, label, extra }: { value: Spot | 'tile'; onChange: (s: Spot) => void; spots?: Spot[]; label: string; extra?: React.ReactNode }) {
  const all: Spot[] = ['top-left', 'top-center', 'top-right', 'middle-left', 'center', 'middle-right', 'bottom-left', 'bottom-center', 'bottom-right'];
  return (
    <div className="pd-spots-wrap">
      <div className="pd-spots" role="radiogroup" aria-label={label}>
        {all.map((s) => {
          const allowed = !spots || spots.includes(s);
          return (
            <button
              key={s}
              type="button"
              role="radio"
              aria-checked={value === s}
              aria-label={s.replace('-', ' ')}
              title={s.replace('-', ' ')}
              disabled={!allowed}
              className="pd-spot"
              onClick={() => onChange(s)}
            >
              <span />
            </button>
          );
        })}
      </div>
      {extra}
    </div>
  );
}

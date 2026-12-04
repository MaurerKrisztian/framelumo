import { useId, type CSSProperties, type ReactNode } from 'react';
import { Pipette } from 'lucide-react';
import { SWATCHES } from '../editor/options';

/** A labelled slider; bipolar sliders fill from the middle. Double-click the label to reset. */
export function Slider({
  label,
  value,
  min,
  max,
  step = 1,
  onChange,
  onReset,
  format,
  hint,
  disabled,
  accent,
}: {
  label: ReactNode;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
  onReset?: () => void;
  format?: (v: number) => string;
  hint?: string;
  disabled?: boolean;
  /** Colour of the filled track (e.g. the colour range a mixer slider changes). */
  accent?: string;
}) {
  const id = useId();
  const bipolar = min < 0 && max > 0;
  const pct = (v: number) => ((v - min) / (max - min)) * 100;
  const from = bipolar ? Math.min(pct(0), pct(value)) : 0;
  const to = bipolar ? Math.max(pct(0), pct(value)) : pct(value);
  const shown = format ? format(value) : `${value > 0 && bipolar ? '+' : ''}${Math.round(value * 100) / 100}`;
  return (
    <div className={`ie-slider${disabled ? ' is-disabled' : ''}`} title={hint} style={accent ? ({ '--accent': accent } as CSSProperties) : undefined}>
      <label htmlFor={id} className="ie-slider-label" onDoubleClick={onReset} title={onReset ? `${hint ? `${hint}. ` : ''}Double-click to reset` : hint}>
        <span>{label}</span>
        <span className={`ie-slider-value${value !== 0 && bipolar ? ' is-changed' : ''}`}>{shown}</span>
      </label>
      <input
        id={id}
        type="range"
        className="ie-range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        style={{ '--from': `${from}%`, '--to': `${to}%` } as CSSProperties}
        onChange={(e) => onChange(Number(e.target.value))}
        onDoubleClick={onReset}
      />
    </div>
  );
}

/** Colour swatches plus a picker. */
export function ColorPicker({ value, onChange, allowNone, label }: { value: string | null; onChange: (v: string | null) => void; allowNone?: boolean; label: string }) {
  return (
    <div className="ie-colors" role="group" aria-label={label}>
      {allowNone && <button type="button" className={`ie-swatch ie-swatch-none${value === null ? ' is-on' : ''}`} title="None" aria-label="None" onClick={() => onChange(null)} />}
      {SWATCHES.map((c) => (
        <button key={c} type="button" className={`ie-swatch${value?.toLowerCase() === c ? ' is-on' : ''}`} style={{ background: c }} title={c} aria-label={c} onClick={() => onChange(c)} />
      ))}
      <label className={`ie-swatch ie-swatch-pick${value && !SWATCHES.includes(value.toLowerCase()) ? ' is-on' : ''}`} title="Pick any colour" style={value && !SWATCHES.includes(value.toLowerCase()) ? { background: value } : undefined}>
        <Pipette aria-hidden="true" />
        <input type="color" value={value && /^#[0-9a-f]{6}$/i.test(value) ? value : '#ffffff'} onChange={(e) => onChange(e.target.value)} aria-label={`${label}: pick any colour`} />
      </label>
    </div>
  );
}

/** A heading inside a panel. */
export function Section({ title, children, aside }: { title: ReactNode; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="ie-section">
      <div className="ie-section-head">
        <h3>{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

/** A grid of icon tiles that work like radio buttons. */
export function TileGroup<T extends string>({ value, onChange, options, label, columns = 4 }: { value: T; onChange: (v: T) => void; options: { value: T; label: string; icon: ReactNode }[]; label: string; columns?: number }) {
  return (
    <div className="ie-tiles" role="radiogroup" aria-label={label} style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={o.value === value} className="ie-tile" onClick={() => onChange(o.value)} title={o.label}>
          {o.icon}
          <span>{o.label}</span>
        </button>
      ))}
    </div>
  );
}

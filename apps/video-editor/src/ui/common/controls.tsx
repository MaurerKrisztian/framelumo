import { ChevronDown, Diamond, X } from 'lucide-react';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';

export function cls(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}

// ---------------------------------------------------------------------------

export function IconButton(props: {
  icon: ReactNode;
  title: string;
  onClick?: (e: React.MouseEvent) => void;
  active?: boolean;
  disabled?: boolean;
  size?: 'normal' | 'small' | 'tiny';
  className?: string;
}) {
  return (
    <button
      type="button"
      className={cls('icon-btn', props.active && 'active', props.size && props.size !== 'normal' && props.size, props.className)}
      title={props.title}
      aria-label={props.title}
      aria-pressed={props.active}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      {props.icon}
    </button>
  );
}

// ---------------------------------------------------------------------------

export function Toggle(props: { value: boolean; onChange: (v: boolean) => void; title?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={props.value}
      title={props.title}
      className={cls('toggle', props.value && 'on')}
      onClick={() => props.onChange(!props.value)}
    />
  );
}

export function Segmented<T extends string | number>(props: {
  value: T;
  options: { value: T; label: ReactNode; title?: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="segmented" role="radiogroup">
      {props.options.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          role="radio"
          aria-checked={o.value === props.value}
          title={o.title}
          className={cls(o.value === props.value && 'on')}
          onClick={() => props.onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------

export interface SliderProps {
  label: ReactNode;
  value: number;
  min: number;
  max: number;
  step?: number;
  /** Value restored on double-click. */
  defaultValue?: number;
  onChange: (v: number) => void;
  format?: (v: number) => string;
  /** Converts the typed text back into a value. */
  parse?: (s: string) => number;
  centered?: boolean;
  keyframe?: ReactNode;
  disabled?: boolean;
}

export function Slider(p: SliderProps) {
  const [text, setText] = useState<string | null>(null);
  const step = p.step ?? (p.max - p.min) / 200;
  const pct = ((Math.min(p.max, Math.max(p.min, p.value)) - p.min) / (p.max - p.min)) * 100;
  const fmt = p.format ?? ((v: number) => (Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(2)));
  return (
    <div className="field">
      <span className="field-label" title={typeof p.label === 'string' ? p.label : undefined}>
        {p.keyframe}
        {p.label}
      </span>
      <input
        className={cls('range', p.centered && 'centered')}
        type="range"
        min={p.min}
        max={p.max}
        step={step}
        value={p.value}
        disabled={p.disabled}
        style={{ ['--pct' as string]: `${pct}%` }}
        onChange={(e) => p.onChange(Number(e.target.value))}
        onDoubleClick={() => p.defaultValue !== undefined && p.onChange(p.defaultValue)}
        aria-label={typeof p.label === 'string' ? p.label : undefined}
      />
      <input
        className="field-value"
        value={text ?? fmt(p.value)}
        onFocus={(e) => {
          setText(fmt(p.value));
          requestAnimationFrame(() => e.target.select());
        }}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          if (text !== null) {
            const v = p.parse ? p.parse(text) : parseFloat(text);
            if (isFinite(v)) p.onChange(Math.min(p.max * 10, Math.max(p.min * 10, v)));
          }
          setText(null);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          if (e.key === 'Escape') {
            setText(null);
            (e.target as HTMLInputElement).blur();
          }
          e.stopPropagation();
        }}
        aria-label={`${typeof p.label === 'string' ? p.label : 'value'} value`}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------

/** Number input whose label can be dragged horizontally to scrub the value. */
export function NumberField(p: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  step?: number;
  min?: number;
  max?: number;
  precision?: number;
  suffix?: string;
  title?: string;
}) {
  const [text, setText] = useState<string | null>(null);
  const precision = p.precision ?? 2;
  const clamp = (v: number) => Math.min(p.max ?? Infinity, Math.max(p.min ?? -Infinity, v));
  const drag = useRef<{ x: number; v: number } | null>(null);
  return (
    <div className="num-field" title={p.title}>
      <label
        onPointerDown={(e) => {
          drag.current = { x: e.clientX, v: p.value };
          (e.target as HTMLElement).setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (!drag.current) return;
          const dx = e.clientX - drag.current.x;
          const step = (p.step ?? 1) * (e.shiftKey ? 10 : e.altKey ? 0.1 : 1);
          p.onChange(clamp(Number((drag.current.v + dx * step).toFixed(precision + 2))));
        }}
        onPointerUp={() => (drag.current = null)}
      >
        {p.label}
      </label>
      <input
        inputMode="decimal"
        value={text ?? `${p.value.toFixed(precision)}${p.suffix ?? ''}`}
        onFocus={(e) => {
          setText(p.value.toFixed(precision));
          requestAnimationFrame(() => e.target.select());
        }}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          if (text !== null) {
            const v = parseFloat(text);
            if (isFinite(v)) p.onChange(clamp(v));
          }
          setText(null);
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            const step = (p.step ?? 1) * (e.shiftKey ? 10 : 1) * (e.key === 'ArrowUp' ? 1 : -1);
            p.onChange(clamp(p.value + step));
            setText(null);
          }
        }}
        aria-label={p.label}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------

export function ColorField(p: { value: string; onChange: (v: string) => void; title?: string }) {
  return (
    <input
      type="color"
      className="color-input"
      value={normalizeHex(p.value)}
      title={p.title}
      aria-label={p.title ?? 'Color'}
      onChange={(e) => p.onChange(e.target.value)}
    />
  );
}

function normalizeHex(v: string): string {
  if (/^#[0-9a-f]{6}$/i.test(v)) return v;
  if (/^#[0-9a-f]{3}$/i.test(v)) return `#${v[1]}${v[1]}${v[2]}${v[2]}${v[3]}${v[3]}`;
  return '#000000';
}

// ---------------------------------------------------------------------------

const sectionState = new Map<string, boolean>();

export function Section(p: { id: string; title: ReactNode; children: ReactNode; actions?: ReactNode; defaultOpen?: boolean; modified?: boolean }) {
  const [open, setOpen] = useState(() => sectionState.get(p.id) ?? p.defaultOpen ?? true);
  return (
    <div className={cls('section', !open && 'closed')}>
      <div
        className="section-head"
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={() => {
          sectionState.set(p.id, !open);
          setOpen(!open);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            sectionState.set(p.id, !open);
            setOpen(!open);
          }
        }}
      >
        <ChevronDown size={14} className="chev" />
        {p.title}
        {p.modified && <span className="dot-mod" title="Modified" />}
        <div className="actions" onClick={(e) => e.stopPropagation()}>
          {p.actions}
        </div>
      </div>
      <div className="section-body">{p.children}</div>
    </div>
  );
}

// ---------------------------------------------------------------------------

export function KeyframeButton(p: { has: boolean; on: boolean; onClick: () => void; title?: string }) {
  return (
    <button
      type="button"
      className={cls('kf-btn', p.has && 'has', p.on && 'on')}
      title={p.title ?? (p.on ? 'Remove keyframe' : 'Add keyframe at playhead')}
      onClick={(e) => {
        e.stopPropagation();
        p.onClick();
      }}
    >
      <Diamond size={11} />
    </button>
  );
}

// ---------------------------------------------------------------------------

export function Modal(p: { title: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; width?: number; icon?: ReactNode }) {
  const titleId = useId();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        p.onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [p.onClose]);
  return (
    <div
      className="modal-backdrop"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) p.onClose();
      }}
    >
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby={titleId} style={p.width ? { width: `min(${p.width}px, 100%)` } : undefined}>
        <div className="modal-head">
          {p.icon}
          <h3 id={titleId}>{p.title}</h3>
          <IconButton icon={<X size={16} />} title="Close" onClick={p.onClose} />
        </div>
        <div className="modal-body">{p.children}</div>
        {p.footer && <div className="modal-foot">{p.footer}</div>}
      </div>
    </div>
  );
}

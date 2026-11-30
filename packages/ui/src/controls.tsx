import { useId, useRef, type ButtonHTMLAttributes, type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { AlertTriangle, CheckCircle2, Info, XCircle } from 'lucide-react';

const cx = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(' ');

// ---------------------------------------------------------------------------
// Button
// ---------------------------------------------------------------------------

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'default';
  size?: 'sm' | 'md' | 'lg';
  icon?: ReactNode;
  /** Icon-only button; `title` (or aria-label) becomes its accessible name. */
  iconOnly?: boolean;
  block?: boolean;
  loading?: boolean;
}

export function Button({ variant = 'default', size = 'md', icon, iconOnly, block, loading, className, children, type, disabled, ...rest }: ButtonProps) {
  return (
    <button
      type={type ?? 'button'}
      className={cx(
        'fl-btn',
        variant !== 'default' && `fl-btn-${variant}`,
        size !== 'md' && `fl-btn-${size}`,
        iconOnly && 'fl-btn-icon',
        block && 'fl-btn-block',
        className,
      )}
      aria-label={iconOnly ? (rest['aria-label'] ?? rest.title) : rest['aria-label']}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading ? <span className="fl-spinner" aria-hidden="true" /> : icon}
      {!iconOnly && children}
    </button>
  );
}

// ---------------------------------------------------------------------------
// Field
// ---------------------------------------------------------------------------

export function Field({ label, aside, hint, children, htmlFor }: { label: ReactNode; aside?: ReactNode; hint?: ReactNode; children: ReactNode; htmlFor?: string }) {
  return (
    <div className="fl-field">
      <label className="fl-label" htmlFor={htmlFor}>
        <span>{label}</span>
        {aside !== undefined && <span className="fl-label-aside">{aside}</span>}
      </label>
      {children}
      {hint && <div className="fl-hint">{hint}</div>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Segmented control and choice tiles (accessible radio groups)
// ---------------------------------------------------------------------------

export interface Option<T> {
  value: T;
  label: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  badge?: ReactNode;
  disabled?: boolean;
  title?: string;
}

/** Arrow-key navigation shared by radio groups. */
function radioKeys<T>(e: KeyboardEvent, options: Option<T>[], value: T, onChange: (v: T) => void) {
  const enabled = options.filter((o) => !o.disabled);
  const i = enabled.findIndex((o) => o.value === value);
  let next = -1;
  if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (i + 1) % enabled.length;
  else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = (i - 1 + enabled.length) % enabled.length;
  else if (e.key === 'Home') next = 0;
  else if (e.key === 'End') next = enabled.length - 1;
  if (next < 0) return;
  e.preventDefault();
  onChange(enabled[next].value);
  const group = e.currentTarget as HTMLElement;
  requestAnimationFrame(() => group.querySelector<HTMLElement>('[aria-checked="true"]')?.focus());
}

export function Segmented<T extends string | number>({
  options,
  value,
  onChange,
  label,
  disabled,
}: {
  options: Option<T>[];
  value: T;
  onChange: (v: T) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <div className="fl-seg" role="radiogroup" aria-label={label} onKeyDown={(e) => radioKeys(e, options, value, onChange)}>
      {options.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          role="radio"
          className="fl-seg-btn"
          aria-checked={o.value === value}
          tabIndex={o.value === value ? 0 : -1}
          disabled={disabled || o.disabled}
          title={o.title}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Choices<T extends string | number>({
  options,
  value,
  onChange,
  label,
  columns,
}: {
  options: Option<T>[];
  value: T;
  onChange: (v: T) => void;
  label: string;
  /** Minimum tile width in px (default 150). */
  columns?: number;
}) {
  return (
    <div
      className="fl-choices"
      role="radiogroup"
      aria-label={label}
      style={columns ? ({ gridTemplateColumns: `repeat(auto-fill, minmax(${columns}px, 1fr))` } as CSSProperties) : undefined}
      onKeyDown={(e) => radioKeys(e, options, value, onChange)}
    >
      {options.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          role="radio"
          className="fl-choice"
          aria-checked={o.value === value}
          tabIndex={o.value === value ? 0 : -1}
          disabled={o.disabled}
          title={o.title}
          onClick={() => onChange(o.value)}
        >
          <span className="fl-choice-title">
            {o.icon}
            {o.label}
          </span>
          {o.description && <span className="fl-choice-desc">{o.description}</span>}
          {o.badge && <span className="fl-choice-badge">{o.badge}</span>}
        </button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Select, switch, range
// ---------------------------------------------------------------------------

export function Select<T extends string | number>({
  options,
  value,
  onChange,
  id,
  disabled,
  label,
}: {
  options: { value: T; label: string; disabled?: boolean }[];
  value: T;
  onChange: (v: T) => void;
  id?: string;
  disabled?: boolean;
  /** Accessible name when the select isn't inside a labelled Field. */
  label?: string;
}) {
  return (
    <select
      id={id}
      className="fl-select"
      value={String(value)}
      disabled={disabled}
      aria-label={label}
      onChange={(e) => {
        const o = options.find((x) => String(x.value) === e.target.value);
        if (o) onChange(o.value);
      }}
    >
      {options.map((o) => (
        <option key={String(o.value)} value={String(o.value)} disabled={o.disabled}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

export function Switch({
  checked,
  onChange,
  label,
  hint,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: ReactNode;
  hint?: ReactNode;
  disabled?: boolean;
}) {
  return (
    <label className="fl-switch" style={disabled ? { cursor: 'not-allowed' } : undefined}>
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="fl-switch-track" aria-hidden="true" />
      <span className="fl-switch-text">
        <span className="fl-switch-label">{label}</span>
        {hint && <span className="fl-switch-hint">{hint}</span>}
      </span>
    </label>
  );
}

export function Range({
  value,
  min,
  max,
  step = 1,
  onChange,
  label,
  id,
  disabled,
}: {
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
  label?: string;
  id?: string;
  disabled?: boolean;
}) {
  const fill = max > min ? ((value - min) / (max - min)) * 100 : 0;
  return (
    <input
      id={id}
      className="fl-range"
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      disabled={disabled}
      aria-label={label}
      style={{ '--fill': `${fill}%` } as CSSProperties}
      onChange={(e) => onChange(Number(e.target.value))}
    />
  );
}

// ---------------------------------------------------------------------------
// Trim slider: two handles on a timeline, drag the selection to move it, click to seek.
// ---------------------------------------------------------------------------

export interface TrimSliderProps {
  duration: number;
  start: number;
  end: number;
  onChange: (start: number, end: number) => void;
  /** Current playback position, drawn as a thin line. */
  playhead?: number;
  onSeek?: (t: number) => void;
  /** Shortest allowed selection, in seconds. */
  minLength?: number;
  formatTime?: (t: number) => string;
}

export function TrimSlider({ duration, start, end, onChange, playhead, onSeek, minLength = 0.1, formatTime = (t) => t.toFixed(1) }: TrimSliderProps) {
  const rail = useRef<HTMLDivElement>(null);
  const pct = (t: number) => `${duration > 0 ? (t / duration) * 100 : 0}%`;
  const timeAt = (clientX: number) => {
    const r = rail.current!.getBoundingClientRect();
    return Math.min(duration, Math.max(0, ((clientX - r.left) / Math.max(1, r.width)) * duration));
  };

  const drag = (kind: 'start' | 'end' | 'move', e: ReactPointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const t0 = timeAt(e.clientX);
    const s0 = start;
    const e0 = end;
    const move = (ev: PointerEvent) => {
      const t = timeAt(ev.clientX);
      if (kind === 'start') {
        const s = Math.min(t, e0 - minLength);
        onChange(Math.max(0, s), e0);
        onSeek?.(Math.max(0, s));
      } else if (kind === 'end') {
        const en = Math.max(t, s0 + minLength);
        onChange(s0, Math.min(duration, en));
        onSeek?.(Math.min(duration, en));
      } else {
        const len = e0 - s0;
        const s = Math.min(duration - len, Math.max(0, s0 + (t - t0)));
        onChange(s, s + len);
        onSeek?.(s);
      }
    };
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };

  const keys = (which: 'start' | 'end') => (e: KeyboardEvent) => {
    const step = e.shiftKey ? 1 : 0.1;
    let delta = 0;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') delta = -step;
    else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') delta = step;
    else if (e.key === 'Home') delta = -duration;
    else if (e.key === 'End') delta = duration;
    else return;
    e.preventDefault();
    if (which === 'start') {
      const s = Math.min(Math.max(0, start + delta), end - minLength);
      onChange(s, end);
      onSeek?.(s);
    } else {
      const en = Math.max(Math.min(duration, end + delta), start + minLength);
      onChange(start, en);
      onSeek?.(en);
    }
  };

  return (
    <div className="fl-trim" ref={rail} onPointerDown={(e) => onSeek?.(timeAt(e.clientX))}>
      <div className="fl-trim-rail" />
      <div className="fl-trim-sel" style={{ left: pct(start), width: `calc(${pct(end)} - ${pct(start)})` }} onPointerDown={(e) => drag('move', e)} />
      {playhead !== undefined && <div className="fl-trim-head" style={{ left: pct(Math.min(duration, Math.max(0, playhead))) }} />}
      <button
        type="button"
        className="fl-trim-handle"
        style={{ left: pct(start) }}
        role="slider"
        aria-label="Start"
        aria-valuemin={0}
        aria-valuemax={duration}
        aria-valuenow={start}
        aria-valuetext={formatTime(start)}
        onPointerDown={(e) => drag('start', e)}
        onKeyDown={keys('start')}
      />
      <button
        type="button"
        className="fl-trim-handle"
        style={{ left: pct(end) }}
        role="slider"
        aria-label="End"
        aria-valuemin={0}
        aria-valuemax={duration}
        aria-valuenow={end}
        aria-valuetext={formatTime(end)}
        onPointerDown={(e) => drag('end', e)}
        onKeyDown={keys('end')}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Progress, notices, badges
// ---------------------------------------------------------------------------

export function ProgressBar({ value, label }: { value: number | null; label?: string }) {
  const indeterminate = value === null || !isFinite(value);
  const v = indeterminate ? 0 : Math.min(1, Math.max(0, value));
  return (
    <div
      className={cx('fl-progress', indeterminate && 'is-indeterminate')}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={indeterminate ? undefined : Math.round(v * 100)}
    >
      <div className="fl-progress-bar" style={{ width: `${v * 100}%` }} />
    </div>
  );
}

export function Spinner({ label }: { label?: string }) {
  return <span className="fl-spinner" role={label ? 'status' : undefined} aria-label={label} />;
}

const NOTICE_ICON = { info: Info, warn: AlertTriangle, error: XCircle, success: CheckCircle2 };

export function Notice({ tone = 'info', title, children, action }: { tone?: 'info' | 'warn' | 'error' | 'success'; title?: ReactNode; children?: ReactNode; action?: ReactNode }) {
  const Icon = NOTICE_ICON[tone];
  return (
    <div className={cx('fl-notice', tone !== 'info' && `fl-notice-${tone}`)} role={tone === 'error' ? 'alert' : undefined}>
      <Icon aria-hidden="true" />
      <div className="fl-notice-body">
        {title && <strong>{title}</strong>}
        {children && <div>{children}</div>}
        {action && <div style={{ marginTop: 6 }}>{action}</div>}
      </div>
    </div>
  );
}

export function Badge({ tone, children, title }: { tone?: 'accent' | 'success' | 'warn' | 'danger'; children: ReactNode; title?: string }) {
  return (
    <span className={cx('fl-badge', tone && `fl-badge-${tone}`)} title={title}>
      {children}
    </span>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="fl-kbd">{children}</kbd>;
}

/** A level meter (0..1), e.g. for a microphone. */
export function Meter({ value, label }: { value: number; label?: string }) {
  const id = useId();
  const v = Math.min(1, Math.max(0, value));
  return (
    <div className="fl-meter" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={1} aria-valuenow={v} id={id}>
      <div style={{ width: `${v * 100}%`, '--meter-full': `${v > 0 ? 100 / v : 100}%` } as CSSProperties} />
    </div>
  );
}

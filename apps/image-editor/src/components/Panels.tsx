import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowDown,
  ArrowUp,
  BringToFront,
  Brush,
  CaseUpper,
  Circle,
  Copy,
  Eraser,
  Eye,
  EyeOff,
  FlipHorizontal2,
  FlipVertical2,
  Heart,
  Highlighter,
  Image as ImageIcon,
  ImagePlus,
  Italic,
  Lock,
  LockOpen,
  MessageSquare,
  Minus,
  MoveUpRight,
  PenLine,
  Plus,
  RotateCcw,
  RotateCcwSquare,
  RotateCwSquare,
  ScanFace,
  SendToBack,
  Shapes,
  Smile,
  Square,
  Star,
  TextAlignCenter,
  TextAlignEnd,
  TextAlignStart,
  Trash2,
  Triangle,
  Type,
  Wand2,
} from 'lucide-react';
import { Button, Segmented, Select, usePersistentState } from '@framelumo/ui';
import {
  ADJUST_DEFAULTS,
  ADJUST_SPECS,
  arrangeLayer,
  BLEND_MODES,
  cropToAspect,
  duplicateLayer,
  flip,
  imageSize,
  isNeutral,
  isNeutralCurves,
  isNeutralMix,
  removeLayer,
  resetGeometry,
  rotate90,
  select,
  setAdjust,
  setAngle,
  setFilter,
  updateLayer,
  type AdjustSpec,
  type BlendMode,
  type BrushKind,
  type Doc,
  type Layer,
  type RedactLayer,
  type ShapeKind,
  type ShapeLayer,
  type TextLayer,
} from '../editor/doc';
import { FILTERS } from '../editor/filters';
import { FONTS, fontInfo, loadFont } from '../editor/fonts';
import { chain, invert, scale, translate, type Rect } from '../editor/geometry';
import { layoutText } from '../editor/layers';
import { toolUnit, type ToolOptions } from '../editor/options';
import { renderBase } from '../editor/render';
import { ColorPicker, Section, Slider, TileGroup } from './controls';
import { TEXT_PRESETS, type TextStyle } from '../editor/text-styles';

/** The tone curve and colour mixer load when their tab is first opened. */
const CurvePanel = lazy(() => import('./ColorPanels').then((m) => ({ default: m.CurvePanel })));
const MixerPanel = lazy(() => import('./ColorPanels').then((m) => ({ default: m.MixerPanel })));

type SetOptions = (fn: (o: ToolOptions) => ToolOptions) => void;

// ---------------------------------------------------------------------------
// Crop & rotate
// ---------------------------------------------------------------------------

const ASPECTS: { label: string; value: number | 'original' | null }[] = [
  { label: 'Free', value: null },
  { label: 'Original', value: 'original' },
  { label: '1:1', value: 1 },
  { label: '4:5', value: 4 / 5 },
  { label: '9:16', value: 9 / 16 },
  { label: '16:9', value: 16 / 9 },
  { label: '3:2', value: 3 / 2 },
  { label: '2:3', value: 2 / 3 },
  { label: '4:3', value: 4 / 3 },
  { label: '3:4', value: 3 / 4 },
];

export function CropPanel({ doc, options, setOptions }: { doc: Doc; options: ToolOptions; setOptions: SetOptions }) {
  const img = imageSize(doc);
  const base = useRef<Rect | null>(null);
  const c = doc.geometry.crop;
  const current = options.cropAspect;
  return (
    <>
      <Section title="Aspect ratio">
        <div className="ie-chips">
          {ASPECTS.map((a) => {
            const value = a.value === 'original' ? img.w / img.h : a.value;
            const on = a.value === null ? current === null : current !== null && value !== null && Math.abs(current - value) < 1e-3;
            return (
              <button
                key={a.label}
                type="button"
                className={`ie-chip${on ? ' is-on' : ''}`}
                aria-pressed={on}
                onClick={() => {
                  setOptions((o) => ({ ...o, cropAspect: value }));
                  if (value) cropToAspect(value);
                }}
              >
                {a.label}
              </button>
            );
          })}
        </div>
        <p className="ie-note fl-num">
          {Math.round(c.w)} × {Math.round(c.h)} px · drag the corners or the picture
        </p>
      </Section>
      <Section title="Straighten" aside={doc.geometry.angle ? <button type="button" className="ie-link" onClick={() => setAngle(0, base.current ?? c, 'angle-reset')}>Reset</button> : null}>
        <Slider
          label="Angle"
          value={doc.geometry.angle}
          min={-45}
          max={45}
          step={0.1}
          format={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}°`}
          onChange={(v) => {
            base.current ??= c;
            setAngle(v, base.current, 'angle');
          }}
          onReset={() => setAngle(0, base.current ?? c, 'angle-reset')}
        />
      </Section>
      <Section title="Rotate & flip">
        <div className="ie-btn-grid">
          <Button size="sm" icon={<RotateCcwSquare />} onClick={() => ((base.current = null), rotate90(-1))}>
            Left
          </Button>
          <Button size="sm" icon={<RotateCwSquare />} onClick={() => ((base.current = null), rotate90(1))}>
            Right
          </Button>
          <Button size="sm" icon={<FlipHorizontal2 />} onClick={() => ((base.current = null), flip('x'))}>
            Mirror
          </Button>
          <Button size="sm" icon={<FlipVertical2 />} onClick={() => ((base.current = null), flip('y'))}>
            Flip
          </Button>
        </div>
      </Section>
      <Button
        variant="ghost"
        size="sm"
        icon={<RotateCcw />}
        onClick={() => {
          base.current = null;
          setOptions((o) => ({ ...o, cropAspect: null }));
          resetGeometry();
        }}
      >
        Reset crop & rotation
      </Button>
    </>
  );
}

// ---------------------------------------------------------------------------
// Adjust
// ---------------------------------------------------------------------------

type AdjustTab = 'basic' | 'curve' | 'mixer';
const isAdjustTab = (v: unknown): v is AdjustTab => v === 'basic' || v === 'curve' || v === 'mixer';

export function AdjustPanel({ doc, onAuto, autoBusy }: { doc: Doc; onAuto: () => void; autoBusy: boolean }) {
  const groups = useMemo(() => {
    const map = new Map<string, AdjustSpec[]>();
    for (const s of ADJUST_SPECS) map.set(s.group, [...(map.get(s.group) ?? []), s]);
    return [...map.entries()];
  }, []);
  const [tab, setTab] = usePersistentState<AdjustTab>('framelumo.editor.adjust-tab', 'basic', isAdjustTab);
  const mark = (label: string, on: boolean) => (on ? `${label} •` : label);
  return (
    <>
      <Segmented<AdjustTab>
        label="Adjustments"
        value={tab}
        onChange={setTab}
        options={[
          { value: 'basic', label: mark('Basic', !isNeutral(doc.adjust)) },
          { value: 'curve', label: mark('Curve', !isNeutralCurves(doc.curves)) },
          { value: 'mixer', label: mark('Mixer', !isNeutralMix(doc.mix)) },
        ]}
      />
      <Suspense fallback={null}>
        {tab === 'curve' && <CurvePanel doc={doc} />}
        {tab === 'mixer' && <MixerPanel doc={doc} />}
      </Suspense>
      {tab === 'basic' && <BasicAdjust doc={doc} onAuto={onAuto} autoBusy={autoBusy} groups={groups} />}
    </>
  );
}

function BasicAdjust({ doc, onAuto, autoBusy, groups }: { doc: Doc; onAuto: () => void; autoBusy: boolean; groups: [string, AdjustSpec[]][] }) {
  return (
    <>
      <div className="ie-auto-row">
        <Button variant="primary" icon={<Wand2 />} loading={autoBusy} onClick={onAuto} title="Fix light and colour in one click">
          Auto enhance
        </Button>
        <Button variant="ghost" size="sm" icon={<RotateCcw />} disabled={isNeutral(doc.adjust)} onClick={() => setAdjust({ ...ADJUST_DEFAULTS })}>
          Reset
        </Button>
      </div>
      {groups.map(([group, specs]) => (
        <Section key={group} title={group}>
          {specs.map((s) => (
            <Slider
              key={s.key}
              label={s.label}
              hint={s.hint}
              value={doc.adjust[s.key]}
              min={s.min}
              max={s.max}
              format={s.key === 'hue' ? (v) => `${v > 0 ? '+' : ''}${v}°` : undefined}
              onChange={(v) => setAdjust({ [s.key]: v }, `adjust:${s.key}`)}
              onReset={() => setAdjust({ [s.key]: 0 })}
            />
          ))}
        </Section>
      ))}
    </>
  );
}

// ---------------------------------------------------------------------------
// Filters
// ---------------------------------------------------------------------------

function FilterThumb({ id, url }: { id: string; url: string | null }) {
  return url ? <img src={url} alt="" draggable={false} /> : <span className={`ie-filter-ph ie-filter-ph-${id}`} />;
}

export function FilterPanel({ doc }: { doc: Doc }) {
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const key = JSON.stringify([doc.source, doc.geometry, doc.adjust]);
  useEffect(() => {
    let alive = true;
    const t = setTimeout(() => {
      const size = 112;
      const c = doc.geometry.crop;
      const s = Math.max(size / c.w, size / c.h);
      const view = invert(chain(translate(size / 2, size / 2), scale(s), translate(-(c.x + c.w / 2), -(c.y + c.h / 2))));
      const out = document.createElement('canvas');
      out.width = out.height = size;
      const ctx = out.getContext('2d')!;
      const next: Record<string, string> = {};
      for (const f of FILTERS) {
        if (!alive) return;
        try {
          const base = renderBase({ ...doc, filter: { id: f.id, amount: 1 } }, size, size, view);
          ctx.clearRect(0, 0, size, size);
          ctx.drawImage(base, 0, 0);
          next[f.id] = out.toDataURL('image/jpeg', 0.8);
        } catch {
          /* leave the placeholder */
        }
      }
      if (alive) setThumbs(next);
    }, 250);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [key]); // `key` stands for the parts of the doc the thumbnails show

  return (
    <>
      <div className="ie-filters" role="radiogroup" aria-label="Filter">
        {FILTERS.map((f) => (
          <button key={f.id} type="button" role="radio" aria-checked={doc.filter.id === f.id} className="ie-filter" onClick={() => setFilter({ id: f.id, amount: doc.filter.id === f.id ? doc.filter.amount : 1 })}>
            <FilterThumb id={f.id} url={thumbs[f.id] ?? null} />
            <span>{f.name}</span>
          </button>
        ))}
      </div>
      {doc.filter.id !== 'none' && (
        <Section title="Strength">
          <Slider label="Strength" value={Math.round(doc.filter.amount * 100)} min={0} max={100} format={(v) => `${v}%`} onChange={(v) => setFilter({ ...doc.filter, amount: v / 100 }, 'filter-amount')} onReset={() => setFilter({ ...doc.filter, amount: 1 })} />
        </Section>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

export function TextPanel({
  doc,
  layer,
  focusSignal,
  onAdd,
  textStyle,
  setTextStyle,
}: {
  doc: Doc;
  layer: TextLayer | null;
  focusSignal: number;
  onAdd: (preset?: Partial<TextStyle>, text?: string) => void;
  textStyle: TextStyle;
  setTextStyle: (s: TextStyle) => void;
}) {
  const area = useRef<HTMLTextAreaElement>(null);
  // The style buttons show their fonts.
  useEffect(() => {
    for (const p of TEXT_PRESETS) void loadFont(p.style.font ?? 'inter', p.style.weight ?? 400);
  }, []);
  useEffect(() => {
    if (!layer || !focusSignal) return;
    const id = requestAnimationFrame(() => {
      const t = area.current;
      if (!t) return;
      t.focus();
      t.select();
    });
    return () => cancelAnimationFrame(id);
  }, [focusSignal]); // focus when asked (new text, double-click)

  const unit = toolUnit(doc);
  if (!layer) {
    return (
      <>
        <Button variant="primary" block icon={<Plus />} onClick={() => onAdd()}>
          Add text
        </Button>
        <p className="ie-note">Or click anywhere on the picture. Pick a style to start from:</p>
        <div className="ie-presets">
          {TEXT_PRESETS.map((p) => {
            const f = fontInfo(p.style.font ?? 'inter');
            return (
              <button
                key={p.id}
                type="button"
                className="ie-preset"
                onMouseEnter={() => void loadFont(f.id, p.style.weight ?? 400)}
                onClick={() => {
                  setTextStyle({ ...textStyle, ...p.style });
                  onAdd(p.style, p.sample);
                }}
              >
                <span
                  className="ie-preset-sample"
                  style={{
                    fontFamily: f.family,
                    fontWeight: p.style.weight,
                    fontStyle: p.style.italic ? 'italic' : undefined,
                    textTransform: p.style.uppercase ? 'uppercase' : undefined,
                    color: p.style.color,
                    background: p.style.bg ?? undefined,
                    WebkitTextStroke: p.style.stroke ? `3px ${p.style.strokeColor}` : undefined,
                    paintOrder: p.style.stroke ? 'stroke fill' : undefined,
                    textShadow: p.style.shadow ? `0 1px ${Math.round((p.style.shadow ?? 0) * 30)}px ${p.style.shadowColor ?? 'rgba(0,0,0,.6)'}` : undefined,
                  }}
                >
                  {p.label}
                </span>
              </button>
            );
          })}
        </div>
      </>
    );
  }

  const set = (patch: Partial<TextLayer>, merge?: string) => updateLayer(layer.id, patch, merge);
  const font = fontInfo(layer.font);
  const setStyle = (patch: Partial<TextLayer>, merge?: string) => {
    set(patch, merge);
    const { text: _t, boxWidth: _b, ...rest } = { ...layer, ...patch };
    void _t;
    void _b;
    setTextStyle({ ...textStyle, ...rest, sizeRel: (patch.size ?? layer.size) / unit });
  };
  const box = layoutText(layer);
  return (
    <>
      <textarea
        ref={area}
        className="fl-input ie-textarea"
        value={layer.text}
        rows={3}
        aria-label="Text"
        placeholder="Type your text"
        onChange={(e) => set({ text: e.target.value, name: e.target.value.split('\n')[0].slice(0, 40) || 'Text' }, `text:${layer.id}`)}
      />
      <Section title="Font">
        <Select
          label="Font"
          value={layer.font}
          onChange={(id) => {
            const f = fontInfo(id);
            const weight = f.weights.includes(layer.weight) ? layer.weight : f.weights[0];
            void loadFont(id, weight);
            setStyle({ font: id, weight });
          }}
          options={FONTS.map((f) => ({ value: f.id, label: f.label }))}
        />
        <div className="ie-row">
          {font.weights.length > 1 && (
            <Segmented<number>
              label="Weight"
              value={font.files?.variable ? layer.weight : font.weights.includes(layer.weight) ? layer.weight : font.weights[0]}
              onChange={(w) => {
                void loadFont(layer.font, w);
                setStyle({ weight: w });
              }}
              options={[...font.weights].sort((a, b) => a - b).map((w) => ({ value: w, label: w >= 800 ? 'Black' : w >= 700 ? 'Bold' : w >= 600 ? 'Semi' : 'Regular' }))}
            />
          )}
          <button type="button" className={`ie-icon-toggle${layer.italic ? ' is-on' : ''}`} aria-pressed={layer.italic} title="Italic" onClick={() => setStyle({ italic: !layer.italic })}>
            <Italic aria-hidden="true" />
          </button>
          <button type="button" className={`ie-icon-toggle${layer.uppercase ? ' is-on' : ''}`} aria-pressed={layer.uppercase} title="Capitals" onClick={() => setStyle({ uppercase: !layer.uppercase })}>
            <CaseUpper aria-hidden="true" />
          </button>
        </div>
        <Slider label="Size" value={Math.round(layer.size)} min={Math.max(4, Math.round(unit * 8))} max={Math.round(unit * 500)} format={(v) => `${v}px`} onChange={(v) => setStyle({ size: v }, `size:${layer.id}`)} />
        <div className="ie-row">
          <Segmented<TextLayer['align']>
            label="Alignment"
            value={layer.align}
            onChange={(v) => setStyle({ align: v })}
            options={[
              { value: 'left', label: <TextAlignStart aria-label="Left" /> },
              { value: 'center', label: <TextAlignCenter aria-label="Centre" /> },
              { value: 'right', label: <TextAlignEnd aria-label="Right" /> },
            ]}
          />
          <button type="button" className={`ie-icon-toggle${layer.boxWidth ? ' is-on' : ''}`} aria-pressed={!!layer.boxWidth} title="Wrap lines in a box (drag the side handles to set the width)" onClick={() => set({ boxWidth: layer.boxWidth ? null : Math.max(layer.size * 4, box.w - box.padX * 2) })}>
            Wrap
          </button>
        </div>
        <Slider label="Letter spacing" value={Math.round(layer.spacing * 100)} min={-10} max={60} format={(v) => `${v}%`} onChange={(v) => setStyle({ spacing: v / 100 }, `spacing:${layer.id}`)} onReset={() => setStyle({ spacing: 0 })} />
        <Slider label="Line height" value={Math.round(layer.lineHeight * 100)} min={70} max={250} format={(v) => `${(v / 100).toFixed(2)}`} onChange={(v) => setStyle({ lineHeight: v / 100 }, `lh:${layer.id}`)} onReset={() => setStyle({ lineHeight: 1.15 })} />
      </Section>
      <Section title="Colour">
        <ColorPicker label="Text colour" value={layer.color} onChange={(c) => setStyle({ color: c ?? '#ffffff' })} />
      </Section>
      <Section title="Outline">
        <Slider label="Width" value={Math.round(layer.stroke * 100)} min={0} max={25} format={(v) => (v ? `${v}%` : 'None')} onChange={(v) => setStyle({ stroke: v / 100 }, `stroke:${layer.id}`)} />
        {layer.stroke > 0 && <ColorPicker label="Outline colour" value={layer.strokeColor} onChange={(c) => setStyle({ strokeColor: c ?? '#000000' })} />}
      </Section>
      <Section title="Shadow & glow">
        <Slider label="Blur" value={Math.round(layer.shadow * 100)} min={0} max={100} format={(v) => (v ? `${v}%` : 'None')} onChange={(v) => setStyle({ shadow: v / 100 }, `shadow:${layer.id}`)} />
        {layer.shadow > 0 && <ColorPicker label="Shadow colour" value={layer.shadowColor} onChange={(c) => setStyle({ shadowColor: c ?? '#000000' })} />}
      </Section>
      <Section title="Label behind">
        <ColorPicker label="Label colour" value={layer.bg} allowNone onChange={(c) => setStyle({ bg: c })} />
      </Section>
      <p className="ie-note">Tip: double-click a text on the picture to edit it. Corner handles resize, side handles set the line width.</p>
    </>
  );
}

// ---------------------------------------------------------------------------
// Draw
// ---------------------------------------------------------------------------

export function DrawPanel({ options, setOptions, onDone, drawing }: { options: ToolOptions; setOptions: SetOptions; onDone: () => void; drawing: boolean }) {
  const b = options.brush;
  const setB = (patch: Partial<ToolOptions['brush']>) => setOptions((o) => ({ ...o, brush: { ...o.brush, ...patch } }));
  return (
    <>
      <TileGroup<BrushKind>
        label="Brush"
        value={b.kind}
        onChange={(kind) => setB({ kind })}
        options={[
          { value: 'pen', label: 'Pen', icon: <PenLine aria-hidden="true" /> },
          { value: 'marker', label: 'Marker', icon: <Brush aria-hidden="true" /> },
          { value: 'highlighter', label: 'Highlight', icon: <Highlighter aria-hidden="true" /> },
          { value: 'eraser', label: 'Eraser', icon: <Eraser aria-hidden="true" /> },
        ]}
      />
      {b.kind !== 'eraser' && (
        <Section title="Colour">
          <ColorPicker label="Brush colour" value={b.color} onChange={(c) => setB({ color: c ?? '#ffffff' })} />
        </Section>
      )}
      <Section title="Brush">
        <Slider label="Size" value={b.size} min={1} max={100} onChange={(v) => setB({ size: v })} />
        {b.kind !== 'eraser' && <Slider label="Opacity" value={Math.round(b.opacity * 100)} min={5} max={100} format={(v) => `${v}%`} onChange={(v) => setB({ opacity: v / 100 })} />}
      </Section>
      <p className="ie-note">{b.kind === 'eraser' ? 'The eraser removes parts of the current drawing, never the photo.' : 'Draw with the mouse, a finger or a pen (pressure works). Strokes go into one drawing layer you can move and resize.'}</p>
      {drawing && (
        <Button variant="secondary" block onClick={onDone}>
          New drawing layer
        </Button>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

const SHAPES: { value: ShapeKind; label: string; icon: ReactNode }[] = [
  { value: 'rect', label: 'Rectangle', icon: <Square aria-hidden="true" /> },
  { value: 'ellipse', label: 'Ellipse', icon: <Circle aria-hidden="true" /> },
  { value: 'line', label: 'Line', icon: <Minus aria-hidden="true" /> },
  { value: 'arrow', label: 'Arrow', icon: <MoveUpRight aria-hidden="true" /> },
  { value: 'triangle', label: 'Triangle', icon: <Triangle aria-hidden="true" /> },
  { value: 'star', label: 'Star', icon: <Star aria-hidden="true" /> },
  { value: 'heart', label: 'Heart', icon: <Heart aria-hidden="true" /> },
  { value: 'bubble', label: 'Bubble', icon: <MessageSquare aria-hidden="true" /> },
];

export function ShapePanel({ doc, layer, options, setOptions }: { doc: Doc; layer: ShapeLayer | null; options: ToolOptions; setOptions: SetOptions }) {
  const s = options.shape;
  const unit = toolUnit(doc);
  const setS = (patch: Partial<ToolOptions['shape']>) => setOptions((o) => ({ ...o, shape: { ...o.shape, ...patch } }));
  const line = (layer ? layer.shape : s.kind) === 'line' || (layer ? layer.shape : s.kind) === 'arrow';
  const fill = layer ? layer.fill : s.fill;
  const stroke = layer ? layer.stroke : s.stroke;
  const width = layer ? Math.round(layer.strokeWidth / unit) : s.strokeWidth;
  return (
    <>
      <TileGroup<ShapeKind>
        label="Shape"
        value={layer?.shape ?? s.kind}
        onChange={(kind) => {
          setS({ kind });
          if (layer) {
            const toLine = kind === 'line' || kind === 'arrow';
            updateLayer(layer.id, { shape: kind, ...(toLine ? { stroke: layer.stroke ?? layer.fill ?? '#ffd60a', fill: null } : {}) } as Partial<Layer>);
          }
        }}
        options={SHAPES}
      />
      <p className="ie-note">{layer ? 'Editing the selected shape.' : 'Drag on the picture to draw one. Hold Shift for squares, circles and straight angles.'}</p>
      {!line && (
        <Section title="Fill">
          <ColorPicker
            label="Fill colour"
            value={fill}
            allowNone
            onChange={(c) => {
              setS({ fill: c });
              if (layer) updateLayer(layer.id, { fill: c } as Partial<Layer>);
            }}
          />
        </Section>
      )}
      <Section title={line ? 'Colour' : 'Outline'}>
        <ColorPicker
          label="Outline colour"
          value={stroke}
          allowNone={!line}
          onChange={(c) => {
            setS({ stroke: c });
            if (layer) updateLayer(layer.id, { stroke: c } as Partial<Layer>);
          }}
        />
        <Slider
          label="Width"
          value={width}
          min={1}
          max={80}
          onChange={(v) => {
            setS({ strokeWidth: v });
            if (layer) updateLayer(layer.id, { strokeWidth: v * unit } as Partial<Layer>, `sw:${layer.id}`);
          }}
        />
        {layer?.shape === 'rect' && <Slider label="Corner radius" value={Math.round(layer.radius * 200)} min={0} max={100} format={(v) => `${v}%`} onChange={(v) => updateLayer(layer.id, { radius: v / 200 } as Partial<Layer>, `radius:${layer.id}`)} />}
      </Section>
    </>
  );
}

// ---------------------------------------------------------------------------
// Stickers
// ---------------------------------------------------------------------------

export const STICKERS: { group: string; items: string[] }[] = [
  { group: 'Faces', items: ['😀', '😂', '🥹', '😍', '🥰', '😎', '🤩', '😜', '🤔', '🙄', '😴', '🤯', '😱', '🥳', '😇', '🤗', '😏', '😭', '😡', '🤡', '👻', '💀', '👽', '🤖'] },
  { group: 'Hands & people', items: ['👍', '👎', '👏', '🙌', '🙏', '✌️', '🤞', '👌', '🤘', '👋', '💪', '👀', '👑', '💋'] },
  { group: 'Love & symbols', items: ['❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '💖', '💯', '✨', '⭐', '🌟', '💥', '🔥', '💫', '✅', '❌', '⚠️', '❓', '❗', '💬', '💭', '🎯', '🏆'] },
  { group: 'Nature', items: ['☀️', '🌈', '🌙', '⚡', '❄️', '🌊', '🌸', '🌻', '🌹', '🍀', '🌴', '🍁', '🐶', '🐱', '🦊', '🐼', '🦄', '🐝', '🦋', '🐢'] },
  { group: 'Food & fun', items: ['🍕', '🍔', '🍟', '🍩', '🍦', '🎂', '🍓', '🍉', '☕', '🍿', '🎉', '🎈', '🎁', '🎵', '🎮', '📸', '🚀', '✈️', '🏖️', '⚽'] },
  { group: 'Arrows & signs', items: ['⬆️', '⬇️', '⬅️', '➡️', '↗️', '↘️', '🔄', '📍', '📌', '💡', '🔔', '🆕', '🆒', '🆓', '🔞', '🚫'] },
];

export function StickerPanel({ onAdd }: { onAdd: (emoji: string) => void }) {
  return (
    <>
      <p className="ie-note">Click a sticker to add it, then drag it into place.</p>
      {STICKERS.map((g) => (
        <Section key={g.group} title={g.group}>
          <div className="ie-stickers">
            {g.items.map((e) => (
              <button key={e} type="button" className="ie-sticker" onClick={() => onAdd(e)} aria-label={`Add ${e}`}>
                {e}
              </button>
            ))}
          </div>
        </Section>
      ))}
    </>
  );
}

// ---------------------------------------------------------------------------
// Redact
// ---------------------------------------------------------------------------

export function RedactPanel({ layer, options, setOptions }: { layer: RedactLayer | null; options: ToolOptions; setOptions: SetOptions }) {
  const r = layer ?? options.redact;
  const set = (patch: Partial<ToolOptions['redact']>) => {
    setOptions((o) => ({ ...o, redact: { ...o.redact, ...patch } }));
    if (layer) updateLayer(layer.id, { ...patch, ...(patch.mode ? { name: patch.mode === 'blur' ? 'Blur' : patch.mode === 'solid' ? 'Cover' : 'Pixelate' } : {}) } as Partial<Layer>, `redact:${layer.id}`);
  };
  return (
    <>
      <p className="ie-note">Drag over faces, number plates, names or screens to hide them. It's done on your device: the original never leaves it.</p>
      <Section title="Effect">
        <Segmented<RedactLayer['mode']>
          label="Effect"
          value={r.mode}
          onChange={(mode) => set({ mode })}
          options={[
            { value: 'pixelate', label: 'Pixelate' },
            { value: 'blur', label: 'Blur' },
            { value: 'solid', label: 'Cover' },
          ]}
        />
      </Section>
      <Section title="Shape">
        <Segmented<'rect' | 'ellipse'>
          label="Shape"
          value={r.shape}
          onChange={(shape) => set({ shape })}
          options={[
            { value: 'rect', label: 'Rectangle' },
            { value: 'ellipse', label: 'Oval' },
          ]}
        />
      </Section>
      {r.mode !== 'solid' && (
        <Section title="Strength">
          <Slider label="Strength" value={r.strength} min={1} max={100} onChange={(strength) => set({ strength })} />
        </Section>
      )}
      {r.mode === 'blur' && r.strength < 40 && <p className="ie-note ie-warn">Light blur can sometimes be undone. For names, faces or numbers use Pixelate or Cover.</p>}
    </>
  );
}

// ---------------------------------------------------------------------------
// Layers
// ---------------------------------------------------------------------------

const LAYER_ICON: Record<Layer['type'], ReactNode> = {
  text: <Type aria-hidden="true" />,
  shape: <Shapes aria-hidden="true" />,
  draw: <Brush aria-hidden="true" />,
  image: <ImageIcon aria-hidden="true" />,
  sticker: <Smile aria-hidden="true" />,
  redact: <ScanFace aria-hidden="true" />,
};

export const layerTitle = (l: Layer) => (l.type === 'text' ? l.text.split('\n')[0].slice(0, 32) || 'Text' : l.type === 'sticker' ? `${l.emoji} Sticker` : l.name);

export function LayersPanel({ doc, selected, onAddImage }: { doc: Doc; selected: string | null; onAddImage: () => void }) {
  const layers = [...doc.layers].reverse();
  return (
    <>
      {layers.length === 0 ? (
        <p className="ie-note">No layers yet. Text, shapes, drawings, stickers and pictures you add appear here, top first.</p>
      ) : (
        <ul className="ie-layers">
          {layers.map((l) => (
            <li key={l.id} className={`ie-layer${l.id === selected ? ' is-on' : ''}${l.hidden ? ' is-hidden' : ''}`}>
              <button type="button" className="ie-layer-main" onClick={() => select(l.id === selected ? null : l.id)} aria-pressed={l.id === selected}>
                {LAYER_ICON[l.type]}
                <span>{layerTitle(l)}</span>
              </button>
              <button type="button" className="ie-layer-btn" title={l.hidden ? 'Show' : 'Hide'} aria-label={l.hidden ? `Show ${layerTitle(l)}` : `Hide ${layerTitle(l)}`} onClick={() => updateLayer(l.id, { hidden: !l.hidden })}>
                {l.hidden ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
              </button>
              <button type="button" className="ie-layer-btn" title={l.locked ? 'Unlock' : 'Lock in place'} aria-label={l.locked ? `Unlock ${layerTitle(l)}` : `Lock ${layerTitle(l)}`} onClick={() => updateLayer(l.id, { locked: !l.locked })}>
                {l.locked ? <Lock aria-hidden="true" /> : <LockOpen aria-hidden="true" />}
              </button>
            </li>
          ))}
        </ul>
      )}
      <Button variant="secondary" block icon={<ImagePlus />} onClick={onAddImage}>
        Add a picture or logo
      </Button>
    </>
  );
}

/** Settings every layer has: opacity, blend mode, order, copy, delete. */
export function LayerProps({ layer }: { layer: Layer }) {
  return (
    <Section title={<>Layer · {layerTitle(layer)}</>}>
      <Slider label="Opacity" value={Math.round(layer.opacity * 100)} min={0} max={100} format={(v) => `${v}%`} onChange={(v) => updateLayer(layer.id, { opacity: v / 100 }, `opacity:${layer.id}`)} />
      {layer.type !== 'redact' && (
        <div className="ie-row ie-row-label">
          <span>Blend</span>
          <Select<BlendMode> label="Blend mode" value={layer.blend ?? 'normal'} onChange={(blend) => updateLayer(layer.id, { blend })} options={BLEND_MODES.map((m) => ({ value: m, label: m.replace('-', ' ').replace(/^./, (c) => c.toUpperCase()) }))} />
        </div>
      )}
      <div className="ie-btn-grid ie-btn-grid-icons">
        <Button size="sm" variant="ghost" iconOnly icon={<BringToFront />} title="Bring to front" onClick={() => arrangeLayer(layer.id, 'front')} />
        <Button size="sm" variant="ghost" iconOnly icon={<ArrowUp />} title="Forward" onClick={() => arrangeLayer(layer.id, 'up')} />
        <Button size="sm" variant="ghost" iconOnly icon={<ArrowDown />} title="Backward" onClick={() => arrangeLayer(layer.id, 'down')} />
        <Button size="sm" variant="ghost" iconOnly icon={<SendToBack />} title="Send to back" onClick={() => arrangeLayer(layer.id, 'back')} />
        <Button size="sm" variant="ghost" iconOnly icon={<Copy />} title="Duplicate (Ctrl+D)" onClick={() => duplicateLayer(layer.id)} />
        <Button size="sm" variant="ghost" iconOnly icon={layer.locked ? <Lock /> : <LockOpen />} title={layer.locked ? 'Unlock' : 'Lock in place'} onClick={() => updateLayer(layer.id, { locked: !layer.locked })} />
        <Button size="sm" variant="danger" iconOnly icon={<Trash2 />} title="Delete (Del)" onClick={() => removeLayer(layer.id)} />
      </div>
    </Section>
  );
}


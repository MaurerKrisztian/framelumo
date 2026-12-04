import { useMemo, useState, type ReactNode } from 'react';
import { Blinds, Circle, Copy, Eraser, Eye, EyeOff, ImageOff, Mountain, Paintbrush, RotateCcw, Sparkles, Trash2, Undo2, UserRound } from 'lucide-react';
import { Button, Segmented, toast } from '@framelumo/ui';
import { duplicateMask, getState, isLocalNeutral, LOCAL_DEFAULTS, LOCAL_SPECS, removeMask, selectMask, setCutout, setMaskAdjust, updateMask, type AdjustSpec, type Doc, type LocalKey, type Mask } from '../editor/doc';
import { createMask, MASK_LOOKS, QUICK_FIXES, removeBackground, runQuickFix, type NewMaskKind } from '../editor/mask-actions';
import type { ToolOptions } from '../editor/options';
import { SUBJECT_MODEL } from '../ai/model';
import type { SubjectProgress } from '../ai/subject';
import { Section, Slider } from './controls';

type SetOptions = (fn: (o: ToolOptions) => ToolOptions) => void;
export type PaintMode = 'off' | 'add' | 'erase';

const KINDS: { kind: NewMaskKind; label: string; hint: string; icon: ReactNode }[] = [
  { kind: 'subject', label: 'Subject', hint: 'AI selects the main person, pet or object', icon: <UserRound aria-hidden="true" /> },
  { kind: 'background', label: 'Background', hint: 'AI selects everything but the subject', icon: <Mountain aria-hidden="true" /> },
  { kind: 'brush', label: 'Brush', hint: 'Paint where the change goes', icon: <Paintbrush aria-hidden="true" /> },
  { kind: 'radial', label: 'Radial', hint: 'An oval that fades out: faces, spotlights, vignettes', icon: <Circle aria-hidden="true" /> },
  { kind: 'linear', label: 'Linear', hint: 'A gradient: skies, foregrounds, horizons', icon: <Blinds aria-hidden="true" /> },
];

export const maskIcon = (m: Mask): ReactNode =>
  m.kind === 'subject' ? m.invert ? <Mountain aria-hidden="true" /> : <UserRound aria-hidden="true" /> : m.kind === 'brush' ? <Paintbrush aria-hidden="true" /> : m.kind === 'radial' ? <Circle aria-hidden="true" /> : <Blinds aria-hidden="true" />;

function progressText(p: SubjectProgress | null): string {
  if (!p) return 'Starting the AI…';
  if (p.stage === 'download') return `Downloading the AI model (once, about ${SUBJECT_MODEL.cpuMb} MB)${p.fraction !== undefined ? ` · ${Math.round(p.fraction * 100)}%` : '…'}`;
  return p.device === 'webgpu' ? 'Finding the subject on your graphics card…' : 'Finding the subject on your processor…';
}

export function MaskPanel({
  doc,
  maskId,
  options,
  setOptions,
  paint,
  setPaint,
  onHover,
}: {
  doc: Doc;
  maskId: string | null;
  options: ToolOptions;
  setOptions: SetOptions;
  paint: PaintMode;
  setPaint: (p: PaintMode) => void;
  onHover: (id: string | null) => void;
}) {
  const [busy, setBusy] = useState<{ label: string; progress: SubjectProgress | null } | null>(null);
  const mask = doc.masks.find((m) => m.id === maskId) ?? null;
  const masks = [...doc.masks].reverse();

  const withAi = async (label: string, run: (onProgress: (p: SubjectProgress) => void) => Promise<unknown>) => {
    if (busy) return;
    setBusy({ label, progress: null });
    try {
      await run((progress) => setBusy({ label, progress }));
    } catch (e) {
      toast((e as Error).message, { tone: 'error' });
    } finally {
      setBusy(null);
    }
  };

  const add = (kind: NewMaskKind) => {
    if (kind === 'subject' || kind === 'background') void withAi(kind === 'subject' ? 'Selecting the subject' : 'Selecting the background', (p) => createMask(kind, {}, p));
    else void createMask(kind);
  };

  return (
    <>
      <div className="ie-mask-add" role="group" aria-label="Add a mask">
        {KINDS.map((k) => (
          <button key={k.kind} type="button" className="ie-tile" title={k.hint} disabled={!!busy && (k.kind === 'subject' || k.kind === 'background')} onClick={() => add(k.kind)}>
            {k.icon}
            <span>{k.label}</span>
          </button>
        ))}
      </div>

      {busy && (
        <div className="ie-busy" role="status">
          <div className="ie-busy-head">
            <Sparkles aria-hidden="true" />
            <strong>{busy.label}</strong>
          </div>
          <div className="ie-busy-bar">
            <span style={{ width: `${busy.progress?.stage === 'download' && busy.progress.fraction !== undefined ? Math.round(busy.progress.fraction * 100) : 100}%` }} className={busy.progress?.stage === 'download' && busy.progress.fraction !== undefined ? '' : 'is-indeterminate'} />
          </div>
          <p className="ie-note">{progressText(busy.progress)}</p>
        </div>
      )}

      {!masks.length ? (
        <>
          <p className="ie-note">Masks change just part of the photo. Pick what to select above, then move the sliders. Or start from a one-click fix:</p>
          <QuickFixes doc={doc} busy={!!busy} withAi={withAi} />
        </>
      ) : (
        <ul className="ie-layers" aria-label="Masks" onMouseLeave={() => onHover(null)}>
          {masks.map((m) => (
            <li key={m.id} className={`ie-layer${m.id === maskId ? ' is-on' : ''}${m.hidden ? ' is-hidden' : ''}`} onMouseEnter={() => onHover(m.id)}>
              <button type="button" className="ie-layer-main" onClick={() => selectMask(m.id === maskId ? null : m.id)} aria-pressed={m.id === maskId}>
                {maskIcon(m)}
                <span>{m.name}</span>
                {isLocalNeutral(m.adjust) && <em className="ie-mask-empty">no changes yet</em>}
              </button>
              <button type="button" className="ie-layer-btn" title={m.hidden ? 'Show the effect' : 'Hide the effect'} aria-label={m.hidden ? `Show ${m.name}` : `Hide ${m.name}`} onClick={() => updateMask(m.id, { hidden: !m.hidden })}>
                {m.hidden ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
              </button>
            </li>
          ))}
        </ul>
      )}

      {mask && <MaskSettings key={mask.id} doc={doc} mask={mask} options={options} setOptions={setOptions} paint={paint} setPaint={setPaint} />}

      {masks.length > 0 && !mask && <p className="ie-note">Click a mask to change it, or add another. Each one has its own sliders.</p>}

      {masks.length > 0 && (
        <Section title="One-click fixes">
          <QuickFixes doc={doc} busy={!!busy} withAi={withAi} />
        </Section>
      )}
    </>
  );
}

function QuickFixes({ doc, busy, withAi }: { doc: Doc; busy: boolean; withAi: (label: string, run: (p: (p: SubjectProgress) => void) => Promise<unknown>) => Promise<void> }) {
  return (
    <div className="ie-fixes">
      {QUICK_FIXES.map((f) => (
        <button
          key={f.id}
          type="button"
          className="ie-fix"
          title={f.hint}
          disabled={busy && (f.kind === 'subject' || f.kind === 'background')}
          onClick={() => (f.kind === 'subject' || f.kind === 'background' ? void withAi(f.label, (p) => runQuickFix(f, p)) : void runQuickFix(f))}
        >
          <strong>{f.label}</strong>
          <span>{f.hint}</span>
        </button>
      ))}
      {doc.cutout ? (
        <button type="button" className="ie-fix" onClick={() => setCutout(null)}>
          <strong>
            <Undo2 aria-hidden="true" /> Put the background back
          </strong>
          <span>The background is removed now (transparent in PNG and WebP).</span>
        </button>
      ) : (
        <button type="button" className="ie-fix" disabled={busy} onClick={() => void withAi('Removing the background', (p) => removeBackground(p))}>
          <strong>
            <ImageOff aria-hidden="true" /> Remove background
          </strong>
          <span>Keeps only the subject, with a transparent background (AI)</span>
        </button>
      )}
    </div>
  );
}

function MaskSettings({ doc, mask, options, setOptions, paint, setPaint }: { doc: Doc; mask: Mask; options: ToolOptions; setOptions: SetOptions; paint: PaintMode; setPaint: (p: PaintMode) => void }) {
  const groups = useMemo(() => {
    const map = new Map<string, AdjustSpec[]>();
    for (const s of LOCAL_SPECS) map.set(s.group === 'Effects' ? 'Detail' : s.group, [...(map.get(s.group === 'Effects' ? 'Detail' : s.group) ?? []), s]);
    return [...map.entries()];
  }, []);
  const b = options.maskBrush;
  const setB = (patch: Partial<ToolOptions['maskBrush']>) => setOptions((o) => ({ ...o, maskBrush: { ...o.maskBrush, ...patch } }));
  const isBrush = mask.kind === 'brush';
  const neutral = isLocalNeutral(mask.adjust);

  return (
    <>
      {!isBrush && (
        <Section title={<>Mask · {mask.name}</>}>
          {mask.kind === 'subject' && (
            <Segmented<'subject' | 'background'>
              label="Select"
              value={mask.invert ? 'background' : 'subject'}
              onChange={(v) => {
                const def = /^(Subject|Background)( \d+)?$/.test(mask.name);
                updateMask(mask.id, { invert: v === 'background', ...(def ? { name: v === 'background' ? 'Background' : 'Subject' } : {}) });
              }}
              options={[
                { value: 'subject', label: 'Subject' },
                { value: 'background', label: 'Background' },
              ]}
            />
          )}
          {mask.kind === 'radial' && (
            <>
              <Segmented<'in' | 'out'>
                label="Affect"
                value={mask.invert ? 'out' : 'in'}
                onChange={(v) => updateMask(mask.id, { invert: v === 'out' })}
                options={[
                  { value: 'in', label: 'Inside' },
                  { value: 'out', label: 'Outside' },
                ]}
              />
              <Slider label="Feather" hint="How softly the edge fades" value={Math.round(mask.feather)} min={0} max={100} format={(v) => `${v}%`} onChange={(v) => updateMask(mask.id, { feather: v }, `feather:${mask.id}`)} onReset={() => updateMask(mask.id, { feather: 60 })} />
              <p className="ie-note">Drag the oval to move it, its handles to resize (Shift keeps the shape) and the round handle to turn it.</p>
            </>
          )}
          {mask.kind === 'linear' && (
            <>
              <p className="ie-note">Full effect at the solid line, fading out to the dashed one. Drag the dots to place them.</p>
              <Button size="sm" variant="secondary" icon={<RotateCcw />} onClick={() => updateMask(mask.id, { x0: mask.x1, y0: mask.y1, x1: mask.x0, y1: mask.y0 })}>
                Reverse direction
              </Button>
            </>
          )}
        </Section>
      )}

      <Section
        title={isBrush ? <>Brush · {mask.name}</> : 'Refine with a brush'}
        aside={
          mask.strokes.length > 0 ? (
            <button type="button" className="ie-link" onClick={() => updateMask(mask.id, { strokes: [] })}>
              Clear strokes
            </button>
          ) : null
        }
      >
        <Segmented<PaintMode>
          label="Brush"
          value={isBrush && paint === 'off' ? 'add' : paint}
          onChange={setPaint}
          options={[...(isBrush ? [] : [{ value: 'off' as const, label: 'Off' }]), { value: 'add', label: 'Add' }, { value: 'erase', label: 'Erase' }]}
        />
        {(paint !== 'off' || isBrush) && (
          <>
            <Slider label="Size" value={b.size} min={2} max={400} onChange={(size) => setB({ size })} hint="[ and ] change the size" />
            <Slider label="Softness" value={b.softness} min={0} max={100} format={(v) => `${v}%`} onChange={(softness) => setB({ softness })} />
            <Slider label="Flow" value={b.flow} min={5} max={100} format={(v) => `${v}%`} onChange={(flow) => setB({ flow })} hint="How much one stroke paints" />
            <p className="ie-note">
              {paint === 'erase' ? <Eraser aria-hidden="true" className="ie-inline-icon" /> : <Paintbrush aria-hidden="true" className="ie-inline-icon" />} Paint on the photo to {paint === 'erase' ? 'take the effect away' : 'add the effect'}. Hold Alt to {paint === 'erase' ? 'add' : 'erase'}.
            </p>
          </>
        )}
        <label className="ie-check">
          <input type="checkbox" checked={options.maskOverlay} onChange={(e) => setOptions((o) => ({ ...o, maskOverlay: e.target.checked }))} />
          Show the mask in red (O)
        </label>
      </Section>

      <Section
        title="Looks"
        aside={
          !neutral ? (
            <button type="button" className="ie-link" onClick={() => setMaskAdjust(mask.id, { ...LOCAL_DEFAULTS })}>
              Reset
            </button>
          ) : null
        }
      >
        <div className="ie-chips">
          {MASK_LOOKS.map((l) => (
            <button key={l.id} type="button" className="ie-chip" onClick={() => setMaskAdjust(mask.id, { ...LOCAL_DEFAULTS, ...l.adjust })}>
              {l.label}
            </button>
          ))}
        </div>
        {neutral && <p className="ie-note">The red area is what this mask changes. Pick a look or move a slider.</p>}
      </Section>

      {groups.map(([group, specs]) => (
        <Section key={group} title={group}>
          {specs.map((s) => (
            <Slider
              key={s.key}
              label={s.label}
              hint={s.hint}
              value={mask.adjust[s.key as LocalKey]}
              min={s.min}
              max={s.max}
              onChange={(v) => setMaskAdjust(mask.id, { [s.key]: v }, `mask:${mask.id}:${s.key}`)}
              onReset={() => setMaskAdjust(mask.id, { [s.key]: 0 })}
            />
          ))}
        </Section>
      ))}

      <div className="ie-btn-grid">
        <Button size="sm" variant="secondary" icon={<Copy />} onClick={() => duplicateMask(mask.id)}>
          Duplicate
        </Button>
        <Button
          size="sm"
          variant="danger"
          icon={<Trash2 />}
          onClick={() => {
            removeMask(mask.id);
            const next = getState().doc?.masks;
            selectMask(next?.[next.length - 1]?.id ?? null);
          }}
        >
          Delete mask
        </Button>
      </div>
      <p className="ie-note fl-num">
        {doc.masks.length} mask{doc.masks.length === 1 ? '' : 's'} · applied bottom to top
      </p>
    </>
  );
}

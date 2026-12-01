import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Check, Headphones, Square } from 'lucide-react';
import { Button, Field, Notice, Segmented, Switch, toast, usePersistentState } from '@framelumo/ui';
import { EFFECTS, GROUPS, effectAvailable, type Control, type Effect, type Params } from '../effects';
import { gainToDb, type LevelStats } from '../engine/dsp';
import { peakOf } from '../engine/peaks';
import { editor, useEditor } from '../store';
import { EqEditor } from './EqEditor';
import { formatClock, formatLength } from './time';

const fmtDb = (v: number) => (isFinite(v) ? `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)} dB` : 'silent');

/** Applies an effect that has no settings, with an Undo in the message. */
export async function applyInstant(e: Effect, params: Params = e.defaults) {
  const ok = await editor.applyEffect(e, params);
  if (ok) toast(`${e.name}: done.`, { tone: 'success', action: { label: 'Undo', onClick: () => editor.undo() } });
  return ok;
}

function EffectList({ onPick }: { onPick: (e: Effect) => void }) {
  const channels = useEditor((s) => s.doc?.channels ?? 2);
  const hasSel = useEditor((s) => !!s.selection);
  return (
    <div className="ae-fx-list">
      <p className="fl-hint ae-fx-intro">{hasSel ? 'Effects change the selected part.' : 'Effects change the whole file, or select a part first to change only that.'}</p>
      {GROUPS.map((g) => {
        const items = EFFECTS.filter((e) => e.group === g.id && effectAvailable(e, channels));
        if (!items.length) return null;
        return (
          <section key={g.id} className="ae-fx-group">
            <h4>{g.label}</h4>
            <div className="ae-fx-grid">
              {items.map((e) => {
                const Icon = e.icon;
                const blocked = e.needsSelection && !hasSel;
                return (
                  <button
                    key={e.id}
                    type="button"
                    className={`ae-fx-item${blocked ? ' is-blocked' : ''}`}
                    title={blocked ? `${e.blurb} Select a part first.` : e.blurb}
                    onClick={() => onPick(e)}
                    data-effect={e.id}
                  >
                    <Icon aria-hidden="true" />
                    <span>{e.name}</span>
                  </button>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}

function toPos(c: Extract<Control, { kind: 'slider' }>, v: number): number {
  if (!c.log) return v;
  return (Math.log(v / c.min) / Math.log(c.max / c.min)) * 1000;
}

function fromPos(c: Extract<Control, { kind: 'slider' }>, pos: number): number {
  if (!c.log) return pos;
  const v = c.min * Math.pow(c.max / c.min, pos / 1000);
  const step = v < 100 ? 1 : v < 1000 ? 5 : v < 10000 ? 10 : 100;
  return Math.min(c.max, Math.max(c.min, Math.round(v / step) * step));
}

function ControlView({ c, params, defaults, sampleRate, set }: { c: Control; params: Params; defaults: Params; sampleRate: number; set: (k: string, v: number | string | boolean) => void }) {
  if (c.kind === 'eq') return <EqEditor params={params} onChange={set} sampleRate={sampleRate} />;
  if (c.visible && !c.visible(params)) return null;
  if (c.kind === 'switch') return <Switch checked={!!params[c.key]} onChange={(v) => set(c.key, v)} label={c.label} hint={c.hint} />;
  if (c.kind === 'choice') {
    return (
      <Field label={c.label} hint={c.hint}>
        <Segmented label={c.label} value={params[c.key] as string | number} onChange={(v) => set(c.key, v)} options={c.options} />
      </Field>
    );
  }
  const v = Number(params[c.key]);
  const pos = toPos(c, v);
  const min = c.log ? 0 : c.min;
  const max = c.log ? 1000 : c.max;
  return (
    <Field label={c.label} aside={<span className="fl-mono">{c.format(v)}</span>} hint={c.hint}>
      <input
        className="fl-range"
        type="range"
        min={min}
        max={max}
        step={c.log ? 1 : c.step}
        value={pos}
        aria-label={c.label}
        aria-valuetext={c.format(v)}
        style={{ '--fill': `${((pos - min) / (max - min)) * 100}%` } as React.CSSProperties}
        onChange={(e) => set(c.key, fromPos(c, Number(e.target.value)))}
        onDoubleClick={() => set(c.key, Number(defaults[c.key] ?? v))}
        title="Double-click to reset"
      />
    </Field>
  );
}

/** Extra facts for some effects: measured levels, the new length, the pauses found. */
function EffectFacts({ effect, params, stats }: { effect: Effect; params: Params; stats: LevelStats | null | 'measuring' }) {
  const doc = useEditor((s) => s.doc);
  const sel = useEditor((s) => s.selection);
  const highlight = useEditor((s) => s.highlight);
  if (!doc) return null;
  const range = sel ?? { start: 0, end: doc.length };
  const len = (range.end - range.start) / doc.sampleRate;
  if (effect.id === 'normalize') {
    if (stats === 'measuring') return <p className="ae-fx-facts">Measuring…</p>;
    if (!stats) return null;
    const gain = effect.kind === 'fx' ? (effect.op(params, stats) as { db?: number }).db ?? 0 : 0;
    return (
      <p className="ae-fx-facts">
        Now <b>{isFinite(stats.lufs) ? `${stats.lufs.toFixed(1)} LUFS` : 'silent'}</b>, peak <b>{fmtDb(stats.peakDb)}</b>. Change: <b>{fmtDb(gain)}</b>.
      </p>
    );
  }
  if (effect.id === 'volume') {
    const peak = gainToDb(peakOf(doc, range.start, range.end)) + Number(params.gain);
    return (
      <p className={`ae-fx-facts${peak > 0 ? ' is-warn' : ''}`}>
        Loudest peak after: <b>{fmtDb(peak)}</b>
        {peak > 0 ? '. It will clip when saved; lower it or use Normalize.' : '.'}
      </p>
    );
  }
  if (effect.id === 'speed') {
    const speed = Number(params.speed);
    return (
      <p className="ae-fx-facts">
        {formatLength(len)} becomes <b>{formatLength(len / speed)}</b>.
      </p>
    );
  }
  if (effect.id === 'pauses') {
    const n = highlight?.length ?? 0;
    const cut = (highlight ?? []).reduce((s, r) => s + r.end - r.start, 0) / doc.sampleRate;
    return <p className="ae-fx-facts">{n ? <>Found <b>{n}</b> pause{n === 1 ? '' : 's'}, marked in red: <b>{formatLength(cut)}</b> shorter.</> : 'No pauses found with these settings.'}</p>;
  }
  return null;
}

function EffectEditor({ effect, onBack }: { effect: Effect; onBack: () => void }) {
  const [stored, setStored] = usePersistentState<Params>(`framelumo.audio-editor.fx.${effect.id}`, effect.defaults);
  const params = useMemo(() => ({ ...effect.defaults, ...stored }), [effect, stored]);
  const doc = useEditor((s) => s.doc);
  const sel = useEditor((s) => s.selection);
  const cursor = useEditor((s) => s.cursor);
  const previewing = useEditor((s) => s.preview === effect.id);
  const busy = useEditor((s) => !!s.busy);
  const [stats, setStats] = useState<LevelStats | null | 'measuring'>(null);

  useEffect(() => {
    return () => {
      editor.stopPreview();
      editor.setHighlight(null);
    };
  }, [effect]);

  // Shorten pauses: start from a threshold just above this recording's background noise.
  useEffect(() => {
    if (effect.kind !== 'pauses') return;
    setStored((p) => ({ ...p, threshold: editor.suggestPauseThreshold() }));
  }, [effect, setStored]);

  // Show the pauses that would be cut.
  useEffect(() => {
    if (effect.kind === 'pauses') editor.setHighlight(editor.findPauses(params));
  }, [effect, params, doc, sel]);

  // Normalize: measure the level of what it applies to.
  useEffect(() => {
    if (effect.kind !== 'fx' || !effect.measure || !doc) return;
    let alive = true;
    setStats('measuring');
    const t = setTimeout(() => {
      void editor.measure().then((s) => alive && setStats(s));
    }, 200);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [effect, doc, sel]);

  if (!doc) return null;
  const set = (k: string, v: number | string | boolean) => {
    const next = { ...params, [k]: v };
    setStored(next);
    editor.updatePreview(effect, next);
  };
  const usePreset = (p: Params) => {
    const next = { ...params, ...p };
    setStored(next);
    editor.updatePreview(effect, next);
  };
  const rate = doc.sampleRate;
  const blocked = effect.needsSelection && !sel;
  const where =
    effect.kind === 'generate'
      ? sel
        ? `Replaces the selection (${formatLength((sel.end - sel.start) / rate)}).`
        : `Inserted at the cursor (${formatClock(cursor / rate, 2)}).`
      : effect.kind === 'mono' || effect.kind === 'stereo'
        ? 'Applies to the whole file.'
        : sel
          ? `Applies to the selection: ${formatClock(sel.start / rate, 2)}–${formatClock(sel.end / rate, 2)} (${formatLength((sel.end - sel.start) / rate)}).`
          : `Applies to the whole file (${formatLength(doc.length / rate)}).`;
  const Icon = effect.icon;
  const canPreview = !blocked && effect.kind !== 'mono' && effect.kind !== 'stereo' && effect.kind !== 'mute' && effect.kind !== 'bleep';

  return (
    <div className="ae-fx-editor">
      <div className="ae-fx-head">
        <Button size="sm" variant="ghost" iconOnly icon={<ArrowLeft />} title="All effects" onClick={onBack} />
        <Icon aria-hidden="true" className="ae-fx-head-icon" />
        <h3>{effect.name}</h3>
      </div>
      <p className="ae-fx-blurb">{effect.blurb}</p>
      <p className="ae-fx-where">{where}</p>
      {blocked && <Notice tone="warn">Select the part to change first: drag across the waveform.</Notice>}
      {effect.presets && (
        <div className="ae-presets" role="group" aria-label="Presets">
          {effect.presets.map((p) => {
            const on = Object.entries(p.params).every(([k, v]) => params[k] === v);
            return (
              <button key={p.label} type="button" className={`ae-preset${on ? ' is-on' : ''}`} aria-pressed={on} onClick={() => usePreset(p.params)}>
                {p.label}
              </button>
            );
          })}
        </div>
      )}
      <div className="ae-fx-controls">
        {effect.controls.map((c, i) => (
          <ControlView key={c.kind === 'eq' ? `eq${i}` : c.key} c={c} params={params} defaults={effect.defaults} sampleRate={doc.sampleRate} set={set} />
        ))}
        {effect.kind === 'generate' && sel && <p className="fl-hint">The length is the selection’s.</p>}
      </div>
      <EffectFacts effect={effect} params={params} stats={stats} />
      {effect.note && <p className="fl-hint">{effect.note}</p>}
      <div className="ae-fx-actions">
        {canPreview && (
          <Button
            variant="secondary"
            icon={previewing ? <Square /> : <Headphones />}
            onClick={() => (previewing ? editor.stopPreview() : void editor.startPreview(effect, params))}
            disabled={busy && !previewing}
            title={previewing ? 'Stop the preview (Space)' : 'Listen with the effect, in a loop. Change the settings while it plays.'}
          >
            {previewing ? 'Stop' : 'Preview'}
          </Button>
        )}
        <Button
          variant="primary"
          icon={<Check />}
          disabled={blocked || busy}
          onClick={async () => {
            const ok = await editor.applyEffect(effect, params);
            if (ok) {
              toast(`${effect.name}: done.`, { tone: 'success', action: { label: 'Undo', onClick: () => editor.undo() } });
              onBack();
            }
          }}
        >
          Apply
        </Button>
      </div>
    </div>
  );
}

/** The effects column: a list, or the settings of the chosen effect. */
export function EffectsPanel({ active, setActive }: { active: Effect | null; setActive: (e: Effect | null) => void }) {
  const channels = useEditor((s) => s.doc?.channels ?? 2);
  // An effect that doesn't fit the channels any more (e.g. after "Make mono") closes.
  useEffect(() => {
    if (active && !effectAvailable(active, channels)) setActive(null);
  }, [active, channels, setActive]);
  return (
    <aside className="ae-side fl-panel" aria-label="Effects">
      {active ? (
        <EffectEditor key={active.id} effect={active} onBack={() => setActive(null)} />
      ) : (
        <>
          <div className="ae-side-head">
            <h3>Effects</h3>
          </div>
          <EffectList onPick={(e) => (e.instant ? void applyInstant(e) : setActive(e))} />
        </>
      )}
    </aside>
  );
}

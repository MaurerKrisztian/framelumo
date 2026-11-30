import { Ban, Captions, Plus, Sparkles, Type } from 'lucide-react';
import { useState } from 'react';
import { FILTERS, TEXT_PRESETS, TRANSITIONS, textPresetStyle } from '../../core/presets';
import { adjacentBefore, trackClips } from '../../core/timeline';
import type { TransitionType } from '../../core/types';
import { addTextClip } from '../../state/actions';
import { editClips } from '../../state/props';
import { useEditor } from '../../state/store';
import { cls, Slider } from '../common/controls';

export function TextPanel() {
  return (
    <div className="panel-body">
      <button type="button" className="btn primary block" onClick={() => addTextClip()}>
        <Plus size={15} /> Add text
      </button>
      <button type="button" className="btn block" style={{ marginTop: 8 }} onClick={() => useEditor.getState().set({ leftTab: 'captions' })}>
        <Captions size={15} /> Auto subtitles from speech
      </button>
      <div className="panel-title" style={{ marginTop: 16 }}>
        Styles
      </div>
      <div className="preset-grid">
        {TEXT_PRESETS.map((p) => {
          const s = textPresetStyle(p);
          return (
            <button key={p.id} type="button" className="preset" onClick={() => addTextClip(p)} title={`Add "${p.name}" text at the playhead`}>
              <div className="preset-swatch" style={{ background: 'linear-gradient(135deg,#1f2433,#2c2440)' }}>
                <span
                  style={{
                    fontFamily: `"${s.fontFamily}", system-ui`,
                    fontWeight: s.fontWeight,
                    fontSize: Math.max(12, Math.min(24, s.fontSize / 6)),
                    color: s.color,
                    letterSpacing: s.letterSpacing / 6,
                    textTransform: s.uppercase ? 'uppercase' : undefined,
                    WebkitTextStroke: s.strokeWidth ? `${Math.min(2, s.strokeWidth / 5)}px ${s.strokeColor}` : undefined,
                    textShadow: s.shadowBlur ? `0 0 ${s.shadowBlur / 4}px ${s.shadowColor}` : undefined,
                    background: s.bgOpacity ? `${s.bgColor}${Math.round(s.bgOpacity * 255).toString(16).padStart(2, '0')}` : undefined,
                    padding: s.bgOpacity ? '2px 6px' : undefined,
                    borderRadius: s.bgOpacity ? 4 : undefined,
                    whiteSpace: 'nowrap',
                    maxWidth: '92%',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  {p.text.split('\n')[0]}
                </span>
              </div>
              <div className="preset-label">
                {p.name}
                <Type size={12} color="var(--text-faint)" />
              </div>
            </button>
          );
        })}
      </div>
      <p className="hint" style={{ marginTop: 12 }}>
        Text is added on an overlay track at the playhead. Drag it on the preview to position it, and style it in the inspector.
      </p>
    </div>
  );
}

function useVisualSelection() {
  const selection = useEditor((s) => s.selection);
  const clips = useEditor((s) => s.project.clips);
  return selection.map((id) => clips[id]).filter((c) => c && c.type !== 'audio');
}

export function FiltersPanel() {
  const sel = useVisualSelection();
  const current = sel[0]?.filter;
  const ids = sel.map((c) => c.id);
  const apply = (id: string | null) => {
    if (!ids.length) {
      useEditor.getState().toast('info', 'Select a clip on the timeline first.', 2200);
      return;
    }
    editClips(ids, (c) => {
      c.filter = id ? { id, intensity: c.filter?.intensity ?? 1 } : null;
    });
  };
  return (
    <div className="panel-body">
      {!ids.length && <p className="hint" style={{ marginBottom: 10 }}>Select one or more clips, then pick a look.</p>}
      {current && (
        <div style={{ marginBottom: 12 }}>
          <Slider
            label="Intensity"
            value={current.intensity}
            min={0}
            max={1}
            step={0.01}
            defaultValue={1}
            format={(v) => `${Math.round(v * 100)}%`}
            onChange={(v) => editClips(ids, (c) => c.filter && (c.filter.intensity = v), 'filter-int')}
          />
        </div>
      )}
      <div className="preset-grid">
        <button type="button" className={cls('preset', !current && ids.length > 0 && 'on')} onClick={() => apply(null)}>
          <div className="preset-swatch" style={{ background: 'var(--panel-3)' }}>
            <Ban size={20} color="var(--text-faint)" />
          </div>
          <div className="preset-label">None</div>
        </button>
        {FILTERS.map((f) => (
          <button key={f.id} type="button" className={cls('preset', current?.id === f.id && 'on')} onClick={() => apply(f.id)}>
            <div className="preset-swatch" style={{ background: `linear-gradient(135deg, ${f.swatch[0]}, ${f.swatch[1]})` }} />
            <div className="preset-label">{f.name}</div>
          </button>
        ))}
      </div>
    </div>
  );
}

export function TransitionsPanel() {
  const sel = useVisualSelection();
  const project = useEditor((s) => s.project);
  const [duration, setDuration] = useState(0.8);
  const current = sel[0]?.transitionIn?.type;
  const apply = (type: TransitionType | null) => {
    if (!sel.length) {
      useEditor.getState().toast('info', 'Select the clip that should transition in (the one after the cut).', 2800);
      return;
    }
    editClips(
      sel.map((c) => c.id),
      (c) => {
        c.transitionIn = type ? { type, duration: c.transitionIn?.duration ?? duration } : null;
      },
    );
  };
  const applyAll = (type: TransitionType) => {
    let n = 0;
    useEditor.getState().update((d) => {
      for (const t of d.tracks) {
        if (t.kind !== 'video') continue;
        for (const c of trackClips(d, t.id)) {
          if (adjacentBefore(d, c)) {
            c.transitionIn = { type, duration };
            n++;
          }
        }
      }
    });
    useEditor.getState().toast(n ? 'success' : 'info', n ? `Added ${n} transition${n > 1 ? 's' : ''}` : 'No cuts between adjacent clips found.', 2500);
  };
  const hasPrev = sel[0] ? !!adjacentBefore(project, sel[0]) : false;
  return (
    <div className="panel-body">
      <p className="hint" style={{ marginBottom: 10 }}>
        {sel.length
          ? hasPrev
            ? 'The transition blends the previous clip into the selected one, centred on the cut.'
            : 'No clip directly before the selection — the transition plays as an intro.'
          : 'Select the clip after a cut, then choose a transition.'}
      </p>
      <Slider label="Duration" value={duration} min={0.1} max={3} step={0.05} defaultValue={0.8} format={(v) => `${v.toFixed(2)}s`} onChange={setDuration} />
      <div className="preset-grid" style={{ marginTop: 10 }}>
        <button type="button" className={cls('preset', !current && sel.length > 0 && 'on')} onClick={() => apply(null)}>
          <div className="preset-swatch" style={{ background: 'var(--panel-3)' }}>
            <Ban size={20} color="var(--text-faint)" />
          </div>
          <div className="preset-label">None</div>
        </button>
        {TRANSITIONS.map((t) => (
          <button key={t.type} type="button" className={cls('preset', current === t.type && 'on')} onClick={() => apply(t.type)} title={t.hint}>
            <div className="preset-swatch">
              <TransitionIcon type={t.type} />
            </div>
            <div className="preset-label">{t.name}</div>
          </button>
        ))}
      </div>
      <button type="button" className="btn block" style={{ marginTop: 12 }} onClick={() => applyAll((current as TransitionType) ?? 'crossfade')}>
        <Sparkles size={14} /> Apply {current ? 'this' : 'crossfade'} to every cut
      </button>
    </div>
  );
}

function TransitionIcon({ type }: { type: TransitionType }) {
  const a = '#7c5cff';
  const b = '#22d3ee';
  const common = { width: '100%', height: '100%' };
  switch (type) {
    case 'crossfade':
      return <div style={{ ...common, background: `linear-gradient(90deg, ${a}, ${b})` }} />;
    case 'fade-black':
      return <div style={{ ...common, background: `linear-gradient(90deg, ${a}, #000 50%, ${b})` }} />;
    case 'fade-white':
      return <div style={{ ...common, background: `linear-gradient(90deg, ${a}, #fff 50%, ${b})` }} />;
    case 'wipe-left':
      return <div style={{ ...common, background: `linear-gradient(90deg, ${a} 55%, ${b} 55%)` }} />;
    case 'wipe-right':
      return <div style={{ ...common, background: `linear-gradient(90deg, ${b} 45%, ${a} 45%)` }} />;
    case 'wipe-up':
      return <div style={{ ...common, background: `linear-gradient(180deg, ${a} 55%, ${b} 55%)` }} />;
    case 'wipe-down':
      return <div style={{ ...common, background: `linear-gradient(180deg, ${b} 45%, ${a} 45%)` }} />;
    case 'circle':
      return <div style={{ ...common, background: `radial-gradient(circle, ${b} 35%, ${a} 36%)` }} />;
    case 'blur':
      return <div style={{ ...common, background: `linear-gradient(90deg, ${a}, ${b})`, filter: 'blur(4px)' }} />;
    default:
      return (
        <div style={{ ...common, background: a, position: 'relative', overflow: 'hidden' }}>
          <div
            style={{
              position: 'absolute',
              inset: 0,
              background: b,
              transform: type === 'slide-left' ? 'translateX(45%)' : type === 'slide-right' ? 'translateX(-45%)' : type === 'push-up' ? 'translateY(45%)' : 'scale(0.6)',
              borderRadius: type === 'zoom-in' ? 6 : 0,
            }}
          />
        </div>
      );
  }
}

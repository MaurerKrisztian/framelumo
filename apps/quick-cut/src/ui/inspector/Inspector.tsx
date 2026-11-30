import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  AudioLines,
  ChevronLeft,
  ChevronRight,
  Crosshair,
  FlipHorizontal2,
  FlipVertical2,
  Italic,
  Pipette,
  RotateCcw,
  Trash2,
  Unlink,
  Wand2,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { DEFAULT_ADJUST, DEFAULT_CHROMA, DEFAULT_CROP, DEFAULT_TRANSFORM } from '../../core/defaults';
import { clipProp } from '../../core/keyframes';
import { ANIMATIONS, FILTERS, FONTS, TRANSITIONS } from '../../core/presets';
import { formatTime } from '../../core/time';
import { adjacentBefore, moveClips, setClipSpeed, sourceDuration, trimClip } from '../../core/timeline';
import type { AnimProp, AnimType, BlendMode, Clip, ColorAdjust, FitMode, TextStyle, TransitionType } from '../../core/types';
import { engine } from '../../playback/engine';
import { deleteSelection, detachAudioOfSelection, normalizeClips } from '../../state/actions';
import { editClip, editClips, jumpKeyframe, keyframeState, setAnimated, toggleKeyframe } from '../../state/props';
import { useEditor, usePlayhead } from '../../state/store';
import { ColorField, IconButton, KeyframeButton, NumberField, Section, Segmented, Slider, Toggle } from '../common/controls';
import { ProjectSettings } from './ProjectSettings';

/** Re-render periodically while the playhead moves (for keyframed values). */
function usePlayheadTick(enabled: boolean) {
  const [, setT] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let last = 0;
    return usePlayhead.subscribe((s) => {
      const now = performance.now();
      if (!s.playing || now - last > 120) {
        last = now;
        setT(s.time);
      }
    });
  }, [enabled]);
}

export function Inspector() {
  const selection = useEditor((s) => s.selection);
  const clips = useEditor((s) => s.project.clips);
  const sel = selection.map((id) => clips[id]).filter(Boolean);
  return (
    <aside className="panel right-panel" aria-label="Inspector">
      {sel.length === 0 && <ProjectSettings />}
      {sel.length === 1 && <ClipInspector key={sel[0].id} clip={sel[0]} />}
      {sel.length > 1 && <MultiInspector clips={sel} />}
    </aside>
  );
}

const TYPE_LABEL: Record<string, string> = { video: 'Video', audio: 'Audio', image: 'Image', text: 'Text', color: 'Color' };

function ClipInspector({ clip }: { clip: Clip }) {
  const project = useEditor((s) => s.project);
  usePlayheadTick(Object.values(clip.keyframes).some((k) => k && k.length));
  const asset = clip.assetId ? project.assets[clip.assetId] : null;
  const visual = clip.type !== 'audio';
  const hasAudio = (clip.type === 'video' || clip.type === 'audio') && !!asset?.hasAudio;
  const isMedia = clip.type === 'video' || clip.type === 'audio';
  const id = clip.id;
  const hasKfs = Object.values(clip.keyframes).some((k) => k && k.length);

  return (
    <>
      <div className="inspector-head">
        <span className={`type-pill ${clip.type}`}>{TYPE_LABEL[clip.type]}</span>
        <input
          className="input name"
          value={clip.name}
          placeholder={TYPE_LABEL[clip.type]}
          onChange={(e) => editClip(id, (c) => (c.name = e.target.value), 'name')}
          onKeyDown={(e) => e.stopPropagation()}
          aria-label="Clip name"
        />
        {hasKfs && (
          <>
            <IconButton icon={<ChevronLeft size={15} />} size="small" title="Previous keyframe" onClick={() => { const t = jumpKeyframe(id, -1); if (t !== null) engine.seek(t); }} />
            <IconButton icon={<ChevronRight size={15} />} size="small" title="Next keyframe" onClick={() => { const t = jumpKeyframe(id, 1); if (t !== null) engine.seek(t); }} />
          </>
        )}
        <IconButton icon={<Trash2 size={15} />} title="Delete clip (Del)" onClick={() => deleteSelection(false)} />
      </div>
      <div className="panel-body" style={{ padding: 0 }}>
        <TimingSection clip={clip} />
        {clip.type === 'text' && clip.textStyle && <TextSection clip={clip} style={clip.textStyle} />}
        {clip.type === 'color' && (
          <Section id="color" title="Color">
            <div className="row">
              <span className="field-label" style={{ width: 92 }}>
                Fill
              </span>
              <ColorField value={clip.color} onChange={(v) => editClip(id, (c) => (c.color = v), 'color')} title="Clip color" />
            </div>
          </Section>
        )}
        {visual && <TransformSection clip={clip} />}
        {(clip.type === 'video' || clip.type === 'image') && <CropSection clip={clip} />}
        {isMedia && <SpeedSection clip={clip} />}
        {hasAudio && <AudioSection clip={clip} />}
        {visual && <AdjustSection clip={clip} />}
        {visual && <EffectsSection clip={clip} />}
        {(clip.type === 'video' || clip.type === 'image') && <ChromaSection clip={clip} />}
        {visual && <AnimationSection clip={clip} />}
        {visual && <TransitionSection clip={clip} />}
        {asset && (
          <Section id="source" title="Source" defaultOpen={false}>
            <dl className="stat-list">
              <dt>File</dt>
              <dd style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={asset.name}>
                {asset.name}
              </dd>
              {asset.width > 0 && (
                <>
                  <dt>Resolution</dt>
                  <dd>
                    {asset.width}×{asset.height}
                  </dd>
                </>
              )}
              {asset.videoCodec && (
                <>
                  <dt>Video</dt>
                  <dd>
                    {asset.videoCodec.toUpperCase()} {asset.fps ? `· ${Math.round(asset.fps * 100) / 100} fps` : ''}
                  </dd>
                </>
              )}
              {asset.audioCodec && (
                <>
                  <dt>Audio</dt>
                  <dd>
                    {asset.audioCodec.toUpperCase()} · {asset.sampleRate / 1000} kHz · {asset.channels}ch
                  </dd>
                </>
              )}
              {asset.duration > 0 && (
                <>
                  <dt>Length</dt>
                  <dd>{formatTime(asset.duration)}</dd>
                </>
              )}
            </dl>
          </Section>
        )}
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------

function TimingSection({ clip }: { clip: Clip }) {
  const id = clip.id;
  const project = useEditor((s) => s.project);
  const src = sourceDuration(project, clip);
  return (
    <Section id="timing" title="Timing">
      <div className="grid2">
        <NumberField
          label="Start"
          value={clip.start}
          step={0.04}
          min={0}
          suffix="s"
          onChange={(v) =>
            useEditor.getState().update(
              (d) => {
                const c = d.clips[id];
                if (c) moveClips(d, [id], Math.max(0, v) - c.start);
              },
              { coalesce: `${id}:start` },
            )
          }
        />
        <NumberField
          label="Length"
          value={clip.duration}
          step={0.04}
          min={0.04}
          suffix="s"
          onChange={(v) => useEditor.getState().update((d) => trimClip(d, id, 'end', d.clips[id].start + v), { coalesce: `${id}:dur` })}
        />
      </div>
      {isFinite(src) && (
        <div className="hint">
          Source {formatTime(clip.in)} → {formatTime(clip.in + clip.duration * clip.speed)} of {formatTime(src)}
        </div>
      )}
    </Section>
  );
}

// ---------------------------------------------------------------------------

function kf(clip: Clip, prop: AnimProp, value: number) {
  const st = keyframeState(clip, prop);
  return <KeyframeButton has={st.has} on={st.on} onClick={() => toggleKeyframe(clip.id, prop, value)} />;
}

function TransformSection({ clip }: { clip: Clip }) {
  const id = clip.id;
  const lt = Math.max(0, Math.min(clip.duration, usePlayhead.getState().time - clip.start));
  const v = (p: AnimProp) => clipProp(clip, p, lt);
  const t = clip.transform;
  const modified =
    t.x !== 0.5 || t.y !== 0.5 || t.scale !== 1 || t.rotation !== 0 || t.opacity !== 1 || t.flipH || t.flipV || Object.keys(clip.keyframes).some((k) => k !== 'volume');
  const showFit = clip.type === 'video' || clip.type === 'image';
  return (
    <Section
      id="transform"
      title="Transform"
      modified={modified}
      actions={
        <IconButton
          icon={<RotateCcw size={13} />}
          size="tiny"
          title="Reset transform"
          onClick={() =>
            editClip(id, (c) => {
              c.transform = { ...DEFAULT_TRANSFORM };
              for (const k of ['x', 'y', 'scale', 'rotation', 'opacity'] as const) delete c.keyframes[k];
            })
          }
        />
      }
    >
      {showFit && (
        <div className="field row2">
          <span className="field-label">Fit</span>
          <Segmented<FitMode>
            value={clip.fit}
            onChange={(f) => editClip(id, (c) => (c.fit = f))}
            options={[
              { value: 'contain', label: 'Fit', title: 'Show the whole frame' },
              { value: 'cover', label: 'Fill', title: 'Fill the canvas (crops edges)' },
              { value: 'stretch', label: 'Stretch', title: 'Stretch to the canvas' },
            ]}
          />
        </div>
      )}
      <div className="grid2">
        <div className="row" style={{ gap: 4 }}>
          {kf(clip, 'x', v('x'))}
          <NumberField label="X" value={v('x') * 100} step={0.5} precision={1} suffix="%" onChange={(n) => setAnimated(id, 'x', n / 100)} />
        </div>
        <div className="row" style={{ gap: 4 }}>
          {kf(clip, 'y', v('y'))}
          <NumberField label="Y" value={v('y') * 100} step={0.5} precision={1} suffix="%" onChange={(n) => setAnimated(id, 'y', n / 100)} />
        </div>
      </div>
      <Slider
        label="Scale"
        keyframe={kf(clip, 'scale', v('scale'))}
        value={v('scale')}
        min={0.05}
        max={4}
        step={0.01}
        defaultValue={1}
        format={(n) => `${Math.round(n * 100)}%`}
        parse={(s) => parseFloat(s) / 100}
        onChange={(n) => setAnimated(id, 'scale', n)}
      />
      <Slider
        label="Rotation"
        keyframe={kf(clip, 'rotation', v('rotation'))}
        value={v('rotation')}
        min={-180}
        max={180}
        step={0.5}
        defaultValue={0}
        format={(n) => `${n.toFixed(1)}°`}
        onChange={(n) => setAnimated(id, 'rotation', n)}
      />
      <Slider
        label="Opacity"
        keyframe={kf(clip, 'opacity', v('opacity'))}
        value={v('opacity')}
        min={0}
        max={1}
        step={0.01}
        defaultValue={1}
        format={(n) => `${Math.round(n * 100)}%`}
        parse={(s) => parseFloat(s) / 100}
        onChange={(n) => setAnimated(id, 'opacity', n)}
      />
      <div className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
        <button type="button" className={`btn small ${t.flipH ? 'primary' : ''}`} onClick={() => editClip(id, (c) => (c.transform.flipH = !c.transform.flipH))}>
          <FlipHorizontal2 size={13} /> Flip H
        </button>
        <button type="button" className={`btn small ${t.flipV ? 'primary' : ''}`} onClick={() => editClip(id, (c) => (c.transform.flipV = !c.transform.flipV))}>
          <FlipVertical2 size={13} /> Flip V
        </button>
        <button
          type="button"
          className="btn small"
          title="Center on the canvas"
          onClick={() =>
            editClip(id, (c) => {
              c.transform.x = 0.5;
              c.transform.y = 0.5;
              delete c.keyframes.x;
              delete c.keyframes.y;
            })
          }
        >
          <Crosshair size={13} /> Center
        </button>
      </div>
      {showFit && (
        <div className="row">
          <span className="field-label grow">Blurred background fill</span>
          <Toggle value={clip.bgBlur} onChange={(b) => editClip(id, (c) => (c.bgBlur = b))} title="Fill empty space with a blurred copy (great for vertical video)" />
        </div>
      )}
      <div className="hint">Tip: drag the clip on the preview, pull the corners to scale, the top knob rotates. The ◆ buttons add keyframes.</div>
    </Section>
  );
}

function CropSection({ clip }: { clip: Clip }) {
  const id = clip.id;
  const c = clip.crop;
  const modified = c.left || c.right || c.top || c.bottom;
  const s = (k: keyof typeof c, label: string) => (
    <Slider
      label={label}
      value={c[k]}
      min={0}
      max={0.9}
      step={0.005}
      defaultValue={0}
      format={(v) => `${Math.round(v * 100)}%`}
      parse={(x) => parseFloat(x) / 100}
      onChange={(v) => editClip(id, (cl) => (cl.crop[k] = Math.min(v, 0.95 - (k === 'left' ? cl.crop.right : k === 'right' ? cl.crop.left : k === 'top' ? cl.crop.bottom : cl.crop.top))), `crop-${k}`)}
    />
  );
  return (
    <Section
      id="crop"
      title="Crop"
      defaultOpen={false}
      modified={!!modified}
      actions={<IconButton icon={<RotateCcw size={13} />} size="tiny" title="Reset crop" onClick={() => editClip(id, (cl) => (cl.crop = { ...DEFAULT_CROP }))} />}
    >
      {s('left', 'Left')}
      {s('right', 'Right')}
      {s('top', 'Top')}
      {s('bottom', 'Bottom')}
    </Section>
  );
}

const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4, 8];

function SpeedSection({ clip }: { clip: Clip }) {
  const id = clip.id;
  const set = (v: number, coalesce?: string) => useEditor.getState().update((d) => setClipSpeed(d, id, v), coalesce ? { coalesce: `${id}:${coalesce}` } : undefined);
  return (
    <Section id="speed" title="Speed" modified={clip.speed !== 1} defaultOpen={clip.speed !== 1}>
      <div className="chips">
        {SPEEDS.map((s) => (
          <button key={s} type="button" className={`chip ${Math.abs(clip.speed - s) < 1e-3 ? 'on' : ''}`} onClick={() => set(s)}>
            {s}×
          </button>
        ))}
      </div>
      <Slider label="Custom" value={clip.speed} min={0.1} max={8} step={0.05} defaultValue={1} format={(v) => `${v.toFixed(2)}×`} onChange={(v) => set(v, 'speed')} />
      <div className="hint">Changing speed changes the clip length. Audio pitch follows the speed.</div>
    </Section>
  );
}

function AudioSection({ clip }: { clip: Clip }) {
  const id = clip.id;
  const lt = Math.max(0, Math.min(clip.duration, usePlayhead.getState().time - clip.start));
  const vol = clipProp(clip, 'volume', lt);
  const db = (g: number) => (g <= 0.0001 ? '−∞ dB' : `${(20 * Math.log10(g)).toFixed(1)} dB`);
  return (
    <Section id="audio" title="Audio" modified={clip.volume !== 1 || clip.fadeIn > 0 || clip.fadeOut > 0 || clip.muted}>
      <div className="row">
        <span className="field-label grow">Mute clip audio</span>
        <Toggle value={clip.muted} onChange={(m) => editClip(id, (c) => (c.muted = m))} />
      </div>
      <Slider
        label="Volume"
        keyframe={kf(clip, 'volume', vol)}
        value={vol}
        min={0}
        max={3}
        step={0.01}
        defaultValue={1}
        format={(v) => `${Math.round(v * 100)}%`}
        parse={(s) => parseFloat(s) / 100}
        onChange={(v) => setAnimated(id, 'volume', v)}
        disabled={clip.muted}
      />
      <div className="hint" style={{ textAlign: 'right', marginTop: -4 }}>
        {db(vol)}
      </div>
      <Slider
        label="Fade in"
        value={clip.fadeIn}
        min={0}
        max={Math.min(10, clip.duration)}
        step={0.05}
        defaultValue={0}
        format={(v) => `${v.toFixed(2)}s`}
        onChange={(v) => editClip(id, (c) => (c.fadeIn = Math.min(v, c.duration - c.fadeOut)), 'fadein')}
      />
      <Slider
        label="Fade out"
        value={clip.fadeOut}
        min={0}
        max={Math.min(10, clip.duration)}
        step={0.05}
        defaultValue={0}
        format={(v) => `${v.toFixed(2)}s`}
        onChange={(v) => editClip(id, (c) => (c.fadeOut = Math.min(v, c.duration - c.fadeIn)), 'fadeout')}
      />
      <div className="row" style={{ gap: 6 }}>
        <button
          type="button"
          className="btn small"
          onClick={() => {
            const n = normalizeClips([id]);
            if (!n) useEditor.getState().toast('info', 'Still analyzing the waveform — try again in a moment.');
          }}
        >
          <Wand2 size={13} /> Normalize
        </button>
        {clip.type === 'video' && (
          <button type="button" className="btn small" onClick={detachAudioOfSelection}>
            <Unlink size={13} /> Detach audio
          </button>
        )}
      </div>
    </Section>
  );
}

const ADJUST_FIELDS: { key: keyof ColorAdjust; label: string; min: number; max: number; fmt?: (v: number) => string }[] = [
  { key: 'exposure', label: 'Exposure', min: -2, max: 2, fmt: (v) => `${v > 0 ? '+' : ''}${v.toFixed(2)}` },
  { key: 'brightness', label: 'Brightness', min: -1, max: 1 },
  { key: 'contrast', label: 'Contrast', min: -1, max: 1 },
  { key: 'saturation', label: 'Saturation', min: -1, max: 1 },
  { key: 'temperature', label: 'Temperature', min: -1, max: 1 },
  { key: 'tint', label: 'Tint', min: -1, max: 1 },
  { key: 'hue', label: 'Hue', min: -180, max: 180, fmt: (v) => `${Math.round(v)}°` },
  { key: 'highlights', label: 'Highlights', min: -1, max: 1 },
  { key: 'shadows', label: 'Shadows', min: -1, max: 1 },
];

const pct = (v: number) => `${v > 0 ? '+' : ''}${Math.round(v * 100)}`;

function AdjustSection({ clip }: { clip: Clip }) {
  const id = clip.id;
  const a = clip.adjust;
  const modified = ADJUST_FIELDS.some((f) => a[f.key] !== 0) || !!clip.filter;
  return (
    <Section
      id="adjust"
      title="Color"
      modified={modified}
      defaultOpen={false}
      actions={
        <IconButton
          icon={<RotateCcw size={13} />}
          size="tiny"
          title="Reset color"
          onClick={() =>
            editClip(id, (c) => {
              for (const f of ADJUST_FIELDS) c.adjust[f.key] = 0;
              c.filter = null;
            })
          }
        />
      }
    >
      <div className="field row2">
        <span className="field-label">Filter</span>
        <select
          className="select"
          value={clip.filter?.id ?? ''}
          onChange={(e) => editClip(id, (c) => (c.filter = e.target.value ? { id: e.target.value, intensity: c.filter?.intensity ?? 1 } : null))}
        >
          <option value="">None</option>
          {FILTERS.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </select>
      </div>
      {clip.filter && (
        <Slider
          label="Intensity"
          value={clip.filter.intensity}
          min={0}
          max={1}
          step={0.01}
          defaultValue={1}
          format={(v) => `${Math.round(v * 100)}%`}
          onChange={(v) => editClip(id, (c) => c.filter && (c.filter.intensity = v), 'filter-int')}
        />
      )}
      {ADJUST_FIELDS.map((f) => (
        <Slider
          key={f.key}
          label={f.label}
          value={a[f.key]}
          min={f.min}
          max={f.max}
          step={(f.max - f.min) / 400}
          defaultValue={DEFAULT_ADJUST[f.key]}
          centered
          format={f.fmt ?? pct}
          parse={f.fmt ? undefined : (s) => parseFloat(s) / 100}
          onChange={(v) => editClip(id, (c) => (c.adjust[f.key] = v), `adj-${f.key}`)}
        />
      ))}
    </Section>
  );
}

function EffectsSection({ clip }: { clip: Clip }) {
  const id = clip.id;
  const a = clip.adjust;
  const modified = a.blur > 0 || a.sharpen > 0 || a.vignette > 0 || a.grain > 0 || clip.blend !== 'normal';
  const f = (key: 'blur' | 'sharpen' | 'vignette' | 'grain', label: string) => (
    <Slider
      label={label}
      value={a[key]}
      min={0}
      max={1}
      step={0.005}
      defaultValue={0}
      format={(v) => `${Math.round(v * 100)}`}
      parse={(s) => parseFloat(s) / 100}
      onChange={(v) => editClip(id, (c) => (c.adjust[key] = v), `fx-${key}`)}
    />
  );
  return (
    <Section id="effects" title="Effects" modified={modified} defaultOpen={false}>
      {f('blur', 'Blur')}
      {f('sharpen', 'Sharpen')}
      {needsGpu() && (a.sharpen > 0 || a.grain > 0) && <GpuHint />}
      {f('vignette', 'Vignette')}
      {f('grain', 'Film grain')}
      <div className="field row2">
        <span className="field-label">Blend</span>
        <select className="select" value={clip.blend} onChange={(e) => editClip(id, (c) => (c.blend = e.target.value as BlendMode))}>
          <option value="normal">Normal</option>
          <option value="multiply">Multiply</option>
          <option value="screen">Screen</option>
          <option value="add">Add</option>
          <option value="lighten">Lighten</option>
        </select>
      </div>
    </Section>
  );
}

const needsGpu = () => engine.backend === 'canvas2d';

function GpuHint() {
  return needsGpu() ? <div className="hint">Needs WebGL2, which this browser doesn’t provide — preview and export skip it.</div> : null;
}

function ChromaSection({ clip }: { clip: Clip }) {
  const id = clip.id;
  const ck = clip.chroma;
  const hasDropper = typeof window !== 'undefined' && 'EyeDropper' in window;
  return (
    <Section id="chroma" title="Chroma key (green screen)" modified={!!ck?.enabled} defaultOpen={!!ck?.enabled}>
      <div className="row">
        <span className="field-label grow">Remove a color</span>
        <Toggle value={!!ck?.enabled} onChange={(on) => editClip(id, (c) => (c.chroma = { ...(c.chroma ?? DEFAULT_CHROMA), enabled: on }))} />
      </div>
      {ck?.enabled && <GpuHint />}
      {ck?.enabled && (
        <>
          <div className="row">
            <span className="field-label" style={{ width: 92 }}>
              Key color
            </span>
            <ColorField value={ck.color} onChange={(v) => editClip(id, (c) => c.chroma && (c.chroma.color = v), 'ck-color')} />
            {hasDropper && (
              <button
                type="button"
                className="btn small"
                onClick={async () => {
                  try {
                    const ED = (window as unknown as { EyeDropper: new () => { open: () => Promise<{ sRGBHex: string }> } }).EyeDropper;
                    const r = await new ED().open();
                    editClip(id, (c) => c.chroma && (c.chroma.color = r.sRGBHex));
                  } catch {
                    /* canceled */
                  }
                }}
              >
                <Pipette size={13} /> Pick
              </button>
            )}
            <button type="button" className="btn small" onClick={() => editClip(id, (c) => c.chroma && (c.chroma.color = '#00ff00'))}>
              Green
            </button>
            <button type="button" className="btn small" onClick={() => editClip(id, (c) => c.chroma && (c.chroma.color = '#0047bb'))}>
              Blue
            </button>
          </div>
          <Slider label="Similarity" value={ck.similarity} min={0} max={1} step={0.005} defaultValue={DEFAULT_CHROMA.similarity} format={pct} onChange={(v) => editClip(id, (c) => c.chroma && (c.chroma.similarity = v), 'ck-sim')} />
          <Slider label="Smoothness" value={ck.smoothness} min={0} max={1} step={0.005} defaultValue={DEFAULT_CHROMA.smoothness} format={pct} onChange={(v) => editClip(id, (c) => c.chroma && (c.chroma.smoothness = v), 'ck-smooth')} />
          <Slider label="Spill" value={ck.spill} min={0} max={1} step={0.005} defaultValue={DEFAULT_CHROMA.spill} format={pct} onChange={(v) => editClip(id, (c) => c.chroma && (c.chroma.spill = v), 'ck-spill')} />
        </>
      )}
    </Section>
  );
}

function AnimationSection({ clip }: { clip: Clip }) {
  const id = clip.id;
  const opts = ANIMATIONS.filter((a) => !a.textOnly || clip.type === 'text');
  const row = (which: 'animIn' | 'animOut', label: string) => {
    const anim = clip[which];
    return (
      <>
        <div className="field row2">
          <span className="field-label">{label}</span>
          <select
            className="select"
            value={anim?.type ?? ''}
            onChange={(e) =>
              editClip(id, (c) => {
                const v = e.target.value as AnimType | '';
                c[which] = v ? { type: v, duration: c[which]?.duration ?? 0.5 } : null;
              })
            }
          >
            <option value="">None</option>
            {opts.map((a) => (
              <option key={a.type} value={a.type}>
                {a.name}
              </option>
            ))}
          </select>
        </div>
        {anim && (
          <Slider
            label="Duration"
            value={anim.duration}
            min={0.1}
            max={Math.max(0.2, Math.min(5, clip.duration))}
            step={0.05}
            defaultValue={0.5}
            format={(v) => `${v.toFixed(2)}s`}
            onChange={(v) => editClip(id, (c) => c[which] && (c[which]!.duration = v), `${which}-d`)}
          />
        )}
      </>
    );
  };
  return (
    <Section id="anim" title="Animation" modified={!!(clip.animIn || clip.animOut)} defaultOpen={clip.type === 'text'}>
      {row('animIn', 'In')}
      {row('animOut', 'Out')}
    </Section>
  );
}

function TransitionSection({ clip }: { clip: Clip }) {
  const id = clip.id;
  const project = useEditor((s) => s.project);
  const prev = adjacentBefore(project, clip);
  const tr = clip.transitionIn;
  return (
    <Section id="transition" title="Transition in" modified={!!tr} defaultOpen={!!tr}>
      <div className="field row2">
        <span className="field-label">Type</span>
        <select
          className="select"
          value={tr?.type ?? ''}
          onChange={(e) =>
            editClip(id, (c) => {
              const v = e.target.value as TransitionType | '';
              c.transitionIn = v ? { type: v, duration: c.transitionIn?.duration ?? 0.8 } : null;
            })
          }
        >
          <option value="">None</option>
          {TRANSITIONS.map((t) => (
            <option key={t.type} value={t.type}>
              {t.name}
            </option>
          ))}
        </select>
      </div>
      {tr && (
        <Slider
          label="Duration"
          value={tr.duration}
          min={0.1}
          max={3}
          step={0.05}
          defaultValue={0.8}
          format={(v) => `${v.toFixed(2)}s`}
          onChange={(v) => editClip(id, (c) => c.transitionIn && (c.transitionIn.duration = v), 'tr-d')}
        />
      )}
      <div className="hint">{prev ? `Blends from “${prev.name || prev.type}” into this clip, centred on the cut.` : 'No clip right before this one, so it plays as an intro from black.'}</div>
    </Section>
  );
}

// ---------------------------------------------------------------------------

function TextSection({ clip, style }: { clip: Clip; style: TextStyle }) {
  const id = clip.id;
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const f = () => {
      ref.current?.focus();
      ref.current?.select();
    };
    window.addEventListener('qc:focus-text', f);
    return () => window.removeEventListener('qc:focus-text', f);
  }, []);
  const s = (fn: (st: TextStyle) => void, key?: string) => editClip(id, (c) => c.textStyle && fn(c.textStyle), key);
  const font = FONTS.find((f) => f.family === style.fontFamily);
  return (
    <>
      <Section id="text" title="Text">
        <textarea
          ref={ref}
          className="textarea"
          value={clip.text}
          onChange={(e) => editClip(id, (c) => (c.text = e.target.value), 'text')}
          onKeyDown={(e) => e.stopPropagation()}
          aria-label="Text content"
          placeholder="Type your text…"
        />
        <div className="field row2">
          <span className="field-label">Font</span>
          <select className="select" value={style.fontFamily} onChange={(e) => s((st) => {
            st.fontFamily = e.target.value;
            const f = FONTS.find((x) => x.family === e.target.value);
            if (f && !f.weights.includes(st.fontWeight)) st.fontWeight = f.weights[f.weights.length - 1];
          })} style={{ fontFamily: `"${style.fontFamily}"` }}>
            {FONTS.map((f) => (
              <option key={f.family} value={f.family} style={{ fontFamily: `"${f.family}"` }}>
                {f.label}
              </option>
            ))}
          </select>
        </div>
        <div className="field row2">
          <span className="field-label">Weight</span>
          <div className="row" style={{ gap: 4 }}>
            <select className="select grow" value={style.fontWeight} onChange={(e) => s((st) => (st.fontWeight = Number(e.target.value)))}>
              {(font?.weights ?? [400, 700]).map((w) => (
                <option key={w} value={w}>
                  {w === 400 ? 'Regular' : w <= 600 ? 'Semibold' : w <= 700 ? 'Bold' : 'Black'} ({w})
                </option>
              ))}
            </select>
            <IconButton icon={<Italic size={14} />} size="small" title="Italic" active={style.italic} onClick={() => s((st) => (st.italic = !st.italic))} />
            <button type="button" className={`icon-btn small ${style.uppercase ? 'active' : ''}`} title="All caps" onClick={() => s((st) => (st.uppercase = !st.uppercase))} style={{ fontSize: 10.5, fontWeight: 800 }}>
              AA
            </button>
          </div>
        </div>
        <Slider label="Size" value={style.fontSize} min={12} max={400} step={1} defaultValue={96} format={(v) => `${Math.round(v)}px`} onChange={(v) => s((st) => (st.fontSize = v), 'fs')} />
        <div className="field row2">
          <span className="field-label">Color & align</span>
          <div className="row" style={{ gap: 6 }}>
            <ColorField value={style.color} onChange={(v) => s((st) => (st.color = v), 'color')} title="Text color" />
            <Segmented<'left' | 'center' | 'right'>
              value={style.align}
              onChange={(v) => s((st) => (st.align = v))}
              options={[
                { value: 'left', label: <AlignLeft size={13} />, title: 'Left' },
                { value: 'center', label: <AlignCenter size={13} />, title: 'Center' },
                { value: 'right', label: <AlignRight size={13} />, title: 'Right' },
              ]}
            />
          </div>
        </div>
        <Slider label="Line height" value={style.lineHeight} min={0.7} max={2.5} step={0.01} defaultValue={1.15} format={(v) => v.toFixed(2)} onChange={(v) => s((st) => (st.lineHeight = v), 'lh')} />
        <Slider label="Spacing" value={style.letterSpacing} min={-10} max={60} step={0.5} defaultValue={0} format={(v) => `${v.toFixed(1)}px`} onChange={(v) => s((st) => (st.letterSpacing = v), 'ls')} />
      </Section>
      <Section id="text-style" title="Outline, shadow & box" defaultOpen={false} modified={style.strokeWidth > 0 || style.bgOpacity > 0}>
        <div className="row">
          <span className="field-label" style={{ width: 92 }}>
            Outline
          </span>
          <ColorField value={style.strokeColor} onChange={(v) => s((st) => (st.strokeColor = v), 'sc')} title="Outline color" />
        </div>
        <Slider label="Outline width" value={style.strokeWidth} min={0} max={30} step={0.5} defaultValue={0} format={(v) => `${v.toFixed(1)}px`} onChange={(v) => s((st) => (st.strokeWidth = v), 'sw')} />
        <div className="row">
          <span className="field-label" style={{ width: 92 }}>
            Shadow
          </span>
          <ColorField value={style.shadowColor} onChange={(v) => s((st) => (st.shadowColor = v), 'shc')} title="Shadow color" />
        </div>
        <Slider label="Shadow blur" value={style.shadowBlur} min={0} max={80} step={1} defaultValue={12} format={(v) => `${Math.round(v)}px`} onChange={(v) => s((st) => (st.shadowBlur = v), 'shb')} />
        <Slider label="Shadow offset" value={style.shadowOffset} min={0} max={40} step={1} defaultValue={3} format={(v) => `${Math.round(v)}px`} onChange={(v) => s((st) => (st.shadowOffset = v), 'sho')} />
        <div className="row">
          <span className="field-label" style={{ width: 92 }}>
            Box
          </span>
          <ColorField value={style.bgColor} onChange={(v) => s((st) => (st.bgColor = v), 'bgc')} title="Background box color" />
        </div>
        <Slider label="Box opacity" value={style.bgOpacity} min={0} max={1} step={0.01} defaultValue={0} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => s((st) => (st.bgOpacity = v), 'bgo')} />
        {style.bgOpacity > 0 && (
          <>
            <Slider label="Box padding" value={style.bgPadding} min={0} max={100} step={1} defaultValue={24} format={(v) => `${Math.round(v)}px`} onChange={(v) => s((st) => (st.bgPadding = v), 'bgp')} />
            <Slider label="Box radius" value={style.bgRadius} min={0} max={100} step={1} defaultValue={16} format={(v) => `${Math.round(v)}px`} onChange={(v) => s((st) => (st.bgRadius = v), 'bgr')} />
          </>
        )}
      </Section>
    </>
  );
}

// ---------------------------------------------------------------------------

function MultiInspector({ clips }: { clips: Clip[] }) {
  const ids = clips.map((c) => c.id);
  const media = clips.filter((c) => c.type === 'video' || c.type === 'audio');
  const visual = clips.filter((c) => c.type !== 'audio');
  return (
    <>
      <div className="inspector-head">
        <span className="type-pill project">{clips.length} clips</span>
        <span className="grow" style={{ flex: 1 }} />
        <IconButton icon={<Trash2 size={15} />} title="Delete selected" onClick={() => deleteSelection(false)} />
      </div>
      <div className="panel-body" style={{ padding: 0 }}>
        {media.length > 0 && (
          <Section id="multi-audio" title="Audio">
            <Slider
              label="Volume"
              value={media[0].volume}
              min={0}
              max={3}
              step={0.01}
              defaultValue={1}
              format={(v) => `${Math.round(v * 100)}%`}
              onChange={(v) => editClips(media.map((c) => c.id), (c) => (c.volume = v), 'vol')}
            />
            <div className="row" style={{ gap: 6 }}>
              <button type="button" className="btn small" onClick={() => editClips(media.map((c) => c.id), (c) => (c.muted = true))}>
                <AudioLines size={13} /> Mute all
              </button>
              <button type="button" className="btn small" onClick={() => editClips(media.map((c) => c.id), (c) => (c.muted = false))}>
                Unmute all
              </button>
              <button type="button" className="btn small" onClick={() => normalizeClips(media.map((c) => c.id))}>
                <Wand2 size={13} /> Normalize
              </button>
            </div>
          </Section>
        )}
        {media.length > 0 && (
          <Section id="multi-speed" title="Speed">
            <div className="chips">
              {SPEEDS.map((s) => (
                <button key={s} type="button" className="chip" onClick={() => useEditor.getState().update((d) => media.forEach((c) => setClipSpeed(d, c.id, s)))}>
                  {s}×
                </button>
              ))}
            </div>
          </Section>
        )}
        {visual.length > 0 && (
          <Section id="multi-look" title="Look">
            <div className="field row2">
              <span className="field-label">Filter</span>
              <select className="select" defaultValue="" onChange={(e) => editClips(visual.map((c) => c.id), (c) => (c.filter = e.target.value ? { id: e.target.value, intensity: 1 } : null))}>
                <option value="">None</option>
                {FILTERS.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
            </div>
            <button type="button" className="btn small" onClick={() => editClips(ids, (c) => { c.adjust = { ...DEFAULT_ADJUST }; c.filter = null; })}>
              <RotateCcw size={13} /> Reset color on all
            </button>
          </Section>
        )}
      </div>
    </>
  );
}

import { useEffect, useState } from 'react';
import { ArrowDown, ArrowLeft, ArrowUp, ClipboardCopy, Play, RotateCcw, Sparkles, Trash2 } from 'lucide-react';
import { Button, Choices, Field, Range, Segmented, Select, Switch, toast } from '@framelumo/ui';
import { copyText } from '@framelumo/media/download';
import { camelotName, keyMatch, keyName } from '../engine/keys';
import { autoCues, medianBpm, MATCH_RANGE } from '../engine/plan';
import { EQ_KILL, type MixTrack, type TempoMode, type TransitionKind } from '../engine/types';
import { AUTO_TRANSITION, mixer, useMixer } from '../store';
import { CueEditor } from './CueEditor';
import { KIND_HINTS, KIND_LABELS, formatBpm, formatLength, songColor } from './format';
import { KIND_ICONS } from './SongList';

export function Inspector() {
  const selection = useMixer((s) => s.selection);
  const exists = useMixer((s) => !!selection && !!s.project?.tracks.some((t) => t.id === selection.id));
  return (
    <aside className="mx-side fl-panel" aria-label={selection ? (selection.kind === 'song' ? 'Song' : 'Transition') : 'Mix settings'}>
      {selection && exists ? (
        <>
          <button type="button" className="mx-back" onClick={() => mixer.select(null)}>
            <ArrowLeft aria-hidden="true" /> Mix settings
          </button>
          {selection.kind === 'song' ? <SongPanel id={selection.id} /> : <TransitionPanel id={selection.id} />}
        </>
      ) : (
        <MixPanel />
      )}
    </aside>
  );
}

// ---------------------------------------------------------------------------
// The mix
// ---------------------------------------------------------------------------

const TARGETS = [
  { value: -14, label: '−14 LUFS · streaming (Spotify, YouTube)' },
  { value: -11, label: '−11 LUFS · loud' },
  { value: -9, label: '−9 LUFS · club' },
  { value: -16, label: '−16 LUFS · podcasts, Apple Music' },
  { value: -18, label: '−18 LUFS · quiet, lots of headroom' },
];

const ALL_KINDS: { value: TransitionKind | 'auto' | ''; label: string }[] = [
  { value: '', label: 'Set every transition to…' },
  { value: 'auto', label: 'Automatic (the mixer chooses)' },
  ...(Object.keys(KIND_LABELS) as TransitionKind[]).map((k) => ({ value: k, label: KIND_LABELS[k] })),
];

function MixPanel() {
  const project = useMixer((s) => s.project);
  const plan = useMixer((s) => s.plan);
  if (!project) return null;
  const s = project.settings;
  const bpms = plan?.placements.map((p) => p.bpm) ?? [];
  const median = medianBpm(bpms);
  return (
    <div className="mx-panel">
      <h3>Mix settings</h3>
      <Field label="Tempo">
        <Choices<TempoMode>
          label="Tempo"
          value={s.tempo}
          onChange={(tempo) => mixer.setSettings({ tempo, bpm: tempo === 'fixed' ? (s.bpm ?? (median ? Math.round(median) : 124)) : s.bpm }, 'Tempo mode')}
          options={[
            { value: 'match', label: 'Beat-match', description: 'Songs keep their own tempo; beats line up in every transition' },
            { value: 'fixed', label: 'One tempo', description: 'The whole mix plays at one BPM, like a DJ set' },
            { value: 'original', label: 'Original speed', description: 'Nothing sped up or slowed down; plain crossfades' },
          ]}
        />
      </Field>
      {s.tempo === 'fixed' && (
        <Field label="Mix tempo" aside={<span className="fl-num">{formatBpm(s.bpm ?? median)} BPM</span>} hint="Songs more than 25% away keep their own tempo.">
          <Range value={s.bpm ?? median ?? 124} min={70} max={180} step={0.5} label="Mix tempo" onChange={(bpm) => mixer.setSettings({ bpm }, 'Mix tempo', true)} />
        </Field>
      )}
      <Switch checked={s.keyLock} onChange={(keyLock) => mixer.setSettings({ keyLock }, 'Key lock')} label="Keep the key" hint="Speed changes don’t change the pitch (time-stretching)" disabled={s.tempo === 'original'} />
      <Switch checked={s.level} onChange={(level) => mixer.setSettings({ level }, 'Loudness')} label="Even out loudness" hint="Every song at the same loudness" />
      {s.level && (
        <Field label="Loudness">
          <Select<number> options={TARGETS} value={s.target} label="Loudness target" onChange={(target) => mixer.setSettings({ target }, 'Loudness target')} />
        </Field>
      )}
      <Switch checked={s.limiter} onChange={(limiter) => mixer.setSettings({ limiter }, 'Limiter')} label="Limiter" hint="Keeps peaks under −1 dB, so nothing clips" />
      <Field label="Fade in the first song" aside={<span className="fl-num">{s.fadeIn ? `${s.fadeIn} s` : 'off'}</span>}>
        <Range value={s.fadeIn} min={0} max={20} step={0.5} label="Fade in" onChange={(fadeIn) => mixer.setSettings({ fadeIn }, 'Fade in', true)} />
      </Field>
      <Field label="Fade out the last song" aside={<span className="fl-num">{s.fadeOut ? `${s.fadeOut} s` : 'off'}</span>}>
        <Range value={s.fadeOut} min={0} max={30} step={0.5} label="Fade out" onChange={(fadeOut) => mixer.setSettings({ fadeOut }, 'Fade out', true)} />
      </Field>
      <Field label="Transitions">
        <Select<TransitionKind | 'auto' | ''>
          options={ALL_KINDS}
          value=""
          label="Set every transition"
          disabled={project.tracks.length < 2}
          onChange={(k) => {
            if (!k) return;
            mixer.setAllTransitions(k === 'auto' ? 'auto' : { kind: k });
          }}
        />
      </Field>
      <div className="mx-facts">
        <div>
          <span className="fl-dim">Length</span>
          <span className="fl-num">{plan ? formatLength(plan.duration) : '–'}</span>
        </div>
        <div>
          <span className="fl-dim">Tempo</span>
          <span className="fl-num">{bpms.some(Boolean) ? `${Math.round(Math.min(...bpms.filter((b): b is number => !!b)))}–${Math.round(Math.max(...bpms.filter((b): b is number => !!b)))} BPM` : '–'}</span>
        </div>
      </div>
      <div className="fl-btn-row">
        <Button
          size="sm"
          variant="secondary"
          icon={<ClipboardCopy />}
          disabled={!plan?.placements.length}
          onClick={() => void copyText(mixer.tracklistText(true)).then((ok) => toast(ok ? 'Tracklist copied.' : 'Copying isn’t allowed here.', { tone: ok ? 'success' : 'error' }))}
        >
          Copy tracklist
        </Button>
        <Button size="sm" variant="ghost" onClick={() => mixer.newMix()}>
          New mix
        </Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// A song
// ---------------------------------------------------------------------------

function TextField({ label, value, onCommit, placeholder }: { label: string; value: string; onCommit: (v: string) => void; placeholder?: string }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <Field label={label}>
      <input
        className="fl-input"
        value={draft}
        placeholder={placeholder}
        maxLength={200}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => draft !== value && onCommit(draft.trim())}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      />
    </Field>
  );
}

const dbLabel = (v: number) => (v <= EQ_KILL ? 'off' : `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`);
/** EQ sliders stop at -25 dB, which means "off". */
const EQ_MIN = -25;

function SongPanel({ id }: { id: string }) {
  const t = useMixer((s) => s.project?.tracks.find((x) => x.id === id) ?? null);
  const index = useMixer((s) => s.project?.tracks.findIndex((x) => x.id === id) ?? -1);
  const count = useMixer((s) => s.project?.tracks.length ?? 0);
  const a = useMixer((s) => (t ? (s.analyses[t.fileKey] ?? null) : null));
  const p = useMixer((s) => s.plan?.placements.find((x) => x.id === id) ?? null);
  const settings = useMixer((s) => s.project?.settings);
  const status = useMixer((s) => s.status[id]);
  if (!t || !settings) return null;
  const update = (patch: Partial<MixTrack>, label: string, merge = false) => mixer.updateTrack(id, patch, label, merge);
  const bpm = t.bpm ?? a?.bpm ?? null;
  const anchor = t.anchor ?? a?.anchor ?? 0;
  const auto = a ? autoCues(a, bpm, anchor) : null;
  const cueIn = p?.srcIn ?? t.in ?? auto?.in ?? 0;
  const cueOut = p?.srcOut ?? t.out ?? auto?.out ?? a?.duration ?? 0;
  const level = settings.level && a?.lufs != null ? Math.max(-24, Math.min(12, settings.target - a.lufs)) : 0;
  const eqSlider = (band: 'low' | 'mid' | 'high', label: string) => (
    <Field label={label} aside={<span className="fl-num">{dbLabel(t.eq[band])}</span>}>
      <Range
        value={Math.max(EQ_MIN, t.eq[band])}
        min={EQ_MIN}
        max={6}
        step={0.5}
        label={`${label} EQ`}
        onChange={(v) => update({ eq: { ...t.eq, [band]: v <= EQ_MIN ? EQ_KILL : v } }, 'EQ', true)}
      />
    </Field>
  );
  return (
    <div className="mx-panel">
      <div className="mx-panel-title">
        <span className="mx-dot" style={{ background: songColor(index) }} />
        <h3>
          Song {index + 1} <span className="fl-dim">of {count}</span>
        </h3>
        <div className="mx-panel-tools">
          <Button size="sm" variant="ghost" iconOnly icon={<Play />} title="Play from this song" disabled={!p} onClick={() => mixer.playSong(id)} />
          <Button size="sm" variant="ghost" iconOnly icon={<ArrowUp />} title="Move up (Alt+↑)" disabled={index <= 0} onClick={() => mixer.move(id, index - 1)} />
          <Button size="sm" variant="ghost" iconOnly icon={<ArrowDown />} title="Move down (Alt+↓)" disabled={index >= count - 1} onClick={() => mixer.move(id, index + 1)} />
          <Button size="sm" variant="ghost" iconOnly icon={<Trash2 />} title="Remove from the mix" onClick={() => mixer.remove([id])} />
        </div>
      </div>
      <TextField label="Title" value={t.title} onCommit={(title) => update({ title: title || t.name }, 'Rename song')} />
      <TextField label="Artist" value={t.artist} placeholder="For the tracklist" onCommit={(artist) => update({ artist }, 'Rename song')} />
      {status?.kind === 'error' && <p className="mx-error-text">This file can’t be read: {status.message}</p>}
      {a ? (
        <>
          <Field
            label="Plays from … to"
            aside={
              (t.in !== null || t.out !== null) && (
                <button type="button" className="mx-link" onClick={() => update({ in: null, out: null }, 'Cue points')}>
                  Automatic
                </button>
              )
            }
            hint="Drag the handles (they snap to bars; hold Alt for free placement). Click the waveform to listen."
          >
            <CueEditor a={a} p={p} cueIn={cueIn} cueOut={cueOut} bpm={bpm} anchor={anchor} color={songColor(index)} onChange={(i, o) => update({ in: i, out: o }, 'Cue points')} />
          </Field>
          <Field
            label="Tempo"
            aside={
              t.bpm !== null || t.anchor !== null ? (
                <button type="button" className="mx-link" onClick={() => update({ bpm: null, anchor: null }, 'Tempo')}>
                  As detected
                </button>
              ) : (
                <span className="fl-faint">{a.bpm ? `detected · ${Math.round(a.beatConfidence * 100)}% sure` : 'no steady beat found'}</span>
              )
            }
          >
            <div className="mx-tempo">
              <input
                className="fl-input fl-num"
                type="number"
                min={40}
                max={250}
                step={0.1}
                value={bpm ? Math.round(bpm * 100) / 100 : ''}
                placeholder="BPM"
                aria-label="Tempo in BPM"
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (v >= 40 && v <= 250) update({ bpm: v }, 'Tempo', true);
                }}
              />
              <Button size="sm" variant="secondary" disabled={!bpm} title="Half the tempo" onClick={() => bpm && update({ bpm: bpm / 2 }, 'Tempo')}>
                ½×
              </Button>
              <Button size="sm" variant="secondary" disabled={!bpm} title="Double the tempo" onClick={() => bpm && update({ bpm: bpm * 2 }, 'Tempo')}>
                2×
              </Button>
            </div>
          </Field>
          {bpm && (
            <Field label="Beat grid" hint="Move the grid if the first beat of the bar is off: a whole beat, or a little.">
              <div className="fl-btn-row mx-nudge">
                <Button size="sm" variant="ghost" onClick={() => update({ anchor: anchor - 60 / bpm }, 'Beat grid', true)}>
                  −1 beat
                </Button>
                <Button size="sm" variant="ghost" onClick={() => update({ anchor: anchor - 0.01 }, 'Beat grid', true)}>
                  −10 ms
                </Button>
                <Button size="sm" variant="ghost" onClick={() => update({ anchor: anchor + 0.01 }, 'Beat grid', true)}>
                  +10 ms
                </Button>
                <Button size="sm" variant="ghost" onClick={() => update({ anchor: anchor + 60 / bpm }, 'Beat grid', true)}>
                  +1 beat
                </Button>
              </div>
            </Field>
          )}
          <Field label="Volume" aside={<span className="fl-num">{`${t.gain > 0 ? '+' : ''}${t.gain.toFixed(1)} dB`}</span>} hint={settings.level && a.lufs !== null ? `Evened out by ${level > 0 ? '+' : ''}${level.toFixed(1)} dB (the song is ${a.lufs.toFixed(1)} LUFS).` : undefined}>
            <Range value={t.gain} min={-12} max={12} step={0.5} label="Volume" onChange={(gain) => update({ gain }, 'Volume', true)} />
          </Field>
          <div className="mx-eq">
            {eqSlider('low', 'Bass')}
            {eqSlider('mid', 'Mids')}
            {eqSlider('high', 'Treble')}
          </div>
          <dl className="mx-info">
            <dt>Key</dt>
            <dd>{a.key !== null ? `${keyName(a.key)} · ${camelotName(a.key)}` : 'unclear'}</dd>
            <dt>Length</dt>
            <dd className="fl-num">{formatLength(a.duration)}</dd>
            <dt>Loudness</dt>
            <dd className="fl-num">{a.lufs !== null ? `${a.lufs.toFixed(1)} LUFS` : '–'}</dd>
            <dt>File</dt>
            <dd className="mx-file" title={t.name}>
              {t.name}
            </dd>
          </dl>
        </>
      ) : (
        <p className="fl-dim">{status?.kind === 'analysing' ? 'Analysing tempo, beats and key…' : 'Waiting for the file.'}</p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// A transition
// ---------------------------------------------------------------------------

const BARS = [1, 2, 4, 8, 16, 32];

function TransitionPanel({ id }: { id: string }) {
  const tracks = useMixer((s) => s.project?.tracks);
  const plan = useMixer((s) => s.plan);
  const analyses = useMixer((s) => s.analyses);
  const tempoMode = useMixer((s) => s.project?.settings.tempo ?? 'match');
  if (!tracks) return null;
  const i = tracks.findIndex((t) => t.id === id);
  const from = tracks[i];
  const to = tracks[i + 1];
  if (!from || !to) return <p className="fl-dim">This is the last song: the mix ends with it.</p>;
  const pi = plan?.placements.findIndex((p) => p.id === id) ?? -1;
  const planned = plan?.transitions.find((t) => t.from === pi) ?? null;
  const next = from.next;
  const kind = planned?.kind ?? next.kind;
  const ka = analyses[from.fileKey]?.key ?? null;
  const kb = analyses[to.fileKey]?.key ?? null;
  const match = keyMatch(ka, kb);
  const overlap = ['blend', 'bass', 'filter'].includes(kind);
  const set = (patch: Partial<typeof next>, merge = false) => mixer.setTransition(id, { kind, bars: planned?.bars ?? next.bars, seconds: planned?.seconds ?? next.seconds, ...patch }, merge);
  const Choice = (k: TransitionKind) => {
    const Icon = KIND_ICONS[k];
    return { value: k, label: KIND_LABELS[k], description: KIND_HINTS[k], icon: <Icon /> };
  };
  return (
    <div className="mx-panel">
      <div className="mx-panel-title">
        <h3>Transition</h3>
        <div className="mx-panel-tools">
          <Button size="sm" variant="secondary" icon={<Play />} disabled={!planned} onClick={() => mixer.previewTransition(id)}>
            Listen
          </Button>
        </div>
      </div>
      <p className="mx-pair">
        <span className="mx-dot" style={{ background: songColor(i) }} /> <b>{from.title}</b>
        <span className="fl-faint"> into </span>
        <span className="mx-dot" style={{ background: songColor(i + 1) }} /> <b>{to.title}</b>
      </p>
      <Choices<TransitionKind | 'auto'>
        label="Transition"
        columns={140}
        value={next.auto ? 'auto' : next.kind}
        onChange={(k) => (k === 'auto' ? mixer.setTransition(id, { auto: true }) : mixer.setTransition(id, { kind: k, auto: false, bars: next.auto ? (planned?.bars ?? AUTO_TRANSITION.bars) : next.bars }))}
        options={[{ value: 'auto', label: 'Automatic', description: next.auto ? `Now: ${KIND_LABELS[kind]}` : 'The mixer chooses', icon: <Sparkles /> }, ...(Object.keys(KIND_LABELS) as TransitionKind[]).map(Choice)]}
      />
      {overlap && planned?.synced && (
        <Field label="Length" aside={<span className="fl-num">{formatLength(planned.end - planned.start)}</span>} hint="In bars of the outgoing song. Shortened when a song is too short for it.">
          <Segmented<number> label="Length in bars" value={planned.bars} onChange={(bars) => set({ bars })} options={BARS.map((b) => ({ value: b, label: String(b) }))} />
        </Field>
      )}
      {overlap && planned && !planned.synced && (
        <Field label="Length" aside={<span className="fl-num">{planned.seconds.toFixed(1)} s</span>}>
          <Range value={next.auto ? planned.seconds : next.seconds} min={0.5} max={30} step={0.5} label="Length in seconds" onChange={(seconds) => set({ seconds }, true)} />
        </Field>
      )}
      {kind === 'gap' && (
        <>
          <Field label="Fade out" aside={<span className="fl-num">{next.seconds.toFixed(1)} s</span>}>
            <Range value={next.seconds} min={0} max={15} step={0.5} label="Fade out" onChange={(seconds) => set({ seconds }, true)} />
          </Field>
          <Field label="Pause" aside={<span className="fl-num">{next.gap.toFixed(1)} s</span>}>
            <Range value={next.gap} min={0} max={10} step={0.5} label="Pause" onChange={(gap) => set({ gap }, true)} />
          </Field>
        </>
      )}
      <dl className="mx-info">
        <dt>Tempo</dt>
        <dd>
          {planned?.fromBpm && planned.toBpm ? (
            <>
              <span className="fl-num">
                {formatBpm(planned.fromBpm)} → {formatBpm(planned.toBpm)} BPM
              </span>
              <br />
              <span className="fl-dim">
                {planned.synced
                  ? planned.ratio === 1
                    ? 'Beats lined up, no speed change needed.'
                    : `Beats lined up: the next song plays ${Math.abs((planned.ratio - 1) * 100).toFixed(1)}% ${planned.ratio > 1 ? 'faster' : 'slower'}${tempoMode === 'match' ? ', then glides back to its own tempo.' : '.'}`
                  : tempoMode === 'original'
                    ? 'Original speed: not beat-matched.'
                    : overlap
                      ? `More than ${Math.round(MATCH_RANGE * 100)}% apart: too far to beat-match. An echo out or a cut works best.`
                      : 'Not beat-matched.'}
              </span>
            </>
          ) : (
            <span className="fl-dim">{planned ? 'One of the songs has no steady beat: a timed blend.' : 'Waiting for both songs.'}</span>
          )}
        </dd>
        <dt>Keys</dt>
        <dd>
          {match ? (
            <>
              <span className={`mx-keymatch is-${match}`}>
                {camelotName(ka)} → {camelotName(kb)}
              </span>{' '}
              <span className="fl-dim">{{ same: 'same key', good: 'in harmony', ok: 'close enough', clash: 'they clash; a bass swap or echo out hides it best' }[match]}</span>
            </>
          ) : (
            <span className="fl-dim">unclear</span>
          )}
        </dd>
      </dl>
      <div className="fl-btn-row">
        {!next.auto && (
          <Button size="sm" variant="ghost" icon={<RotateCcw />} onClick={() => mixer.setTransition(id, { auto: true })}>
            Back to automatic
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={() => mixer.setAllTransitions(next.auto ? 'auto' : { kind: next.kind, bars: next.bars, seconds: next.seconds, gap: next.gap })}>
          Use for every transition
        </Button>
      </div>
    </div>
  );
}

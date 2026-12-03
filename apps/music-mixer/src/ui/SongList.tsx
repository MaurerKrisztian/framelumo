import { Fragment, useMemo, useState, type DragEvent } from 'react';
import { AlertTriangle, ArrowDownUp, Blend, CircleSlash, FolderPlus, GripVertical, KeyRound, Loader2, Pause, Play, Plus, Repeat, Scissors, Sparkles, AudioLines, Funnel, X } from 'lucide-react';
import { Button, Select } from '@framelumo/ui';
import { camelot, camelotName, keyMatch, keyName } from '../engine/keys';
import type { SortMode } from '../engine/sort';
import type { MixTrack, PlannedTransition, TransitionKind } from '../engine/types';
import { pickFolder, pickSongs, type Picked } from '../files';
import { mixer, useMixer, type SongStatus } from '../store';
import { KIND_LABELS, formatBpm, formatTime, songColor } from './format';

export const KIND_ICONS: Record<TransitionKind, typeof Blend> = {
  blend: Blend,
  bass: AudioLines,
  filter: Funnel,
  echo: Repeat,
  cut: Scissors,
  gap: Pause,
};

/** Camelot wheel colours: neighbours on the wheel get neighbouring hues. */
export function keyColor(key: number | null): string {
  if (key === null) return 'var(--text-faint)';
  const c = camelot(key);
  return `hsl(${((c.n - 1) * 30 + 150) % 360} 70% ${c.minor ? 62 : 72}%)`;
}

const SORTS: { value: SortMode | ''; label: string }[] = [
  { value: '', label: 'Order songs…' },
  { value: 'smooth', label: 'Smoothest mix (tempo + key)' },
  { value: 'bpm-up', label: 'Tempo, slow to fast' },
  { value: 'bpm-down', label: 'Tempo, fast to slow' },
  { value: 'key', label: 'Key (Camelot wheel)' },
  { value: 'title', label: 'Name' },
  { value: 'shuffle', label: 'Shuffle' },
];

function StatusIcon({ st }: { st: SongStatus | undefined }) {
  if (!st || st.kind === 'ready') return null;
  if (st.kind === 'loading') return <Loader2 className="mx-spin" aria-label="Opening" />;
  if (st.kind === 'analysing')
    return (
      <span className="mx-progress fl-num" title="Analysing tempo, beats, key and loudness">
        <Loader2 className="mx-spin" aria-hidden="true" />
        {Math.round(st.progress * 100)}%
      </span>
    );
  if (st.kind === 'permission') return <KeyRound className="mx-warn" aria-label="Waiting for access" />;
  if (st.kind === 'missing') return <AlertTriangle className="mx-warn" aria-label="File not found" />;
  return (
    <span title={st.message}>
      <CircleSlash className="mx-error" aria-label={`Can’t be read: ${st.message}`} />
    </span>
  );
}

function SongRow({ t, index, dropMark, onDragStart, onDragOver, onDrop }: { t: MixTrack; index: number; dropMark: 'before' | 'after' | null; onDragStart: (e: DragEvent) => void; onDragOver: (e: DragEvent) => void; onDrop: (e: DragEvent) => void }) {
  const st = useMixer((s) => s.status[t.id]);
  const a = useMixer((s) => s.analyses[t.fileKey] ?? null);
  const placement = useMixer((s) => s.plan?.placements.find((p) => p.id === t.id) ?? null);
  const selected = useMixer((s) => s.selection?.kind === 'song' && s.selection.id === t.id);
  const bpm = t.bpm ?? a?.bpm ?? null;
  const key = a?.key ?? null;
  const length = placement ? placement.outAt - placement.inAt : a ? a.duration : null;
  const ready = st?.kind === 'ready';
  return (
    <li
      className={`mx-song${selected ? ' is-selected' : ''}${ready ? '' : ' is-pending'}${dropMark ? ` drop-${dropMark}` : ''}`}
      draggable
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onClick={() => mixer.select({ kind: 'song', id: t.id })}
      aria-selected={selected}
    >
      <span className="mx-grip" title="Drag to reorder (or Alt+↑/↓)">
        <GripVertical aria-hidden="true" />
      </span>
      <span className="mx-song-index fl-num" style={{ borderColor: songColor(index) }}>
        {index + 1}
      </span>
      <button
        type="button"
        className="mx-song-play"
        title="Play from this song"
        disabled={!placement}
        onClick={(e) => {
          e.stopPropagation();
          mixer.playSong(t.id);
        }}
      >
        <Play aria-hidden="true" />
      </button>
      <span className="mx-song-name" title={t.name}>
        <span className="mx-song-title">{t.title || t.name}</span>
        {t.artist && <span className="mx-song-artist">{t.artist}</span>}
      </span>
      <span className="mx-song-status">
        <StatusIcon st={st} />
      </span>
      <span className={`mx-song-bpm fl-num${t.bpm ? ' is-set' : ''}`} title={t.bpm ? 'Tempo set by you' : 'Detected tempo'}>
        {formatBpm(bpm)}
      </span>
      <span className="mx-song-key fl-num" style={{ color: keyColor(key) }} title={key !== null ? keyName(key) : 'Key unclear'}>
        {camelotName(key) || '–'}
      </span>
      <span className="mx-song-len fl-num fl-dim">{length !== null ? formatTime(length) : '–'}</span>
      <button
        type="button"
        className="mx-song-remove"
        title="Remove from the mix (Delete)"
        onClick={(e) => {
          e.stopPropagation();
          mixer.remove([t.id]);
        }}
      >
        <X aria-hidden="true" />
      </button>
    </li>
  );
}

function TransitionChip({ from, to, planned }: { from: MixTrack; to: MixTrack; planned: PlannedTransition | null }) {
  const selected = useMixer((s) => s.selection?.kind === 'transition' && s.selection.id === from.id);
  const ka = useMixer((s) => s.analyses[from.fileKey]?.key ?? null);
  const kb = useMixer((s) => s.analyses[to.fileKey]?.key ?? null);
  const kind = planned?.kind ?? from.next.kind;
  const Icon = KIND_ICONS[kind];
  const len = !planned
    ? ''
    : ['blend', 'bass', 'filter'].includes(kind)
      ? planned.synced
        ? `${planned.bars} ${planned.bars === 1 ? 'bar' : 'bars'}`
        : `${Math.round(planned.seconds * 10) / 10} s`
      : kind === 'gap'
        ? `${Math.round(from.next.gap * 10) / 10} s pause`
        : '';
  const match = keyMatch(ka, kb);
  const tempo = planned?.synced && planned.ratio !== 1 ? `${planned.ratio > 1 ? '+' : '−'}${Math.abs((planned.ratio - 1) * 100).toFixed(1)}%` : '';
  return (
    <li className={`mx-chip${selected ? ' is-selected' : ''}`}>
      <button type="button" className="mx-chip-main" onClick={() => mixer.select({ kind: 'transition', id: from.id })} title="Edit this transition">
        <Icon aria-hidden="true" />
        <span>{KIND_LABELS[kind]}</span>
        {len && <span className="fl-dim">{len}</span>}
        {from.next.auto && (
          <span className="mx-auto" title="Chosen by the mixer">
            <Sparkles aria-hidden="true" />
            auto
          </span>
        )}
        {planned && !planned.synced && ['blend', 'bass', 'filter'].includes(kind) && planned.fromBpm && planned.toBpm && (
          <span className="mx-chip-note" title="The tempos are too far apart to line up the beats">
            not beat-matched
          </span>
        )}
        {tempo && (
          <span className="fl-faint fl-num" title="Speed change of the next song while the beats are matched">
            {tempo}
          </span>
        )}
        {match && (
          <span className={`mx-keymatch is-${match}`} title={{ same: 'Same key', good: 'Keys in harmony', ok: 'Keys fit well enough', clash: 'Keys clash' }[match]}>
            {camelotName(ka)}→{camelotName(kb)}
          </span>
        )}
      </button>
      {planned && (
        <button type="button" className="mx-chip-play" title="Listen to this transition" onClick={() => mixer.previewTransition(from.id)}>
          <Play aria-hidden="true" />
        </button>
      )}
    </li>
  );
}

const EMPTY: MixTrack[] = [];

export function SongList({ onAdd }: { onAdd: (songs: Picked[]) => void }) {
  const tracks = useMixer((s) => s.project?.tracks ?? EMPTY);
  const plan = useMixer((s) => s.plan);
  const exporting = useMixer((s) => s.exporting);
  const [dragId, setDragId] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ id: string; side: 'before' | 'after' } | null>(null);

  /** The planned transition out of each song (by id). */
  const outOf = useMemo(() => {
    const m = new Map<string, PlannedTransition>();
    if (plan) for (const tr of plan.transitions) m.set(plan.placements[tr.from].id, tr);
    return m;
  }, [plan]);

  const finishDrop = () => {
    if (dragId && drop) {
      const from = tracks.findIndex((t) => t.id === dragId);
      let ins = tracks.findIndex((t) => t.id === drop.id) + (drop.side === 'after' ? 1 : 0);
      if (ins > from) ins--;
      mixer.move(dragId, ins);
    }
    setDragId(null);
    setDrop(null);
  };

  return (
    <section className="mx-list fl-panel" aria-label="Songs">
      <div className="mx-list-head">
        <h3>
          Songs <span className="fl-dim fl-num">{tracks.length}</span>
        </h3>
        <div className="mx-list-actions">
          <span className="mx-sort" title="Put the songs in an order">
            <ArrowDownUp aria-hidden="true" />
            <Select<SortMode | ''> options={SORTS} value="" label="Order songs" disabled={tracks.length < 2 || exporting} onChange={(v) => v && mixer.sort(v)} />
          </span>
          <Button size="sm" variant="secondary" icon={<Plus />} disabled={exporting} onClick={() => void pickSongs().then((s) => s.length && onAdd(s))}>
            Add songs
          </Button>
          <Button size="sm" variant="ghost" iconOnly icon={<FolderPlus />} title="Add a folder" disabled={exporting} onClick={() => void pickFolder().then((s) => s.length && onAdd(s))} />
        </div>
      </div>
      <ol className="mx-songs" onDragEnd={() => finishDrop()}>
        {tracks.map((t, i) => (
          <Fragment key={t.id}>
            <SongRow
              t={t}
              index={i}
              dropMark={drop?.id === t.id && dragId !== t.id ? drop.side : null}
              onDragStart={(e) => {
                setDragId(t.id);
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('application/x-mixer-song', t.id);
              }}
              onDragOver={(e) => {
                if (!dragId) return;
                e.preventDefault();
                const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                const side = e.clientY < r.top + r.height / 2 ? 'before' : 'after';
                if (drop?.id !== t.id || drop.side !== side) setDrop({ id: t.id, side });
              }}
              onDrop={(e) => {
                if (!dragId) return;
                e.preventDefault();
                finishDrop();
              }}
            />
            {i < tracks.length - 1 && <TransitionChip from={t} to={tracks[i + 1]} planned={outOf.get(t.id) ?? null} />}
          </Fragment>
        ))}
      </ol>
    </section>
  );
}

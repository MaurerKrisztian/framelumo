import { memo, useEffect, useRef, useState } from 'react';
import { Clock, Merge, Play, Plus, Redo2, Replace, Scissors, Trash2, Undo2 } from 'lucide-react';
import { Button, Segmented, toast } from '@framelumo/ui';
import { formatTimePrecise, parseTime } from '@framelumo/media';
import {
  countMatches,
  deleteCue,
  insertCue,
  LENGTHS,
  mergeWithNext,
  redo,
  replaceAll,
  setLength,
  shiftAll,
  splitCue,
  undo,
  updateCue,
  useStore,
  type CaptionLength,
  type Cue,
} from '../store';

interface Props {
  activeIndex: number;
  onSeek: (t: number, play?: boolean) => void;
  currentTime: () => number;
}

export function CaptionList({ activeIndex, onSeek, currentTime }: Props) {
  const { cues, past, future, words, length, busy } = useStore();
  const [tool, setTool] = useState<'find' | 'shift' | null>(null);
  const list = useRef<HTMLOListElement>(null);
  const editing = useRef(false);

  // Keep the caption being played in view (unless the user is typing).
  useEffect(() => {
    if (activeIndex < 0 || editing.current) return;
    const el = list.current?.children[activeIndex] as HTMLElement | undefined;
    el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [activeIndex]);

  return (
    <div className="sg-editor">
      <div className="sg-toolbar" role="toolbar" aria-label="Subtitle tools">
        <span className="sg-count">
          {cues.length} caption{cues.length === 1 ? '' : 's'}
        </span>
        <Button size="sm" variant="ghost" iconOnly icon={<Undo2 />} title="Undo (Ctrl+Z)" onClick={undo} disabled={!past.length || !!busy} />
        <Button size="sm" variant="ghost" iconOnly icon={<Redo2 />} title="Redo (Ctrl+Shift+Z)" onClick={redo} disabled={!future.length || !!busy} />
        <Button size="sm" variant={tool === 'find' ? 'secondary' : 'ghost'} iconOnly icon={<Replace />} title="Find and replace" onClick={() => setTool(tool === 'find' ? null : 'find')} disabled={!!busy} />
        <Button size="sm" variant={tool === 'shift' ? 'secondary' : 'ghost'} iconOnly icon={<Clock />} title="Shift all timings" onClick={() => setTool(tool === 'shift' ? null : 'shift')} disabled={!!busy} />
        <Button size="sm" variant="ghost" iconOnly icon={<Plus />} title="Add a caption at the current time" disabled={!!busy} onClick={() => {
          const t = currentTime();
          const before = [...cues].reverse().find((c) => c.start <= t);
          insertCue(before?.id ?? null, t);
        }} />
        {words && (
          <div className="sg-length" title="Regroup the recognised words into shorter or longer captions">
            <Segmented<CaptionLength>
              label="Caption length"
              options={(Object.keys(LENGTHS) as CaptionLength[]).map((k) => ({ value: k, label: LENGTHS[k].label }))}
              value={length}
              onChange={setLength}
              disabled={!!busy}
            />
          </div>
        )}
      </div>
      {tool === 'find' && <FindReplace />}
      {tool === 'shift' && <ShiftTimes />}

      <ol className="sg-cues" ref={list} onFocus={() => (editing.current = true)} onBlur={() => (editing.current = false)}>
        {cues.map((cue, i) => (
          <CueRow key={cue.id} cue={cue} index={i} active={i === activeIndex} hasNext={i < cues.length - 1} onSeek={onSeek} readOnly={!!busy} />
        ))}
      </ol>
      {!cues.length && !busy && <div className="fl-empty">No captions yet.</div>}
    </div>
  );
}

const CueRow = memo(function CueRow({ cue, index, active, hasNext, onSeek, readOnly }: { cue: Cue; index: number; active: boolean; hasNext: boolean; onSeek: (t: number, play?: boolean) => void; readOnly: boolean }) {
  const text = useRef<HTMLTextAreaElement>(null);
  return (
    <li className={`sg-cue${active ? ' is-active' : ''}`}>
      <div className="sg-cue-head">
        <button type="button" className="sg-cue-num" title="Play from here" onClick={() => onSeek(cue.start, true)}>
          <span>{index + 1}</span>
          <Play aria-hidden="true" />
        </button>
        <TimeField value={cue.start} label="Start" readOnly={readOnly} onChange={(t) => updateCue(cue.id, { start: t })} onFocusTime={() => onSeek(cue.start)} />
        <span className="fl-faint" aria-hidden="true">
          →
        </span>
        <TimeField value={cue.end} label="End" readOnly={readOnly} onChange={(t) => updateCue(cue.id, { end: t })} onFocusTime={() => onSeek(Math.max(cue.start, cue.end - 0.5))} />
        <span className="sg-cue-actions">
          <Button size="sm" variant="ghost" iconOnly icon={<Scissors />} title="Split at the cursor" disabled={readOnly} onClick={() => splitCue(cue.id, text.current?.selectionStart ?? Math.floor(cue.text.length / 2))} />
          {hasNext && <Button size="sm" variant="ghost" iconOnly icon={<Merge />} title="Merge with the next caption" disabled={readOnly} onClick={() => mergeWithNext(cue.id)} />}
          <Button size="sm" variant="ghost" iconOnly icon={<Trash2 />} title="Delete caption" disabled={readOnly} onClick={() => deleteCue(cue.id)} />
        </span>
      </div>
      <textarea
        ref={text}
        className="sg-cue-text"
        value={cue.text}
        rows={2}
        readOnly={readOnly}
        aria-label={`Caption ${index + 1} text`}
        spellCheck
        onFocus={() => onSeek(cue.start)}
        onChange={(e) => updateCue(cue.id, { text: e.target.value })}
      />
    </li>
  );
});

function TimeField({ value, label, onChange, onFocusTime, readOnly }: { value: number; label: string; onChange: (t: number) => void; onFocusTime: () => void; readOnly: boolean }) {
  const [text, setText] = useState(formatTimePrecise(value));
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!focused) setText(formatTimePrecise(value));
  }, [value, focused]);
  return (
    <input
      className="sg-time-input fl-mono"
      value={text}
      aria-label={label}
      readOnly={readOnly}
      onFocus={(e) => {
        setFocused(true);
        onFocusTime();
        e.currentTarget.select();
      }}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => {
        setFocused(false);
        const t = parseTime(text);
        if (t !== null && Math.abs(t - value) > 0.004) onChange(t);
        else setText(formatTimePrecise(value));
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') {
          setText(formatTimePrecise(value));
          e.currentTarget.blur();
        }
      }}
    />
  );
}

function FindReplace() {
  const { cues } = useStore();
  const [find, setFind] = useState('');
  const [replacement, setReplacement] = useState('');
  const [matchCase, setMatchCase] = useState(false);
  const matches = countMatches(find, matchCase);
  void cues;
  return (
    <div className="sg-tool">
      <input className="fl-input" placeholder="Find" value={find} onChange={(e) => setFind(e.target.value)} aria-label="Find" autoFocus />
      <input className="fl-input" placeholder="Replace with" value={replacement} onChange={(e) => setReplacement(e.target.value)} aria-label="Replace with" />
      <label className="sg-check">
        <input type="checkbox" checked={matchCase} onChange={(e) => setMatchCase(e.target.checked)} /> Match case
      </label>
      <span className="fl-faint sg-matches">{find ? `${matches} found` : ''}</span>
      <Button
        size="sm"
        variant="secondary"
        disabled={!matches}
        onClick={() => {
          const n = replaceAll(find, replacement, matchCase);
          toast(`Replaced ${n} time${n === 1 ? '' : 's'}`, { tone: 'success' });
        }}
      >
        Replace all
      </Button>
    </div>
  );
}

function ShiftTimes() {
  const [amount, setAmount] = useState('0.5');
  const apply = (sign: 1 | -1) => {
    const s = Number(amount.replace(',', '.'));
    if (!isFinite(s) || s <= 0) return;
    shiftAll(sign * s);
    toast(`Moved all captions ${sign > 0 ? 'later' : 'earlier'} by ${s} s`, { tone: 'success' });
  };
  return (
    <div className="sg-tool">
      <span className="fl-dim">Move every caption by</span>
      <div className="fl-input-group" style={{ width: 120 }}>
        <input className="fl-input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="Seconds" />
        <span className="fl-input-suffix">s</span>
      </div>
      <Button size="sm" variant="secondary" onClick={() => apply(-1)}>
        Earlier
      </Button>
      <Button size="sm" variant="secondary" onClick={() => apply(1)}>
        Later
      </Button>
    </div>
  );
}

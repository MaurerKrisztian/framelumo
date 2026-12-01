import { useEffect, useRef, useState } from 'react';
import { Maximize2, Pause, Play, Repeat, Scan, SkipBack, SkipForward, Square, Volume1, Volume2, VolumeX, ZoomIn, ZoomOut } from 'lucide-react';
import { Button } from '@framelumo/ui';
import { editor, useEditor } from '../store';
import { formatClock, parseClock } from './time';

/** A time you can type into ("1:23.456"); Enter or leaving the field applies it. */
export function TimeField({ label, value, onChange, disabled, max }: { label: string; value: number | null; onChange: (seconds: number) => void; disabled?: boolean; max?: number }) {
  const shown = value === null ? '' : formatClock(value);
  const [text, setText] = useState(shown);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!editing) setText(shown);
  }, [shown, editing]);
  const commit = () => {
    setEditing(false);
    const t = parseClock(text);
    if (t === null) setText(shown);
    else onChange(max !== undefined ? Math.min(max, t) : t);
  };
  return (
    <label className="ae-timefield">
      <span>{label}</span>
      <input
        className="fl-input fl-mono"
        value={editing ? text : shown}
        placeholder="–"
        disabled={disabled}
        inputMode="decimal"
        aria-label={label}
        onFocus={(e) => {
          setEditing(true);
          setText(shown);
          requestAnimationFrame(() => e.target.select());
        }}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          else if (e.key === 'Escape') {
            setText(shown);
            setEditing(false);
            (e.target as HTMLInputElement).blur();
          } else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && value !== null) {
            e.preventDefault();
            const step = (e.shiftKey ? 1 : 0.01) * (e.key === 'ArrowUp' ? 1 : -1);
            onChange(Math.max(0, value + step));
          }
        }}
      />
    </label>
  );
}

/** The big clock: the playhead while playing, else the cursor or selection start. */
function Clock() {
  const el = useRef<HTMLSpanElement>(null);
  const doc = useEditor((s) => s.doc);
  const playing = useEditor((s) => s.playing);
  const cursor = useEditor((s) => s.cursor);
  const selection = useEditor((s) => s.selection);
  useEffect(() => {
    const set = () => {
      const d = editor.state.doc;
      const p = editor.position();
      if (el.current && d) el.current.textContent = formatClock(Math.max(0, p) / d.sampleRate);
    };
    set();
    if (!playing) return;
    let raf = 0;
    const tick = () => {
      set();
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [playing, cursor, selection, doc]);
  return (
    <div className="ae-clock" title="Position">
      <span ref={el} className="fl-mono">
        0:00.000
      </span>
      {doc && <span className="ae-clock-total fl-mono">/ {formatClock(doc.length / doc.sampleRate, 1)}</span>}
    </div>
  );
}

/** Output level, left and right. */
function LevelMeter() {
  const bars = useRef<(HTMLDivElement | null)[]>([]);
  const playing = useEditor((s) => s.playing);
  useEffect(() => {
    const hold = [0, 0];
    let raf = 0;
    const tick = () => {
      const lv = editor.player.levels();
      lv.forEach((v, c) => {
        hold[c] = Math.max(v, hold[c] * 0.9);
        const db = hold[c] > 0 ? 20 * Math.log10(hold[c]) : -100;
        const f = Math.max(0, Math.min(1, (db + 54) / 54));
        const b = bars.current[c];
        if (b) {
          b.style.transform = `scaleX(${f})`;
          b.classList.toggle('is-hot', hold[c] >= 0.999);
        }
      });
      if (playing || hold.some((h) => h > 0.001)) raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [playing]);
  return (
    <div className="ae-meter" role="img" aria-label="Output level">
      {[0, 1].map((c) => (
        <div key={c} className="ae-meter-track">
          <div ref={(el) => void (bars.current[c] = el)} className="ae-meter-bar" />
        </div>
      ))}
    </div>
  );
}

export function Transport() {
  const doc = useEditor((s) => s.doc);
  const playing = useEditor((s) => s.playing);
  const loop = useEditor((s) => s.loop);
  const selection = useEditor((s) => s.selection);
  const cursor = useEditor((s) => s.cursor);
  const volume = useEditor((s) => s.volume);
  const preview = useEditor((s) => s.preview);
  if (!doc) return null;
  const rate = doc.sampleRate;
  const sec = (f: number) => f / rate;
  const total = doc.length / rate;
  const VolIcon = volume === 0 ? VolumeX : volume < 0.5 ? Volume1 : Volume2;

  return (
    <div className="ae-transport">
      <div className="ae-transport-play">
        <Button size="sm" variant="ghost" iconOnly icon={<SkipBack />} title="Go to the start (Home)" onClick={() => editor.setCursor(0)} />
        <Button
          variant="primary"
          iconOnly
          className="ae-play"
          icon={playing ? <Pause /> : <Play />}
          title={preview ? 'Stop the preview (Space)' : playing ? 'Pause (Space)' : selection ? 'Play the selection (Space)' : 'Play (Space)'}
          onClick={() => editor.togglePlay()}
        />
        <Button size="sm" variant="ghost" iconOnly icon={<Square />} title="Stop (Esc)" onClick={() => editor.stop()} />
        <Button size="sm" variant="ghost" iconOnly icon={<SkipForward />} title="Go to the end (End)" onClick={() => editor.setCursor(doc.length)} />
        <Button size="sm" variant="ghost" iconOnly icon={<Repeat />} className={loop ? 'is-on' : undefined} aria-pressed={loop} title={loop ? 'Loop is on (L)' : 'Loop (L)'} onClick={() => editor.toggleLoop()} />
      </div>
      <Clock />
      <div className="ae-transport-sel" role="group" aria-label="Selection">
        <TimeField
          label={selection ? 'Start' : 'Cursor'}
          value={selection ? sec(selection.start) : sec(cursor)}
          max={total}
          onChange={(t) => (selection ? editor.select({ start: t * rate, end: selection.end }) : editor.setCursor(t * rate))}
        />
        <TimeField label="End" value={selection ? sec(selection.end) : null} max={total} onChange={(t) => editor.select({ start: selection ? selection.start : cursor, end: t * rate })} />
        <TimeField
          label="Length"
          value={selection ? sec(selection.end - selection.start) : null}
          max={total}
          onChange={(t) => {
            const start = selection ? selection.start : cursor;
            editor.select({ start, end: start + t * rate });
          }}
        />
      </div>
      <div className="ae-transport-zoom" role="group" aria-label="Zoom">
        <Button size="sm" variant="ghost" iconOnly icon={<ZoomOut />} title="Zoom out (−)" onClick={() => editor.zoom(1 / 1.6)} />
        <Button size="sm" variant="ghost" iconOnly icon={<ZoomIn />} title="Zoom in (+)" onClick={() => editor.zoom(1.6)} />
        <Button size="sm" variant="ghost" iconOnly icon={<Scan />} title="Zoom to the selection (Z)" disabled={!selection} onClick={() => editor.zoomToSelection()} />
        <Button size="sm" variant="ghost" iconOnly icon={<Maximize2 />} title="Show the whole file (0)" onClick={() => editor.zoomFit()} />
      </div>
      <div className="ae-transport-vol">
        <button type="button" className="ae-vol-btn" title={volume === 0 ? 'Unmute' : 'Mute'} aria-label={volume === 0 ? 'Unmute' : 'Mute'} onClick={() => editor.setVolume(volume === 0 ? 1 : 0)}>
          <VolIcon aria-hidden="true" />
        </button>
        <input
          className="fl-range ae-vol"
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={volume}
          aria-label="Playback volume"
          style={{ '--fill': `${volume * 100}%` } as React.CSSProperties}
          onChange={(e) => editor.setVolume(Number(e.target.value))}
        />
        <LevelMeter />
      </div>
    </div>
  );
}

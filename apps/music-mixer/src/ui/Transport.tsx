import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Pause, Pencil, Play, SkipBack, SkipForward, Volume1, Volume2, VolumeX } from 'lucide-react';
import { Button } from '@framelumo/ui';
import { medianBpm } from '../engine/plan';
import { mixer, useMixer } from '../store';
import { formatTime } from './format';

/** The playhead time, updated every frame without re-rendering the page. */
function Clock({ duration }: { duration: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const playing = useMixer((s) => s.playing);
  useEffect(() => {
    let raf = 0;
    const hours = duration >= 3600;
    const tick = () => {
      if (ref.current) ref.current.textContent = formatTime(Math.min(duration, mixer.position), hours);
      if (playing) raf = requestAnimationFrame(tick);
    };
    tick();
    const unsub = mixer.engine.subscribe(() => !playing && tick());
    return () => {
      cancelAnimationFrame(raf);
      unsub();
    };
  }, [playing, duration]);
  return <span ref={ref} className="mx-clock-now fl-num" />;
}

function MixName() {
  const name = useMixer((s) => s.project?.name ?? '');
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(name);
  if (editing)
    return (
      <input
        className="fl-input mx-name-input"
        value={draft}
        autoFocus
        maxLength={120}
        aria-label="Mix name"
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          mixer.rename(draft);
          setEditing(false);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          if (e.key === 'Escape') setEditing(false);
        }}
      />
    );
  return (
    <button
      type="button"
      className="mx-name"
      title="Rename the mix"
      onClick={() => {
        setDraft(name);
        setEditing(true);
      }}
    >
      <span>{name}</span>
      <Pencil aria-hidden="true" />
    </button>
  );
}

export function Transport() {
  const playing = useMixer((s) => s.playing);
  const buffering = useMixer((s) => s.buffering);
  const plan = useMixer((s) => s.plan);
  const volume = useMixer((s) => s.volume);
  const tracks = useMixer((s) => s.project?.tracks.length ?? 0);
  const duration = plan?.duration ?? 0;
  const bpm = plan ? medianBpm(plan.placements.map((p) => p.bpm)) : null;
  const canPlay = !!plan?.placements.length;
  const VolIcon = volume === 0 ? VolumeX : volume < 0.5 ? Volume1 : Volume2;
  return (
    <div className="mx-transport">
      <Button variant="ghost" iconOnly icon={<SkipBack />} title="Previous transition ([)" disabled={!canPlay} onClick={() => mixer.jump(-1)} />
      <Button
        variant="primary"
        size="lg"
        iconOnly
        className="mx-play"
        icon={playing ? <Pause /> : <Play />}
        title={playing ? 'Pause (Space)' : 'Play (Space)'}
        disabled={!canPlay}
        onClick={() => mixer.toggle()}
      />
      <Button variant="ghost" iconOnly icon={<SkipForward />} title="Next transition (])" disabled={!canPlay} onClick={() => mixer.jump(1)} />
      <div className="mx-clock">
        <Clock duration={duration} />
        <span className="fl-faint fl-num"> / {formatTime(duration)}</span>
        {buffering && <span className="mx-buffering">loading…</span>}
      </div>
      <label className="mx-volume" title="Volume (only for listening here)">
        <VolIcon aria-hidden="true" />
        <input
          type="range"
          className="fl-range"
          min={0}
          max={1}
          step={0.01}
          value={volume}
          aria-label="Volume"
          style={{ '--fill': `${volume * 100}%` } as CSSProperties}
          onChange={(e) => mixer.setVolume(Number(e.target.value))}
        />
      </label>
      <div className="mx-title">
        <MixName />
        <span className="fl-dim fl-num mx-stats">
          {tracks} {tracks === 1 ? 'song' : 'songs'}
          {bpm ? ` · ${Math.round(bpm)} BPM` : ''}
        </span>
      </div>
    </div>
  );
}

import { useEffect, useRef, useState } from 'react';
import { Pause, Play, RotateCcw } from 'lucide-react';
import { Button, Dialog, TrimSlider, useObjectUrl } from '@framelumo/ui';
import { formatBytes, formatDuration, formatTimePrecise, parseTime } from '@framelumo/media';
import type { Job } from '../jobs';
import { planJob, type Trim } from '../plan';
import type { Settings } from '../settings';

/** Picks the part of a video to keep, with a live preview and the new size estimate. */
export function TrimDialog({ job, settings, onClose, onSave }: { job: Job; settings: Settings; onClose: () => void; onSave: (trim: Trim | null) => void }) {
  const duration = job.info!.duration;
  const [range, setRange] = useState<Trim>(job.trim ?? { start: 0, end: duration });
  const [time, setTime] = useState(range.start);
  const [playing, setPlaying] = useState(false);
  const [canPreview, setCanPreview] = useState(true);
  const video = useRef<HTMLVideoElement>(null);
  const url = useObjectUrl(job.file);
  const plan = planJob(job.info!, settings, range);

  // Stop at the end of the selection while playing.
  useEffect(() => {
    const v = video.current;
    if (!v) return;
    const onTime = () => {
      setTime(v.currentTime);
      if (!v.paused && v.currentTime >= range.end) {
        v.pause();
        v.currentTime = range.end;
      }
    };
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    v.addEventListener('timeupdate', onTime);
    v.addEventListener('play', onPlay);
    v.addEventListener('pause', onPause);
    return () => {
      v.removeEventListener('timeupdate', onTime);
      v.removeEventListener('play', onPlay);
      v.removeEventListener('pause', onPause);
    };
  }, [range.end, url]);

  const seek = (t: number) => {
    setTime(t);
    if (video.current && canPreview) video.current.currentTime = t;
  };

  const togglePlay = () => {
    const v = video.current;
    if (!v) return;
    if (v.paused) {
      if (v.currentTime < range.start || v.currentTime >= range.end - 0.05) v.currentTime = range.start;
      void v.play().catch(() => setCanPreview(false));
    } else v.pause();
  };

  const setPoint = (which: 'start' | 'end', value: number) => {
    const t = Math.min(duration, Math.max(0, value));
    setRange((r) => (which === 'start' ? { start: Math.min(t, r.end - 0.1), end: r.end } : { start: r.start, end: Math.max(t, r.start + 0.1) }));
  };

  const full = range.start <= 0.01 && range.end >= duration - 0.01;

  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={`Trim · ${job.file.name}`}
      footer={
        <>
          <Button variant="ghost" icon={<RotateCcw />} onClick={() => setRange({ start: 0, end: duration })} disabled={full}>
            Reset
          </Button>
          <span style={{ flex: 1 }} />
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => onSave(full ? null : range)}>
            Save trim
          </Button>
        </>
      }
    >
      <div className="vc-trim">
        <div className="vc-trim-player">
          {canPreview && url ? (
            <video ref={video} src={url} preload="auto" playsInline onError={() => setCanPreview(false)} onLoadedMetadata={(e) => (e.currentTarget.currentTime = range.start)} onClick={togglePlay} />
          ) : (
            <div className="vc-trim-noplay">Preview isn’t available for this format in your browser, but you can still set the times below.</div>
          )}
        </div>
        <div className="vc-trim-controls">
          <Button variant="secondary" iconOnly icon={playing ? <Pause /> : <Play />} title={playing ? 'Pause' : 'Play selection'} onClick={togglePlay} disabled={!canPreview} />
          <div style={{ flex: 1 }}>
            <TrimSlider duration={duration} start={range.start} end={range.end} playhead={time} onChange={(start, end) => setRange({ start, end })} onSeek={seek} formatTime={formatTimePrecise} />
          </div>
        </div>
        <div className="vc-trim-times">
          <TimeInput label="Start" value={range.start} onChange={(t) => setPoint('start', t)} onSetCurrent={() => setPoint('start', time)} />
          <div className="vc-trim-summary">
            <strong>{formatDuration(range.end - range.start)}</strong> selected
            {!plan.error && (
              <div className="fl-faint">
                {plan.estimateIsLimit ? '≤ ' : '≈ '}
                {formatBytes(plan.estimate)} · {plan.summary}
              </div>
            )}
            {plan.notes.map((n) => (
              <div key={n.text} className="vc-trim-note">
                {n.text}
              </div>
            ))}
          </div>
          <TimeInput label="End" value={range.end} onChange={(t) => setPoint('end', t)} onSetCurrent={() => setPoint('end', time)} />
        </div>
      </div>
    </Dialog>
  );
}

function TimeInput({ label, value, onChange, onSetCurrent }: { label: string; value: number; onChange: (t: number) => void; onSetCurrent: () => void }) {
  const [text, setText] = useState(formatTimePrecise(value));
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!editing) setText(formatTimePrecise(value));
  }, [value, editing]);
  const commit = () => {
    setEditing(false);
    const t = parseTime(text);
    if (t !== null) onChange(t);
    else setText(formatTimePrecise(value));
  };
  return (
    <div className="vc-time">
      <label className="fl-label">{label}</label>
      <input
        className="fl-input fl-mono"
        value={text}
        aria-label={`${label} time`}
        onFocus={() => setEditing(true)}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()}
      />
      <Button size="sm" variant="ghost" onClick={onSetCurrent}>
        Use current time
      </Button>
    </div>
  );
}

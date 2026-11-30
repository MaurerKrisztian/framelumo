import {
  Camera,
  ChevronFirst,
  ChevronLast,
  Maximize,
  Pause,
  Play,
  Repeat,
  StepBack,
  StepForward,
  Volume1,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { type RefObject, useEffect, useRef } from 'react';
import { formatTimecode } from '../../core/time';
import { projectDuration } from '../../core/timeline';
import { engine } from '../../playback/engine';
import { snapshotFrame } from '../../state/actions';
import { useEditor, usePlayhead, type PreviewQuality } from '../../state/store';
import { IconButton } from '../common/controls';

export function Transport({ stageRef }: { stageRef: RefObject<HTMLDivElement | null> }) {
  const playing = usePlayhead((s) => s.playing);
  const loop = usePlayhead((s) => s.loop);
  const volume = usePlayhead((s) => s.volume);
  const setPh = usePlayhead((s) => s.set);
  const fps = useEditor((s) => s.project.fps);
  const duration = useEditor((s) => projectDuration(s.project));
  const quality = useEditor((s) => s.previewQuality);
  const set = useEditor((s) => s.set);
  const timeRef = useRef<HTMLSpanElement>(null);
  const prevVolume = useRef(1);
  // Hours only take up space when the project is that long.
  const withHours = duration >= 3600;

  // Update the timecode without re-rendering the whole bar 60 times a second.
  useEffect(() => {
    const update = () => {
      const t = useEditor.getState().previewTime ?? usePlayhead.getState().time;
      if (timeRef.current) timeRef.current.textContent = formatTimecode(t, fps || 30, withHours);
    };
    update();
    const u1 = usePlayhead.subscribe(update);
    const u2 = useEditor.subscribe((s, p) => s.previewTime !== p.previewTime && update());
    return () => {
      u1();
      u2();
    };
  }, [fps, withHours]);

  const VolIcon = volume === 0 ? VolumeX : volume < 0.5 ? Volume1 : Volume2;
  return (
    <div className="transport">
      <IconButton icon={<ChevronFirst size={17} />} title="Go to start (Home)" onClick={() => engine.seek(0)} />
      <IconButton icon={<StepBack size={16} />} title="Previous frame (←)" onClick={() => engine.stepFrames(-1)} />
      <button type="button" className="play-btn" title={playing ? 'Pause (Space)' : 'Play (Space)'} aria-label={playing ? 'Pause' : 'Play'} onClick={() => engine.toggle()}>
        {playing ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" style={{ marginLeft: 2 }} />}
      </button>
      <IconButton icon={<StepForward size={16} />} title="Next frame (→)" onClick={() => engine.stepFrames(1)} />
      <IconButton icon={<ChevronLast size={17} />} title="Go to end (End)" onClick={() => engine.seek(duration)} />
      <div className="timecode" title="Current time / total duration">
        <span ref={timeRef} className="now">
          {formatTimecode(0, fps || 30, withHours)}
        </span>
        <span className="total"> / {formatTimecode(duration, fps || 30, withHours)}</span>
      </div>
      <div style={{ flex: 1 }} />
      <IconButton
        icon={<Repeat size={15} />}
        title={loop ? 'Loop: on (plays the in/out range if set)' : 'Loop: off'}
        active={loop}
        onClick={() => setPh({ loop: !loop })}
      />
      <div
        className="volume"
        title={`Preview volume ${Math.round(volume * 100)}% (scroll to adjust)`}
        onWheel={(e) => {
          const step = e.deltaY < 0 ? 0.05 : -0.05;
          setPh({ volume: Math.round(Math.max(0, Math.min(1, volume + step)) * 100) / 100 });
        }}
      >
        <IconButton
          icon={<VolIcon size={16} />}
          title={volume === 0 ? 'Unmute preview' : 'Mute preview'}
          size="small"
          onClick={() => {
            if (volume > 0) {
              prevVolume.current = volume;
              setPh({ volume: 0 });
            } else setPh({ volume: prevVolume.current || 1 });
          }}
        />
        <input
          className="range"
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={volume}
          style={{ ['--pct' as string]: `${volume * 100}%` }}
          onChange={(e) => setPh({ volume: Number(e.target.value) })}
          aria-label="Preview volume"
          aria-valuetext={`${Math.round(volume * 100)}%`}
        />
      </div>
      <select
        className="select desktop-only quality-select"
        style={{ width: 92, height: 28, fontSize: 12 }}
        value={quality}
        onChange={(e) => set({ previewQuality: e.target.value as PreviewQuality })}
        title="Preview resolution (lower is faster)"
        aria-label="Preview quality"
      >
        <option value="auto">Auto</option>
        <option value="full">Full</option>
        <option value="half">Half</option>
        <option value="quarter">Quarter</option>
      </select>
      <IconButton icon={<Camera size={16} />} title="Save current frame as PNG" onClick={() => void snapshotFrame()} />
      <IconButton
        icon={<Maximize size={15} />}
        title="Fullscreen preview (F)"
        onClick={() => {
          const el = stageRef.current;
          if (!el) return;
          if (document.fullscreenElement) void document.exitFullscreen();
          else void el.requestFullscreen?.();
        }}
      />
    </div>
  );
}

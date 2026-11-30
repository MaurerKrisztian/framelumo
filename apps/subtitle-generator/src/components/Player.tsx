import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { Music } from 'lucide-react';
import { useObjectUrl } from '@framelumo/ui';
import type { MediaInfo } from '@framelumo/media';
import { captionAt } from '@framelumo/whisper';
import { drawCaption, loadLookFonts, type CaptionLook } from '@framelumo/whisper';
import type { Cue } from '../store';

export interface PlayerApi {
  seek(t: number, play?: boolean): void;
  togglePlay(): void;
  time(): number;
}

interface Props {
  file: File;
  info: MediaInfo;
  cues: Cue[];
  look: CaptionLook;
  /** Called about 10 times a second with the playback position. */
  onTime: (t: number) => void;
}

/**
 * Plays the file with the captions drawn on top, using the same drawing code as the burned-in
 * export. Audio files get a dark 16:9 stage instead of a picture.
 */
export const Player = forwardRef<PlayerApi, Props>(function Player({ file, info, cues, look, onTime }, ref) {
  const url = useObjectUrl(file);
  const media = useRef<HTMLVideoElement & HTMLAudioElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);
  const isVideo = !!info.video;
  const aspect = info.video ? info.video.width / info.video.height : 16 / 9;
  const latest = useRef({ cues, look, onTime });
  latest.current = { cues, look, onTime };
  const lastText = useRef<string | null>(null);
  const lastReport = useRef(0);

  useImperativeHandle(ref, () => ({
    seek(t, play) {
      const m = media.current;
      if (!m) return;
      m.currentTime = Math.max(0, t);
      if (play) void m.play().catch(() => {});
      draw(true);
    },
    togglePlay() {
      const m = media.current;
      if (!m) return;
      if (m.paused) void m.play().catch(() => {});
      else m.pause();
    },
    time: () => media.current?.currentTime ?? 0,
  }));

  /** Sizes the overlay to the visible picture (object-fit: contain) and draws the current caption. */
  const draw = (force = false) => {
    const c = canvas.current;
    const b = box.current;
    const m = media.current;
    if (!c || !b || !m) return;
    const t = m.currentTime;
    const { cues: list, look: lk, onTime: report } = latest.current;
    const now = performance.now();
    if (now - lastReport.current > 90 || force) {
      lastReport.current = now;
      report(t);
    }
    const bw = b.clientWidth;
    const bh = b.clientHeight;
    const w = Math.min(bw, bh * aspect);
    const h = w / aspect;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const pw = Math.round(w * dpr);
    const ph = Math.round(h * dpr);
    const i = captionAt(list, t);
    const text = i >= 0 ? list[i].text : '';
    const key = `${text}|${pw}x${ph}|${lk.style}${lk.size}${lk.position}`;
    if (!force && key === lastText.current) return;
    lastText.current = key;
    if (c.width !== pw || c.height !== ph) {
      c.width = pw;
      c.height = ph;
      c.style.width = `${w}px`;
      c.style.height = `${h}px`;
    }
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, pw, ph);
    if (text) drawCaption(ctx, text, pw, ph, lk);
  };

  // Redraw on every displayed frame while playing (requestVideoFrameCallback when available).
  useEffect(() => {
    const m = media.current;
    if (!m) return;
    let raf = 0;
    let vfc = 0;
    const loop = () => {
      draw();
      if (!m.paused) schedule();
    };
    const schedule = () => {
      if ('requestVideoFrameCallback' in m && isVideo) vfc = (m as HTMLVideoElement).requestVideoFrameCallback(loop);
      else raf = requestAnimationFrame(loop);
    };
    const onPlay = () => schedule();
    const onSeek = () => draw(true);
    m.addEventListener('play', onPlay);
    m.addEventListener('seeked', onSeek);
    m.addEventListener('timeupdate', onSeek);
    m.addEventListener('loadedmetadata', onSeek);
    const ro = new ResizeObserver(() => draw(true));
    if (box.current) ro.observe(box.current);
    return () => {
      cancelAnimationFrame(raf);
      if (vfc && 'cancelVideoFrameCallback' in m) (m as HTMLVideoElement).cancelVideoFrameCallback(vfc);
      m.removeEventListener('play', onPlay);
      m.removeEventListener('seeked', onSeek);
      m.removeEventListener('timeupdate', onSeek);
      m.removeEventListener('loadedmetadata', onSeek);
      ro.disconnect();
    };
  }, [url, isVideo]);

  // Captions or look changed: redraw now (after fonts load for the bold style).
  useEffect(() => {
    lastText.current = null;
    draw(true);
    void loadLookFonts(look).then(() => {
      lastText.current = null;
      draw(true);
    });
  }, [cues, look]);

  return (
    <div className="sg-player">
      <div className={`sg-stage${isVideo ? '' : ' is-audio'}`} ref={box} style={{ aspectRatio: String(aspect) }}>
        {isVideo ? (
          url && <video ref={media} src={url} playsInline preload="auto" onError={() => setFailed(true)} onClick={(e) => (e.currentTarget.paused ? e.currentTarget.play() : e.currentTarget.pause())} />
        ) : (
          <div className="sg-audio-art" aria-hidden="true">
            <Music />
          </div>
        )}
        <canvas ref={canvas} className="sg-overlay" aria-hidden="true" />
        {failed && <div className="sg-noplay">Your browser can’t play this file here, but subtitles still work. Times are shown in the list.</div>}
      </div>
      {isVideo ? (
        url && <PlayerControls media={media} />
      ) : (
        url && <audio ref={media} src={url} controls preload="auto" className="sg-audio" onError={() => setFailed(true)} />
      )}
    </div>
  );
});

/** Native controls under the picture (so they never cover the captions). */
function PlayerControls({ media }: { media: RefObject<HTMLVideoElement | null> }) {
  const [, force] = useState(0);
  useEffect(() => {
    const m = media.current;
    if (!m) return;
    const update = () => force((n) => n + 1);
    m.addEventListener('play', update);
    m.addEventListener('pause', update);
    m.addEventListener('timeupdate', update);
    m.addEventListener('loadedmetadata', update);
    return () => {
      m.removeEventListener('play', update);
      m.removeEventListener('pause', update);
      m.removeEventListener('timeupdate', update);
      m.removeEventListener('loadedmetadata', update);
    };
  }, [media]);
  const m = media.current;
  const t = m?.currentTime ?? 0;
  const d = m?.duration && isFinite(m.duration) ? m.duration : 0;
  const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  return (
    <div className="sg-controls">
      <button type="button" className="fl-btn fl-btn-secondary fl-btn-sm" onClick={() => (m?.paused ? m.play() : m?.pause())} aria-label={m?.paused !== false ? 'Play' : 'Pause'}>
        {m?.paused !== false ? '▶' : '❚❚'}
      </button>
      <span className="fl-mono sg-time">
        {fmt(t)} / {fmt(d)}
      </span>
      <input
        className="fl-range"
        type="range"
        min={0}
        max={d || 1}
        step={0.01}
        value={t}
        aria-label="Seek"
        style={{ '--fill': `${d ? (t / d) * 100 : 0}%` } as CSSProperties}
        onChange={(e) => {
          if (m) m.currentTime = Number(e.target.value);
        }}
      />
    </div>
  );
}

import { useEffect, useRef, type RefObject } from 'react';
import { useObjectUrl } from '@framelumo/ui';
import type { MediaInfo } from '@framelumo/media';
import { drawStabilized, fillCanvas } from './render';
import type { Plan } from './path';

/** Longest side of the live preview. */
const PREVIEW_SIZE = 960;

/**
 * The original video (with its controls) next to the stabilized result, drawn live from the same
 * frames with the same transforms as the export.
 */
export function Preview({ file, info, plan, video }: { file: File; info: MediaInfo; plan: Plan; video: RefObject<HTMLVideoElement | null> }) {
  const url = useObjectUrl(file);
  const canvas = useRef<HTMLCanvasElement>(null);
  const v = info.video!;
  const k = Math.min(1, PREVIEW_SIZE / Math.max(v.width, v.height));
  const w = Math.max(2, Math.round(v.width * k));
  const h = Math.max(2, Math.round(v.height * k));

  useEffect(() => {
    const el = video.current;
    const c = canvas.current;
    const ctx = c?.getContext('2d', { alpha: false });
    if (!el || !c || !ctx) return;
    const back = fillCanvas(w, h);
    const src = { draw: (x: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, dx: number, dy: number, dw: number, dh: number) => x.drawImage(el, dx, dy, dw, dh) };
    const draw = (t: number) => {
      if (el.readyState < 2) return;
      drawStabilized(ctx, src, plan, plan.frameAt(t), w, h, back);
    };
    let stop = false;
    let handle = 0;
    // The exact frame on screen (requestVideoFrameCallback), so the preview never lags a frame.
    const vfc = 'requestVideoFrameCallback' in el;
    const onFrame = (_now: number, meta: VideoFrameCallbackMetadata) => {
      if (stop) return;
      draw(meta.mediaTime);
      handle = el.requestVideoFrameCallback(onFrame);
    };
    const onRaf = () => {
      if (stop) return;
      draw(el.currentTime);
      handle = requestAnimationFrame(onRaf);
    };
    if (vfc) handle = el.requestVideoFrameCallback(onFrame);
    else handle = requestAnimationFrame(onRaf);
    // Still frames (paused, after seeking, when the settings change) are drawn here.
    const still = () => draw(el.currentTime);
    el.addEventListener('seeked', still);
    el.addEventListener('loadeddata', still);
    still();
    return () => {
      stop = true;
      if (vfc) el.cancelVideoFrameCallback(handle);
      else cancelAnimationFrame(handle);
      el.removeEventListener('seeked', still);
      el.removeEventListener('loadeddata', still);
    };
  }, [plan, w, h, video, url]);

  return (
    <div className="vt-stab-stage">
      <figure className="vt-stab-view fl-panel">
        {url && <video ref={video} src={url} controls playsInline preload="auto" muted={false} />}
        <figcaption>Original</figcaption>
      </figure>
      <figure className="vt-stab-view fl-panel">
        <canvas ref={canvas} width={w} height={h} aria-label="Stabilized preview, follows the video on the left" />
        <figcaption>Stabilized</figcaption>
      </figure>
    </div>
  );
}

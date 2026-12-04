/**
 * Draws each frame shifted, turned and zoomed onto the steady path, and encodes the result.
 * Frames are drawn by the browser's 2D canvas (on the GPU where there is one) and encoded with
 * WebCodecs; the sound is copied untouched.
 */
import { Quality, type VideoSample } from 'mediabunny';
import { stripExtension, type MediaInfo } from '@framelumo/media';
import { containerFor, convertFile } from '../shared/convert';
import { frameTransform, type Plan } from './path';

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type Drawable = { draw(ctx: Ctx, dx: number, dy: number, dw: number, dh: number): void };

/**
 * Draws frame `i` of the plan from `src` onto `ctx` (w × h), with `back` (a small canvas) as
 * scratch for the blurred fill behind frames whose edges show.
 */
export function drawStabilized(ctx: Ctx, src: Drawable, plan: Plan, i: number, w: number, h: number, back: { ctx: Ctx; w: number; h: number } | null): void {
  const t = frameTransform(plan, i, w);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  if (plan.fill[i] && back) {
    // A blurred, enlarged copy of the frame fills what the moved frame leaves uncovered.
    const k = back.w / w;
    back.ctx.setTransform(1, 0, 0, 1, 0, 0);
    back.ctx.translate(back.w / 2 + t.x * k, back.h / 2 + t.y * k);
    back.ctx.rotate(t.angle);
    back.ctx.scale(t.scale * 1.25, t.scale * 1.25);
    src.draw(back.ctx, -back.w / 2, -back.h / 2, back.w, back.h);
    ctx.imageSmoothingQuality = 'low';
    ctx.drawImage(back.ctx.canvas, 0, 0, w, h);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.18)';
    ctx.fillRect(0, 0, w, h);
  } else if (plan.fill[i]) {
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, h);
  }
  ctx.imageSmoothingQuality = 'high';
  ctx.translate(w / 2 + t.x, h / 2 + t.y);
  ctx.rotate(t.angle);
  ctx.scale(t.scale, t.scale);
  src.draw(ctx, -w / 2, -h / 2, w, h);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}

/** A small canvas for the blurred fill. */
export function fillCanvas(w: number, h: number): { ctx: OffscreenCanvasRenderingContext2D; w: number; h: number } | null {
  const bw = Math.max(8, Math.round(w / 20));
  const bh = Math.max(8, Math.round(h / 20));
  const ctx = new OffscreenCanvas(bw, bh).getContext('2d');
  return ctx ? { ctx, w: bw, h: bh } : null;
}

export function renderStabilized(file: File, info: MediaInfo, plan: Plan, run: { onProgress: (p: number) => void; signal: AbortSignal }): Promise<File> {
  const v = info.video!;
  const w = Math.max(2, Math.floor(v.width / 2) * 2);
  const h = Math.max(2, Math.floor(v.height / 2) * 2);
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('Canvas 2D is not available.');
  const back = fillCanvas(w, h);
  const format = containerFor(file.name);
  return convertFile(
    file,
    `${stripExtension(file.name)}-stabilized.${format}`,
    format,
    async () => ({
      tracks: 'primary',
      // Trimming to the whole file makes frame times start at 0, like the analysis.
      trim: { start: info.startTime, end: info.startTime + info.duration },
      video: {
        forceTranscode: true,
        // The picture is drawn upright, so the result needs no rotation flag.
        allowTransformationMetadata: false,
        quality: new Quality('high'),
        processedWidth: w,
        processedHeight: h,
        process: (sample: VideoSample) => {
          drawStabilized(ctx, sample, plan, plan.frameAt(sample.timestamp), w, h, back);
          return canvas;
        },
      },
      audio: {},
      copy: { shiftTolerance: 0.1 },
    }),
    run,
  );
}

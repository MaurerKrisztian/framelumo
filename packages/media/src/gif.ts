/// <reference path="./gifenc.d.ts" />
/** Video → animated GIF: frames are decoded with WebCodecs, scaled, quantised to 256 colours and encoded with gifenc. */
import { CanvasSink } from 'mediabunny';
import { GIFEncoder, applyPalette, quantize } from 'gifenc';
import { abortError, type ConvertProgress } from './convert';
import { openInput } from './probe';
import { scaleToShortSide } from './sizing';

export interface GifOptions {
  /** Output width in pixels (height follows the aspect ratio). */
  width: number;
  fps: number;
  loop: boolean;
  /** Range to keep, in seconds from the start of the file. */
  trim?: { start: number; end: number } | null;
  startTime?: number;
  filename: string;
}

const yieldToBrowser = () =>
  new Promise<void>((resolve) => {
    // MessageChannel isn't throttled in background tabs like setTimeout is.
    const ch = new MessageChannel();
    ch.port1.onmessage = () => resolve();
    ch.port2.postMessage(0);
  });

/** Rough GIF size estimate (bytes) used to pick a width that fits a size limit. */
export function estimateGifBytes(width: number, height: number, fps: number, duration: number): number {
  // Measured on typical footage: ~0.42 bytes per pixel per frame after LZW.
  return width * height * fps * duration * 0.42;
}

export async function videoToGif(file: Blob, opts: GifOptions, run: { onProgress?: (p: ConvertProgress) => void; signal?: AbortSignal } = {}): Promise<File> {
  const started = performance.now();
  const input = openInput(file);
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error('This file has no video to turn into a GIF.');
    if (!(await track.canDecode().catch(() => false))) throw new Error(`Your browser can't decode this video (${(await track.getCodec()) ?? 'unknown codec'}).`);
    const dw = await track.getDisplayWidth();
    const dh = await track.getDisplayHeight();
    const width = Math.min(opts.width, dw);
    const size = scaleToShortSide(dw, dh, Math.round((Math.min(dw, dh) * width) / dw));
    const w = size.width;
    const h = size.height;

    const offset = opts.startTime ?? 0;
    const duration = (await track.computeDuration().catch(() => 0)) - offset;
    const start = opts.trim?.start ?? 0;
    const end = Math.min(opts.trim?.end ?? duration, duration);
    const fps = Math.max(1, Math.min(50, opts.fps));
    const count = Math.max(1, Math.floor((end - start) * fps));
    const times = Array.from({ length: count }, (_, i) => offset + start + i / fps);

    const sink = new CanvasSink(track, { width: w, height: h, fit: 'fill', poolSize: 2 });
    const work = new OffscreenCanvas(w, h);
    const ctx = work.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Canvas 2D is not available.');
    const gif = GIFEncoder();
    // GIF delays are in hundredths of a second; keep the total duration right.
    let shown = 0;
    let i = 0;
    for await (const wrapped of sink.canvasesAtTimestamps(times)) {
      if (run.signal?.aborted) throw abortError();
      if (wrapped) {
        ctx.drawImage(wrapped.canvas as CanvasImageSource, 0, 0, w, h);
        const { data } = ctx.getImageData(0, 0, w, h);
        const palette = quantize(data, 256, { format: 'rgb565' });
        const index = applyPalette(data, palette, 'rgb565');
        const due = Math.round(((i + 1) * 100) / fps);
        const delay = Math.max(2, due - shown) * 10;
        shown += delay / 10;
        gif.writeFrame(index, w, h, { palette, delay, repeat: opts.loop ? 0 : -1 });
      }
      i++;
      const elapsed = (performance.now() - started) / 1000;
      const progress = i / count;
      run.onProgress?.({ progress, bytes: gif.bytesView().length, speed: elapsed > 0 ? (i / fps) / elapsed : 0, eta: progress > 0.02 ? (elapsed * (1 - progress)) / progress : null });
      if (i % 2 === 0) await yieldToBrowser();
    }
    gif.finish();
    const bytes = gif.bytes();
    return new File([bytes.slice().buffer], opts.filename, { type: 'image/gif' });
  } finally {
    input.dispose();
  }
}

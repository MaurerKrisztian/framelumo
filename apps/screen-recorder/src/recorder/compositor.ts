/**
 * Puts the camera in a bubble on top of the screen and outputs the result as a new video track.
 *
 * Chrome and Edge: frames are read with MediaStreamTrackProcessor and written to a
 * MediaStreamTrackGenerator. Both are driven by frame arrival, so recording keeps going at full
 * speed while the tab is in the background (where timers and requestAnimationFrame are throttled).
 *
 * Other browsers: the sources play in hidden <video> elements and are drawn onto a canvas whose
 * captureStream() is recorded, timed by a worker (worker timers aren't throttled in the background).
 */
import { bubbleRect, type BubbleShape, type BubbleSize, type Corner } from './settings';

export interface BubbleLayout {
  shape: BubbleShape;
  size: BubbleSize;
  corner: Corner;
  mirror: boolean;
}

// Minimal typings for the Insertable Streams API (not in TypeScript's DOM types yet).
declare class MediaStreamTrackProcessor<T> {
  constructor(init: { track: MediaStreamTrack });
  readonly readable: ReadableStream<T>;
}
declare class MediaStreamTrackGenerator<T> extends MediaStreamTrack {
  constructor(init: { kind: 'video' | 'audio' });
  readonly writable: WritableStream<T>;
}

export const insertableStreamsSupported = () =>
  typeof (globalThis as Record<string, unknown>).MediaStreamTrackProcessor === 'function' && typeof (globalThis as Record<string, unknown>).MediaStreamTrackGenerator === 'function';

type Source = CanvasImageSource & { displayWidth?: number; displayHeight?: number; videoWidth?: number; videoHeight?: number };

const sizeOf = (s: Source): [number, number] => [s.displayWidth ?? s.videoWidth ?? 0, s.displayHeight ?? s.videoHeight ?? 0];

/** Draws one output frame: the screen (letterboxed if its shape changed) and the camera bubble. */
function paint(ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D, w: number, h: number, screen: Source | null, camera: Source | null, layout: BubbleLayout) {
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, w, h);
  if (screen) {
    const [sw, sh] = sizeOf(screen);
    if (sw && sh) {
      const s = Math.min(w / sw, h / sh);
      const dw = sw * s;
      const dh = sh * s;
      ctx.drawImage(screen, (w - dw) / 2, (h - dh) / 2, dw, dh);
    }
  }
  if (!camera) return;
  const [cw, ch] = sizeOf(camera);
  if (!cw || !ch) return;
  const r = screen ? bubbleRect(w, h, layout.size, layout.corner) : { x: 0, y: 0, size: Math.min(w, h) };
  const crop = Math.min(cw, ch);
  ctx.save();
  ctx.beginPath();
  if (layout.shape === 'circle') ctx.arc(r.x + r.size / 2, r.y + r.size / 2, r.size / 2, 0, Math.PI * 2);
  else ctx.roundRect(r.x, r.y, r.size, r.size, r.size * 0.16);
  ctx.closePath();
  // Soft shadow under the bubble so it stands out on any background.
  ctx.shadowColor = 'rgba(0,0,0,0.45)';
  ctx.shadowBlur = r.size * 0.06;
  ctx.fillStyle = '#000';
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.clip();
  if (layout.mirror) {
    ctx.translate(r.x * 2 + r.size, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(camera, (cw - crop) / 2, (ch - crop) / 2, crop, crop, r.x, r.y, r.size, r.size);
  ctx.restore();
  ctx.save();
  ctx.beginPath();
  if (layout.shape === 'circle') ctx.arc(r.x + r.size / 2, r.y + r.size / 2, r.size / 2 - 1, 0, Math.PI * 2);
  else ctx.roundRect(r.x + 1, r.y + 1, r.size - 2, r.size - 2, r.size * 0.16);
  ctx.lineWidth = Math.max(2, r.size * 0.018);
  ctx.strokeStyle = 'rgba(255,255,255,0.85)';
  ctx.stroke();
  ctx.restore();
}

export interface Compositor {
  readonly track: MediaStreamVideoTrack;
  setLayout(layout: BubbleLayout): void;
  stop(): void;
}

export function createCompositor(screen: MediaStreamTrack, camera: MediaStreamTrack, opts: { width: number; height: number; fps: number; layout: BubbleLayout }): Compositor {
  return insertableStreamsSupported() ? new StreamCompositor(screen, camera, opts) : new CanvasCompositor(screen, camera, opts);
}

class StreamCompositor implements Compositor {
  readonly track: MediaStreamVideoTrack;
  private canvas: OffscreenCanvas;
  private ctx: OffscreenCanvasRenderingContext2D;
  private writer: WritableStreamDefaultWriter<VideoFrame>;
  private screenFrame: VideoFrame | null = null;
  private cameraFrame: VideoFrame | null = null;
  private readers: ReadableStreamDefaultReader<VideoFrame>[] = [];
  private stopped = false;
  private lastDraw = 0;
  private writing = false;
  private layout: BubbleLayout;
  private interval: number;

  constructor(screen: MediaStreamTrack, camera: MediaStreamTrack, opts: { width: number; height: number; fps: number; layout: BubbleLayout }) {
    this.canvas = new OffscreenCanvas(opts.width, opts.height);
    this.ctx = this.canvas.getContext('2d', { alpha: false })!;
    this.layout = opts.layout;
    this.interval = 1000 / opts.fps - 2;
    const generator = new MediaStreamTrackGenerator<VideoFrame>({ kind: 'video' });
    this.track = generator as unknown as MediaStreamVideoTrack;
    this.writer = generator.writable.getWriter();
    void this.pump(screen, (f) => this.swap('screen', f));
    void this.pump(camera, (f) => this.swap('camera', f));
  }

  setLayout(layout: BubbleLayout) {
    this.layout = layout;
  }

  private swap(which: 'screen' | 'camera', frame: VideoFrame) {
    if (which === 'screen') {
      this.screenFrame?.close();
      this.screenFrame = frame;
    } else {
      this.cameraFrame?.close();
      this.cameraFrame = frame;
    }
    void this.draw();
  }

  private async pump(track: MediaStreamTrack, onFrame: (f: VideoFrame) => void) {
    const reader = new MediaStreamTrackProcessor<VideoFrame>({ track }).readable.getReader();
    this.readers.push(reader);
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done || this.stopped) {
          value?.close();
          break;
        }
        onFrame(value);
      }
    } catch {
      /* track ended */
    }
  }

  private async draw() {
    const now = performance.now();
    if (this.stopped || this.writing || now - this.lastDraw < this.interval) return;
    this.lastDraw = now;
    this.writing = true;
    try {
      paint(this.ctx, this.canvas.width, this.canvas.height, this.screenFrame, this.cameraFrame, this.layout);
      const frame = new VideoFrame(this.canvas, { timestamp: Math.round(now * 1000) });
      await this.writer.write(frame);
      frame.close();
    } catch {
      /* generator closed */
    } finally {
      this.writing = false;
    }
  }

  stop() {
    this.stopped = true;
    for (const r of this.readers) void r.cancel().catch(() => {});
    this.screenFrame?.close();
    this.cameraFrame?.close();
    this.screenFrame = this.cameraFrame = null;
    void this.writer.close().catch(() => {});
    this.track.stop();
  }
}

/** A setInterval that keeps ticking at full speed in background tabs (runs in a worker). */
function workerInterval(ms: number, fn: () => void): () => void {
  const code = `let id; onmessage = (e) => { clearInterval(id); if (e.data > 0) id = setInterval(() => postMessage(0), e.data); };`;
  const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
  const worker = new Worker(url);
  worker.onmessage = fn;
  worker.postMessage(ms);
  return () => {
    worker.postMessage(0);
    worker.terminate();
    URL.revokeObjectURL(url);
  };
}

class CanvasCompositor implements Compositor {
  readonly track: MediaStreamVideoTrack;
  private canvas: HTMLCanvasElement;
  private videos: HTMLVideoElement[];
  private stopTimer: () => void;
  private layout: BubbleLayout;

  constructor(screen: MediaStreamTrack, camera: MediaStreamTrack, opts: { width: number; height: number; fps: number; layout: BubbleLayout }) {
    this.layout = opts.layout;
    this.canvas = document.createElement('canvas');
    this.canvas.width = opts.width;
    this.canvas.height = opts.height;
    const ctx = this.canvas.getContext('2d', { alpha: false })!;
    this.videos = [screen, camera].map((t) => {
      const v = document.createElement('video');
      v.muted = true;
      v.playsInline = true;
      v.srcObject = new MediaStream([t]);
      void v.play().catch(() => {});
      return v;
    });
    const stream = this.canvas.captureStream(opts.fps);
    this.track = stream.getVideoTracks()[0] as MediaStreamVideoTrack;
    const [sv, cv] = this.videos;
    this.stopTimer = workerInterval(1000 / opts.fps, () => {
      paint(ctx, this.canvas.width, this.canvas.height, sv.readyState >= 2 ? sv : null, cv.readyState >= 2 ? cv : null, this.layout);
    });
  }

  setLayout(layout: BubbleLayout) {
    this.layout = layout;
  }

  stop() {
    this.stopTimer();
    for (const v of this.videos) v.srcObject = null;
    this.track.stop();
  }
}

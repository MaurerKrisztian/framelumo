/**
 * Measures the camera move between every pair of frames in a stretch of a video. Runs in a Web
 * Worker (analyze.worker.ts), or on the page when workers can't start.
 */
import { CanvasSink } from 'mediabunny';
import { abortError, openInput } from '@framelumo/media';
import { MotionEstimator, toGray } from './motion';

export interface RangeJob {
  file: Blob;
  /** Decode from here (seconds, file time): a little before `emitFrom`, for the frame before it. */
  from: number;
  /** Stop before this time (file time); Infinity for the end. */
  to: number;
  /** Report frames from this time on (file time). */
  emitFrom: number;
  /** The file's first timestamp: reported times are relative to it. */
  startTime: number;
  /** Size of the frames that are measured. */
  width: number;
  height: number;
}

export interface RangeResult {
  times: Float64Array;
  dx: Float32Array;
  dy: Float32Array;
  da: Float32Array;
  ds: Float32Array;
  lost: Uint8Array;
}

/** Measures every frame in `[emitFrom, to)`; `onProgress` gets the time reached (file time). */
export async function trackRange(job: RangeJob, onProgress: (t: number) => void, signal?: AbortSignal): Promise<RangeResult> {
  const input = openInput(job.file);
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error('This file has no video.');
    const { width, height } = job;
    // Frames are decoded at full size and scaled down on the GPU, then read back small.
    const sink = new CanvasSink(track, { width, height, fit: 'fill', poolSize: 3 });
    const est = new MotionEstimator(width, height);
    const gray = new Float32Array(width * height);
    const times: number[] = [];
    const moves: number[] = [];
    const lost: number[] = [];
    let n = 0;
    for await (const { canvas, timestamp } of sink.canvases(job.from, Number.isFinite(job.to) ? job.to : undefined)) {
      if (signal?.aborted) throw abortError();
      const ctx = (canvas as OffscreenCanvas).getContext('2d') as OffscreenCanvasRenderingContext2D;
      toGray(ctx.getImageData(0, 0, width, height).data, gray);
      const m = est.push(gray);
      if (timestamp < job.emitFrom - 1e-6) continue;
      times.push(timestamp - job.startTime);
      if (m) {
        moves.push(m.dx, m.dy, m.da, m.ds);
        lost.push(m.ok ? 0 : 1);
      } else {
        // The very first frame: the reference everything else is measured from.
        moves.push(0, 0, 0, 0);
        lost.push(job.emitFrom > job.startTime + 1e-6 ? 1 : 0);
      }
      if (++n % 12 === 0) onProgress(timestamp);
    }
    const count = times.length;
    const pick = (k: number) => Float32Array.from({ length: count }, (_, i) => moves[4 * i + k]);
    return { times: Float64Array.from(times), dx: pick(0), dy: pick(1), da: pick(2), ds: pick(3), lost: Uint8Array.from(lost) };
  } finally {
    input.dispose();
  }
}

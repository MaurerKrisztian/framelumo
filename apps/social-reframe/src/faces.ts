/**
 * Finds faces through a video with MediaPipe's face detector (BlazeFace, runs on this device).
 * Frames are decoded a few times per second at a small size; the result is a list of face boxes
 * per moment, in 0..1 coordinates of the picture.
 */
import { FaceDetector } from '@mediapipe/tasks-vision';
import wasmLoaderPath from '@mediapipe/tasks-vision/vision_wasm_internal.js?url';
import wasmBinaryPath from '@mediapipe/tasks-vision/vision_wasm_internal.wasm?url';
import { CanvasSink } from 'mediabunny';
import { abortError, openInput, type MediaInfo } from '@framelumo/media';

const MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite';
const MODEL_CACHE = 'framelumo-models';

export interface Face {
  /** Centre and size, 0..1 of the frame. */
  x: number;
  y: number;
  w: number;
  h: number;
  score: number;
}

export interface FaceSample {
  t: number;
  faces: Face[];
}

/** Samples per second of video that are checked for faces (path.ts assumes the same). */
export const ANALYSIS_FPS = 5;

/** The model file, from the browser's cache after the first time (works offline then). */
async function modelBytes(): Promise<Uint8Array> {
  try {
    if (typeof caches !== 'undefined') {
      const cache = await caches.open(MODEL_CACHE);
      const hit = await cache.match(MODEL_URL);
      if (hit) return new Uint8Array(await hit.arrayBuffer());
      const res = await fetch(MODEL_URL);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await cache.put(MODEL_URL, res.clone());
      return new Uint8Array(await res.arrayBuffer());
    }
  } catch (e) {
    console.warn('[faces] model cache unavailable', e);
  }
  const res = await fetch(MODEL_URL);
  if (!res.ok) throw new Error('The face detection model couldn’t be downloaded. Check your connection.');
  return new Uint8Array(await res.arrayBuffer());
}

let detectorPromise: Promise<FaceDetector> | null = null;

function detector(): Promise<FaceDetector> {
  detectorPromise ??= (async () => {
    const model = await modelBytes();
    const fileset = { wasmLoaderPath, wasmBinaryPath };
    const options = (delegate: 'GPU' | 'CPU') => ({
      baseOptions: { modelAssetBuffer: model, delegate },
      runningMode: 'VIDEO' as const,
      minDetectionConfidence: 0.45,
    });
    try {
      return await FaceDetector.createFromOptions(fileset, options('GPU'));
    } catch (e) {
      console.warn('[faces] GPU delegate unavailable, using the CPU', e);
      return FaceDetector.createFromOptions(fileset, options('CPU'));
    }
  })();
  detectorPromise.catch(() => (detectorPromise = null));
  return detectorPromise;
}

let lastTimestamp = 0;

export async function analyzeFaces(file: File, info: MediaInfo, run: { onProgress?: (p: number) => void; signal?: AbortSignal } = {}): Promise<FaceSample[]> {
  const det = await detector();
  const input = openInput(file);
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error('This file has no video.');
    const v = info.video!;
    const scale = Math.min(1, 640 / Math.max(v.width, v.height));
    const w = Math.max(2, Math.round((v.width * scale) / 2) * 2);
    const h = Math.max(2, Math.round((v.height * scale) / 2) * 2);
    const sink = new CanvasSink(track, { width: w, height: h, fit: 'fill', poolSize: 2 });
    const count = Math.max(1, Math.ceil(info.duration * ANALYSIS_FPS));
    const times = Array.from({ length: count }, (_, i) => i / ANALYSIS_FPS);
    const out: FaceSample[] = [];
    // The detector needs increasing timestamps across runs, too.
    const base = lastTimestamp + 1000;
    let i = 0;
    for await (const frame of sink.canvasesAtTimestamps(times.map((t) => info.startTime + t))) {
      if (run.signal?.aborted) throw abortError();
      const t = times[i++];
      if (!frame) {
        out.push({ t, faces: [] });
        continue;
      }
      const ts = base + Math.round(t * 1000);
      lastTimestamp = ts;
      const result = det.detectForVideo(frame.canvas, ts);
      const faces: Face[] = [];
      for (const d of result.detections) {
        const b = d.boundingBox;
        if (!b) continue;
        faces.push({ x: (b.originX + b.width / 2) / w, y: (b.originY + b.height / 2) / h, w: b.width / w, h: b.height / h, score: d.categories[0]?.score ?? 0 });
      }
      out.push({ t, faces });
      run.onProgress?.(i / count);
      // Let the page breathe now and then.
      if (i % 8 === 0) await new Promise((r) => setTimeout(r, 0));
    }
    return out;
  } finally {
    input.dispose();
  }
}

/// <reference lib="webworker" />
/**
 * Background worker: generates timeline thumbnails and waveform peaks without touching the
 * main thread. Uses its own Mediabunny Input per asset (reads are cheap, the file is shared).
 */
import { AudioSampleSink, BlobSource, CanvasSink, EncodedPacketSink, Input } from 'mediabunny';
import { INPUT_FORMATS } from './formats';

export type WorkerRequest =
  | { type: 'open'; assetId: string; file: Blob; startOffset: number }
  | { type: 'close'; assetId: string }
  | { type: 'thumbs'; assetId: string; times: number[]; height: number; keyOnly: boolean }
  | { type: 'peaks'; assetId: string; rate: number };

export type WorkerResponse =
  | { type: 'thumb'; assetId: string; time: number; bitmap: ImageBitmap }
  | { type: 'thumbs-done'; assetId: string }
  | { type: 'peaks'; assetId: string; peaks: Float32Array; filled: number; done: boolean }
  | { type: 'error'; assetId: string; message: string };

interface WorkerAsset {
  input: Input;
  startOffset: number;
  thumbJob: number;
  pendingThumbs: { times: number[]; height: number; keyOnly: boolean } | null;
  thumbRunning: boolean;
  peaksRunning: boolean;
}

const assets = new Map<string, WorkerAsset>();
const scope = self as unknown as DedicatedWorkerGlobalScope;

function post(msg: WorkerResponse, transfer: Transferable[] = []) {
  scope.postMessage(msg, transfer);
}

scope.onmessage = (e: MessageEvent<WorkerRequest>) => {
  const msg = e.data;
  switch (msg.type) {
    case 'open': {
      if (assets.has(msg.assetId)) return;
      assets.set(msg.assetId, {
        input: new Input({ source: new BlobSource(msg.file), formats: INPUT_FORMATS }),
        startOffset: msg.startOffset,
        thumbJob: 0,
        pendingThumbs: null,
        thumbRunning: false,
        peaksRunning: false,
      });
      break;
    }
    case 'close': {
      const a = assets.get(msg.assetId);
      if (a) {
        a.thumbJob++;
        a.input.dispose();
        assets.delete(msg.assetId);
      }
      break;
    }
    case 'thumbs': {
      const a = assets.get(msg.assetId);
      if (!a) return;
      a.pendingThumbs = { times: msg.times, height: msg.height, keyOnly: msg.keyOnly };
      a.thumbJob++;
      if (!a.thumbRunning) void runThumbs(msg.assetId, a);
      break;
    }
    case 'peaks': {
      const a = assets.get(msg.assetId);
      if (!a || a.peaksRunning) return;
      a.peaksRunning = true;
      void runPeaks(msg.assetId, a, msg.rate).finally(() => (a.peaksRunning = false));
      break;
    }
  }
};

async function runThumbs(assetId: string, a: WorkerAsset) {
  a.thumbRunning = true;
  try {
    while (a.pendingThumbs) {
      const job = a.pendingThumbs;
      a.pendingThumbs = null;
      const jobId = a.thumbJob;
      const track = await a.input.getPrimaryVideoTrack();
      if (!track) break;
      const firstTs = await track.getFirstTimestamp().catch(() => a.startOffset);
      const at = (t: number) => Math.max(firstTs, t + a.startOffset);
      const sink = new CanvasSink(track, { height: job.height, fit: 'contain' });
      // Map requested (asset-relative) times to decode timestamps.
      const requested = [...new Set(job.times)].sort((x, y) => x - y);
      const byDecodeTs = new Map<number, number[]>();
      if (job.keyOnly) {
        const packets = new EncodedPacketSink(track);
        for (const t of requested) {
          if (jobId !== a.thumbJob) break;
          const key = await packets.getKeyPacket(at(t), { metadataOnly: true });
          const ts = key ? key.timestamp : at(t);
          const list = byDecodeTs.get(ts) ?? [];
          list.push(t);
          byDecodeTs.set(ts, list);
        }
      } else {
        for (const t of requested) {
          const list = byDecodeTs.get(at(t)) ?? [];
          list.push(t);
          byDecodeTs.set(at(t), list);
        }
      }
      if (jobId !== a.thumbJob) continue;
      const decodeTimes = [...byDecodeTs.keys()].sort((x, y) => x - y);
      const it = sink.canvasesAtTimestamps(decodeTimes);
      let i = 0;
      try {
        for await (const wc of it) {
          const ts = decodeTimes[i++];
          if (jobId !== a.thumbJob) break;
          if (!wc) continue;
          const targets = byDecodeTs.get(ts) ?? [];
          for (const t of targets) {
            const bitmap = await createImageBitmap(wc.canvas);
            post({ type: 'thumb', assetId, time: t, bitmap }, [bitmap]);
          }
        }
      } finally {
        await it.return(undefined);
      }
      post({ type: 'thumbs-done', assetId });
    }
  } catch (err) {
    post({ type: 'error', assetId, message: String((err as Error)?.message ?? err) });
  } finally {
    a.thumbRunning = false;
  }
}

async function runPeaks(assetId: string, a: WorkerAsset, rate: number) {
  try {
    const track = await a.input.getPrimaryAudioTrack();
    if (!track || !(await track.canDecode())) {
      post({ type: 'peaks', assetId, peaks: new Float32Array(0), filled: 0, done: true });
      return;
    }
    const duration = (await a.input.computeDuration([track])) - a.startOffset;
    const total = Math.max(1, Math.ceil(duration * rate) + 1);
    const peaks = new Float32Array(total * 2);
    const sink = new AudioSampleSink(track);
    let filled = 0;
    let lastPost = performance.now();
    let scratch = new Float32Array(0);
    for await (const sample of sink.samples()) {
      const sr = sample.sampleRate;
      const frames = sample.numberOfFrames;
      const chs = sample.numberOfChannels;
      const t0 = sample.timestamp - a.startOffset;
      if (scratch.length < frames) scratch = new Float32Array(frames);
      for (let ch = 0; ch < Math.min(chs, 2); ch++) {
        sample.copyTo(scratch, { planeIndex: ch, format: 'f32-planar' });
        const framesPerBucket = sr / rate;
        let bucket = Math.floor(t0 * rate);
        let nextBoundary = (bucket + 1) * framesPerBucket - t0 * sr;
        let mn = 0;
        let mx = 0;
        let has = false;
        for (let f = 0; f < frames; f++) {
          if (f >= nextBoundary) {
            if (has && bucket >= 0 && bucket < total) {
              const o = bucket * 2;
              if (mn < peaks[o]) peaks[o] = mn;
              if (mx > peaks[o + 1]) peaks[o + 1] = mx;
            }
            bucket++;
            nextBoundary += framesPerBucket;
            mn = 0;
            mx = 0;
            has = false;
          }
          const v = scratch[f];
          if (v < mn) mn = v;
          if (v > mx) mx = v;
          has = true;
        }
        if (has && bucket >= 0 && bucket < total) {
          const o = bucket * 2;
          if (mn < peaks[o]) peaks[o] = mn;
          if (mx > peaks[o + 1]) peaks[o + 1] = mx;
        }
        filled = Math.max(filled, Math.min(total, bucket + 1));
      }
      sample.close();
      const now = performance.now();
      if (now - lastPost > 400) {
        lastPost = now;
        post({ type: 'peaks', assetId, peaks: peaks.slice(0, filled * 2), filled, done: false });
      }
    }
    post({ type: 'peaks', assetId, peaks, filled: total, done: true });
  } catch (err) {
    post({ type: 'error', assetId, message: String((err as Error)?.message ?? err) });
  }
}

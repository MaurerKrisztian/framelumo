/// <reference lib="webworker" />
/**
 * Effects that run as code on the samples (not through Web Audio), off the main thread: fades,
 * gain and loudness, speed, pitch, noise reduction, resampling and channel changes.
 */
import * as dsp from './dsp';
import type { FxOp, FxRequest, FxResponse } from './fx';

const scope = self as unknown as DedicatedWorkerGlobalScope;

const post = (m: FxResponse, transfer: Transferable[] = []) => scope.postMessage(m, transfer);

// ---------------------------------------------------------------------------
// Noise reduction: RNNoise works on 480-sample frames of 16-bit-scaled audio at 48 kHz and its
// output is 960 samples (two frames) late, which is taken back out so nothing shifts in time.
// ---------------------------------------------------------------------------

const RNN_RATE = 48000;
const RNN_DELAY = 960;

type RnnoiseModule = typeof import('@shiguredo/rnnoise-wasm');
let rnnoise: Promise<Awaited<ReturnType<RnnoiseModule['Rnnoise']['load']>>> | null = null;

async function denoise(planes: dsp.Planes, sampleRate: number, mix: number, progress: (f: number) => void): Promise<dsp.Planes> {
  rnnoise ??= import('@shiguredo/rnnoise-wasm').then((m) => m.Rnnoise.load());
  const rn = await rnnoise;
  const F = rn.frameSize;
  const input = dsp.resample(planes, sampleRate, RNN_RATE);
  const n = input[0].length;
  const frame = new Float32Array(F);
  const out = input.map((src, c) => {
    const state = rn.createDenoiseState();
    try {
      const total = n + RNN_DELAY;
      const res = new Float32Array(n);
      for (let o = 0; o < total; o += F) {
        for (let i = 0; i < F; i++) frame[i] = o + i < n ? src[o + i] * 32768 : 0;
        state.processFrame(frame);
        for (let i = 0; i < F; i++) {
          const at = o + i - RNN_DELAY;
          if (at >= 0 && at < n) res[at] = (frame[i] / 32768) * mix + src[at] * (1 - mix);
        }
        if ((o / F) % 200 === 0) progress((c + o / total) / input.length);
      }
      return res;
    } finally {
      state.destroy();
    }
  });
  const back = dsp.resample(out, RNN_RATE, sampleRate);
  // Resampling there and back can be a frame off; keep the original length.
  const len = planes[0].length;
  return back.map((p) => {
    if (p.length === len) return p;
    const q = new Float32Array(len);
    q.set(p.subarray(0, len));
    return q;
  });
}

// ---------------------------------------------------------------------------

async function run(planes: dsp.Planes, sampleRate: number, fx: FxOp, progress: (f: number) => void): Promise<{ planes: dsp.Planes; stats?: dsp.LevelStats }> {
  switch (fx.op) {
    case 'fade':
      return { planes: dsp.fade(planes, fx.dir, fx.curve) };
    case 'gain':
      return { planes: dsp.gainLimited(planes, dsp.dbToGain(fx.db), sampleRate, fx.ceilingDb) };
    case 'reverse':
      return { planes: dsp.reverse(planes) };
    case 'invert':
      return { planes: dsp.invert(planes) };
    case 'speed':
      return { planes: dsp.changeSpeed(planes, sampleRate, fx.speed, fx.keepPitch) };
    case 'pitch':
      return { planes: dsp.shiftPitch(planes, sampleRate, fx.semitones) };
    case 'denoise':
      return { planes: await denoise(planes, sampleRate, fx.mix, progress) };
    case 'resample':
      return { planes: dsp.resample(planes, sampleRate, fx.to, progress) };
    case 'channels':
      return { planes: dsp.toChannels(planes, fx.channels) };
    case 'swap':
      return { planes: dsp.swapChannels(planes) };
    case 'measure':
      return { planes: [], stats: dsp.measure(planes, sampleRate) };
  }
}

scope.onmessage = (e: MessageEvent<FxRequest>) => {
  const { id, planes, sampleRate, fx } = e.data;
  let last = 0;
  const progress = (f: number) => {
    const now = performance.now();
    if (now - last < 100) return;
    last = now;
    post({ id, type: 'progress', progress: f });
  };
  run(planes, sampleRate, fx, progress).then(
    (r) => {
      // Each plane needs its own buffer to be transferred.
      const out = r.planes.map((p, i) => (r.planes.findIndex((q) => q.buffer === p.buffer) !== i || p.byteLength !== p.buffer.byteLength ? p.slice() : p));
      post({ id, type: 'done', planes: out, stats: r.stats }, out.map((p) => p.buffer));
    },
    (err: unknown) => post({ id, type: 'error', message: err instanceof Error ? err.message : String(err) }),
  );
};

/// <reference lib="webworker" />
/**
 * Splits a song (or a video's sound) into vocals and music, or into four stems, with HT-Demucs
 * running on this device (ONNX Runtime: WebGPU when there is a graphics card, WebAssembly
 * otherwise). Only the model is downloaded, once; the audio never leaves the device.
 *
 * 1. The sound is decoded at 44.1 kHz stereo and parked on disk.
 * 2. It is separated in 7.8 s pieces that overlap by a quarter and are blended with triangular
 *    weights, as `demucs.apply` does; finished stretches go to disk per output.
 * 3. Each output is encoded (MP3, M4A, WAV…), or put back into the video in place of its sound.
 */
import * as ort from 'onnxruntime-web/webgpu';
// Bundle the ONNX Runtime binary with the app instead of loading it from a CDN.
import ortMjs from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url';
import ortWasm from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';
import { AudioSampleSource, Conversion, Output, Quality } from 'mediabunny';
import { createSink, FORMAT_MAP, openInput, PcmSpool, pickAudioCodec, planesToSample, streamAudio, type FormatId } from '@framelumo/media';
import { findGpu, GPU_POWER_PREFERENCE } from '@framelumo/media/gpu';
import { loadModel } from '@framelumo/media/models';
import { addInverse, BINS, BLEND, FRAMES, pieceCount, SAMPLE_RATE, SEGMENT, spectrogram, STRIDE } from './demucs';
import { MODEL, OUTPUTS, type Device, type Mode, type OutputId } from './model';

ort.env.wasm.wasmPaths = { mjs: ortMjs, wasm: ortWasm };
if (ort.env.webgpu) ort.env.webgpu.powerPreference = GPU_POWER_PREFERENCE;

export interface SourceInfo {
  duration: number;
  startTime: number;
  hasVideo: boolean;
  videoBitrate: number | null;
}

export interface SeparateRequest {
  file: File;
  info: SourceInfo;
  mode: Mode;
  output: FormatId;
  preferGpu: boolean;
}

export type SeparateResponse =
  | { type: 'download'; loaded: number; total: number }
  | { type: 'loading' }
  | { type: 'ready'; device: Device }
  | { type: 'progress'; stage: 'decode' | 'separate' | 'encode'; progress: number; piece?: number; pieces?: number; secondsLeft?: number | null }
  | { type: 'done'; outputs: { id: OutputId; file: File }[]; device: Device; ms: number }
  | { type: 'error'; message: string };

const scope = self as unknown as DedicatedWorkerGlobalScope;
const post = (m: SeparateResponse) => scope.postMessage(m);

// ---------------------------------------------------------------------------
// The model
// ---------------------------------------------------------------------------

let session: { s: ort.InferenceSession; device: Device } | null = null;
let modelBytes: Uint8Array<ArrayBuffer> | null = null;

async function createSession(device: Device): Promise<ort.InferenceSession> {
  modelBytes ??= await loadModel(MODEL.url, { onProgress: (loaded, total) => post({ type: 'download', loaded, total: total || MODEL.bytes }) });
  post({ type: 'loading' });
  return ort.InferenceSession.create(modelBytes, { executionProviders: [device], graphOptimizationLevel: 'all' });
}

async function loadSession(preferGpu: boolean): Promise<{ s: ort.InferenceSession; device: Device }> {
  if (session && (preferGpu || session.device === 'wasm')) return session;
  await session?.s.release().catch(() => {});
  session = null;
  if (preferGpu && (await findGpu())) {
    try {
      session = { s: await createSession('webgpu'), device: 'webgpu' };
      return session;
    } catch (e) {
      console.warn('[vocals] WebGPU failed, using WebAssembly', e);
    }
  }
  session = { s: await createSession('wasm'), device: 'wasm' };
  return session;
}

async function runModel(mix: Float32Array<ArrayBuffer>, mag: Float32Array<ArrayBuffer>): Promise<{ freq: Float32Array; time: Float32Array }> {
  const feeds = {
    mix: new ort.Tensor('float32', mix, [1, 2, SEGMENT]),
    mag: new ort.Tensor('float32', mag, [1, 4, BINS, FRAMES]),
  };
  const run = async () => {
    const out = await session!.s.run(feeds);
    return { freq: out.freq.data as Float32Array, time: out.time.data as Float32Array };
  };
  try {
    return await run();
  } catch (e) {
    if (session?.device !== 'webgpu') throw e;
    // Some GPUs and drivers fail at run time: carry on with the processor.
    console.warn('[vocals] WebGPU inference failed, retrying with WebAssembly', e);
    await session.s.release().catch(() => {});
    session = { s: await createSession('wasm'), device: 'wasm' };
    post({ type: 'ready', device: 'wasm' });
    return run();
  }
}

// ---------------------------------------------------------------------------
// Reading the decoded sound in overlapping windows
// ---------------------------------------------------------------------------

class WindowReader {
  private it: AsyncGenerator<Float32Array[]>;
  private buf: [Float32Array, Float32Array] = [new Float32Array(0), new Float32Array(0)];
  private bufStart = 0;
  private ended = false;

  constructor(spool: PcmSpool) {
    this.it = spool.read(1 << 18);
  }

  /** Exactly `length` samples per channel from `start` (silence past the end). */
  async read(start: number, length: number): Promise<[Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>]> {
    // Forget what is before `start` (reads only move forward).
    const drop = start - this.bufStart;
    if (drop > 0) {
      this.buf = [this.buf[0].slice(Math.min(drop, this.buf[0].length)), this.buf[1].slice(Math.min(drop, this.buf[1].length))];
      this.bufStart = start;
    }
    while (!this.ended && this.buf[0].length < length) {
      const { done, value } = await this.it.next();
      if (done) {
        this.ended = true;
        break;
      }
      const l = new Float32Array(this.buf[0].length + value[0].length);
      l.set(this.buf[0]);
      l.set(value[0], this.buf[0].length);
      const r = new Float32Array(l.length);
      r.set(this.buf[1]);
      r.set(value[1] ?? value[0], this.buf[1].length);
      this.buf = [l, r];
    }
    const l = new Float32Array(length);
    const r = new Float32Array(length);
    l.set(this.buf[0].subarray(0, length));
    r.set(this.buf[1].subarray(0, length));
    return [l, r];
  }
}

// ---------------------------------------------------------------------------
// Separating
// ---------------------------------------------------------------------------

/** Sums the given stems of one branch of the model's output. */
function sumStems(data: Float32Array, stems: readonly number[], size: number): Float32Array {
  if (stems.length === 1) return data.subarray(stems[0] * size, (stems[0] + 1) * size);
  const out = new Float32Array(size);
  for (const s of stems) {
    const part = data.subarray(s * size, (s + 1) * size);
    for (let i = 0; i < size; i++) out[i] += part[i];
  }
  return out;
}

async function separate(input: PcmSpool, frames: number, mode: Mode, spools: PcmSpool[]) {
  const outputs = OUTPUTS[mode];
  const pieces = pieceCount(frames);
  const reader = new WindowReader(input);
  const acc = outputs.map(() => [new Float32Array(SEGMENT), new Float32Array(SEGMENT)] as const);
  const weight = new Float32Array(SEGMENT);
  const tl = new Float32Array(SEGMENT);
  const tr = new Float32Array(SEGMENT);
  const plane = BINS * FRAMES;
  const started = performance.now();

  for (let p = 0; p < pieces; p++) {
    const start = p * STRIDE;
    const len = Math.min(SEGMENT, frames - start);
    const [l, r] = await reader.read(start, SEGMENT);
    const mag = spectrogram(l, r) as Float32Array<ArrayBuffer>;
    const mix = new Float32Array(2 * SEGMENT);
    mix.set(l);
    mix.set(r, SEGMENT);
    const { freq, time } = await runModel(mix, mag);

    outputs.forEach((o, k) => {
      tl.fill(0);
      tr.fill(0);
      // Both branches are linear in the stems: add them up first, then go back to sound once.
      addInverse(sumStems(freq, o.stems, 4 * plane), tl, tr);
      const t = sumStems(time, o.stems, 2 * SEGMENT);
      const [al, ar] = acc[k];
      for (let i = 0; i < len; i++) {
        const w = BLEND[i];
        al[i] += (tl[i] + t[i]) * w;
        ar[i] += (tr[i] + t[SEGMENT + i]) * w;
      }
    });
    for (let i = 0; i < len; i++) weight[i] += BLEND[i];

    // Everything before the next piece's start is final.
    const done = p === pieces - 1 ? len : STRIDE;
    for (let k = 0; k < outputs.length; k++) {
      const [al, ar] = acc[k];
      const ol = new Float32Array(done);
      const or = new Float32Array(done);
      for (let i = 0; i < done; i++) {
        const w = weight[i] || 1;
        ol[i] = al[i] / w;
        or[i] = ar[i] / w;
      }
      await spools[k].write([ol, or]);
      al.copyWithin(0, done);
      al.fill(0, SEGMENT - done);
      ar.copyWithin(0, done);
      ar.fill(0, SEGMENT - done);
    }
    weight.copyWithin(0, done);
    weight.fill(0, SEGMENT - done);

    const elapsed = (performance.now() - started) / 1000;
    post({ type: 'progress', stage: 'separate', progress: (p + 1) / pieces, piece: p + 1, pieces, secondsLeft: p >= 0 ? (elapsed / (p + 1)) * (pieces - p - 1) : null });
  }
}

// ---------------------------------------------------------------------------
// Saving
// ---------------------------------------------------------------------------

async function encode(spool: PcmSpool, source: File, info: SourceInfo, output: FormatId, name: string, onProgress: (p: number) => void): Promise<File> {
  const fmt = FORMAT_MAP[output];
  const frames = spool.frames;
  const bitrate = output === 'mp3' ? 256_000 : output === 'ogg' || output === 'webm' ? 160_000 : 192_000;
  const codec = await pickAudioCodec(fmt.audioCodecs, { numberOfChannels: 2, sampleRate: SAMPLE_RATE, bitrate });
  if (!codec) throw new Error(`Your browser can’t encode ${fmt.label} audio. Choose another format.`);
  const sink = await createSink(`${name}.${fmt.ext}`);
  const out = new Output({ format: fmt.create(sink.kind), target: sink.target });
  const audio = new AudioSampleSource({ codec, quality: codec.startsWith('pcm') ? undefined : new Quality({ bitrate }) });
  out.addAudioTrack(audio, { maximumPacketCount: Math.ceil(frames / 960) + 64 });

  const withVideo = fmt.kind === 'video' && info.hasVideo;
  let conversion: Conversion | null = null;
  let input: ReturnType<typeof openInput> | null = null;
  if (withVideo) {
    input = openInput(source);
    conversion = await Conversion.init({ input, output: out, composable: true, tracks: 'primary', trim: { start: info.startTime }, audio: { discard: true }, video: {}, showWarnings: false });
    if (!conversion.isValid) throw new Error('The video in this file can’t be copied in your browser. Choose an audio format instead.');
    conversion.onProgress = onProgress;
  }
  await out.start();
  const writeAudio = async () => {
    let written = 0;
    for await (const planes of spool.read(SAMPLE_RATE)) {
      const sample = planesToSample(planes, SAMPLE_RATE, written / SAMPLE_RATE);
      written += planes[0].length;
      await audio.add(sample);
      sample.close();
      if (!withVideo) onProgress(written / Math.max(1, frames));
    }
    audio.close();
  };
  try {
    await Promise.all([writeAudio(), conversion ? conversion.execute() : Promise.resolve()]);
    await out.finalize();
  } catch (e) {
    await out.cancel().catch(() => {});
    await sink.discard();
    throw e;
  } finally {
    input?.dispose();
  }
  return sink.finish(`${name}.${fmt.ext}`, fmt.mime);
}

async function run({ file, info, mode, output, preferGpu }: SeparateRequest) {
  const started = performance.now();
  const { device } = await loadSession(preferGpu);
  post({ type: 'ready', device });

  const input = await PcmSpool.create(2);
  const spools = await Promise.all(OUTPUTS[mode].map(() => PcmSpool.create(2)));
  try {
    post({ type: 'progress', stage: 'decode', progress: 0 });
    await streamAudio(file, {
      sampleRate: SAMPLE_RATE,
      channels: 2,
      startTime: info.startTime,
      onProgress: (p) => post({ type: 'progress', stage: 'decode', progress: p }),
      onChunk: (planes) => input.write(planes.length === 1 ? [planes[0], planes[0]] : planes),
    });
    await input.close();
    if (!input.frames) throw new Error('This file has no sound.');

    await separate(input, input.frames, mode, spools);
    await input.dispose();

    const base = file.name.replace(/\.[^.]+$/, '') || 'audio';
    const outs: { id: OutputId; file: File }[] = [];
    const list = OUTPUTS[mode];
    for (let k = 0; k < list.length; k++) {
      await spools[k].close();
      const f = await encode(spools[k], file, info, output, `${base}-${list[k].id}`, (p) => post({ type: 'progress', stage: 'encode', progress: (k + p) / list.length }));
      outs.push({ id: list[k].id, file: f });
      await spools[k].dispose();
    }
    post({ type: 'done', outputs: outs, device: session?.device ?? device, ms: performance.now() - started });
  } finally {
    await input.dispose();
    await Promise.all(spools.map((s) => s.dispose()));
  }
}

scope.onmessage = (e: MessageEvent<SeparateRequest>) => {
  run(e.data).catch((err) => post({ type: 'error', message: err instanceof Error ? err.message : String(err) }));
};

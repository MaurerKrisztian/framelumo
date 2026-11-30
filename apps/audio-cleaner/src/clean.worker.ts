/// <reference lib="webworker" />
/**
 * The cleaning pipeline, off the main thread.
 *
 * Pass 1 decodes the sound at 48 kHz, removes rumble and noise, measures loudness and pauses, and
 * parks the result on disk. Pass 2 cuts long pauses, levels and normalises the volume, limits peaks
 * and encodes. A video's picture is copied (or re-encoded with the pauses cut) alongside.
 */
import { AudioSampleSource, Conversion, Output, Quality } from 'mediabunny';
import {
  Biquad,
  createSink,
  dbToGain,
  findSilentRanges,
  FORMAT_MAP,
  LevelEnvelope,
  Limiter,
  LoudnessMeter,
  mapThroughCuts,
  openInput,
  pauseCuts,
  PcmSpool,
  pickAudioCodec,
  planesToSample,
  streamAudio,
  totalCut,
  type FormatId,
  type TimeRange,
} from '@framelumo/media';
import { DENOISE_MIX, TARGETS, type CleanOptions } from './options';

const RATE = 48000;

export interface SourceInfo {
  duration: number;
  startTime: number;
  hasVideo: boolean;
  videoBitrate: number | null;
  channels: number;
}

export interface CleanStats {
  before: { lufs: number; peak: number };
  after: { lufs: number; peak: number };
  removedSeconds: number;
  pauses: number;
  /** How much quieter the background got, in dB (estimate from the quietest passages). */
  noiseReduction: number | null;
  duration: number;
}

export type CleanRequest = { file: File; info: SourceInfo; options: CleanOptions; output: FormatId };

export type CleanResponse =
  | { type: 'progress'; stage: 'analyze' | 'render'; progress: number }
  | { type: 'done'; file: File; stats: CleanStats; before: Float32Array; after: Float32Array }
  | { type: 'error'; message: string };

const scope = self as unknown as DedicatedWorkerGlobalScope;
const post = (m: CleanResponse, transfer: Transferable[] = []) => scope.postMessage(m, transfer);

// ---------------------------------------------------------------------------
// Noise reduction (RNNoise works on 480-sample frames of 16-bit-scaled audio at 48 kHz)
// ---------------------------------------------------------------------------

interface Denoiser {
  process(planes: Float32Array[]): Float32Array[];
  flush(): Float32Array[];
  destroy(): void;
}

async function createDenoiser(channels: number, mix: number): Promise<Denoiser> {
  const { Rnnoise } = await import('@shiguredo/rnnoise-wasm');
  const rn = await Rnnoise.load();
  const F = rn.frameSize;
  const states = Array.from({ length: channels }, () => rn.createDenoiseState());
  const pending = Array.from({ length: channels }, () => new Float32Array(F));
  let filled = 0;
  const frame = new Float32Array(F);

  const run = (count: number): Float32Array[] =>
    pending.map((buf, c) => {
      frame.set(buf);
      for (let i = 0; i < F; i++) frame[i] *= 32768;
      states[c].processFrame(frame);
      const out = new Float32Array(count);
      for (let i = 0; i < count; i++) out[i] = (frame[i] / 32768) * mix + buf[i] * (1 - mix);
      return out;
    });

  return {
    process(planes) {
      const n = planes[0].length;
      const outs: Float32Array[][] = [];
      let i = 0;
      while (i < n) {
        const take = Math.min(F - filled, n - i);
        for (let c = 0; c < channels; c++) pending[c].set((planes[c] ?? planes[0]).subarray(i, i + take), filled);
        filled += take;
        i += take;
        if (filled === F) {
          outs.push(run(F));
          filled = 0;
        }
      }
      return concat(outs, channels);
    },
    flush() {
      if (!filled) return Array.from({ length: channels }, () => new Float32Array(0));
      for (let c = 0; c < channels; c++) pending[c].fill(0, filled);
      const out = run(filled);
      filled = 0;
      return out;
    },
    destroy() {
      states.forEach((s) => s.destroy());
    },
  };
}

function concat(parts: Float32Array[][], channels: number): Float32Array[] {
  const n = parts.reduce((s, p) => s + p[0].length, 0);
  return Array.from({ length: channels }, (_, c) => {
    const out = new Float32Array(n);
    let o = 0;
    for (const p of parts) {
      out.set(p[c], o);
      o += p[c].length;
    }
    return out;
  });
}

// ---------------------------------------------------------------------------
// Pipeline
// ---------------------------------------------------------------------------

/** Peak level in dBFS of the quietest 10 % of windows that still contain something (noise floor). */
function noiseFloor(levels: Float32Array): number | null {
  const vals = Array.from(levels).filter((v) => v > 1e-6).sort((a, b) => a - b);
  if (vals.length < 50) return null;
  return 20 * Math.log10(vals[Math.floor(vals.length * 0.1)]);
}

/** Gain curve of the leveler in dB per 100 ms step: quiet passages up, loud ones down, smoothly. */
function levelerCurve(shortTerm: Float32Array, integrated: number): Float32Array {
  const n = shortTerm.length;
  const raw = new Float32Array(n);
  let held = 0;
  for (let k = 0; k < n; k++) {
    const st = shortTerm[k];
    // Pauses and noise aren't lifted: hold the last gain.
    if (isFinite(st) && st > integrated - 18) held = Math.max(-8, Math.min(9, (integrated - st) * 0.75));
    raw[k] = held;
  }
  // Zero-phase smoothing (forward then backward one-pole, ~1.2 s).
  const a = Math.exp(-1 / 12);
  for (let k = 1; k < n; k++) raw[k] = a * raw[k - 1] + (1 - a) * raw[k];
  for (let k = n - 2; k >= 0; k--) raw[k] = a * raw[k + 1] + (1 - a) * raw[k];
  return raw;
}

async function run({ file, info, options, output }: CleanRequest) {
  const channels = Math.max(1, Math.min(2, info.channels || 2));
  const mix = DENOISE_MIX[options.denoise];
  const denoiser = mix > 0 ? await createDenoiser(channels, mix) : null;
  const highpass = options.rumble ? Biquad.highPass(RATE, 80, channels) : null;
  const rawMeter = new LoudnessMeter(RATE, channels);
  const rawEnv = new LevelEnvelope(RATE, 0.02);
  const meter = new LoudnessMeter(RATE, channels);
  const env = new LevelEnvelope(RATE, 0.01);
  const spool = await PcmSpool.create(channels);
  const analyzeShare = info.hasVideo && options.shortenPauses ? 0.25 : 0.45;

  try {
    // ---- pass 1
    const keep = async (planes: Float32Array[]) => {
      if (!planes[0].length) return;
      meter.push(planes);
      env.push(planes);
      await spool.write(planes);
    };
    await streamAudio(file, {
      sampleRate: RATE,
      channels,
      startTime: info.startTime,
      onProgress: (p) => post({ type: 'progress', stage: 'analyze', progress: p * analyzeShare }),
      onChunk: async (input) => {
        rawMeter.push(input);
        rawEnv.push(input);
        const planes = input.map((p) => p.slice());
        highpass?.process(planes);
        await keep(denoiser ? denoiser.process(planes) : planes);
      },
    });
    if (denoiser) await keep(denoiser.flush());
    denoiser?.destroy();
    await spool.close();

    const before = rawMeter.result();
    const analysed = meter.result();
    const I = analysed.integrated;
    const frames = spool.frames;
    const duration = frames / RATE;

    // Pauses to shorten (threshold follows the speech level).
    let cuts: TimeRange[] = [];
    if (options.shortenPauses && isFinite(I)) {
      const levels = env.values();
      const thresholdDb = Math.max(-62, Math.min(-32, I - 22));
      const silences = findSilentRanges(env.amplitudeAt(levels), 0, duration, { thresholdDb, minSilence: options.maxPause + 0.1, padding: 0.05 });
      cuts = pauseCuts(silences, options.maxPause);
    }
    const cutSamples = cuts.map((c) => [Math.round(c.start * RATE), Math.round(c.end * RATE)] as const);

    const target = TARGETS[options.target].lufs;
    const curve = options.level && isFinite(I) ? levelerCurve(meter.shortTerm(), I) : null;
    // Loudness after leveling, so the final gain lands on the target.
    const leveled = curve ? meter.integratedWithGains(curve) : I;
    const baseGainDb = target === null || !isFinite(leveled) ? 0 : Math.min(24, target - leveled);
    const stepFrames = RATE * LoudnessMeter.STEP;
    // Linear gain per 100 ms step (interpolated per sample below).
    const stepGain = curve ? Float32Array.from(curve, (db) => dbToGain(baseGainDb + db)) : null;
    const flatGain = dbToGain(baseGainDb);

    // ---- pass 2
    const fmt = FORMAT_MAP[output];
    const bitrate = output === 'mp3' ? 192_000 : output === 'ogg' || output === 'webm' ? 128_000 : channels === 1 ? 96_000 : 160_000;
    const codec = await pickAudioCodec(fmt.audioCodecs, { numberOfChannels: channels, sampleRate: RATE, bitrate });
    if (!codec) throw new Error(`Your browser can’t encode ${fmt.label} audio. Try another format.`);
    const sink = await createSink(`cleaned.${fmt.ext}`);
    const out = new Output({ format: fmt.create(sink.kind), target: sink.target });
    const audioSource = new AudioSampleSource({ codec, quality: codec.startsWith('pcm') ? undefined : new Quality({ bitrate }) });
    // MP4 written straight to disk reserves room for its index: give an upper bound of packets
    // (AAC frames are 1024 samples, Opus 960, MP3 1152).
    out.addAudioTrack(audioSource, { maximumPacketCount: Math.ceil(frames / 960) + 64 });

    const withVideo = fmt.kind === 'video' && info.hasVideo;
    let conversion: Conversion | null = null;
    let input: ReturnType<typeof openInput> | null = null;
    if (withVideo) {
      input = openInput(file);
      const videoBitrate = info.videoBitrate ? Math.round(info.videoBitrate * 1.1) : null;
      conversion = await Conversion.init({
        input,
        output: out,
        composable: true,
        tracks: 'primary',
        trim: { start: info.startTime },
        audio: { discard: true },
        video: cuts.length
          ? {
              forceTranscode: true,
              quality: videoBitrate ? new Quality({ bitrate: videoBitrate }) : new Quality('high'),
              process: (sample) => {
                const t = sample.timestamp;
                if (cuts.some((c) => t >= c.start && t < c.end)) return null;
                sample.setTimestamp(mapThroughCuts(t, cuts));
                return sample;
              },
            }
          : {},
        showWarnings: false,
      });
      if (!conversion.isValid) throw new Error('The video in this file can’t be copied in your browser. Choose an audio format instead.');
      conversion.onProgress = (p) => post({ type: 'progress', stage: 'render', progress: analyzeShare + p * (1 - analyzeShare) });
    }
    await out.start();

    const limiter = new Limiter(RATE, channels, -1);
    const outMeter = new LoudnessMeter(RATE, channels);
    const outEnv = new LevelEnvelope(RATE, 0.02);
    const FADE = Math.round(RATE * 0.005);
    let written = 0;
    // The limiter delays its output by its look-ahead: drop that much from the start to stay in sync.
    let skip = limiter.latency;
    const emit = async (delayed: Float32Array[]) => {
      let planes = delayed;
      if (skip > 0) {
        const drop = Math.min(skip, planes[0].length);
        planes = planes.map((p) => p.subarray(drop));
        skip -= drop;
      }
      const n = planes[0].length;
      if (!n) return;
      outMeter.push(planes);
      outEnv.push(planes);
      const sample = planesToSample(planes, RATE, written / RATE);
      written += n;
      await audioSource.add(sample);
      sample.close();
    };

    const renderAudio = async () => {
      let pos = 0;
      let ci = 0;
      for await (const planes of spool.read(RATE)) {
        const n = planes[0].length;
        const keepIdx = new Int32Array(n);
        const gains = new Float32Array(n);
        let m = 0;
        for (let i = 0; i < n; i++) {
          const abs = pos + i;
          while (ci < cutSamples.length && abs >= cutSamples[ci][1]) ci++;
          const cut = cutSamples[ci];
          if (cut && abs >= cut[0] && abs < cut[1]) continue;
          let fade = 1;
          if (cut && cut[0] - abs < FADE) fade = Math.min(fade, (cut[0] - abs) / FADE);
          const prev = ci > 0 ? cutSamples[ci - 1] : null;
          if (prev && abs - prev[1] < FADE) fade = Math.min(fade, (abs - prev[1] + 1) / FADE);
          let g = flatGain;
          if (stepGain && stepGain.length) {
            const s = abs / stepFrames;
            const k = Math.min(stepGain.length - 1, Math.floor(s));
            const k2 = Math.min(stepGain.length - 1, k + 1);
            g = stepGain[k] + (stepGain[k2] - stepGain[k]) * (s - k);
          }
          keepIdx[m] = i;
          gains[m++] = g * fade;
        }
        pos += n;
        const kept = planes.map((p) => {
          const o = new Float32Array(m);
          for (let j = 0; j < m; j++) o[j] = p[keepIdx[j]] * gains[j];
          return o;
        });
        await emit(limiter.process(kept));
        if (!withVideo) post({ type: 'progress', stage: 'render', progress: analyzeShare + (pos / Math.max(1, frames)) * (1 - analyzeShare) });
      }
      await emit(limiter.flush());
      audioSource.close();
    };

    try {
      await Promise.all([renderAudio(), conversion ? conversion.execute() : Promise.resolve()]);
      await out.finalize();
    } catch (e) {
      await out.cancel().catch(() => {});
      await sink.discard();
      throw e;
    } finally {
      input?.dispose();
    }

    const after = outMeter.result();
    const floorBefore = noiseFloor(rawEnv.values());
    const floorAfter = noiseFloor(outEnv.values());
    // Signal-to-noise gain: how far the background sits below the speech, before vs after.
    const snrGain =
      floorBefore !== null && floorAfter !== null && isFinite(before.integrated) && isFinite(after.integrated)
        ? after.integrated - floorAfter - (before.integrated - floorBefore)
        : null;
    const outName = `${file.name.replace(/\.[^.]+$/, '')}-clean.${fmt.ext}`;
    const result = await sink.finish(outName, fmt.mime);
    const stats: CleanStats = {
      before: { lufs: before.integrated, peak: before.samplePeak },
      after: { lufs: after.integrated, peak: after.samplePeak },
      removedSeconds: totalCut(cuts),
      pauses: cuts.length,
      // Gaps can end up near digital silence; past ~40 dB the number stops meaning much.
      noiseReduction: snrGain !== null && mix > 0 ? Math.min(40, Math.max(0, snrGain)) : null,
      duration: written / RATE,
    };
    const beforeEnv = rawEnv.values();
    const afterEnv = outEnv.values();
    post({ type: 'done', file: result, stats, before: beforeEnv, after: afterEnv }, [beforeEnv.buffer, afterEnv.buffer]);
  } finally {
    await spool.dispose();
  }
}

scope.onmessage = (e: MessageEvent<CleanRequest>) => {
  run(e.data).catch((err) => post({ type: 'error', message: err instanceof Error ? err.message : String(err) }));
};

/**
 * Exporting the mix: the engine worker renders it block by block (the same renderer that plays
 * it), and each block is encoded here with Mediabunny (WebCodecs, or WebAssembly MP3/AAC encoders
 * where the browser has none) straight into a file on disk, so an hour or more never sits in memory.
 * MP3 is encoded on several cores at once (mp3lanes.ts).
 */
import {
  AudioSampleSource,
  canEncodeAudio,
  EncodedAudioPacketSource,
  FlacOutputFormat,
  Mp3OutputFormat,
  Mp4OutputFormat,
  OggOutputFormat,
  Output,
  Quality,
  StreamTarget,
  WavOutputFormat,
  type AudioCodec,
  type OutputFormat,
  type StreamTargetChunk,
} from 'mediabunny';
import { createSink, ensureAudioEncoder, planesToSample, safeFilename, type OutputSink } from '@framelumo/media';
import type { MixEngine } from './engine';
import { abortError } from './engine';
import { EXPORT_FORMATS, type ExportFormat, type WavDepth } from './formats';
import { JoinFailed, encodeMp3OnLanes, laneCount } from './mp3lanes';
import type { Plan } from './types';

export interface ExportSettings {
  format: ExportFormat;
  /** Bits per second for MP3, M4A and OGG. */
  bitrate: number;
  wavDepth: WavDepth;
  /** Output sample rate; 0 = the songs' own (the most common one). */
  sampleRate: number;
}

const WAV_CODEC: Record<WavDepth, AudioCodec> = { 16: 'pcm-s16', 24: 'pcm-s24', 32: 'pcm-f32' };

/** The codec a format is written with. */
export const codecFor = (format: ExportFormat, depth: WavDepth): AudioCodec => (format === 'wav' ? WAV_CODEC[depth] : EXPORT_FORMATS[format].codec);

/** Formats this browser can write. */
export async function availableFormats(): Promise<Record<ExportFormat, boolean>> {
  const check = async (f: ExportFormat) => {
    const codec = EXPORT_FORMATS[f].codec;
    if (codec.startsWith('pcm')) return true;
    if (codec === 'mp3' || codec === 'aac') return ensureAudioEncoder(codec, { numberOfChannels: 2, sampleRate: 48000, bitrate: 128_000 }).catch(() => false);
    return canEncodeAudio(codec, { numberOfChannels: 2, sampleRate: 48000 }).catch(() => false);
  };
  const ids = Object.keys(EXPORT_FORMATS) as ExportFormat[];
  const ok = await Promise.all(ids.map(check));
  return Object.fromEntries(ids.map((id, i) => [id, ok[i]])) as Record<ExportFormat, boolean>;
}

/** Sample rates each codec can encode, best first. */
const RATES: Partial<Record<AudioCodec, number[]>> = {
  opus: [48000],
  mp3: [48000, 44100, 32000],
  aac: [48000, 44100, 96000, 88200, 32000],
};

/** The rate the mix is rendered and written at. */
export async function pickRate(codec: AudioCodec, wanted: number, bitrate: number): Promise<number> {
  const list = RATES[codec];
  if (list && !list.includes(wanted)) wanted = [...list].sort((a, b) => a - b).find((r) => r >= wanted) ?? Math.max(...list);
  if (codec.startsWith('pcm') || codec === 'flac') return wanted;
  if (await canEncodeAudio(codec, { sampleRate: wanted, numberOfChannels: 2, bitrate }).catch(() => false)) return wanted;
  for (const r of [48000, 44100]) if (await canEncodeAudio(codec, { sampleRate: r, numberOfChannels: 2, bitrate }).catch(() => false)) return r;
  return wanted;
}

/** Packets a file of `frames` frames will hold (with room to spare), for formats that reserve space up front. */
const packetsFor = (frames: number) => Math.ceil(frames / 576) + 256;

function outputFormat(format: ExportFormat, bytes: number): OutputFormat {
  switch (format) {
    case 'mp3':
      return new Mp3OutputFormat();
    case 'wav':
      // Over 4 GB a WAV file needs the RF64 layout.
      return new WavOutputFormat({ large: bytes > 4_000_000_000 });
    case 'm4a':
      // The index goes at the start (players can start before the whole file has loaded) without keeping the file in memory.
      return new Mp4OutputFormat({ fastStart: 'reserve' });
    case 'ogg':
      return new OggOutputFormat();
    case 'flac':
      return new FlacOutputFormat();
  }
}

export interface ExportJob extends ExportSettings {
  /** Planned at the export's sample rate (see `pickRate`). */
  plan: Plan;
  limiter: boolean;
  /** File name without the extension. */
  name: string;
  /** The part to export, in seconds (default: all). */
  from?: number;
  to?: number;
  tags?: { title?: string; artist?: string; comment?: string };
}

export interface ExportProgress {
  /** 0..1 */
  fraction: number;
  /** Seconds of the mix written. */
  seconds: number;
  /** Seconds of mix written per second of work. */
  speed: number;
  bytes: number;
}

/**
 * Writes straight into a file the person chose (File System Access API): nothing is kept in the
 * browser's storage, so no quota applies and no copy is made, whatever the length.
 */
async function fileSink(handle: FileSystemFileHandle): Promise<OutputSink & { abandon(): Promise<void> }> {
  // The save dialog makes an empty file for a new name. If the export fails, that file is no use.
  const fresh = (await handle.getFile()).size === 0;
  // Writes go to a scratch copy that replaces the file when the stream is closed, and are dropped
  // when it is aborted. Mediabunny closes its stream on cancel too, which would save half a mix
  // over the file, so it gets a stand-in whose close does nothing: only finish() saves the file.
  const file = (await handle.createWritable()).getWriter();
  const stream = new WritableStream<StreamTargetChunk>({ write: (chunk) => file.write(chunk), abort: (reason) => file.abort(reason) });
  let written = 0;
  const target = new StreamTarget(stream, { chunked: true, chunkSize: 4 * 1024 * 1024 });
  target.on('write', ({ end }) => {
    if (end > written) written = end;
  });
  return {
    kind: 'disk',
    target,
    bytes: () => written,
    finish: async () => {
      await file.close();
      return handle.getFile();
    },
    discard: async () => {
      await file.abort().catch(() => {});
      if (fresh) await (handle as FileSystemFileHandle & { remove?(): Promise<void> }).remove?.().catch(() => {});
    },
    // Drops what was written but leaves the file there, for another attempt.
    abandon: () => file.abort().catch(() => {}),
    release: async () => {},
  };
}

export interface ExportOptions {
  onProgress?: (p: ExportProgress) => void;
  signal?: AbortSignal;
  /** Write into this file (from showSaveFilePicker) instead of a scratch file that is then downloaded. */
  handle?: FileSystemFileHandle;
}

export async function exportMix(engine: MixEngine, job: ExportJob, opts: ExportOptions = {}): Promise<File> {
  const info = EXPORT_FORMATS[job.format];
  const codec = codecFor(job.format, job.wavDepth);
  const bitrate = Math.min(job.bitrate, info.maxBitrate ?? Infinity);
  if (!codec.startsWith('pcm') && !(await ensureAudioEncoder(codec, { numberOfChannels: 2, sampleRate: 48000, bitrate }).catch(() => false))) {
    throw new Error(`Your browser can’t save ${info.label} audio. Choose another format.`);
  }
  const { plan } = job;
  const rate = plan.sampleRate;
  const from = Math.max(0, Math.round((job.from ?? 0) * rate));
  const to = Math.min(Math.ceil(plan.duration * rate), Math.round((job.to ?? plan.duration) * rate));
  const frames = Math.max(0, to - from);
  if (!frames) throw new Error('There is nothing to export yet.');
  const filename = `${safeFilename(job.name, 'mix')}.${info.ext}`;

  /** Opens the file, runs `encode` into it and closes it (or throws it away on failure). */
  const write = async (encode: (output: Output, progress: (encoded: number) => void) => Promise<void>): Promise<File> => {
    const picked = opts.handle ? await fileSink(opts.handle) : null;
    const sink = picked ?? (await createSink(filename));
    const output = new Output({ format: outputFormat(job.format, frames * 2 * (job.wavDepth / 8)), target: sink.target });
    const started = performance.now();
    let shown = 0;
    const progress = (encoded: number) => {
      const now = performance.now();
      // A few updates a second are plenty (the dialog re-renders for each).
      if (now - shown < 100 && encoded < frames) return;
      shown = now;
      const secs = encoded / rate;
      opts.onProgress?.({ fraction: encoded / frames, seconds: secs, speed: secs / Math.max(0.001, (now - started) / 1000), bytes: sink.bytes() });
    };
    try {
      await encode(output, progress);
      await output.finalize();
      return await sink.finish(filename, info.mime);
    } catch (e) {
      await output.cancel().catch(() => {});
      // The file the person picked stays for the second try on one core.
      if (e instanceof JoinFailed && picked) await picked.abandon();
      else await sink.discard();
      throw opts.signal?.aborted ? abortError() : e;
    }
  };
  const tag = (output: Output) => {
    if (!job.tags || !info.tags) return;
    try {
      output.setMetadataTags(job.tags);
    } catch {
      /* the format keeps no tags */
    }
  };

  const lanes = codec === 'mp3' ? laneCount(frames, rate) : 1;
  if (lanes > 1) {
    try {
      return await write(async (output, progress) => {
        const out = new EncodedAudioPacketSource('mp3');
        output.addAudioTrack(out);
        tag(output);
        await output.start();
        await encodeMp3OnLanes({
          sampleRate: rate,
          frames,
          bitrate,
          lanes,
          out,
          render: (onBlock, signal) => engine.render(plan, job.limiter, from, to, onBlock, signal),
          onProgress: progress,
          signal: opts.signal,
        });
        out.close();
      });
    } catch (e) {
      if (!(e instanceof JoinFailed)) throw e;
      // Never seen in practice; the file is made again on one core.
      console.warn('[mixer] the MP3 stretches could not be joined; encoding on one core', e);
    }
  }

  return write(async (output, progress) => {
    const source = new AudioSampleSource({ codec, quality: codec.startsWith('pcm') ? undefined : new Quality({ bitrate }) });
    output.addAudioTrack(source, { maximumPacketCount: packetsFor(frames) });
    tag(output);
    await output.start();
    let written = 0;
    await engine.render(
      plan,
      job.limiter,
      from,
      to,
      async (planes) => {
        const sample = planesToSample(planes, rate, written / rate);
        written += planes[0].length;
        try {
          await source.add(sample);
        } finally {
          sample.close();
        }
        progress(written);
      },
      opts.signal,
    );
    source.close();
  });
}

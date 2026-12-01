/**
 * Exporting: the document (or a part of it) is read in one-second chunks, optionally mixed to
 * another channel count, limited and resampled, and encoded with Mediabunny (WebCodecs, or
 * WebAssembly MP3/AAC encoders where the browser has none) into a file on disk.
 */
import { AudioSampleSource, canEncodeAudio, FlacOutputFormat, Mp3OutputFormat, Mp4OutputFormat, OggOutputFormat, Output, Quality, WavOutputFormat, type AudioCodec, type MetadataTags, type OutputFormat } from 'mediabunny';
import { createSink, ensureAudioEncoder, planesToSample, safeFilename } from '@framelumo/media';
import { Limiter } from '@framelumo/media/audio';
import { read, type Doc, type Range } from './doc';
import { Resampler, toChannels, type Planes } from './dsp';
import { abortError } from './fx';
import { EXPORT_FORMATS, type ExportFormat, type WavDepth } from './formats';

export interface ExportSettings {
  format: ExportFormat;
  /** Bits per second for MP3, M4A and OGG. */
  bitrate: number;
  wavDepth: WavDepth;
  /** Output sample rate; 0 keeps the document's. */
  sampleRate: number;
  /** Output channels; 0 keeps the document's. */
  channels: number;
  /** Keep peaks from going over 0 dBFS (only touches samples that would clip). */
  preventClipping: boolean;
}

export interface ExportJob extends ExportSettings {
  doc: Doc;
  range: Range;
  /** File name without the extension. */
  name: string;
  tags: MetadataTags | null;
}

const WAV_CODEC: Record<WavDepth, AudioCodec> = { 16: 'pcm-s16', 24: 'pcm-s24', 32: 'pcm-f32' };

function outputFormat(format: ExportFormat): OutputFormat {
  switch (format) {
    case 'mp3':
      return new Mp3OutputFormat();
    case 'wav':
      return new WavOutputFormat();
    case 'm4a':
      return new Mp4OutputFormat({ fastStart: 'in-memory' });
    case 'ogg':
      return new OggOutputFormat();
    case 'flac':
      return new FlacOutputFormat();
  }
}

/** The codec a format is written with. */
export const codecFor = (format: ExportFormat, depth: WavDepth): AudioCodec => (format === 'wav' ? WAV_CODEC[depth] : EXPORT_FORMATS[format].codec);

/** Formats this browser can write (FLAC and some AAC setups depend on the browser). */
export async function availableFormats(): Promise<Record<ExportFormat, boolean>> {
  const check = async (f: ExportFormat) => {
    const codec = EXPORT_FORMATS[f].codec;
    if (codec.startsWith('pcm')) return true;
    if (codec === 'mp3' || codec === 'aac') return ensureAudioEncoder(codec, { numberOfChannels: 2, sampleRate: 48000, bitrate: 128_000 });
    return canEncodeAudio(codec, { numberOfChannels: 2, sampleRate: 48000 }).catch(() => false);
  };
  const ids = Object.keys(EXPORT_FORMATS) as ExportFormat[];
  const ok = await Promise.all(ids.map(check));
  return Object.fromEntries(ids.map((id, i) => [id, ok[i]])) as Record<ExportFormat, boolean>;
}

/** Sample rates each codec can encode, best first (when the document's rate isn't one of them). */
const RATES: Partial<Record<AudioCodec, number[]>> = {
  opus: [48000],
  mp3: [48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000],
  aac: [48000, 44100, 96000, 88200, 64000, 32000, 24000, 22050, 16000, 12000, 11025, 8000],
};

async function pickRate(codec: AudioCodec, wanted: number, channels: number, bitrate: number): Promise<number> {
  const list = RATES[codec];
  if (list && !list.includes(wanted)) {
    // The closest rate at or above the wanted one, else the highest.
    const up = [...list].sort((a, b) => a - b).find((r) => r >= wanted);
    wanted = up ?? Math.max(...list);
  }
  if (codec.startsWith('pcm')) return wanted;
  if (await canEncodeAudio(codec, { sampleRate: wanted, numberOfChannels: channels, bitrate }).catch(() => false)) return wanted;
  for (const r of [48000, 44100]) if (await canEncodeAudio(codec, { sampleRate: r, numberOfChannels: channels, bitrate }).catch(() => false)) return r;
  return wanted;
}

export async function exportAudio(job: ExportJob, opts: { onProgress?: (f: number) => void; signal?: AbortSignal } = {}): Promise<File> {
  const { doc, range } = job;
  const info = EXPORT_FORMATS[job.format];
  const codec = codecFor(job.format, job.wavDepth);
  const channels = job.channels || doc.channels;
  const bitrate = Math.min(job.bitrate, info.maxBitrate ?? Infinity);
  if (!codec.startsWith('pcm') && !(await ensureAudioEncoder(codec, { numberOfChannels: channels, sampleRate: 48000, bitrate }))) {
    throw new Error(`Your browser can’t save ${info.label} audio. Choose another format.`);
  }
  const rate = await pickRate(codec, job.sampleRate || doc.sampleRate, channels, bitrate);
  const filename = `${safeFilename(job.name, 'audio')}.${info.ext}`;

  const sink = await createSink(filename);
  const output = new Output({ format: outputFormat(job.format), target: sink.target });
  const source = new AudioSampleSource({ codec, quality: codec.startsWith('pcm') ? undefined : new Quality({ bitrate }) });
  const frames = Math.max(0, range.end - range.start);
  output.addAudioTrack(source, { maximumPacketCount: Math.ceil((frames * rate) / doc.sampleRate / 576) + 64 });
  if (job.tags && info.tags) {
    try {
      output.setMetadataTags(job.tags);
    } catch {
      /* the format keeps no tags */
    }
  }

  const resampler = rate !== doc.sampleRate ? new Resampler(doc.sampleRate, rate, channels) : null;
  const limiter = job.preventClipping ? new Limiter(doc.sampleRate, channels, -0.01, 0.003, 0.06) : null;
  let skip = limiter ? limiter.latency : 0;
  let written = 0;
  const add = async (planes: Planes) => {
    if (skip > 0) {
      const s = Math.min(skip, planes[0].length);
      planes = planes.map((p) => p.subarray(s));
      skip -= s;
    }
    if (resampler) planes = resampler.process(planes);
    if (!planes[0]?.length) return;
    const sample = planesToSample(planes, rate, written / rate);
    written += planes[0].length;
    await source.add(sample);
    sample.close();
  };

  try {
    await output.start();
    const chunk = doc.sampleRate;
    for (let at = range.start; at < range.end; at += chunk) {
      if (opts.signal?.aborted) throw abortError();
      let planes = toChannels(read(doc, at, Math.min(range.end, at + chunk)), channels);
      if (limiter) planes = limiter.process(planes);
      await add(planes);
      opts.onProgress?.((at + chunk - range.start) / Math.max(1, frames));
    }
    if (limiter) await add(limiter.flush());
    if (resampler) {
      const rest = resampler.flush();
      if (rest[0]?.length) {
        const sample = planesToSample(rest, rate, written / rate);
        written += rest[0].length;
        await source.add(sample);
        sample.close();
      }
    }
    source.close();
    await output.finalize();
    return await sink.finish(filename, info.mime);
  } catch (e) {
    await output.cancel().catch(() => {});
    await sink.discard();
    throw opts.signal?.aborted ? abortError() : e;
  }
}

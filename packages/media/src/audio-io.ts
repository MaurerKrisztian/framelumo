/**
 * Streaming audio in and out of media files: decode any file's sound at a chosen sample rate and
 * channel count in chunks, park processed audio on disk between passes, and turn planar samples
 * back into Mediabunny audio samples for encoding.
 */
import { AudioSample, Conversion, ConversionCanceledError, NullTarget, Output, WavOutputFormat } from 'mediabunny';
import { abortError } from './convert';
import { openInput } from './probe';
import { createTempFile, storageSupported, type TempFile } from './storage';

export interface StreamAudioOptions {
  sampleRate: number;
  /** Channels to mix to (1 or 2). Defaults to the source's, at most 2. */
  channels?: number;
  /** Range to decode, in seconds from the start of the file. */
  trim?: { start: number; end: number } | null;
  /** Timestamp of the file's first sample (from probe), so times start at 0. */
  startTime?: number;
  /** Called with each decoded chunk (planar, one array per channel) and its start time in seconds. Awaited. */
  onChunk: (planes: Float32Array[], time: number) => void | Promise<void>;
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
}

/**
 * Decodes the primary audio track, resampled and remixed by Mediabunny, and hands the samples over
 * in order. Gaps in the source (a sound track that starts late) are filled with silence, so the
 * output stays in sync with the video.
 */
export async function streamAudio(file: Blob, opts: StreamAudioOptions): Promise<{ channels: number; sampleRate: number; frames: number }> {
  const input = openInput(file);
  let conversion: Conversion | null = null;
  const onAbort = () => void conversion?.cancel();
  opts.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track) throw new Error('This file has no sound.');
    if (!(await track.canDecode().catch(() => false))) {
      throw new Error(`Your browser can't decode the ${(await track.getCodec())?.toUpperCase() ?? 'audio'} sound in this file. Convert it to MP4 or MP3 first.`);
    }
    const channels = Math.max(1, Math.min(2, opts.channels ?? (await track.getNumberOfChannels())));
    const rate = opts.sampleRate;
    const offset = opts.startTime ?? 0;
    let written = 0;
    const zero = (n: number) => Array.from({ length: channels }, () => new Float32Array(n));
    conversion = await Conversion.init({
      input,
      output: new Output({ format: new WavOutputFormat(), target: new NullTarget() }),
      tracks: 'primary',
      video: { discard: true },
      audio: {
        numberOfChannels: channels,
        sampleRate: rate,
        codec: 'pcm-s16',
        forceTranscode: true,
        process: async (sample) => {
          const n = sample.numberOfFrames;
          const planes = Array.from({ length: channels }, (_, c) => {
            const data = new Float32Array(n);
            sample.copyTo(data, { planeIndex: Math.min(c, sample.numberOfChannels - 1), format: 'f32-planar' });
            return data;
          });
          // Place by timestamp: fill a late start or a gap with silence, drop overlaps.
          const at = Math.round(sample.timestamp * rate);
          if (at > written) {
            await opts.onChunk(zero(at - written), written / rate);
            written = at;
          }
          const skip = Math.max(0, written - at);
          if (skip < n) {
            await opts.onChunk(skip ? planes.map((p) => p.subarray(skip)) : planes, written / rate);
            written += n - skip;
          }
          return sample;
        },
      },
      trim: opts.trim ? { start: offset + opts.trim.start, end: offset + opts.trim.end } : { start: offset },
      showWarnings: false,
    });
    if (!conversion.isValid) throw new Error("This file's sound can't be read in your browser.");
    conversion.onProgress = (p) => opts.onProgress?.(p);
    await conversion.execute();
    return { channels, sampleRate: rate, frames: written };
  } catch (e) {
    if (e instanceof ConversionCanceledError || opts.signal?.aborted) throw abortError();
    throw e;
  } finally {
    opts.signal?.removeEventListener('abort', onAbort);
    input.dispose();
  }
}

/** Decodes the whole sound track into memory (fine for clips; use `streamAudio` for long files). */
export async function decodeAudio(
  file: Blob,
  opts: Omit<StreamAudioOptions, 'onChunk'>,
): Promise<{ planes: Float32Array[]; sampleRate: number; channels: number }> {
  const chunks: Float32Array[][] = [];
  const info = await streamAudio(file, { ...opts, onChunk: (p) => void chunks.push(p.map((x) => x.slice())) });
  const planes = Array.from({ length: info.channels }, (_, c) => {
    const out = new Float32Array(info.frames);
    let o = 0;
    for (const ch of chunks) {
      out.set(ch[c], o);
      o += ch[c].length;
    }
    return out;
  });
  return { planes, sampleRate: info.sampleRate, channels: info.channels };
}

/** Wraps planar samples as a Mediabunny AudioSample (for AudioSampleSource). Close it after adding. */
export function planesToSample(planes: Float32Array[], sampleRate: number, timestamp: number): AudioSample {
  const n = planes[0]?.length ?? 0;
  const data = new Float32Array(n * planes.length);
  planes.forEach((p, c) => data.set(p.subarray(0, n), c * n));
  return new AudioSample({ data, format: 'f32-planar', numberOfChannels: planes.length, sampleRate, timestamp });
}

/**
 * Keeps processed audio between two passes: on disk (OPFS) when possible, else in memory.
 * Samples are stored interleaved as 32-bit floats.
 */
export class PcmSpool {
  private file: TempFile | null = null;
  private writable: FileSystemWritableFileStream | null = null;
  private memory: Float32Array[] = [];
  private stored: Blob | null = null;
  frames = 0;

  private constructor(readonly channels: number) {}

  static async create(channels: number): Promise<PcmSpool> {
    const spool = new PcmSpool(channels);
    if (await storageSupported()) {
      try {
        const { file, writable } = await createTempFile('audio.f32');
        spool.file = file;
        spool.writable = writable;
      } catch {
        /* memory fallback */
      }
    }
    return spool;
  }

  async write(planes: Float32Array[]): Promise<void> {
    const n = planes[0]?.length ?? 0;
    if (!n) return;
    const data = new Float32Array(n * this.channels);
    for (let i = 0; i < n; i++) for (let c = 0; c < this.channels; c++) data[i * this.channels + c] = (planes[c] ?? planes[0])[i];
    this.frames += n;
    if (this.writable) await this.writable.write(data);
    else this.memory.push(data);
  }

  /** Finishes writing; call before reading. */
  async close(): Promise<void> {
    if (this.writable) {
      await this.writable.close();
      this.writable = null;
      this.stored = await this.file!.read();
    }
  }

  /** Reads the audio back in planar chunks of up to `chunkFrames`. */
  async *read(chunkFrames = 48000): AsyncGenerator<Float32Array[]> {
    const ch = this.channels;
    const split = (inter: Float32Array) => {
      const n = inter.length / ch;
      const planes = Array.from({ length: ch }, () => new Float32Array(n));
      for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) planes[c][i] = inter[i * ch + c];
      return planes;
    };
    if (this.stored) {
      const bytes = chunkFrames * ch * 4;
      for (let off = 0; off < this.stored.size; off += bytes) {
        yield split(new Float32Array(await this.stored.slice(off, Math.min(this.stored.size, off + bytes)).arrayBuffer()));
      }
      return;
    }
    for (const inter of this.memory) {
      for (let off = 0; off < inter.length; off += chunkFrames * ch) yield split(inter.subarray(off, Math.min(inter.length, off + chunkFrames * ch)));
    }
  }

  async dispose(): Promise<void> {
    await this.writable?.abort().catch(() => {});
    this.writable = null;
    await this.file?.remove();
    this.file = null;
    this.memory = [];
    this.stored = null;
  }
}

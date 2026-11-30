/**
 * Turns the sound of any media file into what Whisper expects: 16 kHz mono float samples.
 * Mediabunny decodes, downmixes and resamples; we just collect the samples it produces.
 */
import { ALL_FORMATS, BlobSource, Conversion, ConversionCanceledError, Input, NullTarget, Output, WavOutputFormat } from 'mediabunny';
import { SAMPLE_RATE } from './transcribe';

export interface DecodeOptions {
  /** Range to decode, in seconds from the start of the file. */
  trim?: { start: number; end: number } | null;
  /** Timestamp of the file's first sample, added to `trim`. */
  startTime?: number;
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
}

export async function decodeSpeechAudio(file: Blob, opts: DecodeOptions = {}): Promise<Float32Array> {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  let conversion: Conversion | null = null;
  const onAbort = () => void conversion?.cancel();
  opts.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track) throw new Error('This file has no sound to transcribe.');
    if (!(await track.canDecode().catch(() => false))) {
      throw new Error(`Your browser can't decode the ${(await track.getCodec())?.toUpperCase() ?? 'audio'} sound in this file. Convert it to MP4 or MP3 first.`);
    }
    // Samples are placed by their timestamps, so a sound track that starts late keeps its timing.
    const chunks: { at: number; data: Float32Array }[] = [];
    let total = 0;
    const offset = opts.startTime ?? 0;
    conversion = await Conversion.init({
      input,
      output: new Output({ format: new WavOutputFormat(), target: new NullTarget() }),
      tracks: 'primary',
      video: { discard: true },
      audio: {
        numberOfChannels: 1,
        sampleRate: SAMPLE_RATE,
        codec: 'pcm-s16',
        forceTranscode: true,
        process: (sample) => {
          const data = new Float32Array(sample.numberOfFrames);
          sample.copyTo(data, { planeIndex: 0, format: 'f32-planar' });
          const at = Math.max(0, Math.round(sample.timestamp * SAMPLE_RATE));
          chunks.push({ at, data });
          total = Math.max(total, at + data.length);
          return sample;
        },
      },
      // Always anchor at the file's first timestamp so word times match the video's timeline.
      trim: opts.trim ? { start: offset + opts.trim.start, end: offset + opts.trim.end } : opts.startTime !== undefined ? { start: offset } : undefined,
      showWarnings: false,
    });
    if (!conversion.isValid) throw new Error("This file's sound can't be read in your browser.");
    conversion.onProgress = (p) => opts.onProgress?.(p);
    await conversion.execute();
    const out = new Float32Array(total);
    for (const c of chunks) out.set(c.data, c.at);
    return out;
  } catch (e) {
    if (e instanceof ConversionCanceledError || opts.signal?.aborted) throw new DOMException('Canceled', 'AbortError');
    throw e;
  } finally {
    opts.signal?.removeEventListener('abort', onAbort);
    input.dispose();
  }
}

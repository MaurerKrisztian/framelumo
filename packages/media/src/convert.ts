/**
 * Converting and compressing files with Mediabunny's Conversion API: decode (WebCodecs) → resize /
 * change frame rate / process frames → encode (hardware when available) → mux. Tracks that are
 * already compatible are copied without re-encoding, which is lossless and nearly instant.
 *
 * Output is streamed to on-device storage (OPFS) when available, so even multi-gigabyte results
 * don't have to fit in memory.
 */
import {
  BufferTarget,
  Conversion,
  ConversionCanceledError,
  Output,
  Quality,
  StreamTarget,
  type AudioCodec,
  type AudioSource,
  type ConversionAudioOptions,
  type ConversionOptions,
  type ConversionVideoOptions,
  type Input,
  type QualityLevel,
  type Target,
  type VideoCodec,
  type VideoSample,
} from 'mediabunny';
import { codecLabel, pickAudioCodec, pickVideoCodec } from './codecs';
import { FORMAT_MAP, type FormatId, type FormatInfo } from './formats';
import { openInput } from './probe';
import { correctBitrate } from './sizing';
import { createTempFile, storageSupported } from './storage';

export interface VideoJob {
  /** Codecs to encode with, best first. */
  codecs: VideoCodec[];
  /** Copy the original video when it is compatible and nothing needs changing. */
  copy?: boolean;
  /** Output size (even numbers); omit to keep the source size. */
  width?: number;
  height?: number;
  frameRate?: number;
  /** Target bitrate in bits/s; otherwise `quality` is used. */
  bitrate?: number;
  quality?: QualityLevel;
  keyFrameInterval?: number;
  hardwareAcceleration?: 'no-preference' | 'prefer-hardware' | 'prefer-software';
  /** Draw on every frame (e.g. burned-in subtitles). Return a canvas or the sample itself. */
  process?: (sample: VideoSample) => CanvasImageSource | VideoSample | Promise<CanvasImageSource | VideoSample>;
}

export interface AudioJob {
  codecs: AudioCodec[];
  copy?: boolean;
  bitrate?: number;
  channels?: number;
  sampleRate?: number;
}

export interface ConvertJob {
  file: Blob;
  format: Exclude<FormatId, 'gif'>;
  /** Output file name including the extension. */
  filename: string;
  /** Range to keep, in seconds from the start of the file. */
  trim?: { start: number; end: number } | null;
  /** Timestamp of the file's first sample (from probe), added to `trim`. */
  startTime?: number;
  /** Duration of the source in seconds (from probe), used for speed and time-left estimates. */
  duration?: number;
  video: VideoJob | false;
  audio: AudioJob | false;
}

export interface ConvertProgress {
  /** 0..1 */
  progress: number;
  /** Bytes written so far (0 while everything is still in memory). */
  bytes: number;
  /** Processing speed relative to real time (2 = twice as fast as playback). */
  speed: number;
  /** Estimated seconds left. */
  eta: number | null;
}

export interface ConvertResult {
  file: File;
  elapsed: number;
  video: { codec: VideoCodec; copied: boolean } | null;
  audio: { codec: AudioCodec; copied: boolean } | null;
  /** Non-fatal problems, e.g. a sound track the browser couldn't decode. */
  warnings: string[];
  /** Deletes the result from on-device storage once it is no longer needed. */
  release(): Promise<void>;
}

export interface RunOptions {
  onProgress?: (p: ConvertProgress) => void;
  signal?: AbortSignal;
}

export const abortError = () => new DOMException('Canceled', 'AbortError');
export const isAbortError = (e: unknown) => (e instanceof DOMException && e.name === 'AbortError') || e instanceof ConversionCanceledError;

// ---------------------------------------------------------------------------
// Output destination: a scratch file on disk, or memory as a fallback
// ---------------------------------------------------------------------------

/** Where an output file is written: a scratch file on disk (OPFS) when possible, else memory. */
export interface OutputSink {
  kind: 'disk' | 'memory';
  target: Target;
  bytes(): number;
  finish(name: string, type: string): Promise<File>;
  discard(): Promise<void>;
  /** Deletes the finished file (no-op for memory). */
  release(): Promise<void>;
}

export async function createSink(name: string): Promise<OutputSink> {
  let written = 0;
  const track = (t: Target) => {
    t.on('write', ({ end }) => {
      if (end > written) written = end;
    });
    return t;
  };
  if (await storageSupported()) {
    try {
      const { file, writable } = await createTempFile(name);
      const target = track(new StreamTarget(writable, { chunked: true, chunkSize: 4 * 1024 * 1024 }));
      return {
        kind: 'disk',
        target,
        bytes: () => written,
        finish: async (n, type) => {
          const f = await file.read();
          return new File([f], n, { type });
        },
        discard: async () => {
          await writable.abort().catch(() => {});
          await file.remove();
        },
        release: () => file.remove(),
      };
    } catch (e) {
      console.warn('[media] on-device storage unavailable, keeping the output in memory', e);
    }
  }
  const target = new BufferTarget();
  track(target);
  return {
    kind: 'memory',
    target,
    bytes: () => written,
    finish: async (n, type) => {
      if (!target.buffer) throw new Error('The conversion produced no data.');
      return new File([target.buffer], n, { type });
    },
    discard: async () => {},
    release: async () => {},
  };
}

// ---------------------------------------------------------------------------
// Conversion
// ---------------------------------------------------------------------------

const DISCARD_REASON: Record<string, string> = {
  discarded_by_user: '',
  max_track_count_reached: 'the format holds fewer tracks',
  max_track_count_of_type_reached: 'the format holds fewer tracks',
  unknown_source_codec: "its codec isn't recognised",
  undecodable_source_codec: "your browser can't decode it",
  no_encodable_target_codec: "your browser can't encode a codec this format supports",
};

function sameSize(a: number | undefined, b: number) {
  return a === undefined || Math.abs(a - b) <= 1;
}

export async function convertMedia(job: ConvertJob, opts: RunOptions = {}): Promise<ConvertResult> {
  const started = performance.now();
  const fmt: FormatInfo = FORMAT_MAP[job.format];
  const { signal } = opts;
  if (signal?.aborted) throw abortError();

  const input = openInput(job.file);
  let sink: OutputSink | null = null;
  let conversion: Conversion | null = null;
  const onAbort = () => void conversion?.cancel();
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const [vTrack, aTrack] = await Promise.all([input.getPrimaryVideoTrack(), input.getPrimaryAudioTrack()]);
    const srcVideoCodec = vTrack ? await vTrack.getCodec() : null;
    const srcAudioCodec = aTrack ? await aTrack.getCodec() : null;
    const warnings: string[] = [];

    // ---- video
    let video: ConversionVideoOptions = { discard: true };
    let videoOut: ConvertResult['video'] = null;
    if (job.video && vTrack && fmt.kind === 'video') {
      const v = job.video;
      const [dw, dh] = await Promise.all([vTrack.getDisplayWidth(), vTrack.getDisplayHeight()]);
      const unchanged = sameSize(v.width, dw) && sameSize(v.height, dh) && !v.frameRate && !v.process && !v.bitrate && !v.quality;
      if (v.copy && unchanged && srcVideoCodec && fmt.copyVideoCodecs.includes(srcVideoCodec)) {
        video = { codec: srcVideoCodec };
        videoOut = { codec: srcVideoCodec, copied: true };
      } else {
        const w = v.width ?? dw;
        const h = v.height ?? dh;
        const codec = await pickVideoCodec(v.codecs, w, h, v.bitrate);
        if (!codec) throw new Error(`Your browser can't encode ${v.codecs.map(codecLabel).join(' or ')} video at ${w}×${h}. Try a smaller resolution or another format.`);
        video = {
          codec,
          width: v.width,
          height: v.height,
          fit: v.width && v.height ? 'contain' : undefined,
          frameRate: v.frameRate,
          quality: v.bitrate ? new Quality({ bitrate: v.bitrate }) : new Quality(v.quality ?? 'high'),
          keyFrameInterval: v.keyFrameInterval,
          hardwareAcceleration: v.hardwareAcceleration,
          forceTranscode: true,
          process: v.process,
          processedWidth: v.process ? w : undefined,
          processedHeight: v.process ? h : undefined,
        };
        videoOut = { codec, copied: false };
      }
    }

    // ---- audio
    let audio: ConversionAudioOptions = { discard: true };
    let audioOut: ConvertResult['audio'] = null;
    if (job.audio && aTrack) {
      const a = job.audio;
      const unchanged = !a.channels && !a.sampleRate && !a.bitrate;
      if (a.copy && unchanged && srcAudioCodec && fmt.copyAudioCodecs.includes(srcAudioCodec)) {
        audio = { codec: srcAudioCodec };
        audioOut = { codec: srcAudioCodec, copied: true };
      } else {
        const srcChannels = await aTrack.getNumberOfChannels();
        const srcRate = await aTrack.getSampleRate();
        const channels = Math.min(a.channels ?? Math.min(2, srcChannels), srcChannels) || 1;
        const sampleRate = a.sampleRate ?? srcRate;
        const codec = await pickAudioCodec(a.codecs, { numberOfChannels: channels, sampleRate: a.codecs[0] === 'opus' ? 48000 : sampleRate, bitrate: a.bitrate });
        if (!codec) {
          if (fmt.kind === 'audio') throw new Error(`Your browser can't encode ${a.codecs.map(codecLabel).join(' or ')} audio.`);
          warnings.push(`The sound was left out because your browser can't encode ${a.codecs.map(codecLabel).join(' or ')} audio.`);
        } else {
          audio = {
            codec,
            numberOfChannels: channels,
            sampleRate: codec === 'opus' ? 48000 : a.sampleRate,
            quality: codec.startsWith('pcm') ? undefined : new Quality({ bitrate: a.bitrate ?? (codec === 'mp3' ? 192_000 : 160_000) }),
            forceTranscode: true,
          };
          audioOut = { codec, copied: false };
        }
      }
    }

    if (fmt.kind === 'audio' && !aTrack) throw new Error('This file has no sound to save.');
    if (!videoOut && !audioOut) throw new Error('Nothing to convert: the file has no usable video or audio.');

    sink = await createSink(job.filename);
    const output = new Output({ format: fmt.create(sink.kind), target: sink.target });
    const offset = job.startTime ?? 0;
    conversion = await Conversion.init({
      input,
      output,
      tracks: 'primary',
      video,
      audio,
      trim: job.trim ? { start: offset + job.trim.start, end: offset + job.trim.end } : undefined,
      // Allow tiny timing shifts (e.g. AAC priming before 0) so streams can still be copied; sync between tracks is kept.
      copy: { shiftTolerance: 0.1 },
      showWarnings: false,
    });

    for (const d of conversion.discardedTracks) {
      const reason = DISCARD_REASON[d.reason] ?? d.reason;
      if (!reason) continue;
      const codec = codecLabel(d.track.isVideoTrack() ? srcVideoCodec : srcAudioCodec);
      if (d.track.isVideoTrack() && videoOut) throw new Error(`The ${codec} video can't be converted: ${reason}. Try Chrome or Edge on Windows or macOS.`);
      if (d.track.isAudioTrack() && audioOut) {
        if (!videoOut) throw new Error(`The ${codec} audio can't be converted: ${reason}.`);
        warnings.push(`The ${codec} sound was left out: ${reason}.`);
        audioOut = null;
      }
    }
    if (!conversion.isValid) throw new Error('This file can’t be converted to the chosen format in your browser.');

    const outDuration = job.trim ? job.trim.end - job.trim.start : (job.duration ?? 0);
    conversion.onProgress = (progress) => {
      const elapsed = (performance.now() - started) / 1000;
      const speed = elapsed > 0.2 ? (progress * outDuration) / elapsed : 0;
      opts.onProgress?.({
        progress,
        bytes: sink?.bytes() ?? 0,
        speed,
        eta: progress > 0.02 ? (elapsed * (1 - progress)) / progress : null,
      });
    };
    await conversion.execute();
    if (signal?.aborted) throw abortError();
    const file = await sink.finish(job.filename, fmt.mime);
    const done = sink;
    return { file, elapsed: (performance.now() - started) / 1000, video: videoOut, audio: audioOut, warnings, release: () => done.release() };
  } catch (e) {
    await sink?.discard();
    if (isAbortError(e) || signal?.aborted) throw abortError();
    throw e;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    input.dispose();
  }
}

// ---------------------------------------------------------------------------
// Size-limited conversion
// ---------------------------------------------------------------------------

export interface SizedResult extends ConvertResult {
  attempts: number;
  /** False when the file is still over the limit after all attempts. */
  fits: boolean;
}

/**
 * Converts with a video bitrate chosen to land under `maxBytes`. Encoders don't hit bitrates
 * exactly, so the result is measured and, when it is too big, encoded again with a corrected
 * bitrate. A clear overshoot is detected while encoding and restarts early.
 */
export async function convertToSize(
  job: ConvertJob,
  maxBytes: number,
  duration: number,
  opts: RunOptions & { onAttempt?: (attempt: number) => void; maxAttempts?: number } = {},
): Promise<SizedResult> {
  const maxAttempts = opts.maxAttempts ?? 3;
  let current = job;
  let attempt = 0;
  for (;;) {
    attempt++;
    opts.onAttempt?.(attempt);
    const inner = new AbortController();
    const forward = () => inner.abort();
    opts.signal?.addEventListener('abort', forward, { once: true });
    let projected = 0;
    let overshoot = false;
    try {
      const result = await convertMedia(current, {
        signal: inner.signal,
        onProgress: (p) => {
          opts.onProgress?.({ ...p, progress: p.progress });
          // Once a quarter is done, a big projected overshoot means this attempt is wasted.
          if (attempt < maxAttempts && p.progress > 0.25 && p.bytes > 0) {
            projected = p.bytes / p.progress;
            if (projected > maxBytes * 1.18 && !overshoot) {
              overshoot = true;
              inner.abort();
            }
          }
        },
      });
      const audioBps = current.audio && result.audio ? (current.audio.bitrate ?? 128_000) : 0;
      if (result.file.size <= maxBytes || attempt >= maxAttempts || !current.video || !current.video.bitrate) {
        return { ...result, attempts: attempt, fits: result.file.size <= maxBytes };
      }
      const actualBytes = result.file.size;
      await result.release();
      current = {
        ...current,
        video: { ...current.video, bitrate: correctBitrate({ requestedVideoBps: current.video.bitrate, actualBytes, maxBytes, audioBps, duration }) },
      };
    } catch (e) {
      if (!(overshoot && !opts.signal?.aborted && isAbortError(e))) throw e;
      if (!current.video || !current.video.bitrate) throw e;
      const audioBps = current.audio ? (current.audio.bitrate ?? 128_000) : 0;
      current = {
        ...current,
        video: { ...current.video, bitrate: correctBitrate({ requestedVideoBps: current.video.bitrate, actualBytes: projected, maxBytes, audioBps, duration }) },
      };
    } finally {
      opts.signal?.removeEventListener('abort', forward);
    }
  }
}

// ---------------------------------------------------------------------------
// Custom conversions
// ---------------------------------------------------------------------------

/** An audio track a tool makes itself (e.g. re-timed sound), muxed next to the converted video. */
export interface ExtraAudio {
  source: AudioSource;
  /** Upper bound of audio packets (MP4 on disk reserves room for its index). */
  maxPackets: number;
  /** Adds all the samples, then closes the source. */
  feed: () => Promise<void>;
}

/**
 * Runs a Mediabunny conversion with options the caller builds (rotate, drop the audio, re-time or
 * draw frames…) into a scratch file on disk, with progress and cancel. `extraAudio` adds an audio
 * track the caller fills while the conversion runs.
 */
export async function convertWith(
  file: Blob,
  outName: string,
  format: Exclude<FormatId, 'gif'>,
  options: (input: Input) => Promise<Omit<ConversionOptions, 'input' | 'output'>>,
  run: { onProgress?: (fraction: number) => void; signal?: AbortSignal } = {},
  extraAudio?: (input: Input) => Promise<ExtraAudio | null>,
): Promise<File> {
  if (run.signal?.aborted) throw abortError();
  const fmt = FORMAT_MAP[format];
  const input = openInput(file);
  const sink = await createSink(outName);
  const output = new Output({ format: fmt.create(sink.kind), target: sink.target });
  let conversion: Conversion | null = null;
  const onAbort = () => void conversion?.cancel();
  run.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const extra = extraAudio ? await extraAudio(input) : null;
    if (extra) output.addAudioTrack(extra.source, { maximumPacketCount: extra.maxPackets });
    conversion = await Conversion.init({ input, output, composable: !!extra, showWarnings: false, ...(await options(input)) });
    for (const d of conversion.discardedTracks) {
      const reason = DISCARD_REASON[d.reason];
      if (reason && d.track.isVideoTrack()) throw new Error(`The ${codecLabel(await d.track.getCodec())} video can't be converted: ${reason}.`);
    }
    if (!conversion.isValid) throw new Error('This file can’t be converted in your browser.');
    conversion.onProgress = (p) => run.onProgress?.(p);
    if (extra) {
      await output.start();
      await Promise.all([conversion.execute(), extra.feed()]);
      await output.finalize();
    } else {
      await conversion.execute();
    }
    if (run.signal?.aborted) throw abortError();
    return await sink.finish(outName, fmt.mime);
  } catch (e) {
    await output.cancel().catch(() => {});
    await sink.discard();
    if (isAbortError(e) || run.signal?.aborted) throw abortError();
    throw e;
  } finally {
    run.signal?.removeEventListener('abort', onAbort);
    input.dispose();
  }
}

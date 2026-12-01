/**
 * Opening files: the sound of any audio or video file the site reads is decoded (Mediabunny and
 * WebCodecs, or the browser's own decoder as a fallback) straight into blocks. Loaded on demand,
 * so the editor's first load stays small.
 */
import { formatDuration, openInput, probe, streamAudio, type MediaInfo } from '@framelumo/media';
import type { MetadataTags } from 'mediabunny';
import { BlockWriter } from './blocks';
import type { Block } from './doc';
import { abortError, isAbort } from './fx';

export interface Decoded {
  blocks: Block[];
  sampleRate: number;
  channels: number;
  info: MediaInfo;
  /** Title, artist, cover art… of the file, kept for export. */
  tags: MetadataTags | null;
  /** Set when the file had to be opened at lower quality to fit in memory. */
  notice: string | null;
}

export interface DecodeOptions {
  /** Decode at this rate and channel count (e.g. to insert into an open document). */
  sampleRate?: number;
  channels?: number;
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
}

/** Most audio the editor holds in memory at once (32-bit samples). */
const MAX_BYTES = 1.2e9;

const clampRate = (r: number) => Math.min(192000, Math.max(8000, Math.round(r) || 48000));

async function readTags(file: File): Promise<MetadataTags | null> {
  const input = openInput(file);
  try {
    const tags = await input.getMetadataTags();
    const { raw: _raw, ...rest } = tags;
    void _raw;
    return Object.values(rest).some((v) => v !== undefined && !(Array.isArray(v) && !v.length)) ? rest : null;
  } catch {
    return null;
  } finally {
    input.dispose();
  }
}

/** The browser's own decoder, for files WebCodecs can't read. Holds the whole file in memory. */
async function decodeWithWebAudio(file: File, sampleRate: number, channels: number): Promise<Block[]> {
  const ctx = new OfflineAudioContext(channels, 1, sampleRate);
  const buffer = await ctx.decodeAudioData(await file.arrayBuffer());
  const writer = new BlockWriter(channels, sampleRate, buffer.length);
  const planes = Array.from({ length: channels }, (_, c) => buffer.getChannelData(Math.min(c, buffer.numberOfChannels - 1)));
  writer.write(planes);
  return writer.finish();
}

export async function decodeFile(file: File, opts: DecodeOptions = {}): Promise<Decoded> {
  const info = await probe(file);
  if (!info.audio) throw new Error(`"${file.name}" has no sound to edit.`);
  let sampleRate = opts.sampleRate ?? clampRate(info.audio.sampleRate);
  let channels = opts.channels ?? Math.min(2, Math.max(1, info.audio.channels));
  let notice: string | null = null;

  const bytes = () => info.duration * sampleRate * channels * 4;
  if (bytes() > MAX_BYTES && opts.sampleRate === undefined) {
    if (channels > 1) {
      channels = 1;
      notice = 'This recording is long, so it was opened in mono to fit in memory.';
    }
    for (const r of [32000, 24000, 16000]) {
      if (bytes() <= MAX_BYTES) break;
      if (sampleRate > r) {
        sampleRate = r;
        notice = `This recording is long, so it was opened in mono at ${r / 1000} kHz to fit in memory.`;
      }
    }
  }
  if (bytes() > MAX_BYTES) {
    throw new Error(`"${file.name}" is too long to edit in the browser (${formatDuration(info.duration)}). Split it into parts of about ${formatDuration(MAX_BYTES / (sampleRate * channels * 4))} first.`);
  }

  const tags = opts.sampleRate === undefined ? await readTags(file) : null;
  const writer = new BlockWriter(channels, sampleRate, Math.ceil(info.duration * sampleRate));
  try {
    await streamAudio(file, {
      sampleRate,
      channels,
      startTime: info.startTime,
      onChunk: (planes) => writer.write(planes),
      onProgress: opts.onProgress,
      signal: opts.signal,
    });
    const blocks = writer.finish();
    if (!blocks.length) throw new Error(`"${file.name}" has no sound to edit.`);
    return { blocks, sampleRate, channels, info, tags, notice };
  } catch (e) {
    if (isAbort(e) || opts.signal?.aborted) throw abortError();
    const blocks = await decodeWithWebAudio(file, sampleRate, channels).catch(() => null);
    if (!blocks?.length) throw e;
    return { blocks, sampleRate, channels, info, tags, notice };
  }
}

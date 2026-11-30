/** Saving subtitles: text files, captions burned into the video, or a soft subtitle track (MKV). */
import {
  BufferTarget,
  Conversion,
  ConversionCanceledError,
  MkvOutputFormat,
  Output,
  StreamTarget,
  TextSubtitleSource,
  type Target,
} from 'mediabunny';
import {
  abortError,
  bitrateForQuality,
  convertMedia,
  createTempFile,
  downloadFile,
  openInput,
  storageSupported,
  stripExtension,
  type ConvertProgress,
  type MediaInfo,
} from '@framelumo/media';
import { captionAt, toSRT, toTranscript, toVTT, type Caption } from '@framelumo/whisper';
import { drawCaption, loadLookFonts, type CaptionLook } from '@framelumo/whisper';

export type TextFormat = 'srt' | 'vtt' | 'txt';

export function subtitleText(caps: Caption[], format: TextFormat): string {
  const sorted = [...caps].sort((a, b) => a.start - b.start).filter((c) => c.text.trim());
  if (format === 'srt') return toSRT(sorted);
  if (format === 'vtt') return toVTT(sorted);
  return toTranscript(sorted);
}

export function downloadSubtitles(caps: Caption[], format: TextFormat, mediaName: string) {
  const text = subtitleText(caps, format);
  const mime = format === 'vtt' ? 'text/vtt' : format === 'srt' ? 'application/x-subrip' : 'text/plain';
  const name = `${stripExtension(mediaName)}${format === 'txt' ? '-transcript' : ''}.${format}`;
  downloadFile(new Blob([text], { type: `${mime};charset=utf-8` }), name);
}

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/**
 * Re-encodes the video with the captions drawn onto every frame (they then show everywhere,
 * including Instagram, TikTok and WhatsApp). Sound is copied when the format allows.
 */
export async function burnInSubtitles(
  file: File,
  info: MediaInfo,
  caps: Caption[],
  look: CaptionLook,
  run: { onProgress?: (p: ConvertProgress) => void; signal?: AbortSignal },
): Promise<File> {
  if (!info.video) throw new Error('This file has no video to put subtitles on.');
  await loadLookFonts(look);
  const v = info.video;
  // Keep the resolution (up to 4K) and give the encoder a little more room than the source had.
  const scale = Math.min(1, 3840 / Math.max(v.width, v.height));
  const width = even(v.width * scale);
  const height = even(v.height * scale);
  const fps = Math.min(60, v.fps || 30);
  const source = (v.bitrate ?? info.bitrate * 0.9) * scale * scale;
  const bitrate = Math.round(Math.max(Math.min(bitrateForQuality(width, height, fps, 'high', 'avc'), source * 1.15), source * 0.9, 1_000_000));
  const sorted = [...caps].filter((c) => c.text.trim()).sort((a, b) => a.start - b.start);
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D is not available.');

  const result = await convertMedia(
    {
      file,
      format: 'mp4',
      filename: `${stripExtension(info.name)}-subtitled.mp4`,
      startTime: info.startTime,
      duration: info.duration,
      video: {
        codecs: ['avc', 'hevc', 'vp9', 'av1'],
        width,
        height,
        bitrate,
        process: (sample) => {
          ctx.clearRect(0, 0, width, height);
          sample.draw(ctx, 0, 0, width, height);
          // Timestamps here start at 0 at the beginning of the file, like caption times.
          const i = captionAt(sorted, sample.timestamp + 0.001);
          if (i >= 0) drawCaption(ctx, sorted[i].text, width, height, look);
          return canvas;
        },
      },
      audio: { codecs: ['aac', 'opus'], copy: true },
    },
    run,
  );
  return result.file;
}

/**
 * Copies the video and sound unchanged into an MKV file with the subtitles as a separate track
 * that players like VLC can switch on and off. No re-encoding, so it takes seconds.
 */
export async function embedSubtitles(file: File, info: MediaInfo, caps: Caption[], run: { onProgress?: (p: ConvertProgress) => void; signal?: AbortSignal }): Promise<File> {
  const name = `${stripExtension(info.name)}-subtitles.mkv`;
  const input = openInput(file);
  let target: Target;
  let finish: () => Promise<File>;
  let discard: () => Promise<void> = async () => {};
  if (await storageSupported()) {
    const { file: tmp, writable } = await createTempFile(name);
    target = new StreamTarget(writable, { chunked: true, chunkSize: 4 * 1024 * 1024 });
    finish = async () => new File([await tmp.read()], name, { type: 'video/x-matroska' });
    discard = async () => {
      await writable.abort().catch(() => {});
      await tmp.remove();
    };
  } else {
    const buffer = new BufferTarget();
    target = buffer;
    finish = async () => new File([buffer.buffer!], name, { type: 'video/x-matroska' });
  }
  const output = new Output({ format: new MkvOutputFormat(), target });
  const subtitles = new TextSubtitleSource('webvtt');
  output.addSubtitleTrack(subtitles, { languageCode: 'und', name: 'Subtitles' });
  let conversion: Conversion | null = null;
  const onAbort = () => void conversion?.cancel();
  run.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    conversion = await Conversion.init({
      input,
      output,
      composable: true,
      tracks: 'primary',
      trim: { start: info.startTime },
      copy: { shiftTolerance: 0.1 },
      showWarnings: false,
    });
    if (!conversion.isValid) throw new Error('This file can’t be copied into MKV in your browser.');
    conversion.onProgress = (progress) => run.onProgress?.({ progress, bytes: 0, speed: 0, eta: null });
    await output.start();
    await subtitles.add(toVTT([...caps].filter((c) => c.text.trim()).sort((a, b) => a.start - b.start)));
    subtitles.close();
    await conversion.execute();
    await output.finalize();
    return await finish();
  } catch (e) {
    await output.cancel().catch(() => {});
    await discard();
    if (e instanceof ConversionCanceledError || run.signal?.aborted) throw abortError();
    throw e;
  } finally {
    run.signal?.removeEventListener('abort', onAbort);
    input.dispose();
  }
}

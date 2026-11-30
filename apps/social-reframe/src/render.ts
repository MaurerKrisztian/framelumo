/** Captions with Whisper, and the final render: crop window + captions, re-encoded as MP4. */
import { Quality } from 'mediabunny';
import { bitrateForQuality, codecLabel, convertWith, pickVideoCodec, stripExtension, type MediaInfo } from '@framelumo/media';
import {
  captionAt,
  decodeSpeechAudio,
  DEFAULT_CAPTION_OPTIONS,
  drawCaption,
  groupWords,
  loadLookFonts,
  transcribeAudio,
  WhisperClient,
  type Caption,
  type CaptionLook,
  type ModelSize,
  type TranscribeProgress,
} from '@framelumo/whisper';
import type { CropPlan } from './path';

export type CaptionProgress = { stage: 'audio'; fraction: number } | TranscribeProgress;

/** Short, punchy captions (a few words at a time), the way vertical videos use them. */
export async function makeCaptions(
  file: File,
  info: MediaInfo,
  opts: { model: ModelSize; language: string | null },
  run: { onProgress?: (p: CaptionProgress) => void; signal?: AbortSignal },
): Promise<Caption[]> {
  const audio = await decodeSpeechAudio(file, { startTime: info.startTime, signal: run.signal, onProgress: (f) => run.onProgress?.({ stage: 'audio', fraction: f }) });
  const client = new WhisperClient();
  try {
    const { words } = await transcribeAudio(audio, { language: opts.language, task: 'transcribe', model: opts.model, preferGpu: true }, { client, signal: run.signal, onProgress: run.onProgress });
    return groupWords(words, { ...DEFAULT_CAPTION_OPTIONS, maxWords: 3, maxCharsPerLine: 18, maxDuration: 2.2, minDuration: 0.35, gapSplit: 0.35 });
  } finally {
    client.terminate();
  }
}

export async function renderReframe(
  file: File,
  info: MediaInfo,
  plan: CropPlan,
  out: { width: number; height: number },
  captions: Caption[] | null,
  look: CaptionLook,
  run: { onProgress?: (fraction: number) => void; signal?: AbortSignal },
): Promise<File> {
  const v = info.video!;
  const { width, height } = out;
  if (captions?.length) await loadLookFonts(look);
  const sorted = captions ? [...captions].filter((c) => c.text.trim()).sort((a, b) => a.start - b.start) : [];
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D is not available.');
  ctx.imageSmoothingQuality = 'high';
  const fps = Math.min(60, v.fps || 30);
  const bitrate = Math.round(bitrateForQuality(width, height, fps, 'high', 'avc') * 1.15);
  const codecs = ['avc', 'hevc', 'vp9', 'av1'] as const;
  const codec = await pickVideoCodec([...codecs], width, height, bitrate);
  if (!codec) throw new Error(`Your browser can't encode ${codecs.map(codecLabel).join(' or ')} video at ${width}×${height}.`);

  return convertWith(
    file,
    `${stripExtension(file.name)}-${width}x${height}.mp4`,
    'mp4',
    async () => ({
      tracks: 'primary',
      // Trimming to the whole file makes frame times start at 0, like the analysis and captions.
      trim: { start: info.startTime, end: info.startTime + info.duration },
      video: {
        codec,
        forceTranscode: true,
        quality: new Quality({ bitrate }),
        processedWidth: width,
        processedHeight: height,
        // Frames arrive at full resolution: the crop is cut out of them and scaled once.
        process: (sample) => {
          const t = sample.timestamp;
          const crop = plan.at(t);
          const kx = sample.displayWidth / v.width;
          const ky = sample.displayHeight / v.height;
          sample.draw(ctx, crop.x * kx, crop.y * ky, crop.w * kx, crop.h * ky, 0, 0, width, height);
          if (sorted.length) {
            const i = captionAt(sorted, t + 0.001);
            if (i >= 0) drawCaption(ctx, sorted[i].text, width, height, look);
          }
          return canvas;
        },
      },
      audio: {},
      copy: { shiftTolerance: 0.1 },
    }),
    run,
  );
}

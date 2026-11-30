/**
 * Auto subtitles: extracts the timeline audio, runs Whisper in a worker on this device and turns
 * the recognised words into caption clips.
 */
import { createClip, DEFAULT_TEXT_STYLE } from '../core/defaults';
import { addTrack, clipEnd, round, trackClips } from '../core/timeline';
import type { Clip, ID, Project, TextStyle, TimeRange } from '../core/types';
import {
  groupWords,
  SAMPLE_RATE as SR,
  transcribeAudio,
  WhisperClient,
  wrapLines,
  type Caption,
  type CaptionOptions,
  type ModelSize,
  type WhisperDevice,
} from '@framelumo/whisper';
import { AudioMixer } from '../export/audio-mix';
import { getProject, useEditor } from '../state/store';

// Speech recognition itself (Whisper worker, models, languages, caption grouping) lives in the
// shared @framelumo/whisper package; this module connects it to the timeline.
export { LANGUAGES, MODELS, type ModelSize } from '@framelumo/whisper';

export const SUBTITLE_TRACK = 'Subtitles';

export type CaptionStyleId = 'classic' | 'bold' | 'clean';

export const CAPTION_STYLES: { id: CaptionStyleId; name: string }[] = [
  { id: 'classic', name: 'Classic' },
  { id: 'bold', name: 'Bold' },
  { id: 'clean', name: 'Clean' },
];

/** Caption look and layout, adapted to the canvas shape (landscape, square, portrait). */
export function captionLayout(id: CaptionStyleId, p: Project): { style: TextStyle; maxCharsPerLine: number; maxWords: number; y: number } {
  const aspect = p.width / p.height;
  const portrait = aspect < 0.9;
  const square = !portrait && aspect < 1.3;
  // Text size is relative to the canvas height, so portrait canvases need smaller values.
  const fontSize = portrait ? 40 : square ? 46 : 50;
  const base: TextStyle = { ...DEFAULT_TEXT_STYLE, fontSize, lineHeight: 1.2, align: 'center' };
  let style: TextStyle;
  if (id === 'bold') {
    style = { ...base, fontFamily: 'Montserrat', fontWeight: 900, uppercase: true, color: '#ffe600', strokeColor: '#000000', strokeWidth: 6, shadowBlur: 0, shadowOffset: 0, bgOpacity: 0, fontSize: fontSize * 1.1 };
  } else if (id === 'clean') {
    style = { ...base, fontWeight: 700, color: '#ffffff', shadowColor: '#000000', shadowBlur: 10, shadowOffset: 2, strokeWidth: 0, bgOpacity: 0 };
  } else {
    style = { ...base, fontWeight: 700, color: '#ffffff', bgColor: '#000000', bgOpacity: 0.62, bgPadding: 14, bgRadius: 10, shadowBlur: 0, shadowOffset: 0, strokeWidth: 0 };
  }
  return {
    style,
    maxCharsPerLine: portrait ? 24 : square ? 32 : 42,
    maxWords: portrait ? 5 : square ? 6 : 8,
    y: portrait ? 0.72 : 0.87,
  };
}

const whisper = new WhisperClient();

// ---------------------------------------------------------------------------
// Pipeline
// ---------------------------------------------------------------------------

export interface TranscribeOptions {
  scope: 'timeline' | 'selection';
  language: string | null;
  task: 'transcribe' | 'translate';
  model: ModelSize;
  preferGpu: boolean;
  captions: CaptionOptions;
}

export interface TranscribeProgress {
  stage: string;
  /** 0..1 within the stage. */
  progress: number;
}

export interface TranscribeResult {
  captions: Caption[];
  range: TimeRange;
  device: WhisperDevice;
  seconds: number;
}

/** Project restricted to the clips we want to transcribe, with their sound forced on. */
function sourceProject(p: Project, scope: TranscribeOptions['scope'], selection: ID[]): { project: Project; range: TimeRange } {
  if (scope === 'timeline') {
    const end = Math.max(0, ...Object.values(p.clips).map(clipEnd));
    return { project: p, range: { start: 0, end } };
  }
  const clips = selection.map((id) => p.clips[id]).filter((c): c is Clip => !!c && (c.type === 'video' || c.type === 'audio'));
  if (!clips.length) throw new Error('Select one or more clips with sound first.');
  const subset: Record<ID, Clip> = {};
  for (const c of clips) subset[c.id] = { ...c, muted: false, volume: 1, fadeIn: 0, fadeOut: 0, keyframes: {} };
  return {
    project: { ...p, clips: subset, tracks: p.tracks.map((t) => ({ ...t, muted: false })) },
    range: { start: Math.min(...clips.map((c) => c.start)), end: Math.max(...clips.map(clipEnd)) },
  };
}

/** Mixes the audio of `range` down to 16 kHz mono (48 kHz render + 3:1 low-pass decimation). */
async function extractAudio(p: Project, range: TimeRange, onProgress: (f: number) => void, signal: AbortSignal): Promise<Float32Array> {
  const mixer = new AudioMixer(p, 48000);
  if (!mixer.hasAudio) throw new Error('There is no audio to transcribe.');
  const out = new Float32Array(Math.ceil((range.end - range.start) * SR) + 16);
  let n = 0;
  const step = 10;
  for (let t = range.start; t < range.end - 1e-6; t += step) {
    if (signal.aborted) throw new DOMException('Canceled', 'AbortError');
    const end = Math.min(range.end, t + step);
    const { data, frames } = await mixer.render(t, end);
    for (let i = 0; i + 2 < frames && n < out.length; i += 3) {
      const l = data[i] + data[i + 1] + data[i + 2];
      const r = data[frames + i] + data[frames + i + 1] + data[frames + i + 2];
      out[n++] = (l + r) / 6;
    }
    onProgress((end - range.start) / Math.max(1e-6, range.end - range.start));
  }
  return out.subarray(0, n);
}

export async function transcribe(opts: TranscribeOptions, onProgress: (p: TranscribeProgress) => void, signal: AbortSignal): Promise<TranscribeResult> {
  const started = performance.now();
  const { project, range } = sourceProject(getProject(), opts.scope, useEditor.getState().selection);
  if (range.end - range.start < 0.2) throw new Error('The timeline is empty.');

  onProgress({ stage: 'Preparing audio', progress: 0 });
  const audio = await extractAudio(project, range, (f) => onProgress({ stage: 'Preparing audio', progress: f }), signal);

  const { words, device } = await transcribeAudio(
    audio,
    { language: opts.language, task: opts.task, model: opts.model, preferGpu: opts.preferGpu },
    {
      client: whisper,
      offset: range.start,
      signal,
      onProgress: (p) => {
        if (p.stage === 'loading') onProgress({ stage: 'Loading speech model', progress: 0 });
        else if (p.stage === 'downloading') onProgress({ stage: `Downloading speech model (${Math.round(p.total / 1e6)} MB, once)`, progress: p.total ? p.loaded / p.total : 0 });
        else onProgress({ stage: `Transcribing (${p.window + 1}/${p.windows})`, progress: p.window / p.windows });
      },
    },
  );
  onProgress({ stage: 'Building subtitles', progress: 1 });
  const captions = groupWords(words, opts.captions).filter((c) => c.start < range.end);
  for (const c of captions) c.end = Math.min(c.end, range.end);
  return { captions, range, device, seconds: (performance.now() - started) / 1000 };
}

// ---------------------------------------------------------------------------
// Timeline integration
// ---------------------------------------------------------------------------

/** Adds captions as text clips on the "Subtitles" track, replacing earlier ones in the range. */
export function applyCaptions(captions: Caption[], range: TimeRange, styleId: CaptionStyleId): number {
  const layout = captionLayout(styleId, getProject());
  let added = 0;
  useEditor.getState().update((d) => {
    let track = d.tracks.find((t) => t.kind === 'video' && t.name === SUBTITLE_TRACK);
    if (!track) track = addTrack(d, 'video', undefined, { name: SUBTITLE_TRACK });
    for (const c of trackClips(d, track.id)) {
      if (c.start < range.end && clipEnd(c) > range.start) delete d.clips[c.id];
    }
    for (const cap of captions) {
      const clip = createClip('text', track.id, {
        name: 'Subtitle',
        text: wrapLines(cap.text, layout.maxCharsPerLine),
        start: round(cap.start),
        duration: round(Math.max(0.1, cap.end - cap.start)),
        textStyle: { ...layout.style },
      });
      clip.transform.y = layout.y;
      d.clips[clip.id] = clip;
      added++;
    }
  });
  return added;
}

/** Subtitle clips currently on the timeline, in order. */
export function subtitleClips(p: Project): Clip[] {
  const ids = new Set(p.tracks.filter((t) => t.kind === 'video' && t.name === SUBTITLE_TRACK).map((t) => t.id));
  return Object.values(p.clips)
    .filter((c) => c.type === 'text' && ids.has(c.trackId))
    .sort((a, b) => a.start - b.start);
}

export function captionsFromTimeline(p: Project): Caption[] {
  return subtitleClips(p).map((c) => ({ start: c.start, end: clipEnd(c), text: c.text }));
}

/** Restyles every subtitle clip (keeps the text and timing). */
export function restyleSubtitles(styleId: CaptionStyleId) {
  const layout = captionLayout(styleId, getProject());
  const ids = subtitleClips(getProject()).map((c) => c.id);
  useEditor.getState().update((d) => {
    for (const id of ids) {
      const c = d.clips[id];
      if (!c) continue;
      c.textStyle = { ...layout.style };
      c.transform.y = layout.y;
      c.text = wrapLines(c.text.replace(/\n/g, ' '), layout.maxCharsPerLine);
    }
  });
}

export function removeSubtitles() {
  useEditor.getState().update((d) => {
    const track = d.tracks.find((t) => t.kind === 'video' && t.name === SUBTITLE_TRACK);
    if (!track) return;
    for (const c of trackClips(d, track.id)) delete d.clips[c.id];
    d.tracks = d.tracks.filter((t) => t.id !== track.id);
  });
}

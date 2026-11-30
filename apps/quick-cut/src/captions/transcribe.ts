/**
 * Auto subtitles: extracts the timeline audio, runs Whisper in a worker on this device and turns
 * the recognised words into caption clips.
 */
import { createClip, DEFAULT_TEXT_STYLE } from '../core/defaults';
import { addTrack, clipEnd, round, trackClips } from '../core/timeline';
import type { Clip, ID, Project, TextStyle, TimeRange } from '../core/types';
import { AudioMixer } from '../export/audio-mix';
import { getProject, useEditor } from '../state/store';
import { groupWords, rms, splitWindows, wrapLines, type Caption, type CaptionOptions, type Word } from './captions';
import type { WhisperDevice, WhisperRequest, WhisperResponse } from './whisper.worker';

export const SUBTITLE_TRACK = 'Subtitles';
const SR = 16000; // Whisper's input sample rate
const SILENCE_RMS = 0.004;

export type ModelSize = 'tiny' | 'base' | 'small';

export const MODELS: Record<ModelSize, { id: string; label: string; mb: number; hint: string }> = {
  tiny: { id: 'onnx-community/whisper-tiny_timestamped', label: 'Fast', mb: 41, hint: 'Quick, good for clear English' },
  base: { id: 'onnx-community/whisper-base_timestamped', label: 'Balanced', mb: 77, hint: 'Better accuracy, still fast' },
  small: { id: 'onnx-community/whisper-small_timestamped', label: 'Accurate', mb: 249, hint: 'Best for other languages; slow without a GPU' },
};

export const LANGUAGES: { code: string | null; name: string }[] = [
  { code: null, name: 'Auto-detect' },
  { code: 'en', name: 'English' },
  { code: 'hu', name: 'Hungarian' },
  { code: 'de', name: 'German' },
  { code: 'fr', name: 'French' },
  { code: 'es', name: 'Spanish' },
  { code: 'it', name: 'Italian' },
  { code: 'pt', name: 'Portuguese' },
  { code: 'nl', name: 'Dutch' },
  { code: 'pl', name: 'Polish' },
  { code: 'cs', name: 'Czech' },
  { code: 'sk', name: 'Slovak' },
  { code: 'ro', name: 'Romanian' },
  { code: 'uk', name: 'Ukrainian' },
  { code: 'ru', name: 'Russian' },
  { code: 'tr', name: 'Turkish' },
  { code: 'el', name: 'Greek' },
  { code: 'sv', name: 'Swedish' },
  { code: 'da', name: 'Danish' },
  { code: 'no', name: 'Norwegian' },
  { code: 'fi', name: 'Finnish' },
  { code: 'hr', name: 'Croatian' },
  { code: 'sr', name: 'Serbian' },
  { code: 'bg', name: 'Bulgarian' },
  { code: 'ja', name: 'Japanese' },
  { code: 'zh', name: 'Chinese' },
  { code: 'ko', name: 'Korean' },
  { code: 'ar', name: 'Arabic' },
  { code: 'he', name: 'Hebrew' },
  { code: 'hi', name: 'Hindi' },
  { code: 'id', name: 'Indonesian' },
  { code: 'vi', name: 'Vietnamese' },
  { code: 'th', name: 'Thai' },
];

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

// ---------------------------------------------------------------------------
// Worker client
// ---------------------------------------------------------------------------

class WhisperClient {
  private worker: Worker | null = null;
  private pending = new Map<number, { resolve: (w: Word[]) => void; reject: (e: Error) => void }>();
  private loadWaiter: { resolve: (d: WhisperDevice) => void; reject: (e: Error) => void } | null = null;
  private onDownload: ((loaded: number, total: number) => void) | null = null;
  private nextId = 1;
  device: WhisperDevice | null = null;

  private ensure(): Worker {
    if (this.worker) return this.worker;
    const w = new Worker(new URL('./whisper.worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<WhisperResponse>) => {
      const m = e.data;
      if (m.type === 'download') this.onDownload?.(m.loaded, m.total);
      else if (m.type === 'ready') {
        this.device = m.device;
        this.loadWaiter?.resolve(m.device);
        this.loadWaiter = null;
      } else if (m.type === 'result') {
        this.pending.get(m.id)?.resolve(m.words);
        this.pending.delete(m.id);
      } else if (m.type === 'error') {
        const err = new Error(m.message);
        if (m.id !== undefined) {
          this.pending.get(m.id)?.reject(err);
          this.pending.delete(m.id);
        } else {
          this.loadWaiter?.reject(err);
          this.loadWaiter = null;
        }
      }
    };
    w.onerror = (e) => this.failAll(new Error(e.message || 'Speech recognition worker crashed'));
    this.worker = w;
    return w;
  }

  private failAll(err: Error) {
    this.loadWaiter?.reject(err);
    this.loadWaiter = null;
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }

  load(model: string, preferGpu: boolean, onDownload: (loaded: number, total: number) => void): Promise<WhisperDevice> {
    const w = this.ensure();
    this.onDownload = onDownload;
    return new Promise((resolve, reject) => {
      this.loadWaiter = { resolve, reject };
      w.postMessage({ type: 'load', model, preferGpu } satisfies WhisperRequest);
    });
  }

  transcribe(audio: Float32Array, language: string | null, task: 'transcribe' | 'translate'): Promise<Word[]> {
    const w = this.ensure();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      w.postMessage({ type: 'transcribe', id, audio, language, task } satisfies WhisperRequest, [audio.buffer]);
    });
  }

  /** Stops any running work immediately (the model reloads from the browser cache next time). */
  terminate() {
    this.worker?.terminate();
    this.worker = null;
    this.device = null;
    this.failAll(new DOMException('Canceled', 'AbortError'));
  }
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
  const onAbort = () => whisper.terminate();
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    const { project, range } = sourceProject(getProject(), opts.scope, useEditor.getState().selection);
    if (range.end - range.start < 0.2) throw new Error('The timeline is empty.');

    onProgress({ stage: 'Preparing audio', progress: 0 });
    const audio = await extractAudio(project, range, (f) => onProgress({ stage: 'Preparing audio', progress: f }), signal);

    onProgress({ stage: 'Loading speech model', progress: 0 });
    const model = MODELS[opts.model];
    const device = await whisper.load(model.id, opts.preferGpu, (loaded, total) =>
      onProgress({ stage: `Downloading speech model (${Math.round(total / 1e6)} MB, once)`, progress: total ? loaded / total : 0 }),
    );

    const windows = splitWindows(audio, SR, 28, 8);
    const words: Word[] = [];
    for (let i = 0; i < windows.length; i++) {
      if (signal.aborted) throw new DOMException('Canceled', 'AbortError');
      onProgress({ stage: `Transcribing (${i + 1}/${windows.length})`, progress: i / windows.length });
      const w = windows[i];
      if (rms(audio, w.start, w.end) < SILENCE_RMS) continue; // silence: nothing to say, avoids hallucinations
      const chunk = audio.slice(w.start, w.end);
      const offset = range.start + w.start / SR;
      const found = await whisper.transcribe(chunk, opts.language, opts.task);
      for (const x of found) words.push({ text: x.text, start: x.start + offset, end: x.end + offset });
    }
    onProgress({ stage: 'Building subtitles', progress: 1 });
    const captions = groupWords(words, opts.captions).filter((c) => c.start < range.end);
    for (const c of captions) c.end = Math.min(c.end, range.end);
    return { captions, range, device: whisper.device ?? device, seconds: (performance.now() - started) / 1000 };
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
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

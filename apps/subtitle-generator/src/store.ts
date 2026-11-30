/**
 * Session state: the loaded file, the subtitles being edited (with undo/redo), speech recognition
 * progress, and autosave of edits per file. A small external store read with useSyncExternalStore.
 */
import { useSyncExternalStore } from 'react';
import { MediaReadError, probe, type MediaInfo } from '@framelumo/media';
import {
  DEFAULT_CAPTION_OPTIONS,
  decodeSpeechAudio,
  groupWords,
  MODELS,
  parseSubtitles,
  shiftCaptions,
  transcribeAudio,
  WhisperClient,
  wrapLines,
  type Caption,
  type CaptionOptions,
  type ModelSize,
  type WhisperDevice,
  type Word,
} from '@framelumo/whisper';

export interface Cue extends Caption {
  id: string;
}

export type CaptionLength = 'short' | 'normal' | 'long';

export const LENGTHS: Record<CaptionLength, CaptionOptions & { label: string }> = {
  short: { ...DEFAULT_CAPTION_OPTIONS, maxWords: 5, maxCharsPerLine: 26, maxDuration: 3, label: 'Short' },
  normal: { ...DEFAULT_CAPTION_OPTIONS, maxWords: 9, maxCharsPerLine: 40, maxDuration: 5, label: 'Normal' },
  long: { ...DEFAULT_CAPTION_OPTIONS, maxWords: 15, maxCharsPerLine: 46, maxDuration: 7, label: 'Long' },
};

export interface GenerateOptions {
  language: string | null;
  task: 'transcribe' | 'translate';
  model: ModelSize;
  length: CaptionLength;
}

export interface Progress {
  label: string;
  /** 0..1, or null while waiting. */
  value: number | null;
  detail?: string;
}

interface State {
  file: File | null;
  info: MediaInfo | null;
  loading: boolean;
  error: string | null;
  cues: Cue[];
  /** Word timings from speech recognition (lets captions be regrouped). */
  words: Word[] | null;
  length: CaptionLength;
  busy: 'transcribing' | null;
  progress: Progress | null;
  device: WhisperDevice | null;
  past: Cue[][];
  future: Cue[][];
  /** Where the current subtitles came from. */
  origin: 'whisper' | 'import' | 'restored' | null;
}

const initial: State = {
  file: null,
  info: null,
  loading: false,
  error: null,
  cues: [],
  words: null,
  length: 'normal',
  busy: null,
  progress: null,
  device: null,
  past: [],
  future: [],
  origin: null,
};

let state: State = initial;
const listeners = new Set<() => void>();
const set = (patch: Partial<State>) => {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
  scheduleSave();
};

export const getState = () => state;
export const useStore = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );

let nextId = 1;
const withIds = (caps: Caption[]): Cue[] => caps.map((c) => ({ id: `c${nextId++}`, start: c.start, end: c.end, text: c.text }));

/** Captions grouped from words and wrapped onto (at most) two lines. */
function fromWords(words: Word[], length: CaptionLength): Cue[] {
  const opts = LENGTHS[length];
  return withIds(groupWords(words, opts).map((c) => ({ ...c, text: wrapLines(c.text, opts.maxCharsPerLine) })));
}

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

let lastEdit: { key: string; at: number } | null = null;

/** Replaces the cues, recording the previous version for undo. Typing in one cue is merged into one step. */
function commit(cues: Cue[], coalesceKey?: string) {
  const now = performance.now();
  const merge = coalesceKey && lastEdit && lastEdit.key === coalesceKey && now - lastEdit.at < 1500;
  lastEdit = coalesceKey ? { key: coalesceKey, at: now } : null;
  set({
    cues,
    past: merge ? state.past : [...state.past.slice(-99), state.cues],
    future: [],
  });
}

export function undo() {
  const prev = state.past[state.past.length - 1];
  if (!prev) return;
  lastEdit = null;
  set({ cues: prev, past: state.past.slice(0, -1), future: [state.cues, ...state.future] });
}

export function redo() {
  const next = state.future[0];
  if (!next) return;
  lastEdit = null;
  set({ cues: next, past: [...state.past, state.cues], future: state.future.slice(1) });
}

// ---------------------------------------------------------------------------
// Editing
// ---------------------------------------------------------------------------

const sortCues = (cues: Cue[]) => [...cues].sort((a, b) => a.start - b.start);

export function updateCue(id: string, patch: Partial<Omit<Cue, 'id'>>) {
  const typing = patch.text !== undefined && patch.start === undefined && patch.end === undefined;
  const cues = state.cues.map((c) => {
    if (c.id !== id) return c;
    const next = { ...c, ...patch };
    if (next.end <= next.start) next.end = next.start + 0.1;
    return next;
  });
  commit(typing ? cues : sortCues(cues), typing ? `text:${id}` : undefined);
}

export function deleteCue(id: string) {
  commit(state.cues.filter((c) => c.id !== id));
}

export function mergeWithNext(id: string) {
  const i = state.cues.findIndex((c) => c.id === id);
  const a = state.cues[i];
  const b = state.cues[i + 1];
  if (!a || !b) return;
  const merged: Cue = { ...a, end: Math.max(a.end, b.end), text: `${a.text.replace(/\n/g, ' ')} ${b.text.replace(/\n/g, ' ')}`.trim() };
  merged.text = wrapLines(merged.text, LENGTHS[state.length].maxCharsPerLine);
  commit([...state.cues.slice(0, i), merged, ...state.cues.slice(i + 2)]);
}

/** Splits a cue at a character position, dividing its time in proportion to the text. */
export function splitCue(id: string, at: number) {
  const i = state.cues.findIndex((c) => c.id === id);
  const c = state.cues[i];
  if (!c) return;
  const first = c.text.slice(0, at).trim();
  const second = c.text.slice(at).trim();
  if (!first || !second) return;
  const t = c.start + (c.end - c.start) * (first.length / (first.length + second.length));
  const a: Cue = { ...c, end: t, text: first };
  const b: Cue = { id: `c${nextId++}`, start: t, end: c.end, text: second };
  commit([...state.cues.slice(0, i), a, b, ...state.cues.slice(i + 1)]);
}

/** Adds an empty cue after `id` (or at `time` when the list is empty). */
export function insertCue(afterId: string | null, time = 0): string {
  const i = afterId ? state.cues.findIndex((c) => c.id === afterId) : -1;
  const prev = state.cues[i];
  const next = state.cues[i + 1];
  const start = prev ? prev.end + 0.05 : time;
  const end = next ? Math.max(start + 0.4, Math.min(start + 2, next.start - 0.05)) : start + 2;
  const cue: Cue = { id: `c${nextId++}`, start, end, text: '' };
  commit(sortCues([...state.cues, cue]));
  return cue.id;
}

export function replaceAll(find: string, replacement: string, matchCase: boolean): number {
  if (!find) return 0;
  const re = new RegExp(find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), matchCase ? 'g' : 'gi');
  let count = 0;
  const cues = state.cues.map((c) => {
    const text = c.text.replace(re, () => {
      count++;
      return replacement;
    });
    return text === c.text ? c : { ...c, text };
  });
  if (count) commit(cues);
  return count;
}

export function countMatches(find: string, matchCase: boolean): number {
  if (!find) return 0;
  const needle = matchCase ? find : find.toLowerCase();
  let n = 0;
  for (const c of state.cues) {
    const hay = matchCase ? c.text : c.text.toLowerCase();
    for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + needle.length)) n++;
  }
  return n;
}

export function shiftAll(seconds: number) {
  if (!seconds) return;
  commit(withIds(shiftCaptions(state.cues, seconds)));
}

/** Regroups the recognised words into shorter or longer captions (undoable). */
export function setLength(length: CaptionLength) {
  if (state.words) commit(fromWords(state.words, length));
  set({ length });
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

const SAVE_PREFIX = 'framelumo.subtitles.';
const SAVE_INDEX = 'framelumo.subtitles.index';
const MAX_SAVED = 8;
const signature = (f: File) => `${f.name}|${f.size}|${f.lastModified}`;

let saveTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleSave() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 800);
}

function saveNow() {
  const { file, cues, busy } = state;
  if (!file || busy) return;
  const sig = signature(file);
  try {
    let index: string[] = JSON.parse(localStorage.getItem(SAVE_INDEX) ?? '[]');
    index = [sig, ...index.filter((s) => s !== sig)];
    for (const old of index.slice(MAX_SAVED)) localStorage.removeItem(SAVE_PREFIX + old);
    index = index.slice(0, MAX_SAVED);
    if (cues.length) localStorage.setItem(SAVE_PREFIX + sig, JSON.stringify({ cues: cues.map(({ start, end, text }) => ({ start, end, text })), savedAt: Date.now() }));
    else localStorage.removeItem(SAVE_PREFIX + sig);
    localStorage.setItem(SAVE_INDEX, JSON.stringify(index));
  } catch {
    /* storage full or disabled */
  }
}

function restore(file: File): Cue[] | null {
  try {
    const raw = localStorage.getItem(SAVE_PREFIX + signature(file));
    if (!raw) return null;
    const saved = JSON.parse(raw) as { cues: Caption[] };
    return saved.cues?.length ? withIds(saved.cues) : null;
  } catch {
    return null;
  }
}

/** Loads a media file; restores earlier edits of the same file. Returns whether edits were restored. */
export async function loadFile(file: File): Promise<boolean> {
  cancel();
  set({ ...initial, length: state.length, file, loading: true });
  try {
    const info = await probe(file);
    if (state.file !== file) return false;
    if (!info.audio) {
      set({ loading: false, info, error: 'This file has no sound, so there is nothing to transcribe. You can still import an .srt or .vtt file to burn it in.' });
      return false;
    }
    const saved = restore(file);
    set({ loading: false, info, cues: saved ?? [], origin: saved ? 'restored' : null });
    return !!saved;
  } catch (e) {
    set({ loading: false, error: e instanceof MediaReadError ? e.message : `Couldn't read "${file.name}": ${(e as Error)?.message ?? e}` });
    return false;
  }
}

export async function importSubtitleFile(file: File): Promise<number> {
  const caps = parseSubtitles(await file.text());
  const duration = state.info?.duration;
  const usable = duration ? caps.filter((c) => c.start < duration + 1) : caps;
  commit(withIds(usable));
  set({ origin: 'import', words: null });
  return usable.length;
}

export function closeFile() {
  cancel();
  saveNow();
  state = { ...initial, length: state.length };
  listeners.forEach((l) => l());
}

// ---------------------------------------------------------------------------
// Speech recognition
// ---------------------------------------------------------------------------

let client: WhisperClient | null = null;
let controller: AbortController | null = null;

export function cancel() {
  controller?.abort();
  controller = null;
}

export async function generate(opts: GenerateOptions): Promise<void> {
  const { file, info } = state;
  if (!file || !info || state.busy) return;
  cancel();
  const ctrl = new AbortController();
  controller = ctrl;
  client ??= new WhisperClient();
  const before = state.cues;
  const words: Word[] = [];
  set({ busy: 'transcribing', error: null, length: opts.length, progress: { label: 'Reading the sound', value: 0 } });
  const started = performance.now();
  try {
    const audio = await decodeSpeechAudio(file, {
      startTime: info.startTime,
      signal: ctrl.signal,
      onProgress: (f) => set({ progress: { label: 'Reading the sound', value: f } }),
    });
    let first = true;
    const { device } = await transcribeAudio(
      audio,
      { language: opts.language, task: opts.task, model: opts.model, preferGpu: true },
      {
        client,
        signal: ctrl.signal,
        onProgress: (p) => {
          if (p.stage === 'loading') set({ progress: { label: 'Loading the speech model', value: null } });
          else if (p.stage === 'downloading')
            set({ progress: { label: `Downloading the speech model (${Math.round(p.total / 1e6) || MODELS[opts.model].mb} MB, only once)`, value: p.total ? p.loaded / p.total : null } });
          else {
            const elapsed = (performance.now() - started) / 1000;
            set({
              device: p.device,
              progress: {
                label: `Transcribing on your ${p.device === 'webgpu' ? 'GPU' : 'CPU'}`,
                value: p.windows > 1 ? p.window / p.windows : null,
                detail: p.window > 1 ? `${Math.round((p.window / p.windows) * 100)}% · about ${formatEta(((elapsed / p.window) * (p.windows - p.window)) | 0)} left` : undefined,
              },
            });
          }
        },
        onWords: (found) => {
          // Whisper can place the last words of a file past its end: keep them inside.
          for (const w of found) if (w.start < info.duration) words.push({ ...w, end: Math.min(w.end, info.duration) });
          // Show captions as they are recognised.
          if (first) lastEdit = null;
          first = false;
          set({ cues: fromWords(words, opts.length) });
        },
      },
    );
    const cues = fromWords(words, opts.length);
    set({ busy: null, progress: null, words, device, cues, origin: 'whisper', past: [...state.past, before], future: [] });
    if (!cues.length) set({ error: 'No speech was found in this file. If it is in another language, choose it and try a more accurate model.' });
  } catch (e) {
    const aborted = ctrl.signal.aborted;
    set({ busy: null, progress: null, cues: aborted ? before : state.cues, error: aborted ? null : `Transcription failed: ${(e as Error)?.message ?? e}` });
  } finally {
    if (controller === ctrl) controller = null;
  }
}

function formatEta(s: number): string {
  if (s < 60) return `${Math.max(1, s)} s`;
  return `${Math.round(s / 60)} min`;
}

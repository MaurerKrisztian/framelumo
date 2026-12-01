/**
 * The editor: the open audio, selection, view, undo history, clipboard and playback, and every
 * action the buttons, shortcuts and AI tools use. One instance for the page; React reads it with
 * `useEditor(selector)`.
 */
import { useSyncExternalStore } from 'react';
import type { MediaInfo } from '@framelumo/media';
import type { MetadataTags } from 'mediabunny';
import { toast } from '@framelumo/ui';
import { segmentsFromPlanes, silenceSegments } from './engine/blocks';
import { blockSegments, clamp, insertAt, makeDoc, read, replace, shiftMarkers, slice, segmentsLength, type Block, type Doc, type Marker, type Range, type Segment } from './engine/doc';
import { bleep, crossfade, noise, pauseCuts, suggestThreshold, tone, toChannels, type LevelStats, type NoiseColor, type Planes, type Waveform } from './engine/dsp';
import { abortError, isAbort, runFx } from './engine/fx';
import { envelope } from './engine/peaks';
import { Player } from './engine/player';
import { defaultFormatFor, type ExportFormat } from './engine/formats';
import type { ExportSettings } from './engine/encode';
import type { Effect, GraphEffect, LiveChain, Params } from './effects';

export interface ViewState {
  /** Frame at the left edge. */
  start: number;
  /** Frames per CSS pixel. */
  fpp: number;
  /** Width of the waveform in CSS pixels. */
  width: number;
}

export interface FileState {
  /** Name shown in the editor (the file's name, or "Recording"). */
  name: string;
  /** Name for exports, without the extension. */
  base: string;
  info: MediaInfo | null;
  tags: MetadataTags | null;
  /** Suggested export format. */
  format: ExportFormat;
}

/** What the main view shows. */
export type ViewMode = 'wave' | 'spec' | 'both';

export interface SpecSettings {
  scale: 'log' | 'linear';
  /** Window size: smaller is sharper in time, bigger is sharper in pitch. */
  size: 1024 | 2048 | 4096;
  /** Range of levels shown, in dB below full scale. */
  range: 60 | 80 | 100 | 120;
}

const VIEW_KEY = 'framelumo.audio-editor.view';
const DEFAULT_SPEC: SpecSettings = { scale: 'log', size: 2048, range: 100 };

/** The view the person chose last time. */
function loadView(): { viewMode: ViewMode; spec: SpecSettings } {
  try {
    const v = JSON.parse(localStorage.getItem(VIEW_KEY) ?? '{}') as { viewMode?: unknown; spec?: Partial<SpecSettings> };
    const s = v.spec ?? {};
    return {
      viewMode: v.viewMode === 'spec' || v.viewMode === 'both' ? v.viewMode : 'wave',
      spec: {
        scale: s.scale === 'linear' ? 'linear' : 'log',
        size: s.size === 1024 || s.size === 4096 ? s.size : 2048,
        range: s.range === 60 || s.range === 80 || s.range === 120 ? s.range : 100,
      },
    };
  } catch {
    return { viewMode: 'wave', spec: DEFAULT_SPEC };
  }
}

export interface Busy {
  label: string;
  progress: number | null;
  cancel: (() => void) | null;
}

export interface EditorState {
  doc: Doc | null;
  markers: Marker[];
  file: FileState | null;
  selection: Range | null;
  cursor: number;
  view: ViewState;
  /** Vertical zoom of the waveform. */
  vzoom: number;
  playing: boolean;
  loop: boolean;
  busy: Busy | null;
  /** Changed since it was opened or last exported. */
  dirty: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
  /** Ranges drawn in red (e.g. the pauses that would be cut). */
  highlight: Range[] | null;
  hasClip: boolean;
  /** The effect whose preview is playing. */
  preview: string | null;
  volume: number;
  viewMode: ViewMode;
  spec: SpecSettings;
}

interface Snapshot {
  doc: Doc;
  markers: Marker[];
  selection: Range | null;
  cursor: number;
  label: string;
}

const MIN_FPP = 1 / 32;
const XFADE_SECONDS = 0.006;
const PREVIEW_SECONDS = 20;
const HISTORY = 200;

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const stripExt = (name: string) => name.replace(/\.[^.]+$/, '') || name;

/** Waits for `p`, but rejects as soon as `signal` aborts. */
function abortable<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError());
    signal.addEventListener('abort', onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (e: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(e);
      },
    );
  });
}

/** Renders planes through a Web Audio effect, with `tail` extra frames for it to ring out. */
async function renderGraph(planes: Planes, sampleRate: number, effect: GraphEffect, params: Params, tail: number, signal: AbortSignal, progress: (f: number) => void): Promise<Planes> {
  const n = planes[0]?.length ?? 0;
  const total = n + tail;
  const ctx = new OfflineAudioContext(planes.length, Math.max(1, total), sampleRate);
  const buf = ctx.createBuffer(planes.length, Math.max(1, n), sampleRate);
  planes.forEach((p, c) => buf.copyToChannel(p as Float32Array<ArrayBuffer>, c));
  const src = ctx.createBufferSource();
  src.buffer = buf;
  const chain = effect.build(ctx, params);
  src.connect(chain.input);
  chain.output.connect(ctx.destination);
  src.start(0);
  // Progress (and a way to stop): pause the render every few seconds of audio.
  const seconds = total / sampleRate;
  const step = Math.max(2, seconds / 25);
  for (let t = step; t < seconds - 0.05; t += step) {
    const at = Math.floor((t * sampleRate) / 128) * 128;
    ctx.suspend(at / sampleRate).then(
      () => {
        progress(at / total);
        if (!signal.aborted) void ctx.resume();
      },
      () => {},
    );
  }
  const out = await abortable(ctx.startRendering(), signal);
  return Array.from({ length: planes.length }, (_, c) => out.getChannelData(c));
}

/** Removes [start, end) with a short crossfade at the join, so the cut doesn't click. */
function removeSmooth(doc: Doc, start: number, end: number): Doc {
  const k = Math.round((doc.sampleRate * XFADE_SECONDS) / 2);
  if (start - k < 0 || end + k > doc.length || end <= start) return replace(doc, start, end, []);
  const join = crossfade(read(doc, start - k, start + k), read(doc, end - k, end + k));
  return makeDoc(doc.sampleRate, doc.channels, [...slice(doc, 0, start - k), ...segmentsFromPlanes(join, doc.sampleRate), ...slice(doc, end + k, doc.length)]);
}

/** Last frame (exclusive) of a ringing tail that is still audible. */
function audibleEnd(planes: Planes): number {
  const n = planes[0]?.length ?? 0;
  for (let i = n - 1; i >= 0; i--) {
    for (const p of planes) if (Math.abs(p[i]) > 3e-4) return Math.min(n, i + 1 + 256);
  }
  return 0;
}

const initial: EditorState = {
  doc: null,
  markers: [],
  file: null,
  selection: null,
  cursor: 0,
  view: { start: 0, fpp: 1024, width: 0 },
  vzoom: 1,
  playing: false,
  loop: false,
  busy: null,
  dirty: false,
  undoLabel: null,
  redoLabel: null,
  highlight: null,
  hasClip: false,
  preview: null,
  volume: 1,
  ...loadView(),
};

export class Editor {
  state: EditorState = initial;
  readonly player = new Player();
  private listeners = new Set<() => void>();
  private past: Snapshot[] = [];
  private future: Snapshot[] = [];
  private clip: { segments: Segment[]; sampleRate: number; channels: number } | null = null;
  /** Where to continue after a pause inside a selection. */
  private resumeAt: number | null = null;
  private busyAbort: AbortController | null = null;
  private previewChain: LiveChain | null = null;
  /** Maps a position in the preview's audio to the document (null hides the playhead). */
  private previewMap: ((p: number) => number | null) | null = null;
  private previewRender: { effect: Effect; params: Params; timer: number; seq: number } | null = null;
  /** Measured levels for normalize, per document version. */
  private measured = new WeakMap<Doc, Map<string, LevelStats>>();

  constructor() {
    this.player.onEnded = () => {
      this.resumeAt = null;
      this.set({ playing: false, preview: null });
      if (this.previewChain) this.clearInsert();
    };
  }

  subscribe = (l: () => void): (() => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };

  private set(patch: Partial<EditorState>) {
    this.state = { ...this.state, ...patch };
    for (const l of this.listeners) l();
  }

  // -------------------------------------------------------------------------
  // Busy work (with progress and cancel)
  // -------------------------------------------------------------------------

  private async busyTask<T>(label: string, fn: (signal: AbortSignal, progress: (f: number) => void) => Promise<T>, cancellable = true): Promise<T | null> {
    this.busyAbort?.abort();
    const ac = new AbortController();
    this.busyAbort = ac;
    let last = 0;
    let latest: number | null = null;
    const progress = (f: number) => {
      latest = Math.min(1, Math.max(0, f));
      const now = performance.now();
      if (now - last < 80) return;
      last = now;
      if (this.state.busy && this.busyAbort === ac) this.set({ busy: { ...this.state.busy, progress: latest } });
    };
    const timer = setTimeout(() => {
      if (this.busyAbort === ac) this.set({ busy: { label, progress: latest, cancel: cancellable ? () => ac.abort() : null } });
    }, 150);
    try {
      return await fn(ac.signal, progress);
    } catch (e) {
      if (!(isAbort(e) || ac.signal.aborted)) {
        console.error(e);
        toast(message(e), { tone: 'error' });
      }
      return null;
    } finally {
      clearTimeout(timer);
      if (this.busyAbort === ac) {
        this.busyAbort = null;
        if (this.state.busy) this.set({ busy: null });
      }
    }
  }

  cancelBusy() {
    this.busyAbort?.abort();
  }

  // -------------------------------------------------------------------------
  // Opening and closing
  // -------------------------------------------------------------------------

  /** Opens files: the first replaces the document, the rest are joined on after it. */
  async open(files: File[]): Promise<boolean> {
    if (!files.length) return false;
    const [first, ...rest] = files;
    this.stopAll();
    const res = await this.busyTask(`Opening ${first.name}`, async (signal, progress) => {
      const { decodeFile } = await import('./engine/decode');
      return decodeFile(first, { signal, onProgress: progress });
    });
    if (!res) return false;
    const doc = makeDoc(res.sampleRate, res.channels, blockSegments(res.blocks));
    this.past = [];
    this.future = [];
    this.clipboardCheck();
    this.set({
      doc,
      markers: [],
      file: { name: first.name, base: stripExt(first.name), info: res.info, tags: res.tags, format: defaultFormatFor(first.name, res.info.audio?.codec ?? null) },
      selection: null,
      cursor: 0,
      dirty: false,
      highlight: null,
      undoLabel: null,
      redoLabel: null,
      preview: null,
      view: this.fitView(doc, this.state.view.width),
    });
    if (res.notice) toast(res.notice);
    if (rest.length) {
      await this.insertFiles(rest, 'end');
      if (this.state.doc) this.set({ view: this.fitView(this.state.doc, this.state.view.width), selection: null });
      toast(`Joined ${files.length} files. Undo to keep only the first.`);
    }
    return true;
  }

  /** Decodes files at the document's rate and puts them at the cursor (or the end). */
  async insertFiles(files: File[], where: 'cursor' | 'end'): Promise<boolean> {
    const doc = this.state.doc;
    if (!doc) return this.open(files);
    const segs: Segment[] = [];
    for (const f of files) {
      const res = await this.busyTask(`Adding ${f.name}`, async (signal, progress) => {
        const { decodeFile } = await import('./engine/decode');
        return decodeFile(f, { sampleRate: doc.sampleRate, channels: doc.channels, signal, onProgress: progress });
      });
      if (!res) return false;
      segs.push(...blockSegments(res.blocks));
    }
    const current = this.state.doc;
    if (!current) return false;
    const at = where === 'end' ? current.length : (this.state.selection?.start ?? this.state.cursor);
    const len = segmentsLength(segs);
    this.commit(files.length > 1 ? `Add ${files.length} files` : `Add ${files[0].name}`, insertAt(current, at, segs), { selection: { start: at, end: at + len }, cursor: at, change: [at, at, len] });
    return true;
  }

  /** A recording: a new document, or inserted at the cursor of the open one. */
  async addRecording(blocks: Block[], sampleRate: number, channels: number): Promise<void> {
    if (!blocks.length) return;
    const doc = this.state.doc;
    if (!doc) {
      const fresh = makeDoc(sampleRate, channels, blockSegments(blocks));
      const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', '.');
      this.past = [];
      this.future = [];
      this.set({
        doc: fresh,
        markers: [],
        file: { name: 'Recording', base: `Recording ${stamp}`, info: null, tags: null, format: 'mp3' },
        selection: null,
        cursor: 0,
        dirty: true,
        undoLabel: null,
        redoLabel: null,
        view: this.fitView(fresh, this.state.view.width),
      });
      return;
    }
    const segs = await this.convertSegments(blockSegments(blocks), sampleRate, channels, 'Adding the recording');
    if (!segs) return;
    const current = this.state.doc!;
    const at = clamp(this.state.selection?.start ?? this.state.cursor, 0, current.length);
    const len = segmentsLength(segs);
    this.commit('Record', insertAt(current, at, segs), { selection: { start: at, end: at + len }, cursor: at, change: [at, at, len] });
  }

  /** Brings audio from another rate or channel count to the document's. */
  private async convertSegments(segs: Segment[], sampleRate: number, channels: number, label: string): Promise<Segment[] | null> {
    const doc = this.state.doc;
    if (!doc) return null;
    if (sampleRate === doc.sampleRate && channels === doc.channels) return segs;
    const tmp = makeDoc(sampleRate, channels, segs);
    let planes = toChannels(read(tmp, 0, tmp.length), doc.channels);
    if (sampleRate !== doc.sampleRate) {
      const res = await this.busyTask(label, (signal, progress) => runFx(planes, sampleRate, { op: 'resample', to: doc.sampleRate }, { signal, onProgress: progress }));
      if (!res) return null;
      planes = res.planes;
    }
    return segmentsFromPlanes(planes, doc.sampleRate);
  }

  close() {
    this.stopAll();
    this.past = [];
    this.future = [];
    const { volume, loop, viewMode, spec } = this.state;
    this.set({ ...initial, view: { ...initial.view, width: this.state.view.width }, volume, loop, viewMode, spec, hasClip: !!this.clip });
  }

  private clipboardCheck() {
    this.set({ hasClip: !!this.clip });
  }

  markSaved() {
    this.set({ dirty: false });
  }

  setFileName(base: string) {
    if (this.state.file) this.set({ file: { ...this.state.file, base } });
  }

  // -------------------------------------------------------------------------
  // History
  // -------------------------------------------------------------------------

  private snapshot(label: string): Snapshot {
    const s = this.state;
    return { doc: s.doc!, markers: s.markers, selection: s.selection, cursor: s.cursor, label };
  }

  /** Records a change for undo and shows it. `change` = [start, end, inserted] moves markers. */
  commit(label: string, doc: Doc, o: { selection?: Range | null; cursor?: number; markers?: Marker[]; change?: [number, number, number] } = {}) {
    const s = this.state;
    if (!s.doc) return;
    this.past.push(this.snapshot(label));
    if (this.past.length > HISTORY) this.past.shift();
    this.future = [];
    const markers = o.markers ?? (o.change ? shiftMarkers(s.markers, o.change[0], o.change[1], o.change[2]) : s.markers);
    const selection = o.selection === undefined ? this.clampRange(s.selection, doc) : this.clampRange(o.selection, doc);
    this.resumeAt = null;
    this.set({
      doc,
      markers,
      selection,
      cursor: clamp(Math.round(o.cursor ?? s.cursor), 0, doc.length),
      dirty: true,
      undoLabel: label,
      redoLabel: null,
      highlight: null,
      view: this.clampView(s.view, doc),
    });
    if (this.player.playing && !this.state.preview) this.player.replaceDoc(doc);
  }

  private restore(snap: Snapshot) {
    this.resumeAt = null;
    this.set({
      doc: snap.doc,
      markers: snap.markers,
      selection: snap.selection,
      cursor: snap.cursor,
      dirty: true,
      highlight: null,
      undoLabel: this.past[this.past.length - 1]?.label ?? null,
      redoLabel: this.future[this.future.length - 1]?.label ?? null,
      view: this.clampView(this.state.view, snap.doc),
    });
    if (this.player.playing) {
      if (this.state.preview) this.stopPreview();
      else this.player.replaceDoc(snap.doc);
    }
  }

  undo() {
    const prev = this.past.pop();
    if (!prev || !this.state.doc) return;
    this.future.push(this.snapshot(prev.label));
    this.restore(prev);
  }

  redo() {
    const next = this.future.pop();
    if (!next || !this.state.doc) return;
    this.past.push(this.snapshot(next.label));
    this.restore(next);
  }

  // -------------------------------------------------------------------------
  // Selection and cursor
  // -------------------------------------------------------------------------

  private clampRange(r: Range | null, doc: Doc): Range | null {
    if (!r) return null;
    const start = clamp(Math.round(Math.min(r.start, r.end)), 0, doc.length);
    const end = clamp(Math.round(Math.max(r.start, r.end)), 0, doc.length);
    return end - start >= 1 ? { start, end } : null;
  }

  select(r: Range | null) {
    const doc = this.state.doc;
    if (!doc) return;
    const selection = this.clampRange(r, doc);
    this.resumeAt = null;
    this.set({ selection, cursor: selection ? selection.start : this.state.cursor });
  }

  selectAll() {
    const doc = this.state.doc;
    if (doc) this.select({ start: 0, end: doc.length });
  }

  /** Puts the cursor at a frame (clearing the selection); keeps playing from there when playing. */
  setCursor(frame: number) {
    const doc = this.state.doc;
    if (!doc) return;
    const cursor = clamp(Math.round(frame), 0, doc.length);
    this.resumeAt = null;
    this.set({ cursor, selection: null });
    if (this.player.playing && !this.state.preview) this.player.play(doc, { from: cursor, end: doc.length, loop: this.state.loop, loopStart: 0 });
  }

  /** Sets the start (I) or end (O) of the selection at the playhead or cursor. */
  markEdge(edge: 'start' | 'end') {
    const doc = this.state.doc;
    if (!doc) return;
    const at = Math.round(this.position());
    const sel = this.state.selection;
    if (edge === 'start') {
      const end = sel && sel.end > at ? sel.end : doc.length;
      this.set({ selection: this.clampRange({ start: at, end }, doc), cursor: at });
    } else {
      const start = sel && sel.start < at ? sel.start : this.state.cursor < at ? this.state.cursor : 0;
      this.set({ selection: this.clampRange({ start, end: at }, doc) });
    }
  }

  // -------------------------------------------------------------------------
  // View (zoom and scroll)
  // -------------------------------------------------------------------------

  private fitFpp(doc: Doc | null, width: number): number {
    if (!doc || width <= 0) return 1024;
    return Math.max(MIN_FPP, doc.length / width);
  }

  private fitView(doc: Doc, width: number): ViewState {
    return { start: 0, fpp: this.fitFpp(doc, width), width };
  }

  private clampView(v: ViewState, doc: Doc | null): ViewState {
    if (!doc) return v;
    const max = this.fitFpp(doc, v.width);
    const fpp = clamp(v.fpp, MIN_FPP, Math.max(MIN_FPP, max));
    const start = clamp(v.start, 0, Math.max(0, doc.length - v.width * fpp));
    return { start, fpp, width: v.width };
  }

  get fitted(): boolean {
    const { doc, view } = this.state;
    return !!doc && Math.abs(view.fpp - this.fitFpp(doc, view.width)) / view.fpp < 1e-6;
  }

  setViewWidth(width: number) {
    const { doc, view } = this.state;
    if (width === view.width || width <= 0) return;
    const wasFit = view.width <= 0 || this.fitted;
    const next = wasFit && doc ? this.fitView(doc, width) : this.clampView({ ...view, width }, doc);
    this.set({ view: next });
  }

  setView(start: number, fpp = this.state.view.fpp) {
    this.set({ view: this.clampView({ ...this.state.view, start, fpp }, this.state.doc) });
  }

  /** Zooms by `factor` (>1 = in) keeping the frame under `x` (CSS px) in place. */
  zoomAt(factor: number, x: number) {
    const v = this.state.view;
    const frame = v.start + x * v.fpp;
    const fpp = clamp(v.fpp / factor, MIN_FPP, Math.max(MIN_FPP, this.fitFpp(this.state.doc, v.width)));
    this.setView(frame - x * fpp, fpp);
  }

  /** Zoom buttons: around the playhead or cursor when it is in view, else the middle. */
  zoom(factor: number) {
    const v = this.state.view;
    const at = this.position();
    const x = (at - v.start) / v.fpp;
    this.zoomAt(factor, x >= 0 && x <= v.width ? x : v.width / 2);
  }

  zoomFit() {
    const doc = this.state.doc;
    if (doc) this.set({ view: this.fitView(doc, this.state.view.width) });
  }

  zoomToSelection() {
    const { selection: sel, view } = this.state;
    if (!sel || view.width <= 0) return;
    const len = sel.end - sel.start;
    const fpp = (len * 1.08) / view.width;
    this.setView(sel.start - len * 0.04, fpp);
  }

  /** Scrolls so `frame` is visible (paging, as when following the playhead). */
  reveal(frame: number) {
    const v = this.state.view;
    const right = v.start + v.width * v.fpp;
    if (frame < v.start || frame > right - v.width * v.fpp * 0.02) this.setView(frame - v.width * v.fpp * 0.05);
  }

  setVZoom(z: number) {
    this.set({ vzoom: clamp(z, 1, 16) });
  }

  // -------------------------------------------------------------------------
  // Waveform or spectrogram
  // -------------------------------------------------------------------------

  private saveView() {
    try {
      localStorage.setItem(VIEW_KEY, JSON.stringify({ viewMode: this.state.viewMode, spec: this.state.spec }));
    } catch {
      /* storage off: the choice lasts for this visit */
    }
  }

  setViewMode(viewMode: ViewMode) {
    this.set({ viewMode });
    this.saveView();
  }

  /** Waveform → both → spectrogram → waveform. */
  cycleView() {
    const order: ViewMode[] = ['wave', 'both', 'spec'];
    this.setViewMode(order[(order.indexOf(this.state.viewMode) + 1) % order.length]);
  }

  setSpec(patch: Partial<SpecSettings>) {
    this.set({ spec: { ...this.state.spec, ...patch } });
    this.saveView();
  }

  // -------------------------------------------------------------------------
  // Playback
  // -------------------------------------------------------------------------

  /** The frame being heard while playing, else where playback would start. */
  position(): number {
    if (this.player.playing) {
      const p = this.player.position();
      if (this.previewMap) return this.previewMap(p) ?? -1;
      return p;
    }
    return this.resumeAt ?? this.state.selection?.start ?? this.state.cursor;
  }

  play() {
    const { doc, selection: sel, cursor, loop } = this.state;
    if (!doc || !doc.length) return;
    if (this.state.preview) return;
    const end = sel ? sel.end : doc.length;
    const start = sel ? sel.start : 0;
    let from = this.resumeAt ?? (sel ? sel.start : cursor);
    if (from < start || from >= end - 1) from = sel ? sel.start : from >= doc.length - 1 ? 0 : from;
    this.resumeAt = null;
    this.player.play(doc, { from, end, loop, loopStart: start });
    this.set({ playing: true });
  }

  pause() {
    if (!this.player.playing) return;
    if (this.state.preview) return this.stopPreview();
    const pos = Math.round(this.player.position());
    this.player.stop();
    if (this.state.selection) {
      this.resumeAt = pos;
      this.set({ playing: false });
    } else this.set({ playing: false, cursor: clamp(pos, 0, this.state.doc?.length ?? 0) });
  }

  /** Stops and goes back to where playback started. */
  stop() {
    if (this.state.preview) return this.stopPreview();
    this.player.stop();
    this.resumeAt = null;
    this.set({ playing: false });
  }

  togglePlay() {
    if (this.state.preview) return this.stopPreview();
    if (this.player.playing) this.pause();
    else this.play();
  }

  toggleLoop() {
    const loop = !this.state.loop;
    this.set({ loop });
    const doc = this.state.doc;
    if (this.player.playing && doc && !this.state.preview) {
      const sel = this.state.selection;
      this.player.play(doc, { from: this.player.position(), end: sel ? sel.end : doc.length, loop, loopStart: sel ? sel.start : 0 });
    }
  }

  setVolume(v: number) {
    this.player.setVolume(v);
    this.set({ volume: v });
  }

  private stopAll() {
    this.stopPreview();
    this.player.stop();
    this.resumeAt = null;
    if (this.state.playing) this.set({ playing: false });
  }

  // -------------------------------------------------------------------------
  // Editing
  // -------------------------------------------------------------------------

  private needSelection(what: string): Range | null {
    const sel = this.state.selection;
    if (!sel) toast(`Select the part to ${what} first: drag across the waveform.`);
    return sel;
  }

  copy(): boolean {
    const { doc } = this.state;
    const sel = this.needSelection('copy');
    if (!doc || !sel) return false;
    this.clip = { segments: slice(doc, sel.start, sel.end), sampleRate: doc.sampleRate, channels: doc.channels };
    this.set({ hasClip: true });
    return true;
  }

  cut() {
    const sel = this.state.selection;
    if (!sel) return void this.needSelection('cut');
    if (this.copy()) this.deleteSelection('Cut');
  }

  deleteSelection(label = 'Delete') {
    const { doc } = this.state;
    const sel = this.needSelection('delete');
    if (!doc || !sel) return;
    if (sel.end - sel.start >= doc.length) {
      toast('That would delete everything. Use Trim to keep a part, or open another file.');
      return;
    }
    this.commit(label, removeSmooth(doc, sel.start, sel.end), { selection: null, cursor: sel.start, change: [sel.start, sel.end, 0] });
  }

  async paste() {
    const doc = this.state.doc;
    const clip = this.clip;
    if (!doc || !clip) return;
    const segs = await this.convertSegments(clip.segments, clip.sampleRate, clip.channels, 'Pasting');
    if (!segs || this.state.doc !== doc) return;
    const sel = this.state.selection;
    const at = sel ? sel.start : this.state.cursor;
    const end = sel ? sel.end : at;
    const len = segmentsLength(segs);
    this.commit('Paste', replace(doc, at, end, segs), { selection: { start: at, end: at + len }, cursor: at, change: [at, end, len] });
  }

  /** Keeps only the selection. */
  trim() {
    const { doc, markers } = this.state;
    const sel = this.needSelection('keep');
    if (!doc || !sel) return;
    const next = makeDoc(doc.sampleRate, doc.channels, slice(doc, sel.start, sel.end));
    const kept = markers.filter((m) => m.frame >= sel.start && m.frame <= sel.end).map((m) => ({ ...m, frame: m.frame - sel.start }));
    this.commit('Trim', next, { selection: null, cursor: 0, markers: kept });
    this.zoomFit();
  }

  mute() {
    const { doc } = this.state;
    const sel = this.needSelection('silence');
    if (!doc || !sel) return;
    this.commit('Silence', replace(doc, sel.start, sel.end, silenceSegments(sel.end - sel.start, doc.sampleRate, doc.channels)));
  }

  // -------------------------------------------------------------------------
  // Effects
  // -------------------------------------------------------------------------

  /** What an effect works on: the selection, or the whole file. */
  target(): Range | null {
    const { doc, selection } = this.state;
    if (!doc) return null;
    return selection ?? { start: 0, end: doc.length };
  }

  private cachedStats(): LevelStats | null {
    const doc = this.state.doc;
    const range = this.target();
    if (!doc || !range) return null;
    return this.measured.get(doc)?.get(`${range.start}-${range.end}`) ?? null;
  }

  private async measureTarget(signal: AbortSignal, progress: (f: number) => void): Promise<LevelStats | null> {
    const doc = this.state.doc;
    const range = this.target();
    if (!doc || !range) return null;
    const hit = this.cachedStats();
    if (hit) return hit;
    const res = await runFx(read(doc, range.start, range.end), doc.sampleRate, { op: 'measure' }, { signal, onProgress: progress });
    if (!res.stats) return null;
    let cache = this.measured.get(doc);
    if (!cache) {
      cache = new Map();
      this.measured.set(doc, cache);
    }
    cache.set(`${range.start}-${range.end}`, res.stats);
    return res.stats;
  }

  /** Measures the levels of the target (for normalize), cached per document version. */
  async measure(): Promise<LevelStats | null> {
    return this.cachedStats() ?? this.busyTask('Measuring the level', (signal, progress) => this.measureTarget(signal, progress));
  }

  /** Audio made by a generator effect, `frames` long. */
  private generate(effect: Effect, params: Params, frames: number, doc: Doc): Planes {
    if (effect.kind === 'generate' && effect.sound === 'tone') return tone(frames, doc.sampleRate, doc.channels, Number(params.freq), params.wave as Waveform, Number(params.level));
    if (effect.kind === 'generate' && effect.sound === 'noise') return noise(frames, doc.sampleRate, doc.channels, params.color as NoiseColor, Number(params.level));
    return Array.from({ length: doc.channels }, () => new Float32Array(frames));
  }

  /** Processes [range] with an effect and returns the new audio (planes). */
  private async process(effect: Effect, params: Params, doc: Doc, range: Range, signal: AbortSignal, progress: (f: number) => void): Promise<{ planes: Planes; tail: Planes | null }> {
    const planes = read(doc, range.start, range.end);
    if (effect.kind === 'graph') {
      const tailFrames = effect.tail ? Math.round(effect.tail(params) * doc.sampleRate) : 0;
      const out = await renderGraph(planes, doc.sampleRate, effect, params, tailFrames, signal, progress);
      const n = range.end - range.start;
      const main = out.map((p) => p.subarray(0, n));
      if (!tailFrames) return { planes: main, tail: null };
      const tail = out.map((p) => p.subarray(n));
      const end = audibleEnd(tail);
      return { planes: main, tail: end ? tail.map((p) => p.subarray(0, end)) : null };
    }
    if (effect.kind === 'fx') {
      const stats = effect.measure ? await this.measureTarget(signal, progress) : null;
      const res = await runFx(planes, doc.sampleRate, effect.op(params, stats), { signal, onProgress: progress });
      return { planes: res.planes, tail: null };
    }
    throw new Error(`${effect.name} can't be applied that way.`);
  }

  /** Applies an effect to the selection (or the whole file). Returns false when nothing changed. */
  async applyEffect(effect: Effect, params: Params): Promise<boolean> {
    const doc = this.state.doc;
    if (!doc) return false;
    if (effect.needsSelection && !this.state.selection) {
      this.needSelection(effect.name.toLowerCase());
      return false;
    }
    this.stopPreview();
    const sel = this.state.selection;
    const range = this.target()!;

    switch (effect.kind) {
      case 'mute':
        this.mute();
        return true;
      case 'bleep': {
        if (!sel) return false;
        const planes = bleep(sel.end - sel.start, doc.sampleRate, doc.channels);
        this.commit('Bleep', replace(doc, sel.start, sel.end, segmentsFromPlanes(planes, doc.sampleRate)));
        return true;
      }
      case 'mono':
      case 'stereo': {
        const channels = effect.kind === 'mono' ? 1 : 2;
        if (doc.channels === channels) return false;
        const res = await this.busyTask(effect.name, (signal, progress) => runFx(read(doc, 0, doc.length), doc.sampleRate, { op: 'channels', channels }, { signal, onProgress: progress }));
        if (!res || this.state.doc !== doc) return false;
        this.commit(effect.name, makeDoc(doc.sampleRate, channels, segmentsFromPlanes(res.planes, doc.sampleRate)));
        return true;
      }
      case 'generate': {
        const frames = sel ? sel.end - sel.start : Math.max(1, Math.round(Number(params.seconds) * doc.sampleRate));
        const at = sel ? sel.start : this.state.cursor;
        const segs = effect.sound === 'silence' ? silenceSegments(frames, doc.sampleRate, doc.channels) : segmentsFromPlanes(this.generate(effect, params, frames, doc), doc.sampleRate);
        const end = sel ? sel.end : at;
        this.commit(effect.name, replace(doc, at, end, segs), { selection: { start: at, end: at + frames }, cursor: at, change: [at, end, frames] });
        return true;
      }
      case 'pauses':
        return this.applyPauses(params);
      case 'graph':
      case 'fx': {
        const res = await this.busyTask(effect.name, (signal, progress) => this.process(effect, params, doc, range, signal, progress));
        if (!res || this.state.doc !== doc) return false;
        const len = res.planes[0]?.length ?? 0;
        let next = replace(doc, range.start, range.end, segmentsFromPlanes(res.planes, doc.sampleRate));
        if (res.tail) {
          // The effect rings on: mix its tail into what follows (and past the end, if needed).
          const after = range.start + len;
          const tailLen = res.tail[0].length;
          const overlap = Math.min(tailLen, next.length - after);
          if (overlap > 0) {
            const mixed = read(next, after, after + overlap);
            for (let c = 0; c < mixed.length; c++) for (let i = 0; i < overlap; i++) mixed[c][i] += res.tail[c][i];
            next = replace(next, after, after + overlap, segmentsFromPlanes(mixed, doc.sampleRate));
          }
          if (tailLen > overlap) next = insertAt(next, next.length, segmentsFromPlanes(res.tail.map((p) => p.subarray(overlap)), doc.sampleRate));
        }
        const keepSel = sel ? { start: range.start, end: range.start + len } : null;
        this.commit(effect.name, next, { selection: keepSel, change: effect.changesLength ? [range.start, range.end, len] : undefined });
        return true;
      }
    }
  }

  // ---- shorten pauses

  /** The parts that "Shorten pauses" would cut, with `params`. */
  findPauses(params: Params): Range[] {
    const doc = this.state.doc;
    const range = this.target();
    if (!doc || !range) return [];
    const win = Math.max(1, Math.round(doc.sampleRate * 0.01));
    const env = envelope(doc, range.start, range.end, win);
    return pauseCuts(env, win, doc.sampleRate, Number(params.threshold), Number(params.minPause), Number(params.keep))
      .map((c) => ({ start: range.start + c.start, end: Math.min(range.end, range.start + c.end) }))
      .filter((c) => c.end > c.start);
  }

  /** A pause threshold just above the background noise of the target. */
  suggestPauseThreshold(): number {
    const doc = this.state.doc;
    const range = this.target();
    if (!doc || !range) return -45;
    const win = Math.max(1, Math.round(doc.sampleRate * 0.01));
    return suggestThreshold(envelope(doc, range.start, range.end, win));
  }

  setHighlight(ranges: Range[] | null) {
    this.set({ highlight: ranges && ranges.length ? ranges : null });
  }

  private cutRanges(doc: Doc, cuts: Range[]): { doc: Doc; markers: Marker[] } {
    let next = doc;
    let markers = this.state.markers;
    for (let i = cuts.length - 1; i >= 0; i--) {
      next = removeSmooth(next, cuts[i].start, cuts[i].end);
      markers = shiftMarkers(markers, cuts[i].start, cuts[i].end, 0);
    }
    return { doc: next, markers };
  }

  applyPauses(params: Params): boolean {
    const doc = this.state.doc;
    if (!doc) return false;
    const cuts = this.findPauses(params);
    if (!cuts.length) {
      toast('No pauses that long were found. Lower “Pauses longer than” or raise “Quieter than”.');
      return false;
    }
    const removed = cuts.reduce((n, c) => n + c.end - c.start, 0);
    const sel = this.state.selection;
    const { doc: next, markers } = this.cutRanges(doc, cuts);
    this.commit('Shorten pauses', next, { selection: sel ? { start: sel.start, end: sel.end - removed } : null, markers });
    toast(`Shortened ${cuts.length} pause${cuts.length === 1 ? '' : 's'}: ${(removed / doc.sampleRate).toFixed(1)} s shorter.`, { tone: 'success' });
    return true;
  }

  // ---- preview

  private clearInsert() {
    const doc = this.state.doc;
    this.previewChain = null;
    this.player.setInsert(null, doc?.sampleRate ?? 48000);
  }

  /** Plays the target through the effect, looping, until stopped. */
  async startPreview(effect: Effect, params: Params) {
    const doc = this.state.doc;
    if (!doc) return;
    if (effect.needsSelection && !this.state.selection) return void this.needSelection(effect.name.toLowerCase());
    this.player.stop();
    this.clearInsert();
    this.previewMap = null;
    const sel = this.state.selection;
    const range = this.target()!;

    if (effect.kind === 'graph') {
      this.previewChain = this.player.setInsert((ctx) => effect.build(ctx, params), doc.sampleRate) as LiveChain;
      const from = !sel && this.state.cursor < doc.length - doc.sampleRate * 0.5 ? this.state.cursor : range.start;
      this.player.play(doc, { from, end: range.end, loop: true, loopStart: range.start });
      this.set({ preview: effect.id, playing: true });
      return;
    }
    if (effect.kind === 'pauses') {
      const cuts = this.findPauses(params);
      const { doc: cut } = this.cutRanges(doc, cuts);
      // Map positions in the shortened audio back to the original.
      this.previewMap = (p) => {
        let orig = p;
        for (const c of cuts) {
          if (orig >= c.start) orig += c.end - c.start;
          else break;
        }
        return orig;
      };
      const end = range.end - cuts.reduce((n, c) => n + c.end - c.start, 0);
      this.player.play(cut, { from: range.start, end, loop: true, loopStart: range.start });
      this.set({ preview: effect.id, playing: true });
      return;
    }
    await this.renderPreview(effect, params, true);
  }

  /** Renders a short excerpt with the effect and plays it in a loop (for effects that run as code). */
  private async renderPreview(effect: Effect, params: Params, fromStart: boolean) {
    const doc = this.state.doc;
    if (!doc) return;
    const seq = (this.previewRender?.seq ?? 0) + 1;
    if (this.previewRender) clearTimeout(this.previewRender.timer);
    this.previewRender = { effect, params, timer: 0, seq };
    const range = this.target()!;
    const sel = this.state.selection;
    let planes: Planes;
    let srcLen: number;
    let offset: number;
    if (effect.kind === 'generate') {
      const frames = sel ? sel.end - sel.start : Math.round(Math.min(PREVIEW_SECONDS, Number(params.seconds)) * doc.sampleRate);
      planes = this.generate(effect, params, Math.max(1, Math.min(frames, PREVIEW_SECONDS * doc.sampleRate)), doc);
      srcLen = 0;
      offset = -1;
    } else {
      const startAt = !sel && this.state.cursor < range.end - doc.sampleRate ? this.state.cursor : range.start;
      const endAt = Math.min(range.end, startAt + PREVIEW_SECONDS * doc.sampleRate);
      const res = await this.busyTask(`Preparing the ${effect.name.toLowerCase()} preview`, (signal, progress) => this.process(effect, params, doc, { start: startAt, end: endAt }, signal, progress));
      if (!res || this.previewRender?.seq !== seq || this.state.doc !== doc) return;
      planes = res.tail ? res.planes.map((p, c) => {
        const q = new Float32Array(p.length + res.tail![c].length);
        q.set(p);
        q.set(res.tail![c], p.length);
        return q;
      }) : res.planes;
      srcLen = endAt - startAt;
      offset = startAt;
    }
    const outLen = planes[0]?.length ?? 0;
    if (!outLen) return;
    const excerpt = makeDoc(doc.sampleRate, planes.length, segmentsFromPlanes(planes, doc.sampleRate));
    const prev = this.player.playing && this.state.preview === effect.id && !fromStart ? this.player.position() : 0;
    const scale = srcLen > 0 ? srcLen / outLen : 1;
    this.previewMap = offset < 0 ? () => null : (p) => (p * scale <= srcLen ? offset + p * scale : null);
    this.player.play(excerpt, { from: Math.min(prev, outLen - 1), end: outLen, loop: true, loopStart: 0 });
    this.set({ preview: effect.id, playing: true });
  }

  /** New settings while a preview plays: live for Web Audio effects, re-rendered for the rest. */
  updatePreview(effect: Effect, params: Params) {
    if (this.state.preview !== effect.id) return;
    if (this.previewChain) {
      this.previewChain.update(params);
      return;
    }
    if (effect.kind === 'pauses') {
      void this.startPreview(effect, params);
      return;
    }
    if (this.previewRender) clearTimeout(this.previewRender.timer);
    const seq = (this.previewRender?.seq ?? 0) + 1;
    this.previewRender = {
      effect,
      params,
      seq,
      timer: window.setTimeout(() => void this.renderPreview(effect, params, false), 350),
    };
  }

  stopPreview() {
    if (this.previewRender) clearTimeout(this.previewRender.timer);
    this.previewRender = null;
    if (!this.state.preview && !this.previewChain) return;
    this.player.stop();
    this.clearInsert();
    this.previewMap = null;
    this.set({ preview: null, playing: false });
  }

  // -------------------------------------------------------------------------
  // Export
  // -------------------------------------------------------------------------

  async exportFile(settings: ExportSettings, o: { name: string; tags: MetadataTags | null; selectionOnly: boolean }): Promise<File | null> {
    const doc = this.state.doc;
    if (!doc) return null;
    const sel = this.state.selection;
    const range = o.selectionOnly && sel ? sel : { start: 0, end: doc.length };
    const file = await this.busyTask('Saving', async (signal, progress) => {
      const { exportAudio } = await import('./engine/encode');
      return exportAudio({ ...settings, doc, range, name: o.name, tags: o.tags }, { signal, onProgress: progress });
    });
    if (file && !o.selectionOnly) this.markSaved();
    return file;
  }
}

export const editor = new Editor();

/** Reads part of the editor state in a component (re-renders only when that part changes). */
export function useEditor<T>(select: (s: EditorState) => T): T {
  return useSyncExternalStore(editor.subscribe, () => select(editor.state));
}

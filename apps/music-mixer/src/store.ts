/**
 * The mixer: the open mix, its songs' files and analyses, the plan, playback, selection and the
 * undo history, with every action the buttons, shortcuts and AI tools use. One instance for the
 * page; React reads it with `useMixer(selector)`. Mixes save themselves as they change.
 */
import { useSyncExternalStore } from 'react';
import { toast } from '@framelumo/ui';
import { requestPersistentStorage } from '@framelumo/media/storage';
import { ANALYSIS_VERSION } from './engine/analysis';
import { MixEngine } from './engine/engine';
import type { ExportProgress, ExportSettings } from './engine/export';
import { buildPlan, mixSampleRate } from './engine/plan';
import { sortTracks, type SortMode } from './engine/sort';
import { cueSheet, tracklist, tracklistText } from './engine/tracklist';
import type { Analysis, MixSettings, MixTrack, Plan, Project, Transition } from './engine/types';
import { db } from './db';
import { allowAccess, fileKey, findFile, matchFiles, rememberFile, type Picked } from './files';

export type SongStatus =
  | { kind: 'loading' }
  | { kind: 'analysing'; progress: number }
  | { kind: 'ready' }
  /** The browser needs a click to read the file again. */
  | { kind: 'permission' }
  /** The file has to be pointed at again. */
  | { kind: 'missing' }
  | { kind: 'error'; message: string };

export type Selection = { kind: 'song'; id: string } | { kind: 'transition'; id: string } | null;

export interface MixSummary {
  id: string;
  name: string;
  songs: number;
  duration: number;
  updatedAt: number;
}

export interface MixerState {
  project: Project | null;
  /** Analyses by file key. */
  analyses: Record<string, Analysis>;
  /** By track id. */
  status: Record<string, SongStatus>;
  plan: Plan | null;
  selection: Selection;
  playing: boolean;
  buffering: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
  /** Saved mixes, newest first (null while loading). */
  mixes: MixSummary[] | null;
  /** Opening a saved mix. */
  busy: string | null;
  exporting: boolean;
  volume: number;
}

export const DEFAULT_SETTINGS: MixSettings = {
  tempo: 'match',
  bpm: null,
  keyLock: true,
  level: true,
  target: -14,
  limiter: true,
  fadeIn: 0,
  fadeOut: 4,
};

export const AUTO_TRANSITION: Transition = { kind: 'bass', bars: 16, seconds: 8, gap: 2, auto: true };

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const isAbort = (e: unknown) => e instanceof DOMException && e.name === 'AbortError';
const newId = () => crypto.randomUUID().slice(0, 8);

/** "01 - Artist - Title.mp3" → artist and title. */
export function titleFromName(name: string): { title: string; artist: string } {
  let base = name.replace(/\.[^.]+$/, '').replace(/_/g, ' ').trim();
  base = base.replace(/^\s*\d{1,3}\s*[-.)_]\s*/, '');
  const parts = base.split(/\s+[-–—]\s+/);
  if (parts.length >= 2) return { artist: parts[0].trim(), title: parts.slice(1).join(' - ').trim() };
  return { title: base || name, artist: '' };
}

function newTrack(file: File): MixTrack {
  const { title, artist } = titleFromName(file.name);
  return {
    id: newId(),
    name: file.name,
    title,
    artist,
    fileKey: fileKey(file),
    size: file.size,
    in: null,
    out: null,
    gain: 0,
    eq: { low: 0, mid: 0, high: 0 },
    bpm: null,
    anchor: null,
    next: { ...AUTO_TRANSITION },
  };
}

function newProject(name = 'My mix'): Project {
  const now = Date.now();
  return { id: crypto.randomUUID(), name, tracks: [], settings: { ...DEFAULT_SETTINGS }, createdAt: now, updatedAt: now };
}

interface HistoryEntry {
  project: Project;
  label: string;
  at: number;
}

const HISTORY = 300;
/** Edits with the same label this close together are one undo step (dragging a slider). */
const MERGE_MS = 1200;

export class Mixer {
  readonly engine = new MixEngine();
  state: MixerState = {
    project: null,
    analyses: {},
    status: {},
    plan: null,
    selection: null,
    playing: false,
    buffering: false,
    undoLabel: null,
    redoLabel: null,
    mixes: null,
    busy: null,
    exporting: false,
    volume: 1,
  };
  private listeners = new Set<() => void>();
  private past: HistoryEntry[] = [];
  private future: HistoryEntry[] = [];
  /** Files of this visit, by track id. */
  private files = new Map<string, File>();
  private analysing = new Map<string, AbortController>();
  private saveTimer = 0;
  private replanQueued = false;
  private generation = 0;

  constructor() {
    this.engine.subscribe(() => {
      const { playing, buffering } = this.engine;
      // The device's sample rate became known: plan again at it.
      if (this.state.plan && this.state.plan.sampleRate !== this.engine.sampleRate) this.replan();
      if (playing !== this.state.playing || buffering !== this.state.buffering) this.set({ playing, buffering });
    });
    this.engine.onFileError = (id) => {
      const t = this.track(id);
      if (t) toast(`Part of “${t.title}” can’t be read; it plays as silence there.`, { tone: 'error' });
    };
  }

  subscribe = (l: () => void): (() => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };

  private set(patch: Partial<MixerState>) {
    this.state = { ...this.state, ...patch };
    for (const l of this.listeners) l();
  }

  track(id: string): MixTrack | undefined {
    return this.state.project?.tracks.find((t) => t.id === id);
  }

  analysisOf(t: MixTrack): Analysis | null {
    return this.state.analyses[t.fileKey] ?? null;
  }

  /** The file of a song, when it is available in this visit. */
  fileOf(id: string): File | null {
    return this.files.get(id) ?? null;
  }

  // -------------------------------------------------------------------------
  // Mixes
  // -------------------------------------------------------------------------

  async loadMixes() {
    try {
      const all = await db.projects();
      const mixes = all
        .map((p) => ({ id: p.id, name: p.name, songs: p.tracks.length, duration: p.duration ?? 0, updatedAt: p.updatedAt }))
        .sort((a, b) => b.updatedAt - a.updatedAt);
      this.set({ mixes });
    } catch {
      this.set({ mixes: [] });
    }
  }

  /** Reopens the mix that was open when the page closed. */
  async restoreLast() {
    const id = await db.get<string>('open').catch(() => undefined);
    if (id && !this.state.project) await this.openMix(id);
  }

  private reset() {
    this.generation++;
    this.engine.pause();
    for (const c of this.analysing.values()) c.abort();
    this.analysing.clear();
    for (const id of this.files.keys()) void this.engine.close(id).catch(() => {});
    this.files.clear();
    this.past = [];
    this.future = [];
    this.set({ project: null, status: {}, plan: null, selection: null, undoLabel: null, redoLabel: null });
    this.engine.setPlan(null, false);
  }

  async openMix(id: string) {
    const p = await db.project(id).catch(() => undefined);
    if (!p) {
      toast('That mix can’t be found any more.', { tone: 'error' });
      void this.loadMixes();
      return;
    }
    this.reset();
    const gen = this.generation;
    const project: Project = { ...p, settings: { ...DEFAULT_SETTINGS, ...p.settings } };
    const status: Record<string, SongStatus> = {};
    for (const t of project.tracks) status[t.id] = { kind: 'loading' };
    this.set({ project, status, busy: null });
    void db.set('open', project.id);
    // Analyses first (they lay out the mix), then the files.
    const analyses = { ...this.state.analyses };
    await Promise.all(
      project.tracks.map(async (t) => {
        const a = await db.analysis(t.fileKey).catch(() => undefined);
        if (a && a.v === ANALYSIS_VERSION) analyses[t.fileKey] = a;
      }),
    );
    if (gen !== this.generation) return;
    this.set({ analyses });
    await Promise.all(project.tracks.map((t) => this.reconnect(t, gen)));
  }

  /** Starts a new, empty mix (the current one stays saved). */
  newMix() {
    this.reset();
    void db.set('open', null);
    void this.loadMixes();
  }

  async deleteMix(id: string) {
    await db.deleteProject(id).catch(() => {});
    if (this.state.project?.id === id) this.newMix();
    else void this.loadMixes();
  }

  rename(name: string) {
    const p = this.state.project;
    if (!p) return;
    const clean = name.trim().slice(0, 120) || 'My mix';
    if (clean !== p.name) this.commit('Rename', { ...p, name: clean });
  }

  private scheduleSave() {
    window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => void this.save(), 600);
  }

  /** Saves the open mix now. */
  async save() {
    window.clearTimeout(this.saveTimer);
    const p = this.state.project;
    if (!p || !p.tracks.length) return;
    try {
      await db.saveProject({ ...p, duration: this.state.plan?.duration ?? p.duration ?? 0 });
      await db.set('open', p.id);
    } catch (e) {
      console.warn('[mixer] saving failed', e);
    }
  }

  // -------------------------------------------------------------------------
  // History
  // -------------------------------------------------------------------------

  /** Applies an edit: undoable, saved, and heard at once. */
  commit(label: string, next: Project, merge = false) {
    const prev = this.state.project;
    if (prev) {
      const last = this.past[this.past.length - 1];
      if (merge && last && last.label === label && Date.now() - last.at < MERGE_MS) last.at = Date.now();
      else {
        this.past.push({ project: prev, label, at: Date.now() });
        if (this.past.length > HISTORY) this.past.shift();
      }
    }
    this.future = [];
    this.set({ project: { ...next, updatedAt: Date.now() }, undoLabel: label, redoLabel: null });
    this.afterChange();
  }

  private afterChange() {
    this.fixSelection();
    this.queueReplan();
    this.scheduleSave();
  }

  undo() {
    const h = this.past.pop();
    const cur = this.state.project;
    if (!h || !cur) return;
    this.future.push({ project: cur, label: h.label, at: Date.now() });
    this.set({ project: h.project, undoLabel: this.past[this.past.length - 1]?.label ?? null, redoLabel: h.label });
    this.afterChange();
    this.attachNew();
  }

  redo() {
    const h = this.future.pop();
    const cur = this.state.project;
    if (!h || !cur) return;
    this.past.push({ project: cur, label: h.label, at: Date.now() });
    this.set({ project: h.project, undoLabel: h.label, redoLabel: this.future[this.future.length - 1]?.label ?? null });
    this.afterChange();
    this.attachNew();
  }

  /** Songs that came back with undo or redo get their status again. */
  private attachNew() {
    const p = this.state.project;
    if (!p) return;
    const status = { ...this.state.status };
    let changed = false;
    for (const t of p.tracks) {
      if (status[t.id]) continue;
      status[t.id] = this.files.has(t.id) ? { kind: 'ready' } : { kind: 'missing' };
      changed = true;
    }
    if (changed) this.set({ status });
  }

  private fixSelection() {
    const s = this.state.selection;
    if (s && !this.track(s.id)) this.set({ selection: null });
  }

  /** Changes something in every snapshot (not an edit of the person's: e.g. a title read from the file's tags). */
  private patchEverywhere(id: string, fn: (t: MixTrack) => MixTrack) {
    const patchProject = (p: Project): Project => (p.tracks.some((t) => t.id === id) ? { ...p, tracks: p.tracks.map((t) => (t.id === id ? fn(t) : t)) } : p);
    this.past = this.past.map((h) => ({ ...h, project: patchProject(h.project) }));
    this.future = this.future.map((h) => ({ ...h, project: patchProject(h.project) }));
    if (this.state.project) this.set({ project: patchProject(this.state.project) });
    this.queueReplan();
    this.scheduleSave();
  }

  // -------------------------------------------------------------------------
  // Plan and playback
  // -------------------------------------------------------------------------

  private queueReplan() {
    if (this.replanQueued) return;
    this.replanQueued = true;
    queueMicrotask(() => {
      this.replanQueued = false;
      this.replan();
    });
  }

  /** Songs that can be heard: analysed, with their file at hand. */
  private playable = (t: MixTrack): Analysis | null => (this.state.status[t.id]?.kind === 'ready' ? this.analysisOf(t) : null);

  private replan() {
    const p = this.state.project;
    if (!p) {
      this.set({ plan: null });
      this.engine.setPlan(null, false);
      return;
    }
    const plan = buildPlan(p, this.playable, this.engine.sampleRate);
    this.set({ plan });
    this.engine.setPlan(plan.placements.length ? plan : null, p.settings.limiter);
  }

  play(at?: number) {
    if (!this.state.plan?.placements.length) return;
    void this.engine.play(at).catch((e) => toast(`Can’t play: ${message(e)}`, { tone: 'error' }));
  }

  pause() {
    this.engine.pause();
  }

  toggle() {
    if (this.engine.playing) this.pause();
    else this.play();
  }

  seek(seconds: number) {
    this.engine.seek(seconds);
  }

  get position(): number {
    return this.engine.position;
  }

  setVolume(v: number) {
    this.engine.volume = v;
    this.set({ volume: v });
  }

  /** Plays a transition from a few seconds before it. */
  previewTransition(fromId: string) {
    const plan = this.state.plan;
    const i = plan?.placements.findIndex((p) => p.id === fromId) ?? -1;
    const tr = plan?.transitions.find((t) => t.from === i);
    if (!tr) return;
    this.play(Math.max(0, tr.start - 4));
  }

  /** Plays a song from where it comes in. */
  playSong(id: string) {
    const p = this.state.plan?.placements.find((x) => x.id === id);
    if (p) this.play(p.inAt);
  }

  /** Jumps to the next (1) or previous (-1) transition. */
  jump(dir: 1 | -1) {
    const plan = this.state.plan;
    if (!plan) return;
    const now = this.position;
    const marks = [0, ...plan.transitions.map((t) => Math.max(0, t.start - 4))];
    const target = dir > 0 ? marks.find((m) => m > now + 0.5) : [...marks].reverse().find((m) => m < now - 1.5);
    if (target !== undefined) this.seek(target);
    else if (dir < 0) this.seek(0);
  }

  select(selection: Selection) {
    this.set({ selection });
  }

  // -------------------------------------------------------------------------
  // Songs
  // -------------------------------------------------------------------------

  /** Adds songs (at the end, or before index `at`). */
  async add(picked: Picked[], at?: number) {
    const songs = picked.filter((p) => p.file.size > 0);
    if (!songs.length) return;
    let p = this.state.project;
    if (!p) {
      p = newProject();
      this.set({ project: p, status: {} });
      void requestPersistentStorage().catch(() => {});
    }
    const tracks = songs.map((s) => newTrack(s.file));
    const list = [...p.tracks];
    list.splice(at ?? list.length, 0, ...tracks);
    const status = { ...this.state.status };
    for (const t of tracks) status[t.id] = { kind: 'loading' };
    this.set({ status });
    this.commit(tracks.length === 1 ? 'Add song' : `Add ${tracks.length} songs`, { ...p, tracks: list });
    const gen = this.generation;
    await Promise.all(
      songs.map(async (s, i) => {
        await rememberFile(s);
        await this.attach(tracks[i], s.file, gen);
      }),
    );
  }

  private setStatus(id: string, st: SongStatus) {
    this.set({ status: { ...this.state.status, [id]: st } });
  }

  /** Opens a song's file and gets its analysis (from the cache or by analysing it). */
  private async attach(track: MixTrack, file: File, gen: number) {
    if (gen !== this.generation) return;
    this.files.set(track.id, file);
    this.setStatus(track.id, { kind: 'loading' });
    const opened = this.engine.open(track.id, file);
    try {
      let analysis: Analysis | undefined = this.state.analyses[track.fileKey];
      if (!analysis) {
        const cached = await db.analysis(track.fileKey).catch(() => undefined);
        if (cached && cached.v === ANALYSIS_VERSION) analysis = cached;
      }
      if (!analysis) {
        const ctrl = new AbortController();
        this.analysing.set(track.id, ctrl);
        this.setStatus(track.id, { kind: 'analysing', progress: 0 });
        try {
          const r = await this.engine.analyze(file, (f) => gen === this.generation && this.setStatus(track.id, { kind: 'analysing', progress: f }), ctrl.signal);
          analysis = r.analysis;
        } finally {
          this.analysing.delete(track.id);
        }
        void db.saveAnalysis(track.fileKey, analysis).catch(() => {});
      }
      await opened;
      if (gen !== this.generation) return;
      this.set({ analyses: { ...this.state.analyses, [track.fileKey]: analysis } });
      this.setStatus(track.id, { kind: 'ready' });
      this.applyTags(track.id, analysis);
      this.queueReplan();
    } catch (e) {
      if (gen !== this.generation || isAbort(e)) return;
      this.setStatus(track.id, { kind: 'error', message: message(e) });
    }
  }

  /** Uses the title and artist from the file's tags, unless the person changed them. */
  private applyTags(id: string, a: Analysis) {
    const tags = a.tags;
    const t = this.track(id);
    if (!t || !tags || (!tags.title && !tags.artist)) return;
    const auto = titleFromName(t.name);
    if (t.title !== auto.title || t.artist !== auto.artist) return;
    this.patchEverywhere(id, (x) => ({ ...x, title: tags.title || x.title, artist: tags.artist || (tags.title ? '' : x.artist) }));
  }

  /** Finds a song's file again on a later visit (without asking). */
  private async reconnect(t: MixTrack, gen: number) {
    const found = await findFile(t.fileKey);
    if (gen !== this.generation) return;
    if ('file' in found) {
      const key = fileKey(found.file);
      if (key !== t.fileKey) {
        // The file changed since: analyse it again.
        await rememberFile({ file: found.file, handle: found.handle });
        this.patchEverywhere(t.id, (x) => ({ ...x, fileKey: key, size: found.file.size }));
      }
      await this.attach(this.track(t.id) ?? t, found.file, gen);
    } else this.setStatus(t.id, { kind: found.needs === 'permission' ? 'permission' : 'missing' });
  }

  /** Songs waiting for a click to be read again. */
  get waitingForAccess(): MixTrack[] {
    return this.state.project?.tracks.filter((t) => this.state.status[t.id]?.kind === 'permission') ?? [];
  }

  get missing(): MixTrack[] {
    return this.state.project?.tracks.filter((t) => this.state.status[t.id]?.kind === 'missing') ?? [];
  }

  /** Asks the browser to read the songs' files again (from a click). */
  async allowAccess() {
    const waiting = this.waitingForAccess;
    if (!waiting.length) return;
    const ok = await allowAccess(waiting.map((t) => t.fileKey));
    const gen = this.generation;
    await Promise.all(waiting.map((t) => this.reconnect(t, gen)));
    if (!ok && this.waitingForAccess.length) toast('Click “Allow” again for the rest of the songs.');
  }

  /** Matches files the person points at to the songs whose files are missing. */
  async relink(picked: Picked[]) {
    const missing = this.state.project?.tracks.filter((t) => ['missing', 'permission', 'error'].includes(this.state.status[t.id]?.kind ?? '')) ?? [];
    const matches = matchFiles(missing, picked);
    const gen = this.generation;
    await Promise.all(
      [...matches].map(async ([id, p]) => {
        await rememberFile(p);
        const key = fileKey(p.file);
        const t = this.track(id);
        if (!t) return;
        if (key !== t.fileKey) this.patchEverywhere(id, (x) => ({ ...x, fileKey: key, size: p.file.size }));
        await this.attach(this.track(id)!, p.file, gen);
      }),
    );
    const left = missing.length - matches.size;
    if (matches.size) toast(`Found ${matches.size} of ${missing.length} songs${left ? `; ${left} still missing` : ''}.`, { tone: left ? 'info' : 'success' });
    else if (missing.length) toast('None of those files match the missing songs (by name and size).', { tone: 'error' });
    return matches.size;
  }

  remove(ids: string[]) {
    const p = this.state.project;
    if (!p) return;
    const gone = new Set(ids);
    const tracks = p.tracks.filter((t) => !gone.has(t.id));
    if (tracks.length === p.tracks.length) return;
    for (const id of ids) this.analysing.get(id)?.abort();
    this.commit(ids.length === 1 ? 'Remove song' : `Remove ${ids.length} songs`, { ...p, tracks });
  }

  /** Moves a song to position `to` (in the list without it). */
  move(id: string, to: number) {
    const p = this.state.project;
    if (!p) return;
    const from = p.tracks.findIndex((t) => t.id === id);
    if (from < 0) return;
    const list = [...p.tracks];
    const [t] = list.splice(from, 1);
    const at = Math.max(0, Math.min(list.length, to));
    if (at === from) return;
    list.splice(at, 0, t);
    this.commit('Move song', { ...p, tracks: list });
  }

  /** Orders the songs: 'smooth' finds the order with the gentlest tempo and key changes. */
  sort(mode: SortMode) {
    const p = this.state.project;
    if (!p || p.tracks.length < 2) return;
    const items = p.tracks.map((t) => {
      const a = this.analysisOf(t);
      return { id: t.id, bpm: t.bpm ?? a?.bpm ?? null, key: a?.key ?? null, title: `${t.artist} ${t.title}` };
    });
    const order = sortTracks(items, mode);
    const byId = new Map(p.tracks.map((t) => [t.id, t]));
    const tracks = order.map((id) => byId.get(id)!).filter(Boolean);
    if (tracks.every((t, i) => t === p.tracks[i])) {
      toast('Already in that order.');
      return;
    }
    const label = { smooth: 'Smooth order', 'bpm-up': 'Sort by tempo', 'bpm-down': 'Sort by tempo', key: 'Sort by key', title: 'Sort by name', shuffle: 'Shuffle' }[mode];
    this.commit(label, { ...p, tracks });
  }

  updateTrack(id: string, patch: Partial<MixTrack>, label = 'Edit song', merge = false) {
    const p = this.state.project;
    if (!p || !this.track(id)) return;
    this.commit(label, { ...p, tracks: p.tracks.map((t) => (t.id === id ? { ...t, ...patch } : t)) }, merge);
  }

  /** Changes the transition from song `id` into the next one (no longer chosen automatically). */
  setTransition(id: string, patch: Partial<Transition>, merge = false) {
    const t = this.track(id);
    if (!t) return;
    const next: Transition = { ...t.next, ...patch, auto: patch.auto ?? false };
    if (next.auto) Object.assign(next, { ...AUTO_TRANSITION, gap: t.next.gap });
    this.updateTrack(id, { next }, 'Edit transition', merge);
  }

  /** Sets every transition to the same kind (or back to automatic). */
  setAllTransitions(patch: Partial<Transition> | 'auto') {
    const p = this.state.project;
    if (!p) return;
    const tracks = p.tracks.map((t) => ({ ...t, next: patch === 'auto' ? { ...AUTO_TRANSITION } : { ...t.next, ...patch, auto: false } }));
    this.commit('Edit all transitions', { ...p, tracks });
  }

  setSettings(patch: Partial<MixSettings>, label = 'Mix settings', merge = false) {
    const p = this.state.project;
    if (!p) return;
    this.commit(label, { ...p, settings: { ...p.settings, ...patch } }, merge);
  }

  // -------------------------------------------------------------------------
  // Export
  // -------------------------------------------------------------------------

  /** Renders the mix into a file, plus its tracklist (text) and CUE sheet. */
  async export(
    settings: ExportSettings & { name: string; artist?: string },
    opts: { onProgress?: (p: ExportProgress) => void; signal?: AbortSignal } = {},
  ): Promise<{ file: File; tracklist: string; cue: string }> {
    const p = this.state.project;
    if (!p) throw new Error('There is no mix to export.');
    this.pause();
    const ready = p.tracks.filter((t) => this.playable(t));
    if (!ready.length) throw new Error('No song is ready yet.');
    // The encoders load only when a mix is exported.
    const { codecFor, exportMix, pickRate } = await import('./engine/export');
    const codec = codecFor(settings.format, settings.wavDepth);
    const own = mixSampleRate(ready.map((t) => this.analysisOf(t)!.sampleRate));
    const rate = await pickRate(codec, settings.sampleRate || own, settings.bitrate);
    const plan = buildPlan(p, this.playable, rate);
    this.set({ exporting: true });
    try {
      const entries = tracklist(plan, p.tracks, (id) => (this.track(id) ? (this.analysisOf(this.track(id)!)?.key ?? null) : null));
      const text = tracklistText(entries, settings.name, plan.duration);
      const file = await exportMix(
        this.engine,
        { ...settings, plan, limiter: p.settings.limiter, name: settings.name, tags: { title: settings.name, artist: settings.artist || undefined, comment: text.slice(0, 2000) } },
        opts,
      );
      const cue = cueSheet(entries, settings.name, file.name, settings.artist);
      return { file, tracklist: text, cue };
    } finally {
      this.set({ exporting: false });
    }
  }

  /** The tracklist as text, from the current plan. */
  tracklistText(details = false): string {
    const p = this.state.project;
    const plan = this.state.plan;
    if (!p || !plan) return '';
    const entries = tracklist(plan, p.tracks, (id) => (this.track(id) ? (this.analysisOf(this.track(id)!)?.key ?? null) : null));
    return tracklistText(entries, p.name, plan.duration, details);
  }
}

export const mixer = new Mixer();

/** Reads part of the mixer's state; re-renders when it changes. */
export function useMixer<T>(select: (s: MixerState) => T): T {
  return useSyncExternalStore(mixer.subscribe, () => select(mixer.state));
}

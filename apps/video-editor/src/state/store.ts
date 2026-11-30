import { produce, setAutoFreeze } from 'immer';
import { create } from 'zustand';
import { createProject } from '../core/defaults';
import type { ID, Project, TimeRange } from '../core/types';

// Projects are treated as immutable everywhere; freezing costs time on every edit.
setAutoFreeze(false);

const MAX_HISTORY = 200;
const COALESCE_MS = 1200;

export type LeftTab = 'media' | 'text' | 'captions' | 'filters' | 'transitions' | 'tools';
export type PreviewQuality = 'auto' | 'full' | 'half' | 'quarter';

export interface Toast {
  id: number;
  kind: 'info' | 'success' | 'error' | 'progress';
  message: string;
  progress?: number;
}

interface UpdateOptions {
  /** Merge with the previous undo step when it used the same key recently (sliders, typing). */
  coalesce?: string;
  /** Skip the undo history entirely (e.g. UI-only project fields). */
  history?: boolean;
}

export interface EditorState {
  project: Project;
  past: Project[];
  future: Project[];
  lastCoalesce: { key: string; at: number } | null;
  txBase: Project | null;

  selection: ID[];
  pps: number;
  snapping: boolean;
  range: TimeRange | null;
  leftTab: LeftTab;
  exportOpen: boolean;
  shortcutsOpen: boolean;
  projectsOpen: boolean;
  previewQuality: PreviewQuality;
  toasts: Toast[];
  importing: number;
  /** Time shown in the viewer while trimming an edge (null = playhead). */
  previewTime: number | null;
  mobilePanel: 'none' | 'left' | 'inspector';

  update: (fn: (draft: Project) => void, opts?: UpdateOptions) => void;
  beginTx: () => void;
  updateTx: (fn: (draft: Project) => void) => void;
  commitTx: () => void;
  cancelTx: () => void;
  undo: () => void;
  redo: () => void;
  loadProject: (p: Project) => void;

  setSelection: (ids: ID[]) => void;
  setPps: (pps: number) => void;
  set: (partial: Partial<EditorState>) => void;
  toast: (kind: Toast['kind'], message: string, ms?: number) => number;
  updateToast: (id: number, patch: Partial<Toast>) => void;
  dismissToast: (id: number) => void;
}

let toastId = 1;

export const MIN_PPS = 0.5;
export const MAX_PPS = 1200;

export const useEditor = create<EditorState>((set, get) => ({
  project: createProject(),
  past: [],
  future: [],
  lastCoalesce: null,
  txBase: null,

  selection: [],
  pps: 60,
  snapping: true,
  range: null,
  leftTab: 'media',
  exportOpen: false,
  shortcutsOpen: false,
  projectsOpen: false,
  previewQuality: 'auto',
  toasts: [],
  importing: 0,
  previewTime: null,
  mobilePanel: 'none',

  update: (fn, opts = {}) => {
    const { project, past, lastCoalesce, txBase } = get();
    const next = produce(project, fn);
    if (next === project) return;
    next.updatedAt = Date.now();
    if (txBase || opts.history === false) {
      set({ project: next });
      return;
    }
    const now = performance.now();
    if (opts.coalesce && lastCoalesce && lastCoalesce.key === opts.coalesce && now - lastCoalesce.at < COALESCE_MS) {
      set({ project: next, lastCoalesce: { key: opts.coalesce, at: now }, future: [] });
      return;
    }
    set({
      project: next,
      past: [...past.slice(-MAX_HISTORY + 1), project],
      future: [],
      lastCoalesce: opts.coalesce ? { key: opts.coalesce, at: now } : null,
    });
  },

  beginTx: () => {
    if (get().txBase) return;
    set({ txBase: get().project });
  },
  updateTx: (fn) => {
    const { project } = get();
    const next = produce(project, fn);
    if (next !== project) set({ project: next });
  },
  commitTx: () => {
    const { txBase, project, past } = get();
    if (!txBase) return;
    if (txBase === project) {
      set({ txBase: null });
      return;
    }
    project.updatedAt = Date.now();
    set({ txBase: null, past: [...past.slice(-MAX_HISTORY + 1), txBase], future: [], lastCoalesce: null });
  },
  cancelTx: () => {
    const { txBase } = get();
    if (!txBase) return;
    set({ project: txBase, txBase: null });
  },

  undo: () => {
    const { past, project, future, txBase } = get();
    if (txBase || !past.length) return;
    const prev = past[past.length - 1];
    set({
      project: prev,
      past: past.slice(0, -1),
      future: [project, ...future].slice(0, MAX_HISTORY),
      lastCoalesce: null,
      selection: get().selection.filter((id) => prev.clips[id]),
    });
  },
  redo: () => {
    const { past, project, future, txBase } = get();
    if (txBase || !future.length) return;
    const next = future[0];
    set({
      project: next,
      past: [...past, project].slice(-MAX_HISTORY),
      future: future.slice(1),
      lastCoalesce: null,
      selection: get().selection.filter((id) => next.clips[id]),
    });
  },
  loadProject: (p) => set({ project: p, past: [], future: [], selection: [], range: null, txBase: null, lastCoalesce: null }),

  setSelection: (ids) => set({ selection: ids }),
  setPps: (pps) => set({ pps: Math.max(MIN_PPS, Math.min(MAX_PPS, pps)) }),
  set: (partial) => set(partial),

  toast: (kind, message, ms = 3500) => {
    const id = toastId++;
    set({ toasts: [...get().toasts, { id, kind, message }] });
    if (kind !== 'progress' && ms > 0) setTimeout(() => get().dismissToast(id), ms);
    return id;
  },
  updateToast: (id, patch) => set({ toasts: get().toasts.map((t) => (t.id === id ? { ...t, ...patch } : t)) }),
  dismissToast: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),
}));

/** Playhead state lives in its own store so 60 fps updates don't re-render the editor. */
export interface PlayheadState {
  time: number;
  playing: boolean;
  loop: boolean;
  volume: number;
  set: (p: Partial<Omit<PlayheadState, 'set'>>) => void;
}

const VOLUME_KEY = 'quickcut.previewVolume';

function savedVolume(): number {
  try {
    const raw = localStorage.getItem(VOLUME_KEY);
    const v = raw === null ? NaN : Number(raw);
    return isFinite(v) && v >= 0 && v <= 1 ? v : 1;
  } catch {
    return 1;
  }
}

export const usePlayhead = create<PlayheadState>((set) => ({
  time: 0,
  playing: false,
  loop: false,
  volume: savedVolume(),
  set: (p) => set(p),
}));

// Remember the preview volume between visits (a per-device convenience).
usePlayhead.subscribe((s, prev) => {
  if (s.volume === prev.volume) return;
  try {
    localStorage.setItem(VOLUME_KEY, String(s.volume));
  } catch {
    /* storage unavailable */
  }
});

export const getProject = () => useEditor.getState().project;

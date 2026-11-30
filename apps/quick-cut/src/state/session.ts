/**
 * Project lifecycle: autosave, restore on startup, switching and creating projects.
 */
import { create } from 'zustand';
import { createClip, createProject, DEFAULT_TEXT_STYLE } from '../core/defaults';
import type { Project } from '../core/types';
import { media } from '../media/media-manager';
import { previews } from '../media/previews';
import { engine } from '../playback/engine';
import { getLastProjectId, loadFile, loadProject, saveProject, setLastProjectId } from './persistence';
import { useEditor, usePlayhead } from './store';

export const useSaveState = create<{ state: 'saved' | 'saving' | 'error' | 'idle' }>(() => ({ state: 'idle' }));

let saveTimer: number | null = null;
let restoring = false;

export function startAutosave(): () => void {
  return useEditor.subscribe((s, prev) => {
    if (restoring || s.project === prev.project || s.txBase) return;
    useSaveState.setState({ state: 'saving' });
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => {
      saveTimer = null;
      const p = useEditor.getState().project;
      saveProject(p)
        .then(() => useSaveState.setState({ state: 'saved' }))
        .catch((e) => {
          console.warn('[autosave]', e);
          useSaveState.setState({ state: 'error' });
        });
    }, 400);
  });
}

/** Flushes a pending save immediately (before switching projects / unloading). */
export async function flushSave(): Promise<void> {
  if (!saveTimer) return;
  clearTimeout(saveTimer);
  saveTimer = null;
  await saveProject(useEditor.getState().project).catch(() => {});
}

async function openAssets(p: Project) {
  const metas = Object.values(p.assets);
  let missing = 0;
  for (const meta of metas) {
    const blob = await loadFile(meta.id).catch(() => undefined);
    if (blob) {
      try {
        await media.open(blob, meta.name, meta.id);
        if (meta.hasAudio) previews.requestPeaks(meta.id);
        continue;
      } catch (e) {
        console.warn('[restore] could not reopen', meta.name, e);
      }
    }
    media.registerMissing(meta);
    missing++;
  }
  return missing;
}

export async function openProject(p: Project): Promise<void> {
  await flushSave();
  restoring = true;
  try {
    if (engine.isPlaying) engine.pause();
    for (const a of media.all()) previews.forget(a.meta.id);
    media.clear();
    useEditor.getState().loadProject(p);
    usePlayhead.getState().set({ time: 0 });
    await setLastProjectId(p.id).catch(() => {});
    const missing = await openAssets(p);
    if (missing) {
      useEditor
        .getState()
        .toast('info', `${missing} media file${missing > 1 ? 's are' : ' is'} missing — right-click them in the library to relink.`, 7000);
    }
  } finally {
    restoring = false;
    useSaveState.setState({ state: 'saved' });
    engine.requestRender();
  }
}

export async function restoreLastSession(): Promise<boolean> {
  try {
    const id = await getLastProjectId();
    if (!id) return false;
    const p = await loadProject(id);
    if (!p || !Object.keys(p.clips).length && !Object.keys(p.assets).length) return false;
    await openProject(migrate(p));
    return true;
  } catch (e) {
    console.warn('[restore]', e);
    return false;
  }
}

export async function newProject(): Promise<void> {
  const p = createProject();
  await openProject(p);
  await saveProject(p).catch(() => {});
}

/** Fills fields added in later versions so older saved projects keep working. */
function migrate(p: Project): Project {
  const base = createProject();
  const out: Project = { ...base, ...p, tracks: p.tracks?.length ? p.tracks : base.tracks, markers: p.markers ?? [] };
  const clips: Project['clips'] = {};
  for (const [id, c] of Object.entries(out.clips)) {
    // Fill any field that older versions didn't store.
    const filled = { ...createClip(c.type, c.trackId), ...c };
    if (filled.type === 'text' && !filled.textStyle) filled.textStyle = { ...DEFAULT_TEXT_STYLE };
    clips[id] = filled;
  }
  out.clips = clips;
  return out;
}

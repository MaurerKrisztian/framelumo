/**
 * Finished recordings, kept in the browser's on-device storage (OPFS) so they survive a reload and
 * can be opened from the list later. Each recording is `<id>.<ext>` plus `<id>.json` (details) and
 * `<id>.jpg` (thumbnail) in the `recordings` folder.
 */
import { getDirectory, listDirectory, notifyLibraryChange, readFileAt, readJson, removeEntry, storageSupported, videoThumbnail, writeBlob, writeJson } from '@framelumo/media';

const DIR = 'recordings';

export interface RecordingMeta {
  id: string;
  name: string;
  ext: 'mp4' | 'webm';
  mime: string;
  createdAt: number;
  duration: number;
  size: number;
  width: number;
  height: number;
}

export interface StoredRecording extends RecordingMeta {
  /** Object URL of the thumbnail, if any (revoked by the list when it changes). */
  thumb: string | null;
}

/** Opens a writable file for a new recording, or null when on-device storage isn't available. */
export async function recordingFile(id: string, ext: string): Promise<{ handle: FileSystemFileHandle; writable: FileSystemWritableFileStream; remove(): Promise<void> } | null> {
  if (!(await storageSupported())) return null;
  try {
    const dir = await getDirectory([DIR]);
    const handle = await dir.getFileHandle(`${id}.${ext}`, { create: true });
    const writable = await handle.createWritable();
    return { handle, writable, remove: () => removeEntry([DIR, `${id}.${ext}`]) };
  } catch {
    return null;
  }
}

export async function saveMeta(meta: RecordingMeta, file: File): Promise<void> {
  if (!(await storageSupported())) return;
  await writeJson([DIR, `${meta.id}.json`], meta);
  const thumb = await videoThumbnail(file, { at: Math.min(1, meta.duration / 2), width: 320 });
  if (thumb) await writeBlob([DIR, `${meta.id}.jpg`], thumb).catch(() => {});
  // Recordings are part of My files: let every open tool know.
  notifyLibraryChange();
}

export async function renameRecording(id: string, name: string): Promise<void> {
  const meta = await readJson<RecordingMeta>([DIR, `${id}.json`]);
  if (meta) await writeJson([DIR, `${id}.json`], { ...meta, name });
  notifyLibraryChange();
}

export async function listRecordings(): Promise<StoredRecording[]> {
  if (!(await storageSupported())) return [];
  const entries = await listDirectory([DIR]);
  const metas: RecordingMeta[] = [];
  for (const e of entries) {
    if (e.kind !== 'file' || !e.name.endsWith('.json')) continue;
    const meta = await readJson<RecordingMeta>([DIR, e.name]);
    if (meta && entries.some((x) => x.name === `${meta.id}.${meta.ext}`)) metas.push(meta);
  }
  metas.sort((a, b) => b.createdAt - a.createdAt);
  return Promise.all(
    metas.map(async (m) => {
      const t = await readFileAt([DIR, `${m.id}.jpg`]);
      return { ...m, thumb: t ? URL.createObjectURL(t) : null };
    }),
  );
}

export async function openRecording(meta: RecordingMeta): Promise<File | null> {
  const f = await readFileAt([DIR, `${meta.id}.${meta.ext}`]);
  return f ? new File([f], fileName(meta), { type: meta.mime, lastModified: meta.createdAt }) : null;
}

export async function deleteRecording(meta: RecordingMeta): Promise<void> {
  await Promise.all([removeEntry([DIR, `${meta.id}.${meta.ext}`]), removeEntry([DIR, `${meta.id}.json`]), removeEntry([DIR, `${meta.id}.jpg`])]);
  notifyLibraryChange();
}

/** Removes files of recordings that never finished (e.g. the tab crashed while recording). */
export async function cleanupUnfinished(activeId?: string): Promise<void> {
  if (!(await storageSupported())) return;
  const entries = await listDirectory([DIR]);
  const ids = new Set(entries.filter((e) => e.name.endsWith('.json')).map((e) => e.name.slice(0, -5)));
  for (const e of entries) {
    const id = e.name.replace(/\.(mp4|webm|jpg)$/, '');
    if (e.kind === 'file' && id !== e.name && !ids.has(id) && id !== activeId) await removeEntry([DIR, e.name]);
  }
}

export const fileName = (meta: Pick<RecordingMeta, 'name' | 'ext'>) => `${meta.name.replace(/[\\/:*?"<>|]+/g, '-').trim() || 'Recording'}.${meta.ext}`;

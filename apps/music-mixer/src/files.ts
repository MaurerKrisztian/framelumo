/**
 * Where the songs come from and how the mixer finds them again. Files picked, dropped or found in a
 * folder keep a handle the browser can reopen on the next visit (Chrome and Edge; the person allows
 * it once per visit, or for good), never a copy of the file. Elsewhere, or when a file has moved,
 * the person points at the files again and they are matched by name and size.
 */
import { pickFiles } from '@framelumo/ui';
import { AUDIO_EXTENSIONS, MEDIA_TYPES, isAudioFile } from './accept';
import { db, type FileRecord } from './db';

export interface Picked {
  file: File;
  handle?: FileSystemFileHandle;
  /** The folder it was found in (an id in the database) and its path there. */
  folder?: string;
  path?: string[];
}

/** Identifies a file between visits (and keys its analysis). */
export const fileKey = (f: { name: string; size: number; lastModified: number }) => `${f.name}|${f.size}|${f.lastModified}`;

type Read = { mode: 'read' };
interface WithPermissions {
  queryPermission?(d: Read): Promise<PermissionState>;
  requestPermission?(d: Read): Promise<PermissionState>;
}
interface Pickers {
  showOpenFilePicker?(o: unknown): Promise<FileSystemFileHandle[]>;
  showDirectoryPicker?(o: unknown): Promise<FileSystemDirectoryHandle>;
  showSaveFilePicker?(o: unknown): Promise<FileSystemFileHandle>;
}
const pickers = () => window as unknown as Pickers;

/** The browser can reopen files on a later visit. */
export const canRemember = () => typeof window !== 'undefined' && typeof pickers().showOpenFilePicker === 'function';
export const canPickFolder = () => typeof window !== 'undefined' && (typeof pickers().showDirectoryPicker === 'function' || 'webkitdirectory' in HTMLInputElement.prototype);

const isAbort = (e: unknown) => e instanceof DOMException && e.name === 'AbortError';

/** The browser can write a file straight to a place the person picks. */
export const canPickSaveFile = () => typeof window !== 'undefined' && typeof pickers().showSaveFilePicker === 'function';

/**
 * Asks where to save a file. Call it straight from a click: the dialog needs the click's user
 * activation, so nothing may be awaited before it. Null when the person closes the dialog.
 */
export async function pickSaveFile(name: string, type: { description: string; mime: string; ext: string }): Promise<FileSystemFileHandle | null> {
  try {
    return await pickers().showSaveFilePicker!.call(window, {
      suggestedName: name,
      id: 'music-mixer-export',
      startIn: 'music',
      types: [{ description: type.description, accept: { [type.mime]: [`.${type.ext}`] } }],
    });
  } catch (e) {
    if (isAbort(e)) return null;
    throw e;
  }
}

/** The browser ran out of storage for a file (private windows keep very little). */
export const isQuotaError = (e: unknown): boolean => (e instanceof DOMException && e.name === 'QuotaExceededError') || /quota/i.test(String((e as Error)?.message ?? ''));
const byPath = (a: Picked, b: Picked) => (a.path ?? [a.file.name]).join('/').localeCompare((b.path ?? [b.file.name]).join('/'), undefined, { numeric: true, sensitivity: 'base' });

async function queryRead(h: FileSystemHandle): Promise<PermissionState> {
  const p = h as FileSystemHandle & WithPermissions;
  if (!p.queryPermission) return 'granted';
  try {
    return await p.queryPermission({ mode: 'read' });
  } catch {
    return 'denied';
  }
}

async function requestRead(h: FileSystemHandle): Promise<PermissionState> {
  const p = h as FileSystemHandle & WithPermissions;
  if (!p.requestPermission) return 'granted';
  return p.requestPermission({ mode: 'read' });
}

/** Lets the person choose songs (with handles where the browser has them). */
export async function pickSongs(): Promise<Picked[]> {
  const { showOpenFilePicker } = pickers();
  if (showOpenFilePicker) {
    try {
      const handles = await showOpenFilePicker.call(window, {
        multiple: true,
        id: 'music-mixer-songs',
        types: [{ description: 'Audio', accept: { 'audio/*': AUDIO_EXTENSIONS } }],
      });
      return await Promise.all(handles.map(async (handle) => ({ file: await handle.getFile(), handle })));
    } catch (e) {
      if (isAbort(e)) return [];
      console.warn('[mixer] file picker failed, using the plain one', e);
    }
  }
  return (await pickFiles(MEDIA_TYPES, true)).map((file) => ({ file }));
}

/** Remembers a folder (once, however often it is added) and returns its id. */
async function rememberFolder(dir: FileSystemDirectoryHandle): Promise<string | undefined> {
  try {
    for (const f of await db.folders()) if (await f.handle.isSameEntry(dir).catch(() => false)) return f.id;
    const id = crypto.randomUUID();
    await db.saveFolder({ id, name: dir.name, handle: dir });
    return id;
  } catch {
    return undefined;
  }
}

/** Every song in a folder and its sub-folders. */
async function walk(dir: FileSystemDirectoryHandle, folder: string | undefined, path: string[] = [], out: Picked[] = [], depth = 0): Promise<Picked[]> {
  const entries = (dir as unknown as { values(): AsyncIterable<FileSystemHandle> }).values();
  for await (const h of entries) {
    if (h.kind === 'file') {
      if (!isAudioFile({ name: h.name })) continue;
      const handle = h as FileSystemFileHandle;
      try {
        out.push({ file: await handle.getFile(), handle, folder, path: [...path, h.name] });
      } catch {
        /* unreadable: left out */
      }
    } else if (depth < 8) await walk(h as FileSystemDirectoryHandle, folder, [...path, h.name], out, depth + 1);
  }
  return out;
}

/** Lets the person choose a folder; returns its songs in name order. */
export async function pickFolder(): Promise<Picked[]> {
  const { showDirectoryPicker } = pickers();
  if (showDirectoryPicker) {
    let dir: FileSystemDirectoryHandle;
    try {
      dir = await showDirectoryPicker.call(window, { id: 'music-mixer-folder', mode: 'read' });
    } catch (e) {
      if (isAbort(e)) return [];
      throw e;
    }
    const id = await rememberFolder(dir);
    return (await walk(dir, id)).sort(byPath);
  }
  // Other browsers: a folder input (files only; they can't be reopened later).
  return new Promise<Picked[]>((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    (input as HTMLInputElement & { webkitdirectory: boolean }).webkitdirectory = true;
    input.onchange = () => {
      const files = [...(input.files ?? [])].filter(isAudioFile);
      resolve(files.map((file) => ({ file, path: (file.webkitRelativePath || file.name).split('/') })).sort(byPath));
    };
    input.oncancel = () => resolve([]);
    input.click();
  });
}

// FileSystemEntry (other browsers' dropped folders), which TypeScript only partly declares.
interface FsEntry {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  fullPath: string;
  file?(ok: (f: File) => void, fail: (e: unknown) => void): void;
  createReader?(): { readEntries(ok: (entries: FsEntry[]) => void, fail: (e: unknown) => void): void };
}

async function readEntry(entry: FsEntry, out: Picked[]) {
  if (entry.isFile && entry.file) {
    const file = await new Promise<File>((ok, fail) => entry.file!(ok, fail)).catch(() => null);
    if (file && isAudioFile(file)) out.push({ file, path: entry.fullPath.replace(/^\/+/, '').split('/') });
    return;
  }
  const reader = entry.createReader?.();
  if (!reader) return;
  for (;;) {
    const batch = await new Promise<FsEntry[]>((ok, fail) => reader.readEntries(ok, fail)).catch(() => []);
    if (!batch.length) break;
    for (const e of batch) await readEntry(e, out);
  }
}

/**
 * Reads a drop: files and folders, with handles where the browser gives them. Must be called while
 * the drop event is handled (the items are only readable then); the reading itself happens after.
 */
export function readDrop(dt: DataTransfer): Promise<Picked[]> {
  const items = [...dt.items].filter((i) => i.kind === 'file');
  const handles = items.map((i) => (i as DataTransferItem & { getAsFileSystemHandle?(): Promise<FileSystemHandle | null> }).getAsFileSystemHandle?.() ?? null);
  const entries = items.map((i) => (i as DataTransferItem & { webkitGetAsEntry?(): FsEntry | null }).webkitGetAsEntry?.() ?? null);
  const files = items.map((i) => i.getAsFile());
  return (async () => {
    const out: Picked[] = [];
    for (let k = 0; k < items.length; k++) {
      const h = await (handles[k] ?? Promise.resolve(null)).catch(() => null);
      if (h?.kind === 'file') {
        const handle = h as FileSystemFileHandle;
        const file = await handle.getFile().catch(() => files[k]);
        if (file && isAudioFile(file)) out.push({ file, handle });
        continue;
      }
      if (h?.kind === 'directory') {
        const dir = h as FileSystemDirectoryHandle;
        out.push(...(await walk(dir, await rememberFolder(dir))).sort(byPath));
        continue;
      }
      const entry = entries[k];
      if (entry?.isDirectory) {
        const found: Picked[] = [];
        await readEntry(entry, found);
        out.push(...found.sort(byPath));
        continue;
      }
      const f = files[k];
      if (f && isAudioFile(f)) out.push({ file: f });
    }
    return out;
  })();
}

/** Remembers where a song's file is (its handle and folder), for the next visit. */
export async function rememberFile(p: Picked): Promise<void> {
  const rec: FileRecord = { key: fileKey(p.file), name: p.file.name, size: p.file.size, lastModified: p.file.lastModified, handle: p.handle, folder: p.folder, path: p.path };
  await db.saveFile(rec).catch(() => {});
}

export type Found = { file: File; handle?: FileSystemFileHandle } | { needs: 'permission' | 'file' };

async function inFolder(rec: FileRecord): Promise<FileSystemFileHandle | null> {
  if (!rec.folder || !rec.path?.length) return null;
  const folder = await db.folder(rec.folder).catch(() => undefined);
  if (!folder || (await queryRead(folder.handle)) !== 'granted') return null;
  try {
    let dir = folder.handle;
    for (const part of rec.path.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
    return await dir.getFileHandle(rec.path[rec.path.length - 1]);
  } catch {
    return null;
  }
}

/** Opens a song's file again (no prompt). Says when the person has to allow access or find the file. */
export async function findFile(key: string): Promise<Found> {
  const rec = await db.file(key).catch(() => undefined);
  if (!rec) return { needs: 'file' };
  const handle = rec.handle;
  if (handle) {
    const perm = await queryRead(handle);
    if (perm === 'granted') {
      const file = await handle.getFile().catch(() => null);
      if (file) return { file, handle };
    }
  }
  // Moved within its folder, or allowed through the folder.
  const viaFolder = await inFolder(rec);
  if (viaFolder) {
    const file = await viaFolder.getFile().catch(() => null);
    if (file) return { file, handle: viaFolder };
  }
  if (handle && (await queryRead(handle)) === 'prompt') return { needs: 'permission' };
  if (rec.folder) {
    const folder = await db.folder(rec.folder).catch(() => undefined);
    if (folder && (await queryRead(folder.handle)) === 'prompt') return { needs: 'permission' };
  }
  return { needs: 'file' };
}

/**
 * Asks to read the songs' files again (call from a click). Folders first: one answer covers every
 * song in them. Returns false when the browser wants another click for the rest.
 */
export async function allowAccess(keys: string[]): Promise<boolean> {
  const recs = (await Promise.all(keys.map((k) => db.file(k).catch(() => undefined)))).filter((r): r is FileRecord => !!r);
  try {
    for (const id of new Set(recs.map((r) => r.folder).filter((x): x is string => !!x))) {
      const folder = await db.folder(id).catch(() => undefined);
      if (folder && (await queryRead(folder.handle)) === 'prompt') await requestRead(folder.handle);
    }
    for (const r of recs) {
      if (!r.handle || (await queryRead(r.handle)) !== 'prompt') continue;
      if (r.folder && (await inFolder(r))) continue;
      await requestRead(r.handle);
    }
    return true;
  } catch (e) {
    // Browsers allow a prompt only right after a click.
    console.warn('[mixer] access not granted', e);
    return false;
  }
}

/** Matches files the person points at to missing songs, by name and size (then name alone). */
export function matchFiles<T extends { id: string; name: string; size: number }>(missing: T[], found: Picked[]): Map<string, Picked> {
  const out = new Map<string, Picked>();
  const used = new Set<Picked>();
  for (const pass of [true, false]) {
    for (const t of missing) {
      if (out.has(t.id)) continue;
      const p = found.find((f) => !used.has(f) && f.file.name === t.name && (!pass || f.file.size === t.size));
      if (p) {
        out.set(t.id, p);
        used.add(p);
      }
    }
  }
  return out;
}

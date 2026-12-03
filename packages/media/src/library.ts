/**
 * "My files": one library of media kept in this browser and shared by every Framelumo tool.
 *
 * Any tool can save a result here, and any tool can open what is here, so a screen recording can
 * be compressed, its sound cleaned, subtitles added and the result reframed, without downloading
 * and re-uploading files in between. Everything lives in the Origin Private File System of this
 * site (shared by all tools, never uploaded):
 *
 *   library/<id>/data, meta.json, thumb.jpg   files saved from any tool
 *   recordings/<id>.<ext>, .json, .jpg         screen recordings (written by the screen recorder)
 *   handoff/<id>/…                             files passed between tools (temporary, kept a day)
 *
 * Changes are announced to every open tab (BroadcastChannel), so lists stay current everywhere.
 */
import { extensionOf, safeFilename, stripExtension } from './format';
import { listDirectory, readFileAt, readJson, removeEntry, requestPersistentStorage, storageSupported, writeBlob, writeJson } from './storage';
import { fileKind, type MediaKind } from './tools';

export type LibrarySource = 'saved' | 'recording' | 'handoff';

export interface LibraryItem {
  /** Unique across sources, e.g. "saved:lx3k2a9f". */
  key: string;
  source: LibrarySource;
  id: string;
  /** File name with extension. */
  name: string;
  type: string;
  kind: MediaKind | null;
  size: number;
  createdAt: number;
  /** Slug of the tool that made it. */
  from?: string;
  duration?: number;
  width?: number;
  height?: number;
  /** Number of pages, for PDFs. */
  pages?: number;
  /** Hand-offs are removed after a day unless kept. */
  temporary: boolean;
  /** Where the data lives (hand-offs to other tools reuse it without copying). */
  path: string[];
  thumbPath?: string[];
}

interface SavedMeta {
  id: string;
  name: string;
  type: string;
  size: number;
  createdAt: number;
  from?: string;
  duration?: number;
  width?: number;
  height?: number;
  pages?: number;
}

/** The screen recorder's metadata format (apps/screen-recorder/src/recorder/library.ts). */
interface RecordingMeta {
  id: string;
  name: string;
  ext: string;
  mime: string;
  createdAt: number;
  duration: number;
  size: number;
  width: number;
  height: number;
}

interface HandoffMeta {
  name: string;
  type: string;
  from?: string;
  createdAt: number;
  path?: string[];
}

const LIB = 'library';
const REC = 'recordings';
const HANDOFF = 'handoff';

// ---------------------------------------------------------------------------
// Change notifications
// ---------------------------------------------------------------------------

const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('framelumo-library') : null;
const localListeners = new Set<() => void>();

/** Calls `cb` whenever the library changes, in this tab or another. Returns an unsubscribe function. */
export function onLibraryChange(cb: () => void): () => void {
  const fromOtherTab = () => cb();
  localListeners.add(cb);
  channel?.addEventListener('message', fromOtherTab);
  return () => {
    localListeners.delete(cb);
    channel?.removeEventListener('message', fromOtherTab);
  };
}

/** Tells every open tool that the library changed (call after writing to it directly). */
export function notifyLibraryChange(): void {
  localListeners.forEach((l) => l());
  channel?.postMessage('changed');
}

// ---------------------------------------------------------------------------
// Listing
// ---------------------------------------------------------------------------

const recordingName = (m: Pick<RecordingMeta, 'name' | 'ext'>) => `${m.name.replace(/[\\/:*?"<>|]+/g, '-').trim() || 'Recording'}.${m.ext}`;

/** Everything stored, newest first. `temporary: false` leaves out hand-offs. */
export async function listLibrary(opts: { temporary?: boolean } = {}): Promise<LibraryItem[]> {
  if (!(await storageSupported())) return [];
  const items: LibraryItem[] = [];
  const paths = new Set<string>();

  for (const e of await listDirectory([LIB])) {
    if (e.kind !== 'directory') continue;
    const meta = await readJson<SavedMeta>([LIB, e.name, 'meta.json']);
    const data = meta ? await readFileAt([LIB, e.name, 'data']) : null;
    if (!meta || !data) continue;
    const path = [LIB, e.name, 'data'];
    paths.add(path.join('/'));
    items.push({
      key: `saved:${e.name}`,
      source: 'saved',
      id: e.name,
      name: meta.name,
      type: meta.type,
      kind: fileKind(meta),
      size: data.size,
      createdAt: meta.createdAt,
      from: meta.from,
      duration: meta.duration,
      width: meta.width,
      height: meta.height,
      pages: meta.pages,
      temporary: false,
      path,
      thumbPath: [LIB, e.name, 'thumb.jpg'],
    });
  }

  const recordings = await listDirectory([REC]);
  const recFiles = new Set(recordings.map((e) => e.name));
  for (const e of recordings) {
    if (e.kind !== 'file' || !e.name.endsWith('.json')) continue;
    const m = await readJson<RecordingMeta>([REC, e.name]);
    if (!m || !recFiles.has(`${m.id}.${m.ext}`)) continue;
    const path = [REC, `${m.id}.${m.ext}`];
    paths.add(path.join('/'));
    items.push({
      key: `recording:${m.id}`,
      source: 'recording',
      id: m.id,
      name: recordingName(m),
      type: m.mime,
      kind: 'video',
      size: m.size,
      createdAt: m.createdAt,
      from: 'screen-recorder',
      duration: m.duration,
      width: m.width,
      height: m.height,
      temporary: false,
      path,
      thumbPath: [REC, `${m.id}.jpg`],
    });
  }

  if (opts.temporary !== false) {
    for (const e of await listDirectory([HANDOFF])) {
      if (e.kind !== 'directory') continue;
      const meta = await readJson<HandoffMeta>([HANDOFF, e.name, 'meta.json']);
      if (!meta) continue;
      const path = meta.path ?? [HANDOFF, e.name, meta.name];
      // A hand-off of something already in the library is the same file.
      if (paths.has(path.join('/'))) continue;
      const data = await readFileAt(path);
      if (!data) continue;
      paths.add(path.join('/'));
      items.push({
        key: `handoff:${e.name}`,
        source: 'handoff',
        id: e.name,
        name: meta.name,
        type: meta.type || data.type,
        kind: fileKind({ name: meta.name, type: meta.type || data.type }),
        size: data.size,
        createdAt: meta.createdAt,
        from: meta.from,
        temporary: true,
        path,
      });
    }
  }
  return items.sort((a, b) => b.createdAt - a.createdAt);
}

/** The item's data as a File (read from disk on demand, not copied into memory). */
export async function libraryFile(item: LibraryItem): Promise<File> {
  const data = await readFileAt(item.path);
  if (!data) throw new Error(`"${item.name}" is no longer in My files.`);
  return new File([data], item.name, { type: item.type || data.type, lastModified: item.createdAt });
}

export async function libraryThumbnail(item: LibraryItem): Promise<Blob | null> {
  return item.thumbPath ? readFileAt(item.thumbPath) : null;
}

/** Total size of everything kept (saved files and recordings, not hand-offs). */
export async function libraryUsage(): Promise<number> {
  return (await listLibrary({ temporary: false })).reduce((n, i) => n + i.size, 0);
}

// ---------------------------------------------------------------------------
// Details and thumbnails (main thread only; anything that fails is simply left out)
// ---------------------------------------------------------------------------

interface Details {
  duration?: number;
  width?: number;
  height?: number;
  thumb?: Blob;
}

const THUMB = 320;

function canvasToJpeg(source: CanvasImageSource, w: number, h: number): Promise<Blob | null> {
  const s = Math.min(1, THUMB / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w * s));
  c.height = Math.max(1, Math.round(h * s));
  const ctx = c.getContext('2d');
  if (!ctx) return Promise.resolve(null);
  ctx.fillStyle = '#16181f';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(source, 0, 0, c.width, c.height);
  return new Promise((resolve) => c.toBlob(resolve, 'image/jpeg', 0.78));
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return Promise.race([p, new Promise<null>((r) => setTimeout(() => r(null), ms))]);
}

async function mediaDetails(file: File): Promise<Details> {
  if (typeof document === 'undefined') return {};
  const kind = fileKind(file);
  const url = URL.createObjectURL(file);
  try {
    if (kind === 'image') {
      const img = new Image();
      img.src = url;
      await img.decode();
      const w = img.naturalWidth || 512;
      const h = img.naturalHeight || 512;
      return { width: w, height: h, thumb: (await canvasToJpeg(img, w, h)) ?? undefined };
    }
    if (kind === 'video' || kind === 'audio') {
      const el = document.createElement(kind === 'video' ? 'video' : 'audio');
      el.muted = true;
      el.preload = 'metadata';
      el.src = url;
      const ready = await withTimeout(new Promise<boolean>((resolve) => {
        el.onloadedmetadata = () => resolve(true);
        el.onerror = () => resolve(false);
      }), 8000);
      if (!ready) return {};
      const duration = isFinite(el.duration) ? el.duration : undefined;
      if (!(el instanceof HTMLVideoElement) || !el.videoWidth) return { duration };
      const { videoWidth: w, videoHeight: h } = el;
      el.currentTime = Math.min(1, (duration ?? 2) * 0.1);
      const seeked = await withTimeout(new Promise<boolean>((resolve) => (el.onseeked = () => resolve(true))), 5000);
      const thumb = seeked ? await canvasToJpeg(el, w, h) : null;
      return { duration, width: w, height: h, thumb: thumb ?? undefined };
    }
    return {};
  } catch {
    return {};
  } finally {
    URL.revokeObjectURL(url);
  }
}

// ---------------------------------------------------------------------------
// Changes
// ---------------------------------------------------------------------------

let persistAsked = false;

/**
 * Keeps a copy of `file` in My files. `from` is the slug of the tool that made it. Pictures and
 * videos get their thumbnail and size here; tools that know more about their files (e.g. the page
 * count and first page of a PDF) can pass `thumb` and `pages`.
 */
export async function saveToLibrary(file: File, opts: { from?: string; name?: string; thumb?: Blob; pages?: number } = {}): Promise<LibraryItem> {
  if (!(await storageSupported())) throw new Error('This browser can’t keep files (on-device storage is off, e.g. in a private window).');
  if (!persistAsked) {
    persistAsked = true;
    void requestPersistentStorage();
  }
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const name = safeFilename(opts.name ?? file.name, 'file');
  try {
    await writeBlob([LIB, id, 'data'], file);
    const details: Details = opts.thumb ? { thumb: opts.thumb } : await mediaDetails(file);
    if (details.thumb) await writeBlob([LIB, id, 'thumb.jpg'], details.thumb).catch(() => {});
    const meta: SavedMeta = { id, name, type: file.type, size: file.size, createdAt: Date.now(), from: opts.from, duration: details.duration, width: details.width, height: details.height, pages: opts.pages };
    // Written last: an item only appears once its data is complete.
    await writeJson([LIB, id, 'meta.json'], meta);
    notifyLibraryChange();
    return {
      key: `saved:${id}`,
      source: 'saved',
      id,
      name,
      type: file.type,
      kind: fileKind({ name, type: file.type }),
      size: file.size,
      createdAt: meta.createdAt,
      from: opts.from,
      duration: meta.duration,
      width: meta.width,
      height: meta.height,
      pages: meta.pages,
      temporary: false,
      path: [LIB, id, 'data'],
      thumbPath: [LIB, id, 'thumb.jpg'],
    };
  } catch (e) {
    await removeEntry([LIB, id]);
    if (e instanceof DOMException && e.name === 'QuotaExceededError') throw new Error('Not enough storage space. Delete some files in My files and try again.');
    throw e;
  }
}

/** Renames an item (the extension is kept). Hand-offs can't be renamed; keep them first. */
export async function renameLibraryItem(item: LibraryItem, newName: string): Promise<void> {
  const base = stripExtension(newName.trim()) || stripExtension(item.name);
  const ext = extensionOf(item.name);
  if (item.source === 'saved') {
    const meta = await readJson<SavedMeta>([LIB, item.id, 'meta.json']);
    if (meta) await writeJson([LIB, item.id, 'meta.json'], { ...meta, name: safeFilename(ext ? `${base}.${ext}` : base) });
  } else if (item.source === 'recording') {
    const meta = await readJson<RecordingMeta>([REC, `${item.id}.json`]);
    if (meta) await writeJson([REC, `${item.id}.json`], { ...meta, name: base });
  }
  notifyLibraryChange();
}

export async function removeLibraryItem(item: LibraryItem): Promise<void> {
  if (item.source === 'saved') await removeEntry([LIB, item.id]);
  else if (item.source === 'recording') {
    const ext = extensionOf(item.path[item.path.length - 1]);
    await removeEntry([REC, `${item.id}.${ext}`]);
    await removeEntry([REC, `${item.id}.json`]);
    await removeEntry([REC, `${item.id}.jpg`]);
  } else await removeEntry([HANDOFF, item.id]);
  notifyLibraryChange();
}

/** Turns a temporary hand-off into a kept file. */
export async function keepInLibrary(item: LibraryItem): Promise<LibraryItem> {
  if (!item.temporary) return item;
  const saved = await saveToLibrary(await libraryFile(item), { from: item.from });
  await removeEntry([HANDOFF, item.id]);
  notifyLibraryChange();
  return saved;
}

/** Removes everything of one source (e.g. all saved files). */
export async function clearLibrary(source: LibrarySource): Promise<void> {
  await removeEntry([source === 'saved' ? LIB : source === 'recording' ? REC : HANDOFF]);
  notifyLibraryChange();
}

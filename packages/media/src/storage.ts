/**
 * On-device file storage in the browser's Origin Private File System (OPFS).
 *
 * Large outputs (conversions, recordings) are written to disk here instead of being kept in memory,
 * so files of several gigabytes work. Every Framelumo tool is served from the same origin, so they
 * share this storage, which is also how files are handed from one tool to another (see handoff.ts).
 *
 * Layout:
 *   tmp/<session>/…     scratch files of one open tab; removed when no longer used
 *   handoff/<id>/…      files passed between tools
 *   <app folders>       anything an app keeps (e.g. recordings/)
 */

let supportPromise: Promise<boolean> | null = null;

/** True when OPFS with writable file streams is available (Chrome, Edge, Firefox, Safari 26+). */
export function storageSupported(): Promise<boolean> {
  supportPromise ??= (async () => {
    try {
      if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) return false;
      if (typeof FileSystemFileHandle === 'undefined' || !('createWritable' in FileSystemFileHandle.prototype)) return false;
      await navigator.storage.getDirectory();
      return true;
    } catch {
      return false;
    }
  })();
  return supportPromise;
}

export async function getDirectory(path: string[], create = true): Promise<FileSystemDirectoryHandle> {
  let dir = await navigator.storage.getDirectory();
  for (const part of path) dir = await dir.getDirectoryHandle(part, { create });
  return dir;
}

export async function removeEntry(path: string[], recursive = true): Promise<void> {
  if (!path.length) return;
  try {
    const parent = await getDirectory(path.slice(0, -1), false);
    await parent.removeEntry(path[path.length - 1], { recursive });
  } catch {
    /* already gone */
  }
}

/** Entries of a directory (empty when it doesn't exist). */
export async function listDirectory(path: string[]): Promise<FileSystemHandle[]> {
  try {
    const dir = await getDirectory(path, false);
    const out: FileSystemHandle[] = [];
    // `values()` is missing from TypeScript's DOM types for directory handles.
    for await (const handle of (dir as unknown as { values(): AsyncIterable<FileSystemHandle> }).values()) out.push(handle);
    return out;
  } catch {
    return [];
  }
}

export async function readFileAt(path: string[]): Promise<File | null> {
  try {
    const dir = await getDirectory(path.slice(0, -1), false);
    const handle = await dir.getFileHandle(path[path.length - 1]);
    return await handle.getFile();
  } catch {
    return null;
  }
}

export async function writeJson(path: string[], value: unknown): Promise<void> {
  const dir = await getDirectory(path.slice(0, -1));
  const handle = await dir.getFileHandle(path[path.length - 1], { create: true });
  const w = await handle.createWritable();
  await w.write(JSON.stringify(value));
  await w.close();
}

export async function readJson<T>(path: string[]): Promise<T | null> {
  const f = await readFileAt(path);
  if (!f) return null;
  try {
    return JSON.parse(await f.text()) as T;
  } catch {
    return null;
  }
}

/** Copies a Blob into OPFS (streamed, so it works for files of any size). */
export async function writeBlob(path: string[], blob: Blob): Promise<File> {
  const dir = await getDirectory(path.slice(0, -1));
  const handle = await dir.getFileHandle(path[path.length - 1], { create: true });
  const w = await handle.createWritable();
  try {
    await blob.stream().pipeTo(w);
  } catch (e) {
    await w.abort().catch(() => {});
    throw e;
  }
  return handle.getFile();
}

// ---------------------------------------------------------------------------
// Per-tab scratch space
// ---------------------------------------------------------------------------

const SESSION = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const LOCK_PREFIX = 'framelumo-tmp:';
let sessionReady: Promise<void> | null = null;

/** Holds a Web Lock for this tab's scratch folder, so other tabs never delete it while we're open. */
function holdSessionLock(): Promise<void> {
  sessionReady ??= new Promise<void>((resolve) => {
    if (!navigator.locks?.request) return resolve();
    navigator.locks
      .request(LOCK_PREFIX + SESSION, () => {
        resolve();
        return new Promise<void>(() => {}); // held until the tab closes
      })
      .catch(() => resolve());
  });
  return sessionReady;
}

export interface TempFile {
  name: string;
  handle: FileSystemFileHandle;
  /** Reads the finished file (call after the writer is closed). */
  read(): Promise<File>;
  remove(): Promise<void>;
}

/** Creates an empty scratch file and returns it with an open writable stream. */
export async function createTempFile(name: string): Promise<{ file: TempFile; writable: FileSystemWritableFileStream }> {
  await holdSessionLock();
  const dir = await getDirectory(['tmp', SESSION]);
  const unique = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}-${name}`;
  const handle = await dir.getFileHandle(unique, { create: true });
  const writable = await handle.createWritable();
  return {
    writable,
    file: {
      name: unique,
      handle,
      read: () => handle.getFile(),
      remove: () => dir.removeEntry(unique).catch(() => {}),
    },
  };
}

/** Deletes scratch folders left behind by tabs that are closed (or crashed). */
export async function cleanupTempFiles(): Promise<void> {
  if (!(await storageSupported())) return;
  let held = new Set<string>();
  try {
    const q = await navigator.locks?.query?.();
    held = new Set((q?.held ?? []).map((l) => l.name ?? '').filter((n) => n.startsWith(LOCK_PREFIX)).map((n) => n.slice(LOCK_PREFIX.length)));
  } catch {
    // Without lock info, only remove folders older than a day.
  }
  const now = Date.now();
  for (const entry of await listDirectory(['tmp'])) {
    if (entry.kind !== 'directory' || entry.name === SESSION || held.has(entry.name)) continue;
    const created = parseInt(entry.name.split('-')[0], 36);
    const age = isFinite(created) ? now - created : Infinity;
    if (held.size || age > 24 * 3600_000) await removeEntry(['tmp', entry.name]);
  }
}

/** Asks the browser not to evict our storage under pressure (granted silently in most browsers). */
export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (await navigator.storage?.persisted?.()) return true;
    return (await navigator.storage?.persist?.()) ?? false;
  } catch {
    return false;
  }
}

export async function storageEstimate(): Promise<{ usage: number; quota: number } | null> {
  try {
    const e = await navigator.storage?.estimate?.();
    return e ? { usage: e.usage ?? 0, quota: e.quota ?? 0 } : null;
  } catch {
    return null;
  }
}

/**
 * Local persistence in IndexedDB: projects (JSON) and their media files (Blobs), so a refresh or
 * a closed tab never loses work. Everything stays on this device.
 */
import type { ID, Project } from '../core/types';

const DB_NAME = 'quickcut';
const DB_VERSION = 1;
const MAX_STORED_FILE = 4 * 1024 * 1024 * 1024; // 4 GB per file

export interface ProjectSummary {
  id: ID;
  name: string;
  updatedAt: number;
  createdAt: number;
  clipCount: number;
  duration: number;
  width: number;
  height: number;
}

interface StoredFile {
  id: ID; // asset id
  projectId: ID;
  name: string;
  type: string;
  blob: Blob;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB not available'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('projects')) db.createObjectStore('projects', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('files')) {
        const s = db.createObjectStore('files', { keyPath: 'id' });
        s.createIndex('projectId', 'projectId');
      }
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  return openDB().then(
    (db) =>
      new Promise<T | undefined>((resolve, reject) => {
        const t = db.transaction(store, mode);
        const s = t.objectStore(store);
        const req = fn(s);
        let result: T | undefined;
        if (req) req.onsuccess = () => (result = req.result);
        t.oncomplete = () => resolve(result);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
      }),
  );
}

export async function saveProject(p: Project): Promise<void> {
  await tx('projects', 'readwrite', (s) => s.put(p));
  await setLastProjectId(p.id);
}

export async function loadProject(id: ID): Promise<Project | undefined> {
  return tx<Project>('projects', 'readonly', (s) => s.get(id));
}

export async function deleteProject(id: ID): Promise<void> {
  await tx('projects', 'readwrite', (s) => s.delete(id));
  const db = await openDB();
  await new Promise<void>((resolve, reject) => {
    const t = db.transaction('files', 'readwrite');
    const idx = t.objectStore('files').index('projectId');
    const req = idx.openCursor(IDBKeyRange.only(id));
    req.onsuccess = () => {
      const cur = req.result;
      if (cur) {
        cur.delete();
        cur.continue();
      }
    };
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}

export async function listProjects(): Promise<ProjectSummary[]> {
  const all = (await tx<Project[]>('projects', 'readonly', (s) => s.getAll())) ?? [];
  return all
    .map((p) => {
      let duration = 0;
      for (const id in p.clips) duration = Math.max(duration, p.clips[id].start + p.clips[id].duration);
      return {
        id: p.id,
        name: p.name,
        updatedAt: p.updatedAt,
        createdAt: p.createdAt,
        clipCount: Object.keys(p.clips).length,
        duration,
        width: p.width,
        height: p.height,
      };
    })
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function saveFile(projectId: ID, assetId: ID, file: Blob, name: string): Promise<boolean> {
  if (file.size > MAX_STORED_FILE) return false;
  try {
    const rec: StoredFile = { id: assetId, projectId, name, type: file.type, blob: file };
    await tx('files', 'readwrite', (s) => s.put(rec));
    return true;
  } catch (e) {
    console.warn('[persist] could not store media file', e);
    return false;
  }
}

export async function loadFile(assetId: ID): Promise<Blob | undefined> {
  const rec = await tx<StoredFile>('files', 'readonly', (s) => s.get(assetId));
  return rec?.blob;
}

export async function deleteFile(assetId: ID): Promise<void> {
  await tx('files', 'readwrite', (s) => s.delete(assetId));
}

export async function setLastProjectId(id: ID): Promise<void> {
  await tx('kv', 'readwrite', (s) => s.put(id, 'lastProject'));
}

export async function getLastProjectId(): Promise<ID | undefined> {
  return tx<ID>('kv', 'readonly', (s) => s.get('lastProject'));
}

export async function requestPersistentStorage(): Promise<void> {
  try {
    if (navigator.storage?.persist && !(await navigator.storage.persisted())) await navigator.storage.persist();
  } catch {
    /* ignore */
  }
}

export async function storageEstimate(): Promise<{ usage: number; quota: number } | null> {
  try {
    const e = await navigator.storage?.estimate?.();
    if (!e) return null;
    return { usage: e.usage ?? 0, quota: e.quota ?? 0 };
  } catch {
    return null;
  }
}

/**
 * What the mixer keeps in the browser (IndexedDB): the mixes, where each song's file lives (a file
 * or folder handle the browser can open again, never a copy of the file), and each song's
 * analysis, so a mix opens again in a moment.
 */
import type { Analysis, Project } from './engine/types';

const DB_NAME = 'framelumo-music-mixer';
const VERSION = 1;
const STORES = ['projects', 'files', 'folders', 'analysis', 'kv'] as const;
type Store = (typeof STORES)[number];

/** Where a song's file is: a handle to it (Chrome, Edge) and the folder it was added from, if any. */
export interface FileRecord {
  key: string;
  name: string;
  size: number;
  lastModified: number;
  handle?: FileSystemFileHandle;
  /** Id of the folder (in 'folders') it was found in. */
  folder?: string;
  /** Path inside that folder. */
  path?: string[];
}

export interface FolderRecord {
  id: string;
  name: string;
  handle: FileSystemDirectoryHandle;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('IndexedDB is not available.'));
    const req = indexedDB.open(DB_NAME, VERSION);
    req.onupgradeneeded = () => {
      for (const s of STORES) if (!req.result.objectStoreNames.contains(s)) req.result.createObjectStore(s);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('The mixer is open in another tab with an older version.'));
  });
  dbPromise.catch(() => (dbPromise = null));
  return dbPromise;
}

function run<T>(store: Store, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  return open().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(store, mode);
        const req = fn(tx.objectStore(store));
        tx.oncomplete = () => resolve(req.result as T);
        tx.onerror = () => reject(tx.error ?? req.error);
        tx.onabort = () => reject(tx.error ?? new Error('Saving was interrupted.'));
      }),
  );
}

const get = <T>(store: Store, key: string) => run<T | undefined>(store, 'readonly', (s) => s.get(key));
const put = (store: Store, key: string, value: unknown) => run<void>(store, 'readwrite', (s) => s.put(value, key));
const del = (store: Store, key: string) => run<void>(store, 'readwrite', (s) => s.delete(key));
const all = <T>(store: Store) => run<T[]>(store, 'readonly', (s) => s.getAll());

export const db = {
  project: (id: string) => get<Project>('projects', id),
  projects: () => all<Project>('projects'),
  saveProject: (p: Project) => put('projects', p.id, p),
  deleteProject: (id: string) => del('projects', id),

  file: (key: string) => get<FileRecord>('files', key),
  saveFile: (r: FileRecord) => put('files', r.key, r),

  folder: (id: string) => get<FolderRecord>('folders', id),
  folders: () => all<FolderRecord>('folders'),
  saveFolder: (r: FolderRecord) => put('folders', r.id, r),

  analysis: (key: string) => get<Analysis>('analysis', key),
  saveAnalysis: (key: string, a: Analysis) => put('analysis', key, a),

  get: <T>(key: string) => get<T>('kv', key),
  set: (key: string, value: unknown) => put('kv', key, value),
};

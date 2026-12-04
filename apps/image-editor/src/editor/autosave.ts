/**
 * Saves edits in this browser (IndexedDB) as you work, so a refresh, a crash or a closed tab never
 * loses them: the document, its pictures (the original files, not re-encoded copies) and a small
 * thumbnail. Only pictures that were actually edited are kept, the most recent first. Nothing
 * leaves the device.
 */
import { rememberSubject } from '../ai/subject';
import { decodeImage } from './actions';
import { assetFiles, assets, docAssets, getState, loadDoc, normalizeDoc, outputSize, restoreAsset, subscribe, type Doc, type EditorState } from './doc';
import { loadFontsFor } from './fonts';
import { canvasToBlob, previewBlob } from './render';

const DB_NAME = 'framelumo-image-editor';
const DB_VERSION = 1;
/** Saved edits kept; older ones are dropped. */
const MAX_EDITS = 12;
const SAVE_DELAY = 400;
const THUMB_DELAY = 1500;
const THUMB_SIDE = 360;

export interface SavedEdit {
  id: string;
  name: string;
  doc: Doc;
  createdAt: number;
  updatedAt: number;
  /** Export size, for the card. */
  width: number;
  height: number;
  thumb?: Blob;
}

export type EditSummary = Omit<SavedEdit, 'doc'>;

interface StoredFile {
  /** `${edit}/${asset}` */
  key: string;
  edit: string;
  asset: string;
  blob: Blob;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDB(): Promise<IDBDatabase> {
  dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('IndexedDB is not available'));
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('edits')) db.createObjectStore('edits', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('files')) db.createObjectStore('files', { keyPath: 'key' }).createIndex('edit', 'edit');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('The saved edits are open in an older tab.'));
  }).catch((e) => {
    dbPromise = null;
    throw e;
  });
  return dbPromise;
}

/** Runs `fn` in one transaction and resolves with the value of its last request when it commits. */
async function tx<T>(stores: string[], mode: IDBTransactionMode, fn: (t: IDBTransaction) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await openDB();
  return new Promise<T | undefined>((resolve, reject) => {
    const t = db.transaction(stores, mode);
    const req = fn(t);
    let result: T | undefined;
    if (req) req.onsuccess = () => (result = req.result);
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error ?? new Error('Saving was cancelled.'));
  });
}

const fileKeys = (t: IDBTransaction, edit: string): IDBRequest<IDBValidKey[]> => t.objectStore('files').index('edit').getAllKeys(IDBKeyRange.only(edit));

// ---------------------------------------------------------------------------
// Listing, opening and removing saved edits
// ---------------------------------------------------------------------------

export async function listEdits(): Promise<EditSummary[]> {
  const all = (await tx<SavedEdit[]>(['edits'], 'readonly', (t) => t.objectStore('edits').getAll())) ?? [];
  return all.map(({ doc: _doc, ...rest }) => rest).sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function deleteEdit(id: string): Promise<void> {
  await tx(['edits', 'files'], 'readwrite', (t) => {
    t.objectStore('edits').delete(id);
    const files = t.objectStore('files');
    const keys = fileKeys(t, id);
    keys.onsuccess = () => keys.result.forEach((k) => files.delete(k));
  });
  stored.delete(id);
  notify();
}

/** Opens a saved edit for editing (its undo history is not kept). */
export async function resumeEdit(id: string): Promise<void> {
  let edit: SavedEdit | undefined;
  let files: StoredFile[] = [];
  await tx(['edits', 'files'], 'readonly', (t) => {
    const e = t.objectStore('edits').get(id);
    e.onsuccess = () => (edit = e.result as SavedEdit | undefined);
    const f = t.objectStore('files').index('edit').getAll(IDBKeyRange.only(id));
    f.onsuccess = () => (files = f.result as StoredFile[]);
  });
  if (!edit) throw new Error('This edit is no longer saved.');
  const doc = normalizeDoc(edit.doc);
  const blobs = new Map(files.map((f) => [f.asset, f.blob]));
  const decoded: [string, ImageBitmap | HTMLCanvasElement, Blob][] = [];
  try {
    for (const asset of docAssets(doc)) {
      const blob = blobs.get(asset);
      if (!blob) throw new Error('A picture of this edit is missing, so it can’t be opened.');
      let { bitmap } = await decodeImage(blob);
      // The base picture must keep its size (a different graphics card may have scaled it differently).
      if (asset === doc.source && (bitmap.width !== doc.srcW || bitmap.height !== doc.srcH)) {
        const resized = await createImageBitmap(bitmap, { resizeWidth: doc.srcW, resizeHeight: doc.srcH, resizeQuality: 'high', premultiplyAlpha: 'none' });
        bitmap.close();
        bitmap = resized;
      }
      decoded.push([asset, bitmap, blob]);
    }
  } catch (e) {
    for (const [, img] of decoded) if ('close' in img) img.close();
    throw e;
  }
  for (const [asset, img, blob] of decoded) restoreAsset(asset, img, blob);
  stored.set(id, new Set(decoded.map(([a]) => a)));
  const subject = doc.masks.find((m) => m.kind === 'subject')?.asset ?? doc.cutout;
  if (subject) rememberSubject(doc.source, subject);
  saved = { edit: id, doc, name: edit.name };
  // Text is drawn with its own fonts from the first frame.
  await loadFontsFor(doc.layers);
  loadDoc(doc, edit.name, id);
}

// ---------------------------------------------------------------------------
// Saving as you work
// ---------------------------------------------------------------------------

export type SaveStatus = 'idle' | 'saving' | 'saved' | 'error' | 'off';

let status: SaveStatus = 'idle';
const statusListeners = new Set<() => void>();
export const getSaveStatus = () => status;
export function onSaveStatus(l: () => void): () => void {
  statusListeners.add(l);
  return () => statusListeners.delete(l);
}
function setStatus(s: SaveStatus) {
  if (s === status) return;
  status = s;
  statusListeners.forEach((l) => l());
}

/** Bumped when the list of saved edits changes. */
let editsVersion = 0;
const editsListeners = new Set<() => void>();
export const getEditsVersion = () => editsVersion;
export function onEditsChange(l: () => void): () => void {
  editsListeners.add(l);
  return () => editsListeners.delete(l);
}
function notify() {
  editsVersion++;
  editsListeners.forEach((l) => l());
}

/** The pictures already stored, by edit. */
const stored = new Map<string, Set<string>>();
/** What was saved last. */
let saved: { edit: string; doc: Doc; name: string } | null = null;
let saving: Promise<void> | null = null;
let again = false;
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let thumbTimer: ReturnType<typeof setTimeout> | undefined;

/** True when the open picture's edits are all saved in this browser. */
export function isSaved(s: EditorState = getState()): boolean {
  if (!s.doc) return true;
  if (!worthSaving(s)) return false;
  return status !== 'error' && status !== 'off' && saved?.edit === s.edit && saved.doc === s.doc && saved.name === s.name;
}

/** A picture is saved once it has been edited (or it is a saved edit opened again). */
export const worthSaving = (s: EditorState = getState()) => !!s.doc && (s.past.length > 0 || stored.has(s.edit));

async function toBlob(img: ImageBitmap | HTMLCanvasElement): Promise<Blob> {
  if (img instanceof HTMLCanvasElement) return canvasToBlob(img, 'image/png');
  const c = document.createElement('canvas');
  c.width = img.width;
  c.height = img.height;
  c.getContext('2d')!.drawImage(img, 0, 0);
  return canvasToBlob(c, 'image/png');
}

/** Pictures the document or its undo history uses, so undoing never needs a picture that was dropped. */
function usedAssets(s: EditorState): Set<string> {
  const used = new Set<string>();
  for (const d of [s.doc!, ...s.past, ...s.future]) for (const a of docAssets(d)) used.add(a);
  return used;
}

async function write(s: EditorState) {
  const doc = s.doc!;
  const edit = s.edit;
  const have = stored.get(edit) ?? new Set<string>();
  // Pictures first, then the document that needs them.
  const add: StoredFile[] = [];
  for (const asset of docAssets(doc)) {
    if (have.has(asset)) continue;
    const img = assets.get(asset);
    if (!img) continue;
    const blob = assetFiles.get(asset) ?? (await toBlob(img));
    add.push({ key: `${edit}/${asset}`, edit, asset, blob });
  }
  const used = usedAssets(s);
  const drop = [...have].filter((a) => !used.has(a));
  const now = Date.now();
  const size = outputSize(doc);
  let dropped: string[] = [];
  await tx(['edits', 'files'], 'readwrite', (t) => {
    const files = t.objectStore('files');
    for (const f of add) files.put(f);
    for (const a of drop) files.delete(`${edit}/${a}`);
    const edits = t.objectStore('edits');
    const prev = edits.get(edit);
    prev.onsuccess = () => {
      const old = prev.result as SavedEdit | undefined;
      const rec: SavedEdit = { id: edit, name: s.name, doc, createdAt: old?.createdAt ?? now, updatedAt: now, width: size.w, height: size.h, thumb: old?.thumb };
      edits.put(rec);
      if (old) return;
      // A new edit: make room by dropping the oldest ones.
      const all = edits.getAll();
      all.onsuccess = () => {
        const list = (all.result as SavedEdit[]).filter((e) => e.id !== edit).sort((a, b) => b.updatedAt - a.updatedAt);
        dropped = list.slice(MAX_EDITS - 1).map((e) => e.id);
        for (const id of dropped) {
          edits.delete(id);
          const keys = fileKeys(t, id);
          keys.onsuccess = () => keys.result.forEach((k) => files.delete(k));
        }
      };
    };
  });
  for (const id of dropped) stored.delete(id);
  for (const f of add) have.add(f.asset);
  for (const a of drop) have.delete(a);
  const isNew = !stored.has(edit);
  stored.set(edit, have);
  saved = { edit, doc, name: s.name };
  if (isNew) notify();
}

async function writeThumb(edit: string, doc: Doc) {
  const thumb = await previewBlob(doc, THUMB_SIDE);
  await tx(['edits'], 'readwrite', (t) => {
    const edits = t.objectStore('edits');
    const req = edits.get(edit);
    req.onsuccess = () => {
      const rec = req.result as SavedEdit | undefined;
      // Only if the edit was not removed meanwhile.
      if (rec) edits.put({ ...rec, thumb });
    };
  });
}

/** Saves now (if anything changed), e.g. when the page is being hidden. */
export function flush(): Promise<void> {
  clearTimeout(saveTimer);
  const s = getState();
  if (!worthSaving(s) || status === 'off') return Promise.resolve();
  if (saved?.edit === s.edit && saved.doc === s.doc && saved.name === s.name) return saving ?? Promise.resolve();
  if (saving) {
    again = true;
    return saving;
  }
  setStatus('saving');
  saving = write(s)
    .then(
      () => {
        setStatus('saved');
        clearTimeout(thumbTimer);
        thumbTimer = setTimeout(() => {
          const now = getState();
          if (now.doc && now.edit === s.edit)
            writeThumb(now.edit, now.doc).then(notify, (e) => console.warn('[editor] thumbnail', e));
        }, THUMB_DELAY);
      },
      (e) => {
        console.warn('[editor] autosave failed', e);
        setStatus(typeof indexedDB === 'undefined' ? 'off' : 'error');
      },
    )
    .finally(() => {
      saving = null;
      if (again) {
        again = false;
        void flush();
      }
    });
  return saving;
}

let started = false;

/** Starts saving the open picture as it is edited. */
export function startAutosave() {
  if (started) return;
  started = true;
  subscribe(() => {
    const s = getState();
    if (!worthSaving(s)) return;
    if (saved?.edit === s.edit && saved.doc === s.doc && saved.name === s.name) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => void flush(), SAVE_DELAY);
  });
  const hide = () => void flush();
  addEventListener('pagehide', hide);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && hide());
}

/** Saves until the open picture is fully saved (before it is replaced or closed). */
export async function saveNow(): Promise<boolean> {
  for (let i = 0; i < 4; i++) {
    await flush();
    if (isSaved() || status === 'error' || status === 'off') break;
  }
  return isSaved();
}

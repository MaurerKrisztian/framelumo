/**
 * Files and whole folders in: page-wide drag and drop (folders keep their structure), paste, and
 * the folder picker. And files out: writing into a folder the user picks (Chrome, Edge).
 */
import { useEffect, useRef, useState } from 'react';

/** A file (or an empty folder) with its path relative to what was dropped or picked. */
export interface PickedItem {
  path: string;
  file: File | null;
}

// FileSystemEntry types, which TypeScript's DOM library only partly declares.
interface FsEntry {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  fullPath: string;
}
interface FsFileEntry extends FsEntry {
  file(ok: (f: File) => void, fail: (e: unknown) => void): void;
}
interface FsDirEntry extends FsEntry {
  createReader(): { readEntries(ok: (entries: FsEntry[]) => void, fail: (e: unknown) => void): void };
}

async function readEntry(entry: FsEntry, out: PickedItem[]): Promise<void> {
  const path = entry.fullPath.replace(/^\/+/, '');
  if (entry.isFile) {
    const file = await new Promise<File>((ok, fail) => (entry as FsFileEntry).file(ok, fail));
    out.push({ path: path || file.name, file });
    return;
  }
  if (!entry.isDirectory) return;
  const reader = (entry as FsDirEntry).createReader();
  const children: FsEntry[] = [];
  // readEntries returns at most 100 at a time: call until it returns none.
  for (;;) {
    const batch = await new Promise<FsEntry[]>((ok, fail) => reader.readEntries(ok, fail));
    if (!batch.length) break;
    children.push(...batch);
  }
  if (!children.length) out.push({ path, file: null });
  for (const c of children) await readEntry(c, out);
}

/** The files and folders in a drop or paste, folders included (read recursively). */
async function itemsFromTransfer(dt: DataTransfer): Promise<PickedItem[]> {
  // Entries must be taken while the event is being handled; reading them can happen later.
  const entries: FsEntry[] = [];
  const loose: File[] = [];
  for (const item of [...dt.items]) {
    if (item.kind !== 'file') continue;
    const entry = (item as DataTransferItem & { webkitGetAsEntry?(): FsEntry | null }).webkitGetAsEntry?.();
    if (entry) entries.push(entry);
    else {
      const f = item.getAsFile();
      if (f) loose.push(f);
    }
  }
  const out: PickedItem[] = loose.map((file) => ({ path: file.name, file }));
  for (const e of entries) await readEntry(e, out);
  return out;
}

const hasFiles = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');

/**
 * Lets the user drop files and folders anywhere on the page, or paste files. Returns true while
 * something is dragged over the page.
 */
export function useItemDrop(onItems: (items: PickedItem[]) => void): boolean {
  const [over, setOver] = useState(false);
  const cb = useRef(onItems);
  cb.current = onItems;
  useEffect(() => {
    let depth = 0;
    const deliver = (p: Promise<PickedItem[]>) =>
      void p.then(
        (items) => items.length && cb.current(items),
        (e) => console.warn('[zip] could not read the dropped files', e),
      );
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth++;
      setOver(true);
    };
    const overFn = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (!depth) setOver(false);
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e) || !e.dataTransfer) return;
      e.preventDefault();
      depth = 0;
      setOver(false);
      deliver(itemsFromTransfer(e.dataTransfer));
    };
    const paste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, [contenteditable="true"]')) return;
      const files = [...(e.clipboardData?.files ?? [])];
      if (!files.length) return;
      e.preventDefault();
      deliver(Promise.resolve(files.map((file) => ({ path: file.name, file }))));
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragover', overFn);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    document.addEventListener('paste', paste);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragover', overFn);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
      document.removeEventListener('paste', paste);
    };
  }, []);
  return over;
}

/** Opens the system folder picker; every file comes with its path inside the folder. */
export function pickFolder(): Promise<PickedItem[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    (input as HTMLInputElement & { webkitdirectory: boolean }).webkitdirectory = true;
    input.addEventListener('change', () => resolve([...(input.files ?? [])].map((file) => ({ path: file.webkitRelativePath || file.name, file }))), { once: true });
    input.addEventListener('cancel', () => resolve([]), { once: true });
    input.click();
  });
}

type DirectoryPicker = (opts?: { mode?: 'read' | 'readwrite'; id?: string; startIn?: string }) => Promise<FileSystemDirectoryHandle>;

/** True when files can be written straight into a folder the user picks (Chrome, Edge, Opera). */
export const canWriteFolders = (): boolean => typeof window !== 'undefined' && typeof (window as unknown as { showDirectoryPicker?: DirectoryPicker }).showDirectoryPicker === 'function';

/** Asks for a folder to extract into. Null when the user cancels. */
export async function pickTargetFolder(): Promise<FileSystemDirectoryHandle | null> {
  const picker = (window as unknown as { showDirectoryPicker?: DirectoryPicker }).showDirectoryPicker;
  if (!picker) return null;
  try {
    return await picker({ mode: 'readwrite', id: 'framelumo-unzip', startIn: 'downloads' });
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') return null;
    throw e;
  }
}

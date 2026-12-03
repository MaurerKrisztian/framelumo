/**
 * The open files, shared by every PDF tool: open a PDF in Merge, switch to Compress or Sign, and it
 * is still there. Results can be sent to the next tool the same way ("Continue with").
 */
import { useSyncExternalStore } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { dropThumbnails, NeedsPassword, openPdf, pageSizes } from '../lib/pdfjs';
import type { ImageInput, ImagePageOptions } from '../engine/images';
import { jpegOrientation } from '../engine/exif';
import type { Source } from '../engine/protocol';

export interface Size {
  width: number;
  height: number;
}

interface ItemBase {
  id: string;
  file: File;
  name: string;
}

export interface PdfItem extends ItemBase {
  kind: 'pdf';
  status: 'opening' | 'ready' | 'locked' | 'error';
  error?: string;
  /** The last password tried was wrong. */
  wrongPassword?: boolean;
  password?: string;
  pdf?: PDFDocumentProxy;
  pages: number;
  /** Page sizes as shown, in points. */
  sizes: Size[];
  /** Has a password or limits on printing, copying or changes. */
  protected: boolean;
}

export interface ImageItem extends ItemBase {
  kind: 'image';
  status: 'ready' | 'error';
  error?: string;
  pages: 1;
  /** Pixel size, turned upright. */
  width: number;
  height: number;
  /** Object URL for previews. */
  url: string;
  sizes: Size[];
}

export type WorkItem = PdfItem | ImageItem;

let items: WorkItem[] = [];
let activeId: string | null = null;
const listeners = new Set<() => void>();

function emit() {
  items = [...items];
  for (const l of listeners) l();
}

function update(id: string, patch: Partial<PdfItem> | Partial<ImageItem>) {
  const i = items.findIndex((x) => x.id === id);
  if (i < 0) return;
  items[i] = { ...items[i], ...patch } as WorkItem;
  emit();
}

const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

export const isPdfFile = (f: File) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
export const isImageFile = (f: File) => f.type.startsWith('image/') || /\.(jpe?g|png|webp|gif|bmp|avif|heic|heif|tiff?)$/i.test(f.name);

async function openItem(id: string, password?: string) {
  const item = items.find((x) => x.id === id);
  if (!item || item.kind !== 'pdf') return;
  update(id, { status: 'opening', error: undefined });
  try {
    const pdf = await openPdf(new Uint8Array(await item.file.arrayBuffer()), password);
    if (!items.some((x) => x.id === id)) {
      void pdf.loadingTask.destroy();
      return;
    }
    const [sizes, perms] = await Promise.all([pageSizes(pdf), pdf.getPermissions().catch(() => null)]);
    update(id, { status: 'ready', pdf, pages: pdf.numPages, sizes, password, wrongPassword: false, protected: !!password || !!perms });
  } catch (e) {
    if (e instanceof NeedsPassword) update(id, { status: 'locked', wrongPassword: e.wrong, error: undefined });
    else update(id, { status: 'error', error: (e as Error).message });
  }
}

async function openImage(id: string) {
  const item = items.find((x) => x.id === id);
  if (!item || item.kind !== 'image') return;
  try {
    const bmp = await createImageBitmap(item.file, { imageOrientation: 'from-image' });
    const width = bmp.width;
    const height = bmp.height;
    bmp.close();
    update(id, { width, height, sizes: [{ width: width * 0.75, height: height * 0.75 }] });
  } catch {
    update(id, { status: 'error', error: 'This picture could not be read.' });
  }
}

export const workspace = {
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  get items() {
    return items;
  },
  get active(): WorkItem | null {
    return items.find((x) => x.id === activeId) ?? items.find((x) => x.kind === 'pdf') ?? items[0] ?? null;
  },
  setActive(id: string) {
    activeId = id;
    emit();
  },
  /** Opens files (PDFs and pictures; anything else is ignored). Returns the new items. */
  add(files: File[], opts: { replace?: boolean } = {}): WorkItem[] {
    if (opts.replace) this.clear();
    const added: WorkItem[] = [];
    for (const file of files) {
      if (isPdfFile(file)) {
        added.push({ id: newId(), kind: 'pdf', file, name: file.name, status: 'opening', pages: 0, sizes: [], protected: false });
      } else if (isImageFile(file)) {
        added.push({ id: newId(), kind: 'image', file, name: file.name, status: 'ready', pages: 1, width: 0, height: 0, url: URL.createObjectURL(file), sizes: [{ width: 612, height: 792 }] });
      }
    }
    if (!added.length) return [];
    items = [...items, ...added];
    if (opts.replace || !activeId) activeId = added.find((x) => x.kind === 'pdf')?.id ?? added[0].id;
    emit();
    for (const a of added) void (a.kind === 'pdf' ? openItem(a.id) : openImage(a.id));
    return added;
  },
  /** Tries a password on a locked PDF. */
  unlock(id: string, password: string) {
    return openItem(id, password);
  },
  remove(id: string) {
    const item = items.find((x) => x.id === id);
    if (!item) return;
    release(item);
    items = items.filter((x) => x.id !== id);
    if (activeId === id) activeId = null;
    emit();
  },
  move(from: number, to: number) {
    if (from === to || from < 0 || to < 0 || from >= items.length || to >= items.length) return;
    const next = [...items];
    const [x] = next.splice(from, 1);
    next.splice(to, 0, x);
    items = next;
    emit();
  },
  reorder(ids: string[]) {
    const byId = new Map(items.map((x) => [x.id, x]));
    const next = ids.map((id) => byId.get(id)).filter((x): x is WorkItem => !!x);
    items = [...next, ...items.filter((x) => !ids.includes(x.id))];
    emit();
  },
  clear() {
    for (const x of items) release(x);
    items = [];
    activeId = null;
    emit();
  },
  /** Waits until a PDF is opened (or failed / locked). */
  async ready(id: string): Promise<WorkItem | null> {
    for (;;) {
      const item = items.find((x) => x.id === id);
      if (!item) return null;
      if (item.kind === 'image' ? item.width > 0 || item.status === 'error' : item.status !== 'opening') return item;
      await new Promise<void>((r) => {
        const off = this.subscribe(() => {
          off();
          r();
        });
      });
    }
  },
};

function release(x: WorkItem) {
  if (x.kind === 'pdf' && x.pdf) {
    dropThumbnails(x.pdf);
    void x.pdf.loadingTask.destroy();
  }
  if (x.kind === 'image') URL.revokeObjectURL(x.url);
}

export function useWorkspace(): WorkItem[] {
  return useSyncExternalStore(workspace.subscribe, () => items);
}

/** The PDF a single-file tool works on, or null. */
export function useActivePdf(): PdfItem | null {
  const list = useWorkspace();
  const a = list.find((x) => x.id === activeId);
  if (a?.kind === 'pdf') return a;
  return list.find((x): x is PdfItem => x.kind === 'pdf') ?? null;
}

/** A PDF item as a worker source (fresh bytes each time). */
export async function pdfSource(item: PdfItem): Promise<Source> {
  return { pdf: new Uint8Array(await item.file.arrayBuffer()), password: item.password };
}

const DIRECT = new Set(['image/jpeg', 'image/png']);

/**
 * A picture as JPEG or PNG bytes for the worker (other formats are converted here). With `upright`,
 * a photo whose camera says to turn it is turned here (for tools that draw pictures as stored).
 */
export async function imageInput(file: Blob & { name?: string }, opts: { upright?: boolean } = {}): Promise<ImageInput> {
  const type = file.type === 'image/jpg' ? 'image/jpeg' : file.type;
  if (DIRECT.has(type)) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    // Make sure the bytes are what the name says (a PNG named .jpg happens).
    const isPng = bytes[0] === 0x89 && bytes[1] === 0x50;
    const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8;
    if (isPng || (isJpeg && (!opts.upright || jpegOrientation(bytes) === 1))) return { bytes, type: isPng ? 'image/png' : 'image/jpeg' };
  }
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => {
    throw new Error(`"${file.name ?? 'This picture'}" can't be read as a picture in this browser.`);
  });
  const canvas = document.createElement('canvas');
  canvas.width = bmp.width;
  canvas.height = bmp.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  // Keep transparency (PNG) only when the picture has some.
  const px = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  let alpha = false;
  for (let i = 3; i < px.length; i += 4 * 7) {
    if (px[i] < 250) {
      alpha = true;
      break;
    }
  }
  const type2 = alpha ? 'image/png' : 'image/jpeg';
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('The picture could not be converted.'))), type2, 0.92));
  return { bytes: new Uint8Array(await blob.arrayBuffer()), type: type2 };
}

/** A picture item as a worker source: a page on its own. */
export async function imageSource(item: ImageItem, layout: ImagePageOptions): Promise<Source> {
  return { image: await imageInput(item.file), layout };
}

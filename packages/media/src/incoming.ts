/**
 * Files that arrive in a tool from outside its own file picker:
 *
 * - hand-offs from another Framelumo tool (`#handoff=<id>`, see handoff.ts),
 * - files shared from another app through the system share sheet (installed app, Android): the
 *   service worker stores them in Cache Storage and opens the tool with `#share=<id>`,
 * - files opened with the installed app from the desktop ("Open with…", the manifest's
 *   `file_handlers`), delivered through `window.launchQueue`.
 *
 * Call `listenForIncomingFiles` once at startup (or use `useIncomingFiles` from @framelumo/ui).
 */
import { receiveHandoff, SHARE_CACHE } from './handoff';

export interface IncomingFiles {
  files: File[];
  /** Hint from the sending tool, e.g. "discord". */
  intent?: string;
  /** Slug of the tool that sent the files, when known. */
  from?: string;
  source: 'handoff' | 'share' | 'launch';
}

type Listener = (incoming: IncomingFiles) => void;

const listeners = new Set<Listener>();
let queued: IncomingFiles[] = [];
let initial: Promise<void> | null = null;

/** Gives files to the newest listener, or keeps them until one subscribes. */
function deliver(incoming: IncomingFiles) {
  if (!incoming.files.length) return;
  const last = [...listeners].pop();
  if (last) last(incoming);
  else queued.push(incoming);
}

/** Reads files the service worker stored for a `#share=<id>` URL, then deletes them. */
export async function receiveShared(): Promise<IncomingFiles | null> {
  const m = /[#&]share=([a-z0-9]+)/i.exec(window.location.hash);
  if (!m) return null;
  history.replaceState(null, '', window.location.pathname + window.location.search);
  if (typeof caches === 'undefined') return null;
  const cache = await caches.open(SHARE_CACHE);
  const marker = `/__share/${m[1]}/`;
  const requests = (await cache.keys()).filter((r) => new URL(r.url).pathname.includes(marker));
  requests.sort((a, b) => a.url.localeCompare(b.url, undefined, { numeric: true }));
  const files: File[] = [];
  for (const req of requests) {
    const res = await cache.match(req);
    if (!res) continue;
    const blob = await res.blob();
    const name = decodeURIComponent(res.headers.get('x-file-name') ?? '') || 'shared-file';
    files.push(new File([blob], name, { type: res.headers.get('content-type') || blob.type, lastModified: Date.now() }));
    await cache.delete(req);
  }
  return files.length ? { files, source: 'share' } : null;
}

interface LaunchParams {
  files?: FileSystemFileHandle[];
}

function listenToLaunchQueue() {
  const queue = (window as unknown as { launchQueue?: { setConsumer(cb: (p: LaunchParams) => void): void } }).launchQueue;
  if (!queue?.setConsumer) return;
  queue.setConsumer((params) => {
    const handles = params.files ?? [];
    if (!handles.length) return;
    void Promise.all(handles.map((h) => h.getFile().catch(() => null))).then((files) =>
      deliver({ files: files.filter((f): f is File => !!f), source: 'launch' }),
    );
  });
}

/**
 * Calls `onFiles` with every batch of files that arrives from outside the tool: now (hand-off or
 * share in the URL) or later (files opened with the installed app while it is running).
 * Returns a function that stops listening. Safe to call more than once (React strict mode).
 */
export function listenForIncomingFiles(onFiles: Listener): () => void {
  listeners.add(onFiles);
  if (queued.length) {
    const pending = queued;
    queued = [];
    pending.forEach((p) => onFiles(p));
  }
  if (!initial && typeof window !== 'undefined') {
    initial = (async () => {
      const handoff = await receiveHandoff().catch(() => null);
      if (handoff) deliver({ files: [handoff.file], intent: handoff.intent, from: handoff.from, source: 'handoff' });
      const shared = await receiveShared().catch(() => null);
      if (shared) deliver(shared);
    })();
    listenToLaunchQueue();
  }
  return () => {
    listeners.delete(onFiles);
  };
}

/** Resolves once files passed in the URL (hand-offs and shares) have been delivered, if there were any. */
export function incomingChecked(): Promise<void> {
  return initial ?? Promise.resolve();
}

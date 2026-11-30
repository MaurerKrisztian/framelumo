/**
 * Passing a file from one Framelumo tool to another ("Compress for Discord", "Add subtitles",
 * "Edit in Video Editor"…) without uploading anything.
 *
 * All tools are served from the same origin, so they share the Origin Private File System: the
 * sender writes the file to OPFS and opens the other tool with `#handoff=<id>`; the receiver reads it
 * from there. Hand-offs are deleted after a day. In development every app runs on its own port (a
 * different origin), so this only works in the assembled site (`pnpm build && pnpm preview`).
 */
import { getDirectory, listDirectory, readFileAt, readJson, removeEntry, storageSupported, writeBlob, writeJson } from './storage';
import { safeFilename } from './format';

/** URL folders of the tools that can receive files. */
export type ToolSlug = 'video-editor' | 'video-compressor' | 'subtitle-generator' | 'screen-recorder';

export interface HandoffMeta {
  name: string;
  type: string;
  /** Optional hint for the receiving tool, e.g. a preset id like "discord". */
  intent?: string;
  from?: string;
  createdAt: number;
  /** Set when the file is read from elsewhere in OPFS instead of a copy in the hand-off folder. */
  path?: string[];
}

export interface ReceivedFile {
  file: File;
  intent?: string;
  from?: string;
}

const DIR = 'handoff';
const MAX_AGE = 24 * 3600_000;

export const handoffSupported = storageSupported;

/** Relative URL of a tool, e.g. "../video-editor/". */
export function toolUrl(slug: ToolSlug): string {
  return `../${slug}/`;
}

/**
 * Stores `file` for another tool and opens it there. With `newTab`, the tab is opened right away
 * (inside the click, so pop-up blockers allow it) and pointed at the tool once the file is stored.
 * `path` hands over a file that already lives in OPFS (e.g. a saved recording) without copying it.
 */
export async function sendToTool(
  slug: ToolSlug,
  file: File,
  opts: { intent?: string; from?: string; newTab?: boolean; path?: string[] } = {},
): Promise<void> {
  const tab = opts.newTab ? window.open('', '_blank') : null;
  try {
    if (!(await storageSupported())) throw new Error('This browser cannot pass files between tools. Download the file and open it in the other tool.');
    const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    const name = safeFilename(file.name, 'media');
    if (!opts.path) await writeBlob([DIR, id, name], file);
    const meta: HandoffMeta = { name, type: file.type, intent: opts.intent, from: opts.from, createdAt: Date.now(), path: opts.path };
    await writeJson([DIR, id, 'meta.json'], meta);
    const url = new URL(`${toolUrl(slug)}#handoff=${id}`, window.location.href).href;
    if (tab) {
      tab.opener = null;
      tab.location.href = url;
    } else if (opts.newTab) window.open(url, '_blank', 'noopener');
    else window.location.assign(url);
  } catch (e) {
    tab?.close();
    throw e;
  }
}

/**
 * Picks up a file sent to this tool (from the `#handoff=` part of the URL) and removes the hash.
 * The stored copy stays until it expires, because the returned File reads from it.
 */
export async function receiveHandoff(): Promise<ReceivedFile | null> {
  const m = /[#&]handoff=([a-z0-9]+)/i.exec(window.location.hash);
  if (!m) return null;
  const id = m[1];
  history.replaceState(null, '', window.location.pathname + window.location.search);
  if (!(await storageSupported())) return null;
  const meta = await readJson<HandoffMeta>([DIR, id, 'meta.json']);
  if (!meta) return null;
  const stored = await readFileAt(meta.path ?? [DIR, id, meta.name]);
  if (!stored) return null;
  const file = new File([stored], meta.name, { type: meta.type || stored.type, lastModified: stored.lastModified });
  return { file, intent: meta.intent, from: meta.from };
}

/** Deletes hand-offs older than a day. Call once at startup. */
export async function cleanupHandoffs(): Promise<void> {
  if (!(await storageSupported())) return;
  const now = Date.now();
  for (const entry of await listDirectory([DIR])) {
    if (entry.kind !== 'directory') continue;
    const meta = await readJson<HandoffMeta>([DIR, entry.name, 'meta.json']);
    if (!meta || now - meta.createdAt > MAX_AGE) await removeEntry([DIR, entry.name]);
  }
  // Make sure the folder exists so listing it later is cheap.
  await getDirectory([DIR]).catch(() => {});
}

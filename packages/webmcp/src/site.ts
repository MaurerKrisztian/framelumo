/**
 * WebMCP tools every Framelumo page shares: the list of tools on the site, My files (the library
 * all tools share), and opening another tool, optionally with a file. Plus helpers the tools use to
 * take files from agents (a My files key or a URL) and to hand results back.
 *
 * Apps import this module only when the browser has WebMCP (see `registerSiteToolsWhenAvailable`
 * in @framelumo/ui, or a dynamic import), so it adds nothing to their first load.
 */
import { downloadFile } from '@framelumo/media/download';
import { safeFilename } from '@framelumo/media/format';
import { sendToTool } from '@framelumo/media/handoff';
import { libraryFile, listLibrary, removeLibraryItem, saveToLibrary, type LibraryItem } from '@framelumo/media/library';
import { siteUrl } from '@framelumo/media/site';
import { fileKind, toolTitle, type MediaKind, type ToolSlug } from '@framelumo/media/tools';
import { DIRECTORY, SHARED_TOOL_NAMES } from './directory';
import { defineTool, jsonResult, registerTools, ToolError, type AnyTool, type JsonSchema } from './index';

export { fileInputProperties } from './index';

// ---------------------------------------------------------------------------
// The site's tools, described for agents
// ---------------------------------------------------------------------------

export { DIRECTORY, SHARED_TOOL_NAMES, type DirectoryEntry } from './directory';

// ---------------------------------------------------------------------------
// Files from agents, results back to them
// ---------------------------------------------------------------------------

/** A My files item as agents see it. */
export function describeItem(item: LibraryItem) {
  return {
    key: item.key,
    name: item.name,
    kind: item.kind,
    type: item.type,
    size_bytes: item.size,
    created: new Date(item.createdAt).toISOString(),
    ...(item.from ? { made_with: toolTitle(item.from) ?? item.from } : {}),
    ...(item.duration ? { duration_seconds: Math.round(item.duration * 100) / 100 } : {}),
    ...(item.width && item.height ? { width: item.width, height: item.height } : {}),
    ...(item.pages ? { pages: item.pages } : {}),
    ...(item.temporary ? { temporary: true } : {}),
  };
}

/** Finds a My files item by key (or, failing that, by exact or case-insensitive name). */
export async function findLibraryItem(ref: string): Promise<LibraryItem> {
  const items = await listLibrary();
  const want = ref.trim();
  const found = items.find((i) => i.key === want) ?? items.find((i) => i.name === want) ?? items.find((i) => i.name.toLowerCase() === want.toLowerCase());
  if (!found) throw new ToolError(`There is no "${ref}" in My files. Call list_my_files to see the keys of the files that are there.`);
  return found;
}

function nameFromUrl(url: string, type: string): string {
  try {
    const u = new URL(url);
    if (u.protocol !== 'data:') {
      const last = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() ?? '');
      if (last && /\.[a-z0-9]{2,5}$/i.test(last)) return safeFilename(last);
    }
  } catch {
    /* fall through */
  }
  const ext = type.split('/')[1]?.split(/[+;]/)[0]?.replace('jpeg', 'jpg').replace('mpeg', 'mp3') || 'bin';
  return `download.${ext}`;
}

/** Downloads a URL (https: or data:) into a File. */
export async function fetchFile(url: string, signal?: AbortSignal): Promise<File> {
  if (!/^(https?|data|blob):/i.test(url.trim())) throw new ToolError('The url must start with https:, http:, data: or blob:.');
  let res: Response;
  try {
    res = await fetch(url.trim(), { signal });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new ToolError(`Could not download ${url.slice(0, 120)}: the site doesn't allow downloads from other pages (CORS) or is unreachable. Ask the user to save the file and open it here, or to add it to My files.`);
  }
  if (!res.ok) throw new ToolError(`Could not download ${url.slice(0, 120)} (HTTP ${res.status}).`);
  const blob = await res.blob();
  const type = blob.type || res.headers.get('content-type') || '';
  return new File([blob], nameFromUrl(url, type), { type, lastModified: Date.now() });
}

/**
 * The file a tool should open, from `{ file }` (a My files key) or `{ url }`. Checks that it is
 * one of `kinds` (video, audio, image, pdf).
 */
export async function resolveFileInput(input: { file?: unknown; url?: unknown }, kinds: MediaKind[], signal?: AbortSignal): Promise<File> {
  let file: File;
  if (typeof input.file === 'string' && input.file.trim()) file = await libraryFile(await findLibraryItem(input.file));
  else if (typeof input.url === 'string' && input.url.trim()) file = await fetchFile(input.url, signal);
  else throw new ToolError('Give a file: "file" (a key from list_my_files) or "url".');
  const kind = fileKind(file);
  if (kinds.length && (!kind || !kinds.includes(kind))) {
    throw new ToolError(`"${file.name}" is ${kind ? `a ${kind} file` : 'not a media file'}; this tool takes ${kinds.join(' or ')}.`);
  }
  return file;
}

/** Saves a result to My files (and downloads it when asked). Returns what to tell the agent. */
export async function saveOutput(file: File, opts: { from: ToolSlug; download?: boolean }) {
  const item = await saveToLibrary(file, { from: opts.from });
  if (opts.download) downloadFile(file, file.name);
  return { saved_to_my_files: describeItem(item), downloaded: !!opts.download };
}

/** Input properties for tools that produce a file. */
export const OUTPUT_PROPERTIES: Record<string, JsonSchema> = {
  download: { type: 'boolean', description: 'Also download the result to the user\'s device (default false; it is always saved to My files).' },
};

// ---------------------------------------------------------------------------
// The shared tools
// ---------------------------------------------------------------------------

const KINDS = ['video', 'audio', 'image', 'pdf'];

function sharedTools(current: string): AnyTool[] {
  const slugs = DIRECTORY.map((d) => d.slug);
  return [
    defineTool({
      name: 'list_framelumo_tools',
      title: 'List Framelumo tools',
      description:
        'Lists the tools of Framelumo, a site of free media and PDF tools that run in the browser (nothing is uploaded): what each does, which files it opens, and the WebMCP tools its page offers. Use open_framelumo_tool to go to one. All tools share My files.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
      execute: () =>
        jsonResult({
          current_page: current || 'home',
          tools: DIRECTORY.map((d) => ({ tool: d.slug, title: d.title, does: d.does, opens: d.accepts, url: siteUrl(`${d.slug}/`), webmcp_tools: d.tools, ...(d.slug === current ? { current: true } : {}) })),
          shared_tools_on_every_page: SHARED_TOOL_NAMES,
        }),
    }),
    defineTool<{ tool: string; file?: string }>({
      name: 'open_framelumo_tool',
      title: 'Open a Framelumo tool',
      description:
        'Navigates this tab to another Framelumo tool, optionally opening a file from My files in it (e.g. open a recording in the video compressor). The page reloads, so its tools change: list them again afterwards.',
      inputSchema: {
        type: 'object',
        properties: {
          tool: { type: 'string', enum: slugs, description: 'Which tool to open.' },
          file: { type: 'string', description: 'Optional: key of a My files item to open there.' },
        },
        required: ['tool'],
      },
      execute: async ({ tool, file }) => {
        const entry = DIRECTORY.find((d) => d.slug === tool)!;
        if (file) {
          const item = await findLibraryItem(file);
          if (item.kind && entry.accepts.length && !entry.accepts.includes(item.kind)) throw new ToolError(`${entry.title} doesn't open ${item.kind} files.`);
          const data = await libraryFile(item);
          // Navigate after the result has been delivered.
          setTimeout(() => void sendToTool(tool as ToolSlug, data, { from: current || undefined, path: item.path }), 60);
          return `Opening "${item.name}" in ${entry.title}. The page is reloading; its own tools will be available once it has loaded.`;
        }
        setTimeout(() => window.location.assign(siteUrl(`${tool}/`)), 60);
        return `Opening ${entry.title}. The page is reloading; its own tools will be available once it has loaded.`;
      },
    }),
    defineTool<{ kind?: MediaKind; search?: string; limit?: number }>({
      name: 'list_my_files',
      title: 'List My files',
      description:
        'Lists the files kept in "My files", the on-device library every Framelumo tool shares (results saved from tools, screen recordings, files passed between tools), newest first. Use a file\'s "key" to open it in a tool.',
      inputSchema: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: KINDS, description: 'Only this kind of file.' },
          search: { type: 'string', description: 'Only files whose name contains this text.' },
          limit: { type: 'integer', minimum: 1, maximum: 500, description: 'At most this many (default 50).' },
        },
      },
      annotations: { readOnlyHint: true },
      execute: async ({ kind, search, limit = 50 }) => {
        const q = search?.trim().toLowerCase();
        const items = (await listLibrary()).filter((i) => (!kind || i.kind === kind) && (!q || i.name.toLowerCase().includes(q)));
        return jsonResult({ count: items.length, files: items.slice(0, limit).map(describeItem) });
      },
    }),
    defineTool<{ url: string; name?: string }>({
      name: 'save_url_to_my_files',
      title: 'Save a URL to My files',
      description: 'Downloads a video, audio, image or PDF from a URL (https: or data:) into My files, so any tool can open it. The site must allow downloads from other pages (CORS).',
      inputSchema: {
        type: 'object',
        properties: {
          url: { type: 'string', minLength: 1, description: 'Where to download the file from.' },
          name: { type: 'string', description: 'File name to keep it under (with extension).' },
        },
        required: ['url'],
      },
      execute: async ({ url, name }, { signal }) => {
        const file = await fetchFile(url, signal);
        if (!fileKind(file)) throw new ToolError(`That URL returned "${file.type || 'unknown data'}", not a video, audio, image or PDF.`);
        const item = await saveToLibrary(file, { name: name?.trim() || file.name });
        return jsonResult({ saved: describeItem(item) }, `Saved "${item.name}" to My files.`);
      },
    }),
    defineTool<{ file: string }>({
      name: 'download_my_file',
      title: 'Download a file',
      description: "Downloads a file from My files to the user's device (their Downloads folder).",
      inputSchema: { type: 'object', properties: { file: { type: 'string', minLength: 1, description: 'Key of the My files item.' } }, required: ['file'] },
      execute: async ({ file }) => {
        const item = await findLibraryItem(file);
        const data = await libraryFile(item);
        downloadFile(data, data.name);
        return `Downloading "${data.name}".`;
      },
    }),
    defineTool<{ file: string }>({
      name: 'delete_my_file',
      title: 'Delete a file',
      description: 'Deletes a file from My files for good. Only do this when the user asked for it.',
      inputSchema: { type: 'object', properties: { file: { type: 'string', minLength: 1, description: 'Key of the My files item.' } }, required: ['file'] },
      annotations: { consequentialHint: true },
      execute: async ({ file }) => {
        const item = await findLibraryItem(file);
        await removeLibraryItem(item);
        return `Deleted "${item.name}" from My files.`;
      },
    }),
  ];
}

/** Registers the shared tools for the page of `current` (a tool slug, or "" for the home page). */
export function registerSiteTools(current: string): () => void {
  return registerTools(sharedTools(current));
}

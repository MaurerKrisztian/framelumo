/** Zip & Unzip tools for AI agents (WebMCP): the same archive engine as the page, shown on the page. */
import { defineTool, jsonResult, ToolError, type AnyTool } from '@framelumo/webmcp';
import type { ArchiveState } from './ArchivePanel';
import { archives, ArchiveError, type Progress } from './client';
import { defaultArchiveName, levelFor, makeArchive, savingText } from './CreatePanel';
import type { PickedItem } from './folders';
import { CREATE_FORMATS, LEVELS, type CreateFormat, type Level, type ZipEncryption } from './formats';
import type { CreateResult } from './protocol';
import { groupItems, uniquePaths } from './tree';

const site = () => import('@framelumo/webmcp/site');

export interface ZipDeps {
  state: () => { mode: 'create' | 'open'; items: PickedItem[]; archive: ArchiveState | null; result: CreateResult | null };
  addItems: (items: PickedItem[]) => void;
  clearItems: () => void;
  setResult: (r: CreateResult | null) => void;
  setCreating: (r: { id: number; progress: Progress } | null) => void;
  open: (file: File, password?: string | null) => Promise<ArchiveState>;
  setWork: (w: { id: number; progress: Progress } | null) => void;
}

const MAX_LISTED = 300;
const MAX_EXTRACT = 100;

function describeArchive(a: ArchiveState) {
  const files = a.info?.entries.filter((e) => !e.dir) ?? [];
  return {
    name: a.file.name,
    size_bytes: a.file.size,
    ...(a.info
      ? {
          format: a.info.label,
          files: files.length,
          unpacked_bytes: files.reduce((n, e) => n + Math.max(0, e.size), 0),
          password_protected: a.info.encrypted,
          entries: files.slice(0, MAX_LISTED).map((e) => ({ path: e.path, size_bytes: e.size, ...(e.encrypted ? { encrypted: true } : {}) })),
          ...(files.length > MAX_LISTED ? { more_entries: files.length - MAX_LISTED } : {}),
        }
      : {}),
    status: a.phase.kind === 'password' ? 'needs_password' : a.phase.kind === 'error' ? `error: ${a.phase.message}` : a.phase.kind,
  };
}

export function zipTools(d: ZipDeps): AnyTool[] {
  return [
    defineTool<{ files?: string[]; urls?: string[]; format?: CreateFormat; level?: Level; password?: string; zip_encryption?: ZipEncryption; hide_file_names?: boolean; name?: string; keep_page_files?: boolean; download?: boolean }>({
      name: 'zip_create_archive',
      title: 'Make an archive',
      description:
        'Puts files (My files keys or URLs) into one archive: ZIP (opens everywhere), 7Z (smallest), TAR.GZ, TAR.XZ, TAR.BZ2, TAR, or GZ (a single file). ZIP and 7Z can be protected with a password (AES-256). The archive is saved to My files. Photos and videos are already compressed, so they shrink little.',
      inputSchema: {
        type: 'object',
        properties: {
          files: { type: 'array', items: { type: 'string' }, description: 'My files keys of the files to include.' },
          urls: { type: 'array', items: { type: 'string' }, description: 'URLs of files to include.' },
          format: { type: 'string', enum: Object.keys(CREATE_FORMATS), description: 'Default zip.' },
          level: { type: 'string', enum: Object.keys(LEVELS), description: 'Compression: store (none), fast, normal (default) or best.' },
          password: { type: 'string', description: 'Protect a ZIP or 7Z with this password. Tell the user the password; it is not stored.' },
          zip_encryption: { type: 'string', enum: ['aes', 'zipcrypto'], description: 'ZIP only: aes (strong, default) or zipcrypto (weak but opens in Windows Explorer).' },
          hide_file_names: { type: 'boolean', description: '7Z only: encrypt the file names too (default true).' },
          name: { type: 'string', description: 'File name without the extension.' },
          keep_page_files: { type: 'boolean', description: 'Also include the files the user already added on the page (default false).' },
          download: { type: 'boolean', description: 'Also download the archive to the user\'s device.' },
        },
      },
      execute: async (a, { signal }) => {
        const { resolveFileInput, saveOutput } = await site();
        const inputs = [...(a.files ?? []).map((file) => ({ file })), ...(a.urls ?? []).map((url) => ({ url }))];
        const added: PickedItem[] = [];
        for (const i of inputs) {
          const file = await resolveFileInput(i, [], signal);
          added.push({ path: file.name, file });
        }
        // Show on the page what goes in (names that collide get " (2)", as on the page).
        const before = a.keep_page_files ? d.state().items : [];
        const items = [...before, ...uniquePaths(before, added)];
        if (!a.keep_page_files) d.clearItems();
        if (added.length) d.addItems(added);
        if (!items.some((i) => i.file)) throw new ToolError('Give files to put in the archive: "files" (My files keys) or "urls".');
        const format = a.format ?? 'zip';
        const info = CREATE_FORMATS[format];
        if (info.single && items.filter((i) => i.file).length !== 1) throw new ToolError('GZ holds a single file; use tar.gz for several.');
        if (a.password && !info.password) throw new ToolError(`${info.label} can't have a password; use zip or 7z.`);
        let id = 0;
        d.setResult(null);
        try {
          const result = await makeArchive(
            items,
            {
              format,
              level: levelFor(format, a.level ?? 'normal'),
              password: a.password || null,
              zipEncryption: a.zip_encryption ?? 'aes',
              encryptNames: a.hide_file_names ?? true,
              name: (a.name?.trim() || defaultArchiveName(items)).replace(/[\\/:*?"<>|]+/g, '-'),
            },
            (jobId) => {
              id = jobId;
              d.setCreating({ id, progress: { fraction: 0, label: 'Starting…' } });
            },
            (progress) => d.setCreating({ id, progress }),
          );
          d.setResult(result);
          const saved = await saveOutput(result.file, { from: 'zip', download: a.download });
          return jsonResult({ archive: { name: result.file.name, size_bytes: result.file.size, files: result.files, input_bytes: result.inputBytes, note: savingText(result) }, ...saved }, `Made ${result.file.name} (${result.files} files).`);
        } catch (e) {
          if ((e as ArchiveError).code === 'canceled') throw new ToolError('The user stopped it.');
          throw new ToolError((e as Error).message);
        } finally {
          d.setCreating(null);
        }
      },
    }),
    defineTool<{ file?: string; url?: string; password?: string }>({
      name: 'zip_open_archive',
      title: 'Open an archive',
      description: 'Opens an archive (ZIP, RAR, 7Z, TAR, TAR.GZ, GZ, XZ, BZ2, ZST, ISO, CAB…) from My files or a URL on the page and lists what is inside. Then use zip_extract to take files out.',
      inputSchema: {
        type: 'object',
        properties: {
          file: { type: 'string', description: 'My files key of the archive.' },
          url: { type: 'string', description: 'URL of the archive.' },
          password: { type: 'string', description: 'Password, if the archive is locked.' },
        },
      },
      annotations: { untrustedContentHint: true },
      execute: async (a, { signal }) => {
        const { resolveFileInput } = await site();
        const file = await resolveFileInput(a, [], signal);
        const s = await d.open(file, a.password ?? null);
        if (s.phase.kind === 'password') throw new ToolError(a.password ? 'The password is wrong.' : 'This archive is locked: give its "password".');
        if (s.phase.kind === 'error') throw new ToolError(s.phase.message);
        return jsonResult(describeArchive(s));
      },
    }),
    defineTool<{ paths?: string[]; password?: string; download?: boolean }>({
      name: 'zip_extract',
      title: 'Extract files',
      description: `Takes files out of the archive open on the page (see zip_open_archive) and saves them to My files, so other tools can use them. Give "paths" from the list, or nothing for every file (at most ${MAX_EXTRACT}).`,
      inputSchema: {
        type: 'object',
        properties: {
          paths: { type: 'array', items: { type: 'string' }, description: 'Paths of the files inside the archive.' },
          password: { type: 'string', description: 'Password for protected files.' },
          download: { type: 'boolean', description: 'Also download them to the user\'s device.' },
        },
      },
      execute: async (a) => {
        const s = d.state().archive;
        if (!s?.info) throw new ToolError('No archive is open. Use zip_open_archive first.');
        const all = s.info.entries.filter((e) => !e.dir).map((e) => e.path);
        const paths = a.paths?.length ? a.paths : all;
        const unknown = paths.filter((p) => !all.includes(p));
        if (unknown.length) throw new ToolError(`Not in the archive: ${unknown.slice(0, 5).join(', ')}. Use the paths zip_open_archive listed.`);
        if (paths.length > MAX_EXTRACT) throw new ToolError(`That is ${paths.length} files; extract at most ${MAX_EXTRACT} at a time.`);
        const { saveOutput } = await site();
        const files: { path: string; file: File }[] = [];
        let id = 0;
        const job = archives.extract(paths, { password: a.password ?? s.password, onProgress: (progress) => d.setWork({ id, progress }), onFile: (path, file) => void files.push({ path, file }) });
        id = job.id;
        try {
          await job.promise;
        } catch (e) {
          if ((e as ArchiveError).code === 'password') throw new ToolError(a.password ? 'The password is wrong.' : 'These files are protected: give the "password".');
          throw new ToolError((e as Error).message);
        } finally {
          d.setWork(null);
        }
        const saved = [];
        for (const f of files) saved.push({ path: f.path, ...(await saveOutput(f.file, { from: 'zip', download: a.download })).saved_to_my_files });
        return jsonResult({ extracted: saved }, `Extracted ${saved.length} file(s) to My files.`);
      },
    }),
    defineTool({
      name: 'zip_get_state',
      title: 'Zip & Unzip status',
      description: 'What is on the page: files waiting to be put in an archive, the last archive made, and the archive open for extracting.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      execute: () => {
        const s = d.state();
        return jsonResult({
          mode: s.mode,
          files_to_compress: groupItems(s.items).map((g) => ({ name: g.name, folder: g.dir, files: g.files, size_bytes: g.size })),
          ...(s.result ? { last_archive: { name: s.result.file.name, size_bytes: s.result.file.size } } : {}),
          ...(s.archive ? { open_archive: describeArchive(s.archive) } : {}),
        });
      },
    }),
  ];
}

/// <reference lib="webworker" />
/**
 * The archive engine, off the main thread.
 *
 * - ZIP is made and read with zip.js: streamed to and from disk (the Origin Private File System),
 *   so archives of many gigabytes work, with AES-256 or ZipCrypto passwords.
 * - TAR, TAR.GZ and GZ use a small TAR writer/reader and the browser's own gzip streams.
 * - Everything else (7Z, RAR, XZ, BZ2, ZST, ISO, CAB…) goes through 7-Zip compiled to WebAssembly,
 *   loaded only when needed. It works in memory, so those archives have a size limit.
 *
 * One archive is open at a time; files given to the page are on disk when they are large.
 */
import { BlobReader, BlobWriter, configure, ERR_ENCRYPTED, ERR_INVALID_PASSWORD, ERR_UNSUPPORTED_COMPRESSION, ZipReader, ZipWriter, type Entry as ZipEntry, type FileEntry } from '@zip.js/zip.js';
import sevenZipWasmUrl from '7z-wasm/7zz.wasm?url';
import type { SevenZipModule } from '7z-wasm';
import { createTempFile, storageSupported, type TempFile } from '@framelumo/media/storage';
import { CREATE_FORMATS, detectArchive, IN_MEMORY_LIMIT, isCompressedAlready, mimeFor, type Level } from './formats';
import type { ArchiveInfo, CreateItem, CreateOptions, CreateResult, Entry, ErrorCode, Request, Response } from './protocol';
import { gzipName, looksLikeTar, readTar, tarStream, type TarEntry, type TarInput } from './tar';

// zip.js runs right here: this is already a worker.
configure({ useWebWorkers: false });

const scope = self as unknown as DedicatedWorkerGlobalScope;
const post = (m: Response) => scope.postMessage(m);

// The DOM typings don't line up CompressionStream with Uint8Array streams; they are the same thing.
const gzip = (): TransformStream<Uint8Array, Uint8Array> => new CompressionStream('gzip') as unknown as TransformStream<Uint8Array, Uint8Array>;
const gunzipStream = (): TransformStream<Uint8Array, Uint8Array> => new DecompressionStream('gzip') as unknown as TransformStream<Uint8Array, Uint8Array>;

/** Progress, at most every 80 ms per job (zip.js reports every few kilobytes). */
const lastProgress = new Map<number, { at: number; label: string }>();
function progress(id: number, fraction: number | null, label: string) {
  const now = performance.now();
  const last = lastProgress.get(id);
  if (last && last.label === label && now - last.at < 80 && fraction !== 1) return;
  lastProgress.set(id, { at: now, label });
  post({ id, type: 'progress', fraction: fraction === null ? null : Math.max(0, Math.min(1, fraction)), label });
}

class Failure extends Error {
  constructor(
    message: string,
    readonly code: ErrorCode = 'other',
  ) {
    super(message);
  }
}

const canceled = () => new Failure('Canceled.', 'canceled');
const passwordNeeded = (wrong: boolean) => new Failure(wrong ? 'That password isn’t right.' : 'This archive is protected with a password.', 'password');

// ---------------------------------------------------------------------------
// Scratch files
// ---------------------------------------------------------------------------

/** Results larger than this go to disk instead of memory (when the browser has on-device storage). */
const DISK_THRESHOLD = 32 * 1024 * 1024;

/** Temp files of the open archive (extracted files) and of the last archive made. */
let archiveTemps: TempFile[] = [];
let createdTemp: TempFile | null = null;

async function diskWriter(name: string, temps: TempFile[]): Promise<{ writable: FileSystemWritableFileStream; read: () => Promise<File> } | null> {
  if (!(await storageSupported())) return null;
  try {
    const { file, writable } = await createTempFile(name.replace(/[^\w.-]+/g, '_').slice(-60));
    temps.push(file);
    return { writable, read: () => file.read() };
  } catch {
    return null;
  }
}

const releaseAll = (temps: TempFile[]) => Promise.all(temps.splice(0).map((t) => t.remove()));

// ---------------------------------------------------------------------------
// 7-Zip (WebAssembly)
// ---------------------------------------------------------------------------

let sevenZip: Promise<SevenZipModule> | null = null;
let output: number[] = [];
let onPercent: ((p: number) => void) | null = null;
let recent = '';

function onByte(c: number) {
  output.push(c);
  // Progress (-bsp1) prints "  42%" followed by backspaces: watch for the % sign.
  if (onPercent) {
    if (c === 37) {
      const m = /(\d{1,3})$/.exec(recent);
      if (m) onPercent(Math.min(100, Number(m[1])) / 100);
      recent = '';
    } else recent = (recent + String.fromCharCode(c)).slice(-8);
  }
}

function load7z(): Promise<SevenZipModule> {
  sevenZip ??= import('7z-wasm').then(({ default: SevenZip }) =>
    SevenZip({
      locateFile: () => sevenZipWasmUrl,
      stdout: onByte,
      stderr: onByte,
      stdin: () => null,
      print: () => {},
      printErr: () => {},
    } as never),
  );
  return sevenZip;
}

const utf8 = new TextDecoder();

/** Runs a 7-Zip command; returns its exit code and everything it printed. */
function run7z(z: SevenZipModule, args: string[], progress?: (p: number) => void): { code: number; text: string } {
  output = [];
  recent = '';
  onPercent = progress ?? null;
  let code: number;
  try {
    code = z.callMain(args) as unknown as number;
  } finally {
    onPercent = null;
  }
  const text = utf8.decode(new Uint8Array(output));
  output = [];
  return { code: typeof code === 'number' ? code : 0, text };
}

/** 7-Zip's error for this run, in words for people. */
function sevenZipError(text: string, hadPassword: boolean): Failure {
  if (/Wrong password|Cannot open encrypted archive/i.test(text)) return passwordNeeded(hadPassword);
  if (/Can ?not open (the )?file as archive|Is not archive/i.test(text)) return new Failure('This file isn’t an archive that can be opened here, or it is damaged.', 'unsupported');
  if (/Unexpected end of (archive|data)|Missing volume|There are some data after the end/i.test(text)) return new Failure('The archive is incomplete or damaged (for split archives, the other parts are needed too).');
  if (/Data Error|CRC Failed|Headers Error/i.test(text)) return new Failure('The archive is damaged: some data doesn’t check out.');
  if (/out of memory|Can't allocate required memory|ENOMEM/i.test(text)) return new Failure('The archive is too large to process in the browser’s memory.');
  const line = text.split('\n').find((l) => /ERROR/i.test(l));
  return new Failure(line ? line.replace(/^.*?ERROR:\s*/i, '').trim() : '7-Zip couldn’t process this archive.');
}

function rmrf(z: SevenZipModule, path: string) {
  const fs = z.FS as unknown as { analyzePath(p: string): { exists: boolean }; stat(p: string): { mode: number }; isDir(m: number): boolean; readdir(p: string): string[]; rmdir(p: string): void; unlink(p: string): void };
  if (!fs.analyzePath(path).exists) return;
  if (fs.isDir(fs.stat(path).mode)) {
    for (const n of fs.readdir(path)) if (n !== '.' && n !== '..') rmrf(z, `${path}/${n}`);
    fs.rmdir(path);
  } else fs.unlink(path);
}

/** Files under a MEMFS folder, as [relative path, absolute path]. */
function walk(z: SevenZipModule, root: string, prefix = ''): [string, string][] {
  const out: [string, string][] = [];
  for (const n of z.FS.readdir(root)) {
    if (n === '.' || n === '..') continue;
    const abs = `${root}/${n}`;
    const rel = prefix ? `${prefix}/${n}` : n;
    if (z.FS.isDir(z.FS.stat(abs).mode)) out.push(...walk(z, abs, rel));
    else out.push([rel, abs]);
  }
  return out;
}

const SINGLE_STREAM = new Set(['xz', 'bzip2', 'zstd', 'gzip', 'lzma', 'z', 'lzma86', 'lz4', 'brotli']);

/** Parses `7zz l -slt` output: the archive's properties and its entries. */
function parseListing(text: string): { type: string; props: Record<string, string>; items: Record<string, string>[] } {
  const parseBlock = (b: string) => {
    const o: Record<string, string> = {};
    for (const line of b.split('\n')) {
      const i = line.indexOf(' = ');
      if (i > 0) o[line.slice(0, i).trim()] = line.slice(i + 3);
    }
    return o;
  };
  const split = text.indexOf('\n----------\n');
  const head = split >= 0 ? text.slice(0, split) : text;
  const body = split >= 0 ? text.slice(split + 12) : '';
  const headBlock = head.slice(head.lastIndexOf('\n--\n') + 4);
  const props = parseBlock(headBlock);
  const items = body
    .split(/\n\n+/)
    .map(parseBlock)
    .filter((o) => 'Path' in o || 'Size' in o);
  return { type: (props.Type ?? '').toLowerCase(), props, items };
}

function parseDate(s: string | undefined): number | null {
  if (!s) return null;
  const m = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)/.exec(s);
  if (!m) return null;
  const t = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
  return isFinite(t) ? t : null;
}

// ---------------------------------------------------------------------------
// The open archive
// ---------------------------------------------------------------------------

type Opened =
  | { kind: 'zip'; file: File; info: ArchiveInfo; reader: ZipReader<Blob>; entries: Map<string, FileEntry> }
  | { kind: 'tar'; file: File; info: ArchiveInfo; blob: Blob; entries: Map<string, TarEntry> }
  | { kind: 'single'; file: File; info: ArchiveInfo; blob: Blob; path: string }
  | { kind: '7z'; file: File; info: ArchiveInfo; mount: string; password: string | null };

let current: Opened | null = null;

async function closeCurrent() {
  const c = current;
  current = null;
  if (!c) return;
  if (c.kind === 'zip') await c.reader.close().catch(() => {});
  if (c.kind === '7z' && sevenZip) {
    const z = await sevenZip;
    try {
      z.FS.unmount(c.mount);
      z.FS.rmdir(c.mount);
    } catch {
      /* already gone */
    }
  }
  await releaseAll(archiveTemps);
}

function zipEntryOf(e: ZipEntry): Entry {
  return {
    path: e.filename.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, ''),
    dir: e.directory,
    size: e.uncompressedSize,
    packed: e.compressedSize,
    mtime: e.lastModDate instanceof Date && isFinite(e.lastModDate.getTime()) ? e.lastModDate.getTime() : null,
    encrypted: !!e.encrypted,
  };
}

async function openZip(file: File, label: string): Promise<Opened> {
  const reader = new ZipReader(new BlobReader(file), { useWebWorkers: false });
  const list = await reader.getEntries();
  const entries = new Map<string, FileEntry>();
  const out: Entry[] = [];
  for (const e of list) {
    const entry = zipEntryOf(e);
    if (!entry.path) continue;
    out.push(entry);
    if (!e.directory) entries.set(entry.path, e as FileEntry);
  }
  return { kind: 'zip', file, reader, entries, info: { name: file.name, size: file.size, label, reader: 'zip', entries: out, encrypted: out.some((e) => e.encrypted), password: null } };
}

async function openTar(file: File, blob: Blob, label: string, id: number): Promise<Opened> {
  const list = await readTar(blob, { signal: signals.get(id), onProgress: (p) => progress(id, p, 'Reading the list of files…') });
  const entries = new Map(list.filter((e) => !e.dir).map((e) => [e.path, e]));
  const out: Entry[] = list.map((e) => ({ path: e.path, dir: e.dir, size: e.size, packed: null, mtime: e.mtime, encrypted: false }));
  return { kind: 'tar', file, blob, entries, info: { name: file.name, size: file.size, label, reader: 'tar', entries: out, encrypted: false, password: null } };
}

/** Decompresses a gzip stream to disk (or memory). */
async function gunzip(file: Blob, id: number): Promise<Blob> {
  let read = 0;
  const counted = file.stream().pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, c) {
        read += chunk.length;
        progress(id, read / file.size, 'Decompressing…');
        c.enqueue(chunk);
      },
    }),
  );
  const out = counted.pipeThrough(gunzipStream());
  const disk = await diskWriter('unpacked.bin', archiveTemps);
  if (disk) {
    await out.pipeTo(disk.writable, { signal: signals.get(id) });
    return disk.read();
  }
  return new Response(out).blob();
}

async function open7z(file: File, password: string | null, id: number): Promise<Opened> {
  progress(id, null, 'Starting 7-Zip…');
  const z = await load7z();
  const mount = `/a${id}`;
  z.FS.mkdir(mount);
  (z.FS as unknown as { mount(type: unknown, opts: unknown, at: string): void }).mount(z.WORKERFS, { files: [file] }, mount);
  const archivePath = `${mount}/${file.name}`;
  try {
    progress(id, null, 'Reading the list of files…');
    const { code, text } = run7z(z, ['l', '-slt', '-sccUTF-8', `-p${password ?? '-'}`, '--', archivePath]);
    if (code !== 0 && !/----------/.test(text)) throw sevenZipError(text, !!password);
    const listing = parseListing(text);
    const labelFromType: Record<string, string> = { '7z': '7Z', rar: 'RAR', rar5: 'RAR', xz: 'XZ', bzip2: 'BZ2', zstd: 'ZST', gzip: 'GZ', zip: 'ZIP', tar: 'TAR', iso: 'ISO', cab: 'CAB', wim: 'WIM', lzma: 'LZMA', z: 'Z', udf: 'ISO', dmg: 'DMG', cpio: 'CPIO', rpm: 'RPM', ar: 'AR', lzh: 'LZH', arj: 'ARJ', xar: 'XAR', hfs: 'HFS', apfs: 'APFS', vhd: 'VHD', vhdx: 'VHDX', squashfs: 'SquashFS', nsis: 'NSIS' };
    const detected = detectArchive(file.name, new Uint8Array(await file.slice(0, 33000).arrayBuffer()));
    let label = labelFromType[listing.type] ?? (listing.type ? listing.type.toUpperCase() : detected.label);
    const encryptedList = !!password && /^\+/.test(listing.props.Encrypted ?? '');

    // A single compressed stream: name the file inside after the archive, and open a TAR in it directly.
    if (SINGLE_STREAM.has(listing.type)) {
      const innerName =
        listing.items[0]?.Path && !listing.items[0].Path.startsWith('/') ? listing.items[0].Path : file.name.replace(/\.(t)(xz|bz2?|zst|gz|lz)$/i, '.tar').replace(/\.(xz|bz2|zst|gz|lzma|z|lz4|br)$/i, '');
      const size = Number(listing.items[0]?.Size || -1);
      if (/\.tar$/i.test(innerName) && (size < 0 || size < IN_MEMORY_LIMIT)) {
        progress(id, 0, 'Decompressing…');
        rmrf(z, '/x');
        const r = run7z(z, ['x', '-y', '-o/x', '-bso0', '-bsp1', '-sccUTF-8', '--', archivePath], (p) => progress(id, p, 'Decompressing…'));
        if (r.code !== 0) throw sevenZipError(r.text, !!password);
        const files = walk(z, '/x');
        if (files.length === 1) {
          const data = z.FS.readFile(files[0][1]) as Uint8Array<ArrayBuffer>;
          rmrf(z, '/x');
          const tar = new Blob([data]);
          if (looksLikeTar(new Uint8Array(await tar.slice(0, 512).arrayBuffer()))) {
            z.FS.unmount(mount);
            z.FS.rmdir(mount);
            return openTar(file, tar, `TAR.${label}`, id);
          }
          const single: Opened = { kind: 'single', file, blob: tar, path: innerName, info: { name: file.name, size: file.size, label, reader: '7z', entries: [{ path: innerName, dir: false, size: tar.size, packed: file.size, mtime: file.lastModified, encrypted: false }], encrypted: false, password: null } };
          z.FS.unmount(mount);
          z.FS.rmdir(mount);
          return single;
        }
        rmrf(z, '/x');
      }
      label = label === 'GZ' && /\.tar$/i.test(innerName) ? 'TAR.GZ' : label;
      return {
        kind: '7z',
        file,
        mount,
        password,
        info: { name: file.name, size: file.size, label, reader: '7z', entries: [{ path: innerName, dir: false, size: size >= 0 ? size : -1, packed: file.size, mtime: parseDate(listing.items[0]?.Modified) ?? file.lastModified, encrypted: false }], encrypted: false, password: null },
      };
    }

    const entries: Entry[] = [];
    for (const it of listing.items) {
      const path = (it.Path ?? '').replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
      if (!path) continue;
      const dir = it.Folder === '+' || /^D/.test(it.Attributes ?? '');
      const size = it.Size === undefined || it.Size === '' ? -1 : Number(it.Size);
      const packed = it['Packed Size'] ? Number(it['Packed Size']) : null;
      entries.push({ path, dir, size: dir ? 0 : size, packed, mtime: parseDate(it.Modified), encrypted: it.Encrypted === '+' });
    }
    return { kind: '7z', file, mount, password, info: { name: file.name, size: file.size, label, reader: '7z', entries, encrypted: encryptedList || entries.some((e) => e.encrypted), password: encryptedList ? password : null } };
  } catch (e) {
    try {
      z.FS.unmount(mount);
      z.FS.rmdir(mount);
    } catch {
      /* not mounted */
    }
    throw e;
  }
}

async function open(file: File, password: string | null, id: number): Promise<ArchiveInfo> {
  await closeCurrent();
  const head = new Uint8Array(await file.slice(0, 33000).arrayBuffer());
  const detected = detectArchive(file.name, head);
  let opened: Opened | null = null;
  if (detected.reader === 'zip') {
    try {
      opened = await openZip(file, detected.label);
    } catch (e) {
      console.warn('[zip] zip.js could not read this ZIP, trying 7-Zip', e);
    }
  } else if (detected.reader === 'tar') {
    opened = await openTar(file, file, 'TAR', id);
  } else if (detected.reader === 'gzip') {
    try {
      const unpacked = await gunzip(file, id);
      const inner = new Uint8Array(await unpacked.slice(0, 512).arrayBuffer());
      if (looksLikeTar(inner)) opened = await openTar(file, unpacked, 'TAR.GZ', id);
      else {
        const name = gzipName(head) ?? (file.name.replace(/\.tgz$/i, '.tar').replace(/\.gz$/i, '') || 'file');
        opened = { kind: 'single', file, blob: unpacked, path: name, info: { name: file.name, size: file.size, label: 'GZ', reader: 'gzip', entries: [{ path: name, dir: false, size: unpacked.size, packed: file.size, mtime: file.lastModified, encrypted: false }], encrypted: false, password: null } };
      }
    } catch (e) {
      if (signals.get(id)?.aborted) throw canceled();
      console.warn('[zip] gzip stream failed, trying 7-Zip', e);
      await releaseAll(archiveTemps);
    }
  }
  opened ??= await open7z(file, password, id);
  current = opened;
  return opened.info;
}

// ---------------------------------------------------------------------------
// Extracting
// ---------------------------------------------------------------------------

/** Makes a path safe to write into a real folder: no "..", no absolute paths, no forbidden characters. */
function safeSegments(path: string): string[] {
  return path
    .split('/')
    .filter((s) => s && s !== '.' && s !== '..')
    .map((s) => s.replace(/[<>:"\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '_') || '_');
}

/** Writes one file into a folder the user picked. `write` must leave the stream open. */
async function writeInto(root: FileSystemDirectoryHandle, path: string, write: (w: FileSystemWritableFileStream) => Promise<void>) {
  const parts = safeSegments(path);
  if (!parts.length) return;
  let dir = root;
  for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p, { create: true });
  const handle = await dir.getFileHandle(parts[parts.length - 1], { create: true });
  const w = await handle.createWritable();
  try {
    await write(w);
    await w.close();
  } catch (e) {
    await w.abort().catch(() => {});
    throw e;
  }
}

const baseName = (path: string) => path.split('/').pop() || 'file';

/** zip.js's errors, in words for people. */
function zipFailure(e: unknown, hadPassword: boolean): Failure | null {
  const msg = (e as Error)?.message ?? '';
  if (msg === ERR_ENCRYPTED || (msg === ERR_INVALID_PASSWORD && !hadPassword)) return passwordNeeded(false);
  if (msg === ERR_INVALID_PASSWORD) return passwordNeeded(true);
  if ((e as Error)?.name === 'AbortError') return canceled();
  return null;
}

interface ExtractJob {
  id: number;
  paths: string[] | null;
  password: string | null;
  to: FileSystemDirectoryHandle | null;
  /** Called with each extracted file instead of posting it to the page. */
  collect?: (path: string, file: File) => void;
}

async function extract(job: ExtractJob): Promise<number> {
  const c = current;
  if (!c) throw new Failure('Open an archive first.');
  const signal = signals.get(job.id);
  const want = job.paths ? new Set(job.paths) : null;
  const deliver = async (path: string, file: File) => {
    if (job.collect) job.collect(path, file);
    else if (job.to) await writeInto(job.to, path, (w) => file.stream().pipeTo(w, { preventClose: true }));
    else post({ id: job.id, type: 'file', path, file });
  };
  const files = c.info.entries.filter((e) => !e.dir && (!want || want.has(e.path)));
  const total = files.reduce((n, e) => n + Math.max(0, e.size), 0) || 1;
  let done = 0;
  let count = 0;

  if (c.kind === 'zip') {
    try {
      for (const e of files) {
        if (signal?.aborted) throw canceled();
        const entry = c.entries.get(e.path);
        if (!entry) continue;
        progress(job.id, done / total, `Extracting ${baseName(e.path)}…`);
        const options = { password: job.password ?? undefined, signal, onprogress: async (p: number) => void progress(job.id, (done + p) / total, `Extracting ${baseName(e.path)}…`) };
        const type = mimeFor(e.path);
        if (job.to && !job.collect) {
          await writeInto(job.to, e.path, (w) => entry.getData(w, { ...options, preventClose: true }).then(() => {}));
        } else {
          const disk = e.size > DISK_THRESHOLD ? await diskWriter(baseName(e.path), archiveTemps) : null;
          let data: Blob;
          if (disk) {
            await entry.getData(disk.writable, options);
            data = await disk.read();
          } else data = await entry.getData(new BlobWriter(type), options);
          await deliver(e.path, new File([data], baseName(e.path), { type, lastModified: e.mtime ?? Date.now() }));
        }
        done += Math.max(0, e.size);
        count++;
      }
      return count;
    } catch (e) {
      const f = zipFailure(e, !!job.password);
      if (f) throw f;
      if ((e as Error)?.message === ERR_UNSUPPORTED_COMPRESSION) {
        // Deflate64, BZip2, LZMA, XZ, Zstandard or PPMd inside a ZIP: 7-Zip reads them all.
        console.warn('[zip] compression method not supported by zip.js, switching to 7-Zip');
        await c.reader.close().catch(() => {});
        current = await open7z(c.file, job.password, job.id);
        current.info = { ...current.info, label: c.info.label };
        return extract(job);
      }
      throw e;
    }
  }

  if (c.kind === 'tar' || c.kind === 'single') {
    for (const e of files) {
      if (signal?.aborted) throw canceled();
      const slice = c.kind === 'single' ? c.blob : (() => {
        const t = c.entries.get(e.path);
        return t ? c.blob.slice(t.offset, t.offset + t.size) : null;
      })();
      if (!slice) continue;
      progress(job.id, done / total, `Extracting ${baseName(e.path)}…`);
      await deliver(e.path, new File([slice], baseName(e.path), { type: mimeFor(e.path), lastModified: e.mtime ?? Date.now() }));
      done += Math.max(0, e.size);
      count++;
    }
    return count;
  }

  // 7-Zip: extract into memory, then hand the files over one by one (freeing memory as we go).
  const z = await load7z();
  const known = files.reduce((n, e) => n + Math.max(0, e.size), 0);
  if (known > IN_MEMORY_LIMIT) throw new Failure(`That is ${(known / 1e9).toFixed(1)} GB unpacked, more than the browser can hold in memory for this format. Extract fewer files at a time.`);
  const archivePath = `${c.mount}/${c.file.name}`;
  rmrf(z, '/x');
  progress(job.id, 0, 'Extracting…');
  const pw = job.password ?? c.password;
  const args = ['x', '-y', '-o/x', '-bso0', '-bsp1', '-sccUTF-8', '-spd', `-p${pw ?? '-'}`, '--', archivePath];
  // Ask for the files by name (no wildcards) unless it's everything.
  if (want && files.length < c.info.entries.filter((e) => !e.dir).length) args.push(...files.map((e) => e.path));
  const r = run7z(z, args, (p) => progress(job.id, p * 0.9, 'Extracting…'));
  const extracted = walk(z, '/x');
  if (r.code !== 0 && (r.code > 1 || !extracted.length)) {
    rmrf(z, '/x');
    throw sevenZipError(r.text, !!pw);
  }
  const single = c.info.entries.length === 1 ? c.info.entries[0].path : null;
  for (const [rel, abs] of extracted) {
    if (signal?.aborted) {
      rmrf(z, '/x');
      throw canceled();
    }
    const path = single && extracted.length === 1 ? single : rel;
    const data = z.FS.readFile(abs) as Uint8Array<ArrayBuffer>;
    z.FS.unlink(abs);
    await deliver(path, new File([data], baseName(path), { type: mimeFor(path), lastModified: files.find((f) => f.path === path)?.mtime ?? Date.now() }));
    count++;
    progress(job.id, 0.9 + (0.1 * count) / extracted.length, `Saving ${baseName(path)}…`);
  }
  rmrf(z, '/x');
  return count;
}

// ---------------------------------------------------------------------------
// Creating
// ---------------------------------------------------------------------------

const ZIP_LEVEL: Record<Level, number> = { store: 0, fast: 1, normal: 6, best: 9 };
const SEVEN_LEVEL: Record<Level, number> = { store: 0, fast: 1, normal: 5, best: 7 };

/** Folders that hold nothing else, plus every file: what goes into a TAR or ZIP. */
function normalizeItems(items: CreateItem[]): CreateItem[] {
  const clean = items.map((i) => ({ ...i, path: i.path.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '') })).filter((i) => i.path);
  const seen = new Set<string>();
  return clean.filter((i) => {
    const key = `${i.file ? 'f' : 'd'}:${i.path}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function outputStream(name: string): Promise<{ writable: WritableStream<Uint8Array>; finish: () => Promise<Blob> }> {
  await releaseAll(createdTemp ? [createdTemp] : []);
  createdTemp = null;
  const temps: TempFile[] = [];
  const disk = await diskWriter(name, temps);
  if (disk) {
    createdTemp = temps[0];
    return { writable: disk.writable as unknown as WritableStream<Uint8Array>, finish: disk.read };
  }
  // No on-device storage: keep the archive in memory.
  const chunks: Uint8Array[] = [];
  return {
    writable: new WritableStream<Uint8Array>({ write: (c) => void chunks.push(c.slice()) }),
    finish: async () => new Blob(chunks as BlobPart[]),
  };
}

async function createZip(items: CreateItem[], o: CreateOptions, id: number, total: number): Promise<Blob> {
  const signal = signals.get(id);
  const out = await outputStream(`${o.name}.zip`);
  const writer = new ZipWriter(out.writable, {
    level: ZIP_LEVEL[o.level],
    password: o.password ?? undefined,
    encryptionStrength: 3,
    zipCrypto: !!o.password && o.zipEncryption === 'zipcrypto',
    signal,
    keepOrder: true,
  });
  let done = 0;
  try {
    for (const item of items) {
      if (signal?.aborted) throw canceled();
      if (!item.file) {
        await writer.add(`${item.path}/`, null, { directory: true });
        continue;
      }
      const file = item.file;
      // Photos, videos and archives barely shrink: store them as they are unless asked for the best.
      const level = o.level !== 'best' && isCompressedAlready(file.name) ? 0 : ZIP_LEVEL[o.level];
      progress(id, done / total, `Adding ${baseName(item.path)}…`);
      await writer.add(item.path, new BlobReader(file), {
        level,
        lastModDate: new Date(file.lastModified || Date.now()),
        onprogress: async (p) => void progress(id, (done + p) / total, `Adding ${baseName(item.path)}…`),
      });
      done += file.size;
    }
    progress(id, 1, 'Finishing…');
    await writer.close();
  } catch (e) {
    await out.writable.abort().catch(() => {});
    throw zipFailure(e, true) ?? e;
  }
  return out.finish();
}

async function createTar(items: CreateItem[], o: CreateOptions, id: number, total: number, compress: boolean): Promise<Blob> {
  const signal = signals.get(id);
  const inputs: TarInput[] = items.map((i) => ({ path: i.path, file: i.file ?? undefined, mtime: i.file?.lastModified || Date.now() }));
  const stream = tarStream(inputs, { signal, onBytes: (n) => progress(id, n / total, compress ? 'Compressing…' : 'Bundling…') });
  const out = await outputStream(`${o.name}.tar${compress ? '.gz' : ''}`);
  await (compress ? stream.pipeThrough(gzip()) : stream).pipeTo(out.writable, { signal });
  return out.finish();
}

async function createGz(items: CreateItem[], o: CreateOptions, id: number): Promise<Blob> {
  const file = items.find((i) => i.file)?.file;
  if (!file || items.filter((i) => i.file).length !== 1) throw new Failure('GZ holds a single file. Choose TAR.GZ for several files or folders.');
  let read = 0;
  const counted = file.stream().pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, c) {
        read += chunk.length;
        progress(id, read / Math.max(1, file.size), 'Compressing…');
        c.enqueue(chunk);
      },
    }),
  );
  const out = await outputStream(`${o.name}.gz`);
  await counted.pipeThrough(gzip()).pipeTo(out.writable, { signal: signals.get(id) });
  return out.finish();
}

async function create7z(items: CreateItem[], o: CreateOptions, id: number, total: number): Promise<Blob> {
  if (total > IN_MEMORY_LIMIT) throw new Failure(`${CREATE_FORMATS[o.format].label} archives are built in the browser’s memory, which holds about ${(IN_MEMORY_LIMIT / 1e9).toFixed(1)} GB. Choose ZIP or TAR.GZ for this much data.`);
  progress(id, null, 'Starting 7-Zip…');
  const z = await load7z();
  const fs = z.FS as unknown as SevenZipModule['FS'] & { mount(type: unknown, opts: unknown, at: string): void; unmount(at: string): void; chdir(p: string): void };
  const src = `/src${id}`;
  const outDir = `/out${id}`;
  const ext = CREATE_FORMATS[o.format].ext;
  const target = `${outDir}/archive.${ext}`;
  fs.mkdir(src);
  fs.mkdir(outDir);
  try {
    let args: string[];
    if (o.format === '7z') {
      fs.mount(z.WORKERFS, { blobs: items.filter((i) => i.file).map((i) => ({ name: i.path, data: i.file! })) }, src);
      const top = [...new Set(items.filter((i) => i.file).map((i) => i.path.split('/')[0]))];
      fs.chdir(src);
      args = ['a', '-t7z', `-mx=${SEVEN_LEVEL[o.level]}`, '-bso0', '-bsp1', '-sccUTF-8', '-spd'];
      if (o.password) args.push(`-p${o.password}`, ...(o.encryptNames ? ['-mhe=on'] : []));
      args.push('--', target, ...top);
    } else {
      // TAR.XZ / TAR.BZ2: make the TAR first (streamed), then compress it with 7-Zip.
      progress(id, 0, 'Bundling…');
      const tar = await new Response(tarStream(items.map((i) => ({ path: i.path, file: i.file ?? undefined, mtime: i.file?.lastModified || Date.now() })), { signal: signals.get(id) })).blob();
      fs.mount(z.WORKERFS, { blobs: [{ name: `${o.name}.tar`, data: tar }] }, src);
      fs.chdir(src);
      args = ['a', `-t${o.format === 'tar.xz' ? 'xz' : 'bzip2'}`, `-mx=${SEVEN_LEVEL[o.level]}`, '-bso0', '-bsp1', '--', target, `${o.name}.tar`];
    }
    const r = run7z(z, args, (p) => progress(id, p, 'Compressing…'));
    if (r.code !== 0) throw sevenZipError(r.text, false);
    const data = fs.readFile(target) as Uint8Array<ArrayBuffer>;
    return new Blob([data]);
  } finally {
    try {
      fs.chdir('/');
      fs.unmount(src);
    } catch {
      /* not mounted */
    }
    rmrf(z, src);
    rmrf(z, outDir);
  }
}

async function create(items: CreateItem[], o: CreateOptions, id: number): Promise<CreateResult> {
  const started = performance.now();
  const list = normalizeItems(items);
  const files = list.filter((i) => i.file);
  if (!files.length) throw new Failure('Add at least one file.');
  const total = files.reduce((n, i) => n + i.file!.size, 0);
  const info = CREATE_FORMATS[o.format];
  let blob: Blob;
  if (o.format === 'zip') blob = await createZip(list, o, id, Math.max(1, total));
  else if (o.format === 'tar' || o.format === 'tar.gz') blob = await createTar(list, o, id, Math.max(1, total), o.format === 'tar.gz');
  else if (o.format === 'gz') blob = await createGz(list, o, id);
  else blob = await create7z(list, o, id, total);
  const name = `${o.name}.${info.ext}`;
  return { file: new File([blob], name, { type: info.mime, lastModified: Date.now() }), inputBytes: total, files: files.length, ms: performance.now() - started };
}

/** Converts the open archive: extracts everything (to disk where possible) and packs it again. */
async function repack(o: CreateOptions, password: string | null, id: number): Promise<CreateResult> {
  const c = current;
  if (!c) throw new Failure('Open an archive first.');
  const items: CreateItem[] = c.info.entries.filter((e) => e.dir).map((e) => ({ path: e.path, file: null }));
  await extract({ id, paths: null, password, to: null, collect: (path, file) => void items.push({ path, file }) });
  return create(items, o, id);
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

const signals = new Map<number, AbortSignal>();
const controllers = new Map<number, AbortController>();
let queue: Promise<void> = Promise.resolve();

function fail(id: number, e: unknown) {
  if (e instanceof Failure) post({ id, type: 'error', message: e.message, code: e.code });
  else if ((e as Error)?.name === 'AbortError') post({ id, type: 'error', message: 'Canceled.', code: 'canceled' });
  else if ((e as Error)?.name === 'QuotaExceededError') post({ id, type: 'error', message: 'There isn’t enough free storage space on this device for this archive.', code: 'other' });
  else post({ id, type: 'error', message: (e as Error)?.message || String(e), code: 'other' });
}

scope.onmessage = (ev: MessageEvent<Request>) => {
  const msg = ev.data;
  if (msg.type === 'abort') {
    controllers.get(msg.target)?.abort();
    return;
  }
  const ctrl = new AbortController();
  controllers.set(msg.id, ctrl);
  signals.set(msg.id, ctrl.signal);
  // One job at a time: 7-Zip and the open archive aren't re-entrant.
  queue = queue.then(async () => {
    try {
      if (msg.type === 'open') post({ id: msg.id, type: 'opened', info: await open(msg.file, msg.password, msg.id) });
      else if (msg.type === 'extract') post({ id: msg.id, type: 'done', count: await extract({ id: msg.id, paths: msg.paths, password: msg.password, to: msg.to }) });
      else if (msg.type === 'create') post({ id: msg.id, type: 'created', result: await create(msg.items, msg.options, msg.id) });
      else if (msg.type === 'repack') post({ id: msg.id, type: 'created', result: await repack(msg.options, msg.password, msg.id) });
      else if (msg.type === 'close') {
        await closeCurrent();
        post({ id: msg.id, type: 'done', count: 0 });
      }
    } catch (e) {
      fail(msg.id, e);
    } finally {
      controllers.delete(msg.id);
      signals.delete(msg.id);
    }
  });
};

export {};

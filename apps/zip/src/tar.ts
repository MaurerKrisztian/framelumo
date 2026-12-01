/**
 * TAR, written and read without a library.
 *
 * - Writing streams: headers are made as the files are read, so a TAR (or TAR.GZ, piped through
 *   the browser's own gzip) of any size never has to fit in memory. Long or non-ASCII names and
 *   files over 8 GB get a POSIX (PAX) header, which every modern tar, 7-Zip and WinRAR read.
 * - Reading needs only the headers: each file is a slice of the archive, so opening a TAR lists it
 *   instantly and extracting a file copies nothing.
 */

const BLOCK = 512;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface TarInput {
  /** Path inside the archive, "/"-separated. Folders end with "/". */
  path: string;
  /** Missing for folders. */
  file?: Blob;
  /** Last modified, in ms. */
  mtime: number;
}

function writeString(h: Uint8Array, at: number, len: number, s: string) {
  const b = encoder.encode(s);
  h.set(b.subarray(0, len), at);
}

function writeOctal(h: Uint8Array, at: number, len: number, value: number) {
  // len-1 digits and a NUL.
  const s = Math.max(0, Math.floor(value)).toString(8).padStart(len - 1, '0');
  writeString(h, at, len - 1, s.slice(-(len - 1)));
  h[at + len - 1] = 0;
}

function checksum(h: Uint8Array) {
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 32 : h[i];
  writeString(h, 148, 6, sum.toString(8).padStart(6, '0'));
  h[154] = 0;
  h[155] = 32;
}

function header(name: string, size: number, mtime: number, type: '0' | '5' | 'x'): Uint8Array {
  const h = new Uint8Array(BLOCK);
  writeString(h, 0, 100, name);
  writeOctal(h, 100, 8, type === '5' ? 0o755 : 0o644);
  writeOctal(h, 108, 8, 0);
  writeOctal(h, 116, 8, 0);
  writeOctal(h, 124, 12, size);
  writeOctal(h, 136, 12, Math.floor(mtime / 1000));
  h[156] = type.charCodeAt(0);
  writeString(h, 257, 6, 'ustar');
  h[262] = 0;
  writeString(h, 263, 2, '00');
  checksum(h);
  return h;
}

/** One PAX record: "<length> key=value\n", where the length counts itself. */
function paxRecord(key: string, value: string): string {
  const body = ` ${key}=${value}\n`;
  const bodyLen = encoder.encode(body).length;
  let total = bodyLen + String(bodyLen).length;
  // Adding the digits can add one more digit (98 + "98" = 100, which has three).
  if (String(total).length > String(bodyLen).length) total = bodyLen + String(total).length;
  return `${total}${body}`;
}

const MAX_OCTAL_SIZE = 0o77777777777; // 8 GiB - 1

/** Splits a long ASCII path into ustar's prefix (155) and name (100), or null when it can't. */
function splitUstar(path: string): { prefix: string; name: string } | null {
  if (encoder.encode(path).length <= 100) return { prefix: '', name: path };
  if (!/^[\x20-\x7e]*$/.test(path)) return null;
  for (let i = path.length - 1; i > 0; i--) {
    if (path[i] !== '/') continue;
    const prefix = path.slice(0, i);
    const name = path.slice(i + 1);
    if (prefix.length <= 155 && name.length <= 100 && name.length > 0) return { prefix, name };
  }
  return null;
}

/** The header block(s) for one entry. */
function entryHeaders(input: TarInput): Uint8Array[] {
  const dir = !input.file;
  const size = input.file?.size ?? 0;
  const path = dir && !input.path.endsWith('/') ? `${input.path}/` : input.path;
  const ascii = /^[\x20-\x7e]*$/.test(path);
  const split = ascii ? splitUstar(path) : null;
  const blocks: Uint8Array[] = [];
  if (!split || size > MAX_OCTAL_SIZE) {
    const records = paxRecord('path', path) + (size > MAX_OCTAL_SIZE ? paxRecord('size', String(size)) : '') + paxRecord('mtime', String(Math.floor(input.mtime / 1000)));
    const data = encoder.encode(records);
    blocks.push(header(`PaxHeader/${path.replace(/[^\x20-\x7e]/g, '_').slice(-80)}`, data.length, input.mtime, 'x'));
    const padded = new Uint8Array(Math.ceil(data.length / BLOCK) * BLOCK);
    padded.set(data);
    blocks.push(padded);
  }
  const short = split ?? { prefix: '', name: path.replace(/[^\x20-\x7e]/g, '_').slice(-99) };
  const h = header(short.name, Math.min(size, MAX_OCTAL_SIZE), input.mtime, dir ? '5' : '0');
  if (short.prefix) {
    writeString(h, 345, 155, short.prefix);
    checksum(h);
  }
  blocks.push(h);
  return blocks;
}

/**
 * A TAR archive of `inputs` as a stream. `onBytes` reports how many bytes of file data have been
 * read so far (for progress).
 */
export function tarStream(inputs: TarInput[], opts: { onBytes?: (n: number) => void; signal?: AbortSignal } = {}): ReadableStream<Uint8Array> {
  let i = 0;
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  let pad = 0;
  let read = 0;
  let ended = false;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (opts.signal?.aborted) {
        controller.error(new DOMException('Canceled', 'AbortError'));
        return;
      }
      if (reader) {
        const { done, value } = await reader.read();
        if (!done) {
          read += value.length;
          opts.onBytes?.(read);
          controller.enqueue(value);
          return;
        }
        reader = null;
        if (pad) controller.enqueue(new Uint8Array(pad));
        return;
      }
      if (i < inputs.length) {
        const input = inputs[i++];
        for (const b of entryHeaders(input)) controller.enqueue(b);
        if (input.file && input.file.size > 0) {
          reader = input.file.stream().getReader();
          pad = (BLOCK - (input.file.size % BLOCK)) % BLOCK;
        }
        return;
      }
      if (!ended) {
        ended = true;
        controller.enqueue(new Uint8Array(BLOCK * 2));
      }
      controller.close();
    },
    cancel() {
      void reader?.cancel();
    },
  });
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

export interface TarEntry {
  path: string;
  dir: boolean;
  size: number;
  /** Where the data starts in the archive. */
  offset: number;
  mtime: number | null;
}

function readString(b: Uint8Array, at: number, len: number): string {
  let end = at;
  while (end < at + len && b[end] !== 0) end++;
  return decoder.decode(b.subarray(at, end));
}

function readNumber(b: Uint8Array, at: number, len: number): number {
  // GNU base-256 for large values: the top bit of the first byte is set.
  if (b[at] & 0x80) {
    let v = b[at] & 0x7f;
    for (let i = 1; i < len; i++) v = v * 256 + b[at + i];
    return v;
  }
  const s = readString(b, at, len).trim();
  return s ? parseInt(s, 8) || 0 : 0;
}

function isZeroBlock(b: Uint8Array) {
  for (let i = 0; i < BLOCK; i++) if (b[i] !== 0) return false;
  return true;
}

function parsePax(data: Uint8Array): Record<string, string> {
  const out: Record<string, string> = {};
  let p = 0;
  while (p < data.length) {
    let sp = p;
    while (sp < data.length && data[sp] !== 0x20) sp++;
    const len = parseInt(decoder.decode(data.subarray(p, sp)), 10);
    if (!len || len < 0) break;
    const record = decoder.decode(data.subarray(sp + 1, p + len - 1));
    const eq = record.indexOf('=');
    if (eq > 0) out[record.slice(0, eq)] = record.slice(eq + 1);
    p += len;
  }
  return out;
}

/** Reads a Blob in windows, so walking headers doesn't cost one read per 512 bytes. */
class Window {
  private start = 0;
  private buf = new Uint8Array(0);
  constructor(private blob: Blob) {}
  async get(offset: number, len: number): Promise<Uint8Array> {
    if (offset < this.start || offset + len > this.start + this.buf.length) {
      this.start = offset;
      const end = Math.min(this.blob.size, offset + Math.max(len, 1 << 20));
      this.buf = new Uint8Array(await this.blob.slice(offset, end).arrayBuffer());
    }
    return this.buf.subarray(offset - this.start, offset - this.start + len);
  }
}

/** Lists a TAR archive (ustar, PAX, GNU long names). Links and devices are left out. */
export async function readTar(blob: Blob, opts: { signal?: AbortSignal; onProgress?: (fraction: number) => void } = {}): Promise<TarEntry[]> {
  const w = new Window(blob);
  const entries: TarEntry[] = [];
  let pos = 0;
  let pax: Record<string, string> = {};
  let global: Record<string, string> = {};
  let longName: string | null = null;
  let checked = false;
  let lastReport = 0;
  while (pos + BLOCK <= blob.size) {
    if (opts.signal?.aborted) throw new DOMException('Canceled', 'AbortError');
    const h = await w.get(pos, BLOCK);
    if (isZeroBlock(h)) break;
    if (!checked) {
      // A real header's checksum matches; anything else isn't a TAR.
      let sum = 0;
      for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 32 : h[i];
      if (sum !== readNumber(h, 148, 8)) throw new Error('This isn’t a TAR archive, or it is damaged.');
      checked = true;
    }
    const type = String.fromCharCode(h[156] || 0x30);
    const meta = type === 'x' || type === 'g' || type === 'L' || type === 'K';
    // A PAX "size" applies to the entry after the PAX header, not to another header.
    const size = !meta && pax.size ? Number(pax.size) : readNumber(h, 124, 12);
    const dataAt = pos + BLOCK;
    const next = dataAt + Math.ceil(size / BLOCK) * BLOCK;
    if (type === 'x' || type === 'g') {
      const data = await w.get(dataAt, size);
      const parsed = parsePax(new Uint8Array(data));
      if (type === 'x') pax = { ...pax, ...parsed };
      else global = { ...global, ...parsed };
      pos = next;
      continue;
    }
    if (type === 'L') {
      longName = readString(await w.get(dataAt, size), 0, size);
      pos = next;
      continue;
    }
    if (type === 'K') {
      pos = next;
      continue;
    }
    const magic = readString(h, 257, 6);
    const prefix = magic.startsWith('ustar') ? readString(h, 345, 155) : '';
    let path = pax.path ?? global.path ?? longName ?? (prefix ? `${prefix}/${readString(h, 0, 100)}` : readString(h, 0, 100));
    path = path.replace(/^\.\//, '').replace(/^\/+/, '');
    const mtimeSec = pax.mtime ? Number(pax.mtime) : readNumber(h, 136, 12);
    if ((type === '0' || type === '\0' || type === '7' || type === '5') && path && path !== '.' && path !== './') {
      const dir = type === '5' || path.endsWith('/');
      entries.push({ path: path.replace(/\/+$/, ''), dir, size: dir ? 0 : size, offset: dataAt, mtime: isFinite(mtimeSec) && mtimeSec > 0 ? mtimeSec * 1000 : null });
    }
    pax = {};
    longName = null;
    pos = next;
    if (opts.onProgress && pos - lastReport > 8 << 20) {
      lastReport = pos;
      opts.onProgress(pos / blob.size);
    }
  }
  return entries;
}

/** True when the first block looks like a TAR header (checksum matches). */
export function looksLikeTar(head: Uint8Array): boolean {
  if (head.length < BLOCK || isZeroBlock(head.subarray(0, BLOCK))) return false;
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 32 : head[i];
  return sum === readNumber(head, 148, 8);
}

// ---------------------------------------------------------------------------
// GZIP header (for the name of the file inside a .gz)
// ---------------------------------------------------------------------------

/** The original file name stored in a gzip header (FNAME), if any. */
export function gzipName(head: Uint8Array): string | null {
  if (head[0] !== 0x1f || head[1] !== 0x8b) return null;
  const flags = head[3];
  let p = 10;
  if (flags & 4) p += 2 + (head[10] | (head[11] << 8));
  if (!(flags & 8)) return null;
  let end = p;
  while (end < head.length && head[end] !== 0) end++;
  // Latin-1 by the spec.
  return String.fromCharCode(...head.subarray(p, end)) || null;
}

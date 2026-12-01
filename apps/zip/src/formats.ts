/**
 * Archive formats: what the tool can make, what it can open, and how to tell them apart.
 * No DOM use, so the worker imports it too.
 */

export type CreateFormat = 'zip' | '7z' | 'tar.gz' | 'tar.xz' | 'tar.bz2' | 'tar' | 'gz';
export type Level = 'store' | 'fast' | 'normal' | 'best';
/** How a ZIP is encrypted: AES-256 (strong) or the old ZipCrypto (opens everywhere, weak). */
export type ZipEncryption = 'aes' | 'zipcrypto';

export interface CreateFormatInfo {
  label: string;
  ext: string;
  mime: string;
  /** One line for the format picker. */
  hint: string;
  /** Passwords are possible. */
  password: boolean;
  /** Compression levels to offer (empty: the format has none we can set). */
  levels: Level[];
  /** Holds a single file (plain .gz). */
  single?: boolean;
  /** Made with 7-Zip in WebAssembly: the result is built in memory, so it has a size limit. */
  inMemory?: boolean;
}

export const CREATE_FORMATS: Record<CreateFormat, CreateFormatInfo> = {
  zip: {
    label: 'ZIP',
    ext: 'zip',
    mime: 'application/zip',
    hint: 'Opens on every computer and phone without extra apps.',
    password: true,
    levels: ['store', 'fast', 'normal', 'best'],
  },
  '7z': {
    label: '7Z',
    ext: '7z',
    mime: 'application/x-7z-compressed',
    hint: 'Usually the smallest. Opens with 7-Zip, WinRAR, Keka or macOS Archive Utility.',
    password: true,
    levels: ['store', 'fast', 'normal', 'best'],
    inMemory: true,
  },
  'tar.gz': {
    label: 'TAR.GZ',
    ext: 'tar.gz',
    mime: 'application/gzip',
    hint: 'The usual archive on Linux and macOS; keeps folders and dates.',
    password: false,
    levels: [],
  },
  'tar.xz': {
    label: 'TAR.XZ',
    ext: 'tar.xz',
    mime: 'application/x-xz',
    hint: 'Smaller than TAR.GZ, slower to make. Popular for Linux software.',
    password: false,
    levels: ['fast', 'normal', 'best'],
    inMemory: true,
  },
  'tar.bz2': {
    label: 'TAR.BZ2',
    ext: 'tar.bz2',
    mime: 'application/x-bzip2',
    hint: 'Older Linux format, between TAR.GZ and TAR.XZ in size.',
    password: false,
    levels: ['fast', 'normal', 'best'],
    inMemory: true,
  },
  tar: {
    label: 'TAR',
    ext: 'tar',
    mime: 'application/x-tar',
    hint: 'Bundles files into one without compressing them.',
    password: false,
    levels: [],
  },
  gz: {
    label: 'GZ',
    ext: 'gz',
    mime: 'application/gzip',
    hint: 'Compresses a single file (for several, use TAR.GZ).',
    password: false,
    levels: [],
    single: true,
  },
};

export const isCreateFormat = (v: unknown): v is CreateFormat => typeof v === 'string' && v in CREATE_FORMATS;
export const isLevel = (v: unknown): v is Level => v === 'store' || v === 'fast' || v === 'normal' || v === 'best';

export const LEVELS: Record<Level, { label: string; hint: string }> = {
  store: { label: 'None', hint: 'Just bundles the files: fastest, no smaller.' },
  fast: { label: 'Fast', hint: 'Quick, a little larger.' },
  normal: { label: 'Normal', hint: 'A good balance of size and speed.' },
  best: { label: 'Best', hint: 'Smallest file, takes the longest.' },
};

/** Archives 7-Zip builds in WebAssembly memory: inputs above this are refused up front. */
export const IN_MEMORY_LIMIT = 1_500_000_000;

/**
 * Files that are already compressed (photos, videos, music, other archives, Office documents):
 * deflating them again saves almost nothing and takes time, so ZIP stores them as they are except
 * at "Best".
 */
const COMPRESSED_EXT = /\.(jpe?g|png|gif|webp|avif|heic|heif|jxl|mp4|m4v|mov|mkv|webm|avi|wmv|flv|3gp|mp3|m4a|aac|ogg|oga|opus|flac|wma|zip|7z|rar|gz|tgz|xz|txz|bz2|tbz2?|zst|lz4|lzma|br|cab|jar|apk|ipa|aab|docx|xlsx|pptx|odt|ods|odp|epub|pdf|woff2?|dmg|iso)$/i;

export const isCompressedAlready = (name: string): boolean => COMPRESSED_EXT.test(name);

// ---------------------------------------------------------------------------
// Opening
// ---------------------------------------------------------------------------

/** Which code reads an archive. */
export type Reader = 'zip' | 'tar' | 'gzip' | '7z';

export interface Detected {
  reader: Reader;
  /** Display name of the format, e.g. "RAR" or "TAR.GZ". */
  label: string;
}

const startsWith = (b: Uint8Array, sig: number[], at = 0) => b.length >= at + sig.length && sig.every((v, i) => b[at + i] === v);
const ascii = (b: Uint8Array, at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n));

/** Labels by signature for the formats 7-Zip reads. */
const SIGNATURES: { sig: number[]; at?: number; label: string }[] = [
  { sig: [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c], label: '7Z' },
  { sig: [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07], label: 'RAR' },
  { sig: [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00], label: 'XZ' },
  { sig: [0x42, 0x5a, 0x68], label: 'BZ2' },
  { sig: [0x28, 0xb5, 0x2f, 0xfd], label: 'ZST' },
  { sig: [0x4d, 0x53, 0x43, 0x46], label: 'CAB' },
  { sig: [0x1f, 0x9d], label: 'Z' },
  { sig: [0x5d, 0x00, 0x00], label: 'LZMA' },
  { sig: [0x60, 0xea], label: 'ARJ' },
  { sig: [0x4d, 0x53, 0x57, 0x49, 0x4d, 0x00], label: 'WIM' },
  { sig: [0x21, 0x3c, 0x61, 0x72, 0x63, 0x68, 0x3e], label: 'AR' },
  { sig: [0x78, 0x61, 0x72, 0x21], label: 'XAR' },
  { sig: [0xed, 0xab, 0xee, 0xdb], label: 'RPM' },
];

const EXT_LABELS: [RegExp, string][] = [
  [/\.(tar\.gz|tgz)$/i, 'TAR.GZ'],
  [/\.(tar\.xz|txz)$/i, 'TAR.XZ'],
  [/\.(tar\.bz2|tbz2?)$/i, 'TAR.BZ2'],
  [/\.(tar\.zst|tzst)$/i, 'TAR.ZST'],
  [/\.iso$/i, 'ISO'],
  [/\.dmg$/i, 'DMG'],
  [/\.lzh|\.lha$/i, 'LZH'],
  [/\.cpio$/i, 'CPIO'],
  [/\.deb$/i, 'DEB'],
  [/\.(jar|apk|xpi|docx|xlsx|pptx|odt|epub)$/i, 'ZIP'],
];

/**
 * Tells what kind of archive this is from its first bytes (at least 512; 32 kB to spot ISO images)
 * and its name. Anything that isn't ZIP, TAR or GZIP goes to 7-Zip, which knows dozens of formats.
 */
export function detectArchive(name: string, head: Uint8Array): Detected {
  const byExt = EXT_LABELS.find(([re]) => re.test(name))?.[1];
  if (startsWith(head, [0x50, 0x4b, 0x03, 0x04]) || startsWith(head, [0x50, 0x4b, 0x05, 0x06]) || startsWith(head, [0x50, 0x4b, 0x07, 0x08])) {
    return { reader: 'zip', label: byExt && byExt !== 'ZIP' ? byExt : /\.(jar|apk|docx|xlsx|pptx|odt|epub|xpi)$/i.test(name) ? name.split('.').pop()!.toUpperCase() : 'ZIP' };
  }
  if (startsWith(head, [0x1f, 0x8b])) return { reader: 'gzip', label: /\.(tar\.gz|tgz)$/i.test(name) ? 'TAR.GZ' : 'GZ' };
  if (head.length >= 263 && ascii(head, 257, 5) === 'ustar') return { reader: 'tar', label: 'TAR' };
  for (const s of SIGNATURES) {
    if (startsWith(head, s.sig, s.at)) {
      const label = s.label === 'XZ' || s.label === 'BZ2' || s.label === 'ZST' ? (byExt?.startsWith('TAR.') ? byExt : s.label) : s.label;
      return { reader: '7z', label };
    }
  }
  if (head.length >= 32774 && ascii(head, 32769, 5) === 'CD001') return { reader: '7z', label: 'ISO' };
  // Old TAR files (pre-POSIX) have no magic: trust the name.
  if (/\.tar$/i.test(name)) return { reader: 'tar', label: 'TAR' };
  return { reader: '7z', label: byExt ?? (name.includes('.') ? name.split('.').pop()!.toUpperCase().slice(0, 8) : 'Archive') };
}

/** File picker `accept` for archives (plus "any file", since many formats have no common extension). */
export const ARCHIVE_ACCEPT =
  '.zip,.rar,.7z,.tar,.gz,.tgz,.xz,.txz,.bz2,.tbz,.tbz2,.zst,.tzst,.lzma,.z,.cab,.iso,.wim,.lzh,.lha,.arj,.cpio,.rpm,.deb,.dmg,.xar,.jar,.apk,.epub,.docx,.xlsx,.pptx,.001,application/zip,application/x-7z-compressed,application/vnd.rar,application/x-rar-compressed,application/gzip,application/x-tar,application/x-xz,application/x-bzip2,application/zstd';

/** True when the name looks like an archive the tool opens. */
export const looksLikeArchive = (file: { name: string; type: string }): boolean =>
  /\.(zip|rar|7z|tar|gz|tgz|xz|txz|bz2|tbz2?|zst|tzst|lzma|cab|iso|wim|lzh|lha|arj|cpio|rpm|deb|dmg|xar|001)$/i.test(file.name) ||
  /^application\/(zip|x-zip-compressed|x-7z-compressed|vnd\.rar|x-rar(-compressed)?|gzip|x-gzip|x-tar|x-xz|x-bzip2|zstd)$/.test(file.type);

/** "photos.tar.gz" → "photos", "report.zip" → "report". */
export function archiveBaseName(name: string): string {
  return name.replace(/\.(tar\.(gz|xz|bz2|zst)|tgz|txz|tbz2?|tzst)$/i, '').replace(/\.[^.]+$/, '') || 'archive';
}

/** A file's extension for its icon and preview ("" for none). */
export const extOf = (name: string): string => (/\.([a-z0-9]{1,8})$/i.exec(name)?.[1] ?? '').toLowerCase();

export type PreviewKind = 'image' | 'video' | 'audio' | 'text' | 'pdf' | null;

const TEXT_EXT = /^(txt|md|markdown|csv|tsv|json|jsonl|xml|html?|css|scss|less|js|mjs|cjs|ts|tsx|jsx|py|rb|go|rs|java|kt|c|h|cpp|hpp|cs|php|sh|bash|zsh|bat|ps1|ini|cfg|conf|toml|ya?ml|log|srt|vtt|ass|sql|tex|rst|gitignore|env|svg|lock|gradle|properties|swift|lua|r|pl|dart|vue|svelte)$/;

/** How a file can be shown in the preview pane. */
export function previewKind(name: string): PreviewKind {
  const e = extOf(name);
  if (/^(png|jpe?g|gif|webp|avif|bmp|ico|svg)$/.test(e)) return 'image';
  if (/^(mp4|m4v|webm|mov|ogv)$/.test(e)) return 'video';
  if (/^(mp3|m4a|aac|wav|ogg|oga|opus|flac|weba)$/.test(e)) return 'audio';
  if (e === 'pdf') return 'pdf';
  if (TEXT_EXT.test(e) || /^(readme|license|licence|changelog|makefile|dockerfile|notice|authors|copying)$/i.test(name.split('/').pop() ?? '')) return 'text';
  return null;
}

/** MIME type from the extension, for extracted files (so they open and preview correctly). */
export function mimeFor(name: string): string {
  const e = extOf(name);
  const map: Record<string, string> = {
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon', svg: 'image/svg+xml', heic: 'image/heic',
    mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mkv: 'video/x-matroska', ogv: 'video/ogg',
    mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac', weba: 'audio/webm',
    pdf: 'application/pdf', json: 'application/json', zip: 'application/zip', txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', html: 'text/html', htm: 'text/html', css: 'text/css', js: 'text/javascript', xml: 'application/xml', srt: 'text/plain', vtt: 'text/vtt',
  };
  return map[e] ?? 'application/octet-stream';
}

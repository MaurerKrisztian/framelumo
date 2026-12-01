/** Messages between the page and the archive worker. */
import type { CreateFormat, Level, Reader, ZipEncryption } from './formats';

export interface Entry {
  /** "/"-separated path inside the archive, without a trailing slash. */
  path: string;
  dir: boolean;
  /** Uncompressed size in bytes; -1 when the archive doesn't say. */
  size: number;
  /** Compressed size, when known (solid archives share it between files). */
  packed: number | null;
  /** Last modified, in ms. */
  mtime: number | null;
  encrypted: boolean;
}

export interface ArchiveInfo {
  name: string;
  size: number;
  /** "ZIP", "RAR", "7Z", "TAR.GZ"… */
  label: string;
  reader: Reader;
  entries: Entry[];
  /** Some entries (or the list itself) are protected by a password. */
  encrypted: boolean;
  /** Opened with this password (the list itself was encrypted). */
  password: string | null;
}

/** A file or folder to put in a new archive. */
export interface CreateItem {
  path: string;
  /** Null for an (empty) folder. */
  file: File | null;
}

export interface CreateOptions {
  format: CreateFormat;
  level: Level;
  password: string | null;
  zipEncryption: ZipEncryption;
  /** 7Z: hide the file names too (the list needs the password). */
  encryptNames: boolean;
  /** File name without the extension. */
  name: string;
}

export interface CreateResult {
  file: File;
  /** Bytes of input. */
  inputBytes: number;
  files: number;
  ms: number;
}

export type Request =
  | { id: number; type: 'create'; items: CreateItem[]; options: CreateOptions }
  | { id: number; type: 'open'; file: File; password: string | null }
  | { id: number; type: 'extract'; paths: string[] | null; password: string | null; to: FileSystemDirectoryHandle | null }
  | { id: number; type: 'repack'; options: CreateOptions; password: string | null }
  | { id: number; type: 'close' }
  | { id: number; type: 'abort'; target: number };

export type ErrorCode = 'password' | 'canceled' | 'unsupported' | 'other';

export type Response =
  | { id: number; type: 'progress'; fraction: number | null; label: string }
  | { id: number; type: 'opened'; info: ArchiveInfo }
  | { id: number; type: 'file'; path: string; file: File }
  | { id: number; type: 'created'; result: CreateResult }
  | { id: number; type: 'done'; count: number }
  | { id: number; type: 'error'; message: string; code: ErrorCode };

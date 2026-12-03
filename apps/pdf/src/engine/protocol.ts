/** Messages between the page and the PDF worker (engine/worker.ts). */
import type { PageSpec } from './assemble';
import type { CompressOptions, CompressReport } from './compress';
import type { CropSpec } from './crop';
import type { EditImage, EditObj } from './edit';
import type { ExtractedImage } from './extract';
import type { FontKey } from './fonts';
import type { FillOptions } from './forms';
import type { ImageInput, ImagePageOptions } from './images';
import type { PdfMeta } from './meta';
import type { RedactedPage } from './redact';
import type { ProtectOptions } from './security';
import type { PageNumberOptions, WatermarkOptions } from './stamp';

/** A file to work on: a PDF (with its password if it has one) or a picture (made into a page). */
export type Source = { pdf: Uint8Array; password?: string } | { image: ImageInput; layout: ImagePageOptions };

export type Job =
  | { op: 'assemble'; sources: Source[]; outputs: PageSpec[][] }
  | { op: 'images'; images: ImageInput[]; layout: ImagePageOptions }
  | { op: 'compress'; source: Source; options: CompressOptions }
  | { op: 'protect'; source: Source; options: ProtectOptions }
  | { op: 'unlock'; source: Source }
  | { op: 'watermark'; source: Source; options: WatermarkOptions }
  | { op: 'numbers'; source: Source; options: PageNumberOptions }
  | { op: 'meta-read'; source: Source }
  | { op: 'meta-write'; source: Source; meta: Partial<PdfMeta>; wipe?: boolean }
  | { op: 'crop'; source: Source; crops: CropSpec[] }
  | { op: 'edit'; source: Source; objects: EditObj[]; images: EditImage[]; form?: FillOptions }
  | { op: 'fill'; source: Source; form: FillOptions }
  | { op: 'redact'; source: Source; pages: RedactedPage[]; wipe?: boolean }
  | { op: 'extract-images'; source: Source; pages?: number[]; minSize?: number }
  | { op: 'info'; source: Source };

export interface JobResult {
  /** The PDFs made. */
  pdfs?: Uint8Array[];
  report?: CompressReport;
  meta?: PdfMeta;
  images?: ExtractedImage[];
  skipped?: number;
  failedFields?: string[];
  info?: { pages: number; encrypted: boolean; meta: PdfMeta; fields: number };
}

export type ToWorker = { id: number; job: Job; fonts: Partial<Record<FontKey, string>> };

export type FromWorker =
  | { id: number; progress: number }
  | { id: number; result: JobResult }
  | { id: number; error: { name: string; message: string; wrong?: boolean } };

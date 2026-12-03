import { lazy, type ComponentType, type LazyExoticComponent } from 'react';
import type { PageId, PageInfo } from './pages';

type ToolModule = { default: ComponentType<{ page: PageInfo }> };

// Each tool loads when it is first opened.
const LOADERS: Record<PageId, () => Promise<ToolModule>> = {
  'merge-pdf': () => import('./tools/Merge'),
  'split-pdf': () => import('./tools/Split'),
  'organize-pdf': () => import('./tools/Organize'),
  'rotate-pdf': () => import('./tools/Rotate'),
  'delete-pdf-pages': () => import('./tools/DeletePages'),
  'extract-pdf-pages': () => import('./tools/ExtractPages'),
  'edit-pdf': () => import('./tools/Edit'),
  'sign-pdf': () => import('./tools/Sign'),
  'fill-pdf-form': () => import('./tools/FillForm'),
  'watermark-pdf': () => import('./tools/Watermark'),
  'add-page-numbers': () => import('./tools/PageNumbers'),
  'crop-pdf': () => import('./tools/Crop'),
  'redact-pdf': () => import('./tools/Redact'),
  'image-to-pdf': () => import('./tools/ImageToPdf'),
  'pdf-to-image': () => import('./tools/PdfToImage'),
  'pdf-to-text': () => import('./tools/PdfToText'),
  'compress-pdf': () => import('./tools/Compress'),
  'protect-pdf': () => import('./tools/Protect'),
  'unlock-pdf': () => import('./tools/Unlock'),
  'pdf-metadata': () => import('./tools/Metadata'),
};

export const TOOLS = Object.fromEntries(Object.entries(LOADERS).map(([id, load]) => [id, lazy(load)])) as Record<PageId, LazyExoticComponent<ComponentType<{ page: PageInfo }>>>;

/** Whether a page has a tool (every page in pages.json must). */
export const hasTool = (id: string): boolean => id in LOADERS;

/** Loads a tool's code ahead of time (e.g. when the pointer is over its link). */
export function preloadTool(id: PageId) {
  void LOADERS[id]().catch(() => undefined);
}


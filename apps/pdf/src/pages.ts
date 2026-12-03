import list from './pages.json';

export type PageId =
  | 'merge-pdf'
  | 'split-pdf'
  | 'organize-pdf'
  | 'rotate-pdf'
  | 'delete-pdf-pages'
  | 'extract-pdf-pages'
  | 'edit-pdf'
  | 'sign-pdf'
  | 'fill-pdf-form'
  | 'watermark-pdf'
  | 'add-page-numbers'
  | 'crop-pdf'
  | 'redact-pdf'
  | 'image-to-pdf'
  | 'pdf-to-image'
  | 'pdf-to-text'
  | 'compress-pdf'
  | 'protect-pdf'
  | 'unlock-pdf'
  | 'pdf-metadata';

export type Category = 'organize' | 'edit' | 'convert' | 'optimize';

export interface PageInfo {
  path: PageId;
  title: string;
  short: string;
  category: Category;
  description: string;
  tags: string[];
  /** More words people search for, for the tool finder. */
  keywords: string;
  accepts: ('pdf' | 'image')[];
  seoTitle: string;
  seoDescription: string;
}

export const PAGES = list as unknown as PageInfo[];
export const PAGE = Object.fromEntries(PAGES.map((p) => [p.path, p])) as Record<PageId, PageInfo>;
export const isPageId = (v: string): v is PageId => v in PAGE;

export const CATEGORIES: { id: Category; title: string; text: string }[] = [
  { id: 'organize', title: 'Organize', text: 'Merge, split and rearrange pages' },
  { id: 'edit', title: 'Edit & sign', text: 'Write on pages, sign and fill in forms' },
  { id: 'convert', title: 'Convert', text: 'To and from pictures and text' },
  { id: 'optimize', title: 'Optimize & secure', text: 'Smaller files, passwords and details' },
];

/** The most used tools, shown first on the hub. */
export const POPULAR: PageId[] = ['merge-pdf', 'compress-pdf', 'edit-pdf', 'sign-pdf', 'split-pdf', 'image-to-pdf', 'pdf-to-image', 'organize-pdf'];

export const ACCENT: [string, string] = ['#f87171', '#fb923c'];

/** The tool slug used across Framelumo (My files, "Open in…"). */
export const slugOf = (id: PageId | 'hub') => (id === 'hub' ? 'pdf' : (`pdf/${id}` as const));

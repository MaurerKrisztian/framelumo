import list from './pages.json';

export type PageId = 'stabilize-video' | 'rotate-video' | 'mute-video' | 'change-video-speed' | 'merge-videos' | 'extract-frames' | 'media-info';

export interface PageInfo {
  path: PageId;
  title: string;
  short: string;
  description: string;
}

export const PAGES = list as PageInfo[];
export const PAGE = Object.fromEntries(PAGES.map((p) => [p.path, p])) as Record<PageId, PageInfo>;

export const ACCENT: [string, string] = ['#fb923c', '#f472b6'];

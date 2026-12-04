import { StrictMode, type ComponentType } from 'react';
import { createRoot } from 'react-dom/client';
import '@framelumo/ui/styles.css';
import './app.css';
import { cleanupHandoffs } from '@framelumo/media/handoff';
import { cleanupTempFiles } from '@framelumo/media/storage';
import type { PageId } from './pages';

// Every page of this app loads this entry; the page's tool is chosen by `data-tool` and loaded on
// its own, so each page only downloads the code it needs.
const PAGES: Record<PageId | 'hub', () => Promise<{ default: ComponentType }>> = {
  hub: () => import('./hub/Hub'),
  'stabilize-video': () => import('./tools/Stabilize'),
  'rotate-video': () => import('./tools/Rotate'),
  'mute-video': () => import('./tools/Mute'),
  'change-video-speed': () => import('./tools/Speed'),
  'merge-videos': () => import('./tools/Merge'),
  'extract-frames': () => import('./tools/Frames'),
  'media-info': () => import('./tools/Info'),
};

const root = document.getElementById('root')!;
const tool = (root.dataset.tool ?? 'hub') as PageId | 'hub';
const appRoot = root.dataset.appRoot ?? './';
const { default: Page } = await (PAGES[tool] ?? PAGES.hub)();

createRoot(root).render(
  <StrictMode>
    <Page />
  </StrictMode>,
);

void cleanupTempFiles();
void cleanupHandoffs();

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(`${appRoot}sw.js`, { scope: appRoot }).catch((e) => console.warn('[sw]', e));
  });
}

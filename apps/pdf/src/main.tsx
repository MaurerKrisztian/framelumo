import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@framelumo/ui/styles.css';
import './app.css';
import { cleanupHandoffs } from '@framelumo/media/handoff';
import { cleanupTempFiles } from '@framelumo/media/storage';
import { App } from './App';
import { APP_BASE } from './lib/paths';

// The site root is written relative to the page ("../../"); tools switch pages without reloading,
// so it is made absolute once, before anything reads it.
const rootMeta = document.querySelector<HTMLMetaElement>('meta[name="framelumo:root"]');
if (rootMeta) rootMeta.content = new URL(rootMeta.content || '../', window.location.href).href;

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

void cleanupTempFiles();
void cleanupHandoffs();

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(`${APP_BASE}sw.js`, { scope: APP_BASE }).catch((e) => console.warn('[sw]', e));
  });
}

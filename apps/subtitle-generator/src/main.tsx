import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@framelumo/ui/styles.css';
// Font for the "Bold" caption style (Inter comes with the UI kit).
import '@fontsource/montserrat/900.css';
import './app.css';
import { cleanupHandoffs, cleanupTempFiles } from '@framelumo/media';
import { App } from './App';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

void cleanupTempFiles();
void cleanupHandoffs();

if (import.meta.env.DEV) {
  void import('./store').then((store) => {
    (window as unknown as Record<string, unknown>).__sg = { store };
  });
}

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('[sw]', e));
  });
}

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@framelumo/ui/styles.css';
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
  void import('./session').then((session) => {
    (window as unknown as Record<string, unknown>).__sr = { session };
  });
}

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('[sw]', e));
  });
}

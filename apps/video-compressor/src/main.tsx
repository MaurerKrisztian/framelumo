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

// Remove scratch files left by closed tabs and old hand-offs from other tools.
void cleanupTempFiles();
void cleanupHandoffs();

if (import.meta.env.DEV) {
  // Debugging and automated testing hooks, development builds only.
  void Promise.all([import('./jobs'), import('@framelumo/media')]).then(([jobs, media]) => {
    (window as unknown as Record<string, unknown>).__vc = { jobs, media };
  });
}

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('[sw]', e));
  });
}

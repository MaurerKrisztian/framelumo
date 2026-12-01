import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@framelumo/ui/styles.css';
import './app.css';
import { cleanupHandoffs } from '@framelumo/media/handoff';
import { cleanupTempFiles } from '@framelumo/media/storage';
import { App } from './App';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Remove scratch files left by closed tabs and old hand-offs from other tools.
void cleanupTempFiles();
void cleanupHandoffs();

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('[sw]', e));
  });
}

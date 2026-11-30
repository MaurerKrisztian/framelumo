import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { offlineServiceWorker } from '../../scripts/vite-offline.mjs';
import pages from './src/pages.json' with { type: 'json' };

// One app, one page per tool (each with its own URL, title and description for search engines),
// sharing code through common chunks. `base: './'` keeps every URL relative (GitHub Pages).
export default defineConfig({
  base: './',
  plugins: [
    react(),
    offlineServiceWorker({
      cachePrefix: 'framelumo-video-tools',
      onDemand: /aac-encoder|mp3-encoder/,
      extra: ['favicon.svg', 'manifest.webmanifest', ...pages.map((p) => `icons/${p.path}.svg`)],
      pages: pages.map((p) => `${p.path}/`),
    }),
  ],
  resolve: { dedupe: ['react', 'react-dom', 'mediabunny'] },
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 2000,
    rollupOptions: {
      // Paths are relative to this folder (the Vite root).
      input: Object.fromEntries([['index', 'index.html'], ...pages.map((p) => [p.path, `${p.path}/index.html`])]),
    },
  },
  server: { port: 5182 },
});

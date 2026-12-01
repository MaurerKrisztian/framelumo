import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { offlineServiceWorker } from '../../scripts/vite-offline.mjs';

// `base: './'` keeps every asset URL relative, so the build works under any path (GitHub Pages).
export default defineConfig({
  base: './',
  plugins: [
    react(),
    // 7-Zip (WebAssembly) is cached the first time a 7Z, RAR or other archive is used.
    offlineServiceWorker({ cachePrefix: 'framelumo-zip', onDemand: /7zz/, extra: ['favicon.svg', 'manifest.webmanifest'], shareTarget: true }),
  ],
  resolve: { dedupe: ['react', 'react-dom'] },
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 4000 },
  server: { port: 5185 },
});

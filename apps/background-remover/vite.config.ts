import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { offlineServiceWorker } from '../../scripts/vite-offline.mjs';

// `base: './'` keeps every asset URL relative, so the build works under any path (GitHub Pages).
export default defineConfig({
  base: './',
  plugins: [
    react(),
    offlineServiceWorker({ cachePrefix: 'framelumo-bgremover', onDemand: /ort-wasm|remove\.worker/, extra: ['favicon.svg', 'manifest.webmanifest'], shareTarget: true }),
  ],
  resolve: { dedupe: ['react', 'react-dom'] },
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 4000 },
  server: { port: 5179 },
});

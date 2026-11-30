import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { offlineServiceWorker } from '../../scripts/vite-offline.mjs';

// `base: './'` keeps every asset URL relative, so the build works under any path (GitHub Pages).
export default defineConfig({
  base: './',
  plugins: [
    react(),
    offlineServiceWorker({ cachePrefix: 'framelumo-reframe', onDemand: /vision_wasm|ort-wasm|whisper\.worker|aac-encoder|mp3-encoder/, extra: ['favicon.svg', 'manifest.webmanifest'], shareTarget: true }),
  ],
  resolve: { dedupe: ['react', 'react-dom', 'mediabunny'] },
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 4000 },
  server: { port: 5181 },
});

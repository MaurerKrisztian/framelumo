/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { offlineServiceWorker } from '../../scripts/vite-offline.mjs';

// `base: './'` keeps every asset URL relative, so the build works under any path (GitHub Pages).
export default defineConfig({
  base: './',
  plugins: [
    react(),
    // The speech runtime (~30 MB) and encoders are cached when first used, not up front.
    offlineServiceWorker({ cachePrefix: 'framelumo-subtitles', onDemand: /ort-wasm|whisper\.worker|aac-encoder|mp3-encoder/, extra: ['favicon.svg', 'manifest.webmanifest'], shareTarget: true }),
  ],
  resolve: { dedupe: ['react', 'react-dom', 'mediabunny'] },
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 4000 },
  server: { port: 5176 },
  test: { environment: 'node', include: ['src/**/*.test.ts'] },
});

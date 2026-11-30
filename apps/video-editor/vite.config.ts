import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { offlineServiceWorker } from '../../scripts/vite-offline.mjs';

// `base: './'` makes every asset URL relative, so the build works on GitHub Pages
// under any repository name (https://<user>.github.io/<repo>/) and on custom domains.
export default defineConfig({
  base: './',
  plugins: [
    react(),
    // Offline support. Speech recognition (Whisper worker + ONNX Runtime, ~30 MB) is cached on first use instead.
    offlineServiceWorker({ cachePrefix: 'quickcut', onDemand: /ort-wasm|whisper\.worker/, extra: ['favicon.svg', 'manifest.webmanifest'], shareTarget: true }),
  ],
  worker: {
    format: 'es',
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 4000,
  },
  server: {
    port: 5173,
  },
});

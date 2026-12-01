import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { offlineServiceWorker } from '../../scripts/vite-offline.mjs';

// `base: './'` keeps every asset URL relative, so the build works under any path (GitHub Pages).
export default defineConfig({
  base: './',
  plugins: [
    react(),
    // The ONNX runtime, the voice worker and the MP3/AAC encoders are cached when first used.
    offlineServiceWorker({ cachePrefix: 'framelumo-tts', onDemand: /ort-wasm|tts\.worker|phonemizer|aac-encoder|mp3-encoder|encode-/, extra: ['favicon.svg', 'manifest.webmanifest'], shareTarget: true }),
  ],
  resolve: { dedupe: ['react', 'react-dom', 'mediabunny'] },
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 4000 },
  server: { port: 5184 },
});

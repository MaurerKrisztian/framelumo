import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { offlineServiceWorker } from '../../scripts/vite-offline.mjs';

// `base: './'` keeps every asset URL relative, so the build works under any path (GitHub Pages).
export default defineConfig({
  base: './',
  plugins: [
    react(),
    // Fonts, the AVIF/WebP encoders and the subject AI are cached when first used, not up front.
    offlineServiceWorker({ cachePrefix: 'framelumo-image-editor', onDemand: /avif_enc|webp_enc|encode\.worker|segment\.worker|ort-wasm|\.woff2$/, extra: ['favicon.svg', 'manifest.webmanifest'], shareTarget: true }),
  ],
  resolve: { dedupe: ['react', 'react-dom'] },
  // The codecs locate their .wasm files relative to their own modules, which pre-bundling would break.
  optimizeDeps: { exclude: ['@jsquash/avif', '@jsquash/webp'] },
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 2000 },
  server: { port: 5183 },
});

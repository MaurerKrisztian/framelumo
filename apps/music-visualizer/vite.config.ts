import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { offlineServiceWorker } from '../../scripts/vite-offline.mjs';

export default defineConfig({
    base: './',
    plugins: [
        react(),
        // Offline after the first visit. Sample tracks and fonts are cached when first used.
        offlineServiceWorker({ cachePrefix: 'framelumo-visualizer', onDemand: /\.mp3$|\.woff2?$|aac-encoder/, extra: ['logo.svg', 'manifest.webmanifest'], shareTarget: true }),
    ],
    worker: { format: 'es' },
    build: {
        target: 'es2022',
        chunkSizeWarningLimit: 1500,
    },
    server: {
        port: 5174,
    },
    test: {
        include: ['src/**/*.test.ts'],
    },
});

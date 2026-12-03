import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, normalize } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { offlineServiceWorker } from '../../scripts/vite-offline.mjs';

const require = createRequire(import.meta.url);
const pdfjsDir = dirname(require.resolve('pdfjs-dist/package.json'));

/**
 * Files pdf.js loads while it opens a PDF, only when that PDF needs them: character maps for
 * Chinese, Japanese and Korean text (cmaps), the 14 standard fonts (standard_fonts), WebAssembly
 * decoders for JPEG 2000 and JBIG2 scans and for colour profiles (wasm), and a CMYK profile (iccs).
 * Served from this app under pdfjs/ (never from a CDN), as in the PDF tools.
 */
const PDFJS_DIRS = ['cmaps', 'standard_fonts', 'wasm', 'iccs'];
const PDFJS_SKIP = /quickjs|nowasm_fallback/;

function pdfjsAssets(): Plugin {
  const files = PDFJS_DIRS.flatMap((dir) =>
    readdirSync(join(pdfjsDir, dir))
      .filter((f) => !PDFJS_SKIP.test(f))
      .map((f) => `${dir}/${f}`),
  );
  return {
    name: 'framelumo-pdfjs-assets',
    configureServer(server) {
      server.middlewares.use('/pdfjs/', (req, res, next) => {
        const path = normalize(decodeURIComponent((req.url ?? '').split('?')[0])).replace(/^[/\\]+/, '');
        const file = join(pdfjsDir, path);
        if (!files.includes(path.replace(/\\/g, '/')) || !existsSync(file) || !statSync(file).isFile()) return next();
        res.setHeader('Content-Type', path.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream');
        createReadStream(file).pipe(res);
      });
    },
    generateBundle() {
      for (const f of files) this.emitFile({ type: 'asset', fileName: `pdfjs/${f}`, source: readFileSync(join(pdfjsDir, f)) });
    },
  };
}

// `base: './'` keeps every asset URL relative, so the build works under any path (GitHub Pages).
export default defineConfig({
  base: './',
  plugins: [
    react(),
    pdfjsAssets(),
    // The app, pdf.js and the PDF writer are cached up front; ONNX Runtime and the reader's worker
    // the first time something is read (the models themselves live in the shared model cache), and
    // pdf.js's extra files the first time a PDF needs them.
    offlineServiceWorker({
      cachePrefix: 'framelumo-ocr',
      onDemand: /ort-wasm|ocr\.worker|^pdfjs\//,
      extra: ['favicon.svg', 'manifest.webmanifest'],
      shareTarget: true,
    }),
  ],
  resolve: { dedupe: ['react', 'react-dom'] },
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 4000 },
  server: { port: 5192 },
});

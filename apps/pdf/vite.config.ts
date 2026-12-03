import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, normalize } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { offlineServiceWorker } from '../../scripts/vite-offline.mjs';
import pages from './src/pages.json' with { type: 'json' };

const require = createRequire(import.meta.url);
const pdfjsDir = dirname(require.resolve('pdfjs-dist/package.json'));

/**
 * Files pdf.js loads while it reads a PDF, only when that PDF needs them: character maps for
 * Chinese, Japanese and Korean text (cmaps), the 14 standard fonts for PDFs that don't embed theirs
 * (standard_fonts), WebAssembly decoders for JPEG 2000 and JBIG2 images and for colour profiles
 * (wasm), and a CMYK profile (iccs). They are served from this app under pdfjs/ (never from a CDN,
 * so it works offline and nothing about the file is sent anywhere).
 */
const PDFJS_DIRS = ['cmaps', 'standard_fonts', 'wasm', 'iccs'];
// The scripting sandbox (forms with JavaScript) stays off, and every browser the tools support has
// WebAssembly, so the fallbacks aren't needed.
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

// One app with a page per PDF tool (each with its own URL, title and description for search
// engines). The pages share one bundle and switch between each other without reloading, so files
// stay open from one tool to the next. `base: './'` keeps every URL relative (GitHub Pages).
export default defineConfig({
  base: './',
  plugins: [
    react(),
    pdfjsAssets(),
    // pdf.js and pdf-lib are cached up front so every tool works offline; fonts for text you add,
    // the CJK maps and the image decoders are cached the first time a PDF needs them.
    offlineServiceWorker({
      cachePrefix: 'framelumo-pdf',
      onDemand: /^pdfjs\/|\.ttf$|fontkit/,
      extra: ['favicon.svg', 'manifest.webmanifest', ...pages.map((p) => `icons/${p.path}.svg`)],
      pages: pages.map((p) => `${p.path}/`),
      shareTarget: true,
    }),
  ],
  resolve: { dedupe: ['react', 'react-dom'] },
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 2500,
    rollupOptions: {
      // Paths are relative to this folder (the Vite root).
      input: Object.fromEntries([['index', 'index.html'], ...pages.map((p) => [p.path, `${p.path}/index.html`])]),
    },
  },
  server: { port: 5190 },
});

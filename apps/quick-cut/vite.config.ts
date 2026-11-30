import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/** Small deterministic string hash (FNV-1a) used to version the service worker cache. */
function fnv1a(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/**
 * Emits a versioned service worker that precaches the built app so QuickCut works offline after the
 * first visit. Page loads are network-first (new deploys show up immediately); hashed assets are
 * cache-first. The new worker waits for old tabs to close instead of taking over mid-session.
 */
function offlineServiceWorker(): Plugin {
  return {
    name: 'quickcut-offline-sw',
    apply: 'build',
    generateBundle(_options, bundle) {
      // Speech recognition (Whisper worker + ONNX Runtime, ~30 MB) is cached on first use instead.
      const onDemand = /ort-wasm|whisper\.worker/;
      const files = Object.keys(bundle).filter(
        (f) =>
          f !== 'index.html' &&
          !f.endsWith('.map') &&
          !f.endsWith('.woff') &&
          !onDemand.test(f) &&
          (!f.endsWith('.woff2') || f.includes('-latin-')),
      );
      const urls = ['./', 'favicon.svg', 'manifest.webmanifest', ...files];
      const version = fnv1a([...urls].sort().join('|'));
      const source = `// Generated at build time.
const CACHE = 'quickcut-${version}';
const URLS = ${JSON.stringify(urls)};
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => Promise.allSettled(URLS.map((u) => c.add(u)))));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('quickcut-') && k !== CACHE).map((k) => caches.delete(k)))));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put('./', copy));
          return res;
        })
        .catch(() => caches.match('./')),
    );
    return;
  }
  e.respondWith(
    caches.match(req, { ignoreSearch: true }).then(
      (hit) =>
        hit ||
        fetch(req).then((res) => {
          if (res.ok && res.type === 'basic') {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy));
          }
          return res;
        }),
    ),
  );
});
`;
      this.emitFile({ type: 'asset', fileName: 'sw.js', source });
    },
  };
}

// `base: './'` makes every asset URL relative, so the build works on GitHub Pages
// under any repository name (https://<user>.github.io/<repo>/) and on custom domains.
export default defineConfig({
  base: './',
  plugins: [react(), offlineServiceWorker()],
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

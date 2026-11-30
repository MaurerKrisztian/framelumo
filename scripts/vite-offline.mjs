// Vite plugin shared by the tools: emits a versioned service worker (sw.js) that precaches the built
// app so it works offline after the first visit. Page loads are network-first (new deploys show up
// immediately); hashed assets are cache-first. A new worker waits for old tabs to close instead of
// taking over mid-session. Register it from the app with `navigator.serviceWorker.register('./sw.js')`.
//
// With `shareTarget`, the worker also receives files shared to the installed app from other apps
// (the manifest's `share_target`, POST to ./share-target): it keeps them in Cache Storage and opens
// the tool with `#share=<id>`, where `listenForIncomingFiles` (@framelumo/media) picks them up.

/** Small deterministic string hash (FNV-1a) used to version the cache. */
function fnv1a(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/**
 * @param {{ cachePrefix: string, onDemand?: RegExp, extra?: string[], shareTarget?: boolean, pages?: string[] }} options
 *   cachePrefix: unique per app, e.g. 'quickcut' (old caches with this prefix are deleted)
 *   onDemand: build files that are cached on first use instead of up front (e.g. large ML runtimes)
 *   extra: public files to precache besides index.html (e.g. 'favicon.svg')
 *   shareTarget: handle files shared to the installed app (manifest `share_target` → ./share-target)
 *   pages: further HTML pages of a multi-page app, as folders relative to the app ('rotate-video/')
 * @returns {import('vite').Plugin}
 */
export function offlineServiceWorker({ cachePrefix, onDemand, extra = ['favicon.svg'], shareTarget = false, pages = [] }) {
  return {
    name: 'framelumo-offline-sw',
    apply: 'build',
    generateBundle(_options, bundle) {
      const files = Object.keys(bundle).filter(
        (f) =>
          !f.endsWith('.html') &&
          !f.endsWith('.map') &&
          !f.endsWith('.woff') &&
          !(onDemand && onDemand.test(f)) &&
          (!f.endsWith('.woff2') || f.includes('-latin-')),
      );
      const pageUrls = ['./', ...pages.map((p) => `./${p.replace(/^\.?\/+/, '').replace(/\/?$/, '/')}`)];
      const urls = [...pageUrls, ...extra, ...files];
      const version = fnv1a([...urls].sort().join('|'));
      const source = `// Generated at build time.
const CACHE = '${cachePrefix}-${version}';
const URLS = ${JSON.stringify(urls)};
const PAGES = ${JSON.stringify(pageUrls)}.map((p) => new URL(p, self.registration.scope).href);
const SHARE = ${shareTarget ? 'true' : 'false'};
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => Promise.allSettled(URLS.map((u) => c.add(u)))));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('${cachePrefix}-') && k !== CACHE).map((k) => caches.delete(k)))));
});
// The cached copy a page navigation falls back to: the page itself for known pages, else the app.
function pageKey(url) {
  const u = new URL(url);
  u.search = '';
  u.hash = '';
  u.pathname = u.pathname.replace(/index\\.html$/, '');
  if (!u.pathname.endsWith('/') && !/\\.[a-z0-9]+$/i.test(u.pathname)) u.pathname += '/';
  return PAGES.includes(u.href) ? u.href : PAGES[0];
}
async function receiveShare(req) {
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  try {
    const form = await req.formData();
    const cache = await caches.open('framelumo-share');
    let i = 0;
    for (const f of form.getAll('media')) {
      if (typeof f === 'string') continue;
      const key = new URL('__share/' + id + '/' + i++, self.registration.scope).href;
      const headers = { 'content-type': f.type || 'application/octet-stream', 'x-file-name': encodeURIComponent(f.name || 'shared-file'), 'x-created': String(Date.now()) };
      await cache.put(key, new Response(f, { headers }));
    }
  } catch (err) {
    // Open the tool anyway; it simply starts empty.
  }
  return Response.redirect(new URL('./#share=' + id, self.registration.scope).href, 303);
}
self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (SHARE && req.method === 'POST' && url.pathname.endsWith('/share-target')) {
    e.respondWith(receiveShare(req));
    return;
  }
  if (req.method !== 'GET') return;
  if (req.mode === 'navigate') {
    const key = pageKey(req.url);
    e.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(key, copy));
          }
          return res;
        })
        .catch(() => caches.match(key).then((hit) => hit || caches.match(PAGES[0]))),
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

# framelumo

A monorepo of client-side web tools, built into **one static website** and deployed to **GitHub Pages**:

| URL                      | Source                    | What it does                                                         |
| ------------------------ | ------------------------- | -------------------------------------------------------------------- |
| `/`                      | `apps/home`               | Tool list, quick tools, your files & storage                         |
| `/video-editor/`         | `apps/video-editor`       | Multi-track video & audio editor                                     |
| `/music-visualizer/`     | `apps/music-visualizer`   | Beat-synced music visualizer (Canvasbeats)                           |
| `/video-compressor/`     | `apps/video-compressor`   | Compress to a size limit (Discord 20 MB…), convert, GIF, extract audio |
| `/social-reframe/`       | `apps/social-reframe`     | 16:9 → 9:16 / 1:1 / 4:5 with face tracking (MediaPipe) and on-device captions |
| `/subtitle-generator/`   | `apps/subtitle-generator` | Whisper speech-to-text on the device; edit, SRT/VTT, burn-in, MKV    |
| `/audio-cleaner/`        | `apps/audio-cleaner`      | Noise removal (RNNoise), leveler, LUFS normalization, pause shortening, for audio and video |
| `/screen-recorder/`      | `apps/screen-recorder`    | Screen/window/tab or a selected area + camera bubble + mic/system audio → MP4 |
| `/background-remover/`   | `apps/background-remover` | On-device AI cut-outs: transparent PNG, colour, blur or a new background |
| `/image-compressor/`     | `apps/image-compressor`   | JPG/PNG/WebP/AVIF (Squoosh codecs) to a quality or size limit, resize, batch ZIP |
| `/video-tools/…`         | `apps/video-tools`        | Quick tools, one page each: rotate/flip, mute, speed, merge, extract frames, media info |

Until a custom domain is set the site lives at `https://maurerkrisztian.github.io/framelumo/`.

**Stack:** [pnpm workspaces](https://pnpm.io/workspaces) + [Turborepo](https://turborepo.com) (task running and caching).
Each app is an independent Vite project with its own dependencies (one app can stay on React 18 / Vite 5 while
another uses React 19 / Vite 8).

## Getting started

Needs Node 22.12+ (`.nvmrc`). pnpm comes from Corepack, pinned in `package.json`:

```bash
corepack enable
```

```bash
pnpm install
```

```bash
pnpm dev                         # every app at once (ports below)
```

```bash
pnpm dev:video-editor            # one app (also dev:home, dev:music-visualizer, dev:video-compressor, …)
```

Dev ports: home 5170, video-editor 5173, music-visualizer 5174, video-compressor 5175,
subtitle-generator 5176, screen-recorder 5177, image-compressor 5178, background-remover 5179,
audio-cleaner 5180, social-reframe 5181, video-tools 5182.

```bash
pnpm build                       # build all apps, then assemble them into dist/
```

```bash
pnpm preview                     # serve dist/ like GitHub Pages does, at http://localhost:4170/
```

```bash
pnpm preview --base /framelumo/  # same, mounted under the repo name like a project page
```

```bash
pnpm test && pnpm lint && pnpm typecheck
```

```bash
pnpm size                        # after pnpm build: first-load and total size of every app vs. its budget
```

Run any script of one app with `pnpm --filter @framelumo/<app> <script>`, for example
`pnpm --filter @framelumo/video-editor fixtures`.

## How the site is assembled

1. `turbo run build` builds every app into its own `apps/<app>/dist/`.
2. `scripts/assemble-site.mjs` copies `apps/home/dist` to `dist/` and each tool's build to `dist/<slug>/`, then:
   - adds `<link rel="canonical">` and `og:url` to every app's `index.html`,
   - writes `sitemap.xml`, `robots.txt`, a self-contained `404.html`, `.nojekyll`, and `CNAME` when a custom domain is set.

Apps are discovered from `apps/*/package.json`: any package with a `framelumo` field is part of the site.

```jsonc
"framelumo": {
  "slug": "video-editor",       // URL folder: /video-editor/ (lowercase-kebab-case, unique)
  "title": "Video Editor",      // shown on the home page
  "description": "…",           // shown on the home page
  "icon": "favicon.svg",        // optional, a file in the app's public/ folder
  "preview": "preview.svg",     // optional, card illustration (480×300) in the app's public/ folder
  "accent": ["#7c5cff", "#22d3ee"], // optional, card glow / border colours
  "tags": ["MP4", "GIF"],       // optional, feature chips on the card
  "order": 10,                  // optional, sort order on the home page
  "budget": { "initialKb": 300, "totalMb": 10 }, // optional, checked by `pnpm size` (see below)
  "pages": [                    // optional, further pages of a multi-page app (see "Quick tools")
    { "path": "rotate-video", "title": "Rotate & Flip Video", "description": "…", "icon": "icons/rotate-video.svg", "tags": ["…"] }
  ]
}
```

Every app must build with **relative asset URLs** (`base: './'` in `vite.config`), so it works at any path,
and must not assume it is at the domain root (no absolute `/foo` URLs, service worker registered as `./sw.js`).

## Adding a tool

1. Create `apps/<slug>/` (any Vite setup; copy an existing app's `vite.config` and `tsconfig` as a start).
2. In its `package.json`: name it `@framelumo/<slug>`, add the `framelumo` field above and `build` / `dev`
   scripts (plus `test`, `lint`, `typecheck` if it has them — Turborepo runs whatever exists).
3. Set `base: './'` and a free `server.port` in its Vite config.
4. `pnpm install`, then `pnpm build && pnpm preview`. It appears on the home page and in the sitemap.

Shared code goes in `packages/<name>` and is added to an app with `"@framelumo/<name>": "workspace:*"`.

To accept files from outside, call `useIncomingFiles` (`@framelumo/ui`) once, add the tool to
`TOOL_ACTIONS` in `packages/media/src/tools.ts` (so other tools offer it in their "Open in…" menu),
and give its `manifest.webmanifest` `file_handlers` and a `share_target` (copy one from an existing
tool) with `shareTarget: true` in its `offlineServiceWorker` options.

### Multi-page apps (quick tools)

`apps/video-tools` is one Vite build with one HTML page per tool (`rotate-video/index.html`, …), so
each task has its own URL, title and description for search engines while sharing code chunks. The
pages are listed in `framelumo.pages`; the site build gives each a canonical link and a sitemap
entry, and the home page lists them under "Quick tools". Deeper pages declare where the site root is
with `<meta name="framelumo:root" content="../../">` (used by the header link and hand-offs).

## Shared packages

Packages are plain TypeScript source (no build step): apps compile them with their own Vite and `tsc`, so a
change in a package shows up in every app immediately. Each package has `typecheck` and (where it has tests)
`test` scripts, run by Turborepo with the rest.

| Package              | What it holds                                                                                                         |
| -------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `@framelumo/ui`      | React UI kit: `AppShell` (header, privacy badge, footer), drop zone + page-wide drop/paste, buttons, segmented controls, choice tiles, trim slider, dialogs, toasts, hooks, the "Open in…" menu (`OpenInMenu`, `OpenInList`), `useIncomingFiles` and `BrowserSupport` (explains missing browser features up front). Import `@framelumo/ui/styles.css` once. |
| `@framelumo/media`   | Media helpers on Mediabunny/WebCodecs: `probe`, `convertMedia` / `convertToSize` (re-encodes until a file fits a size limit), `convertWith` (custom conversions), `videoToGif`, size/bitrate planning (`planForSize`), codec checks with WASM AAC/MP3 fallbacks, OPFS storage, downloads, ZIP, hand-off between tools and the tool registry, incoming files (hand-off, share target, file handlers), feature checks. Audio: streaming decode (`streamAudio`), LUFS meter (BS.1770), look-ahead limiter, silence detection, time-stretch. Framework-free modules are also exported on their own (`@framelumo/media/handoff`, `/tools`, `/storage`, …) for apps that don't need Mediabunny. |
| `@framelumo/whisper` | On-device speech recognition: the Whisper worker (Transformers.js + ONNX Runtime, WebGPU or WASM), `decodeSpeechAudio`, `transcribeAudio`, caption grouping, caption styles (`drawCaption`), SRT/VTT parsing and writing. Used by the subtitle generator, the video editor and social reframe. |

`scripts/vite-offline.mjs` is a Vite plugin that gives a tool an offline service worker (`offlineServiceWorker({ cachePrefix })`).

### Passing files between tools

Every tool is served from the same origin, so they share the browser's Origin Private File System. A tool
calls `sendToTool('video-compressor', file, { intent: 'discord' })`; the file is stored in OPFS and the other
tool opens with `#handoff=<id>` and picks it up with `listenForIncomingFiles()` (or the `useIncomingFiles`
hook). Nothing is uploaded. The "Open in…" menu (`OpenInMenu` in `@framelumo/ui`) lists every tool that
accepts the file's kind, from the registry in `packages/media/src/tools.ts`, so results can move on to
the next tool (compress, add subtitles, clean the sound, reframe, remove a background…). The home page
lists stored recordings and hand-offs under "Your files & storage", with sizes and buttons to free space.
In development each app runs on its own port (a separate origin), so hand-off only works in the assembled
site (`pnpm build && pnpm preview`).

When a tool is installed as an app, files also arrive from outside: "Open with…" on the desktop
(`file_handlers` in the manifest, delivered through `launchQueue`) and the share sheet on phones
(`share_target`: the service worker stores the shared files and opens the tool with `#share=<id>`).
`listenForIncomingFiles` handles all three.

## Size budgets

`pnpm size` (run after `pnpm build`, and in CI) prints each app's first load (the JS and CSS a page needs
before it works, gzip) and total build size, and fails when an app is over the `budget` in its
`framelumo` field. Heavy parts (AI runtimes, models, WASM codecs, encoders) should be loaded with a
dynamic `import()` so they don't count towards the first load.

## Deploying

`.github/workflows/deploy.yml` lints, tests, builds and checks size budgets on every push and pull
request, and deploys `dist/` to GitHub Pages on pushes to `main`.

One-time setup: **Settings → Pages → Build and deployment → Source: GitHub Actions**.

### Custom domain

1. Point the domain at GitHub Pages (a `CNAME` DNS record for `www` → `<user>.github.io`).
2. In **Settings → Secrets and variables → Actions → Variables**, add
   `SITE_URL` = `https://www.yourdomain.com` and `CUSTOM_DOMAIN` = `www.yourdomain.com`
   (or change the defaults in `site.config.mjs`).
3. Push. The build writes `dist/CNAME` and uses the domain for canonical links and the sitemap.
   Then turn on **Enforce HTTPS** in the Pages settings.

## Subfolders vs. subdomains

The site uses **subfolders** (`yourdomain.com/video-editor/`):

- **SEO:** everything is one site, so links and authority earned by any tool help all of them and the home
  page. Search engines tend to treat subdomains (`video-editor.yourdomain.com`) as separate sites that each
  build authority on their own.
- **Hosting:** one GitHub Pages site serves exactly one domain or subdomain. Subdomains would need one repository
  (or another host) per tool.

If a tool ever needs its own subdomain, its `dist/` can be deployed on its own anywhere, since every app uses
relative paths.

Note: `robots.txt` and `sitemap.xml` are only picked up by crawlers at the root of a domain. On
`<user>.github.io/framelumo/` submit the sitemap URL in Google Search Console directly; with a custom domain
they work as is.

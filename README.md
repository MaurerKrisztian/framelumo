# framelumo

A monorepo of client-side web tools, built into **one static website** and deployed to **GitHub Pages**:

| URL                      | Source                    | What it does                                                         |
| ------------------------ | ------------------------- | -------------------------------------------------------------------- |
| `/`                      | `apps/home`               | Tool list                                                            |
| `/video-editor/`         | `apps/video-editor`       | Multi-track video & audio editor                                     |
| `/music-visualizer/`     | `apps/music-visualizer`   | Beat-synced music visualizer (Canvasbeats)                           |
| `/video-compressor/`     | `apps/video-compressor`   | Compress to a size limit (Discord 20 MB…), convert, GIF, extract audio |
| `/subtitle-generator/`   | `apps/subtitle-generator` | Whisper speech-to-text on the device; edit, SRT/VTT, burn-in, MKV    |
| `/screen-recorder/`      | `apps/screen-recorder`    | Screen/window/tab or a selected area + camera bubble + mic/system audio → MP4 |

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
subtitle-generator 5176, screen-recorder 5177.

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
  "order": 10                   // optional, sort order on the home page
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

## Shared packages

Packages are plain TypeScript source (no build step): apps compile them with their own Vite and `tsc`, so a
change in a package shows up in every app immediately. Each package has `typecheck` and (where it has tests)
`test` scripts, run by Turborepo with the rest.

| Package              | What it holds                                                                                                         |
| -------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `@framelumo/ui`      | React UI kit: `AppShell` (header, privacy badge, footer), drop zone + page-wide drop/paste, buttons, segmented controls, choice tiles, trim slider, dialogs, toasts, hooks. Import `@framelumo/ui/styles.css` once. |
| `@framelumo/media`   | Media helpers on Mediabunny/WebCodecs: `probe`, `convertMedia` / `convertToSize` (re-encodes until a file fits a size limit), `videoToGif`, size/bitrate planning (`planForSize`), codec checks with WASM AAC/MP3 fallbacks, OPFS storage, downloads, hand-off between tools. |
| `@framelumo/whisper` | On-device speech recognition: the Whisper worker (Transformers.js + ONNX Runtime, WebGPU or WASM), `decodeSpeechAudio`, `transcribeAudio`, caption grouping, SRT/VTT parsing and writing. Used by the subtitle generator and the video editor. |

`scripts/vite-offline.mjs` is a Vite plugin that gives a tool an offline service worker (`offlineServiceWorker({ cachePrefix })`).

### Passing files between tools

Every tool is served from the same origin, so they share the browser's Origin Private File System. A tool
calls `sendToTool('video-compressor', file, { intent: 'discord' })`; the file is stored in OPFS and the other
tool opens with `#handoff=<id>` and picks it up with `receiveHandoff()`. Nothing is uploaded. This is how the
screen recorder offers "Compress for Discord", "Add subtitles" and "Edit in Video Editor". In development each
app runs on its own port (a separate origin), so hand-off only works in the assembled site
(`pnpm build && pnpm preview`).

## Deploying

`.github/workflows/deploy.yml` lints, tests and builds on every push and pull request, and deploys `dist/`
to GitHub Pages on pushes to `main`.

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

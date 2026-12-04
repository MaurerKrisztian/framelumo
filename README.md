# Framelumo

**A free creative toolkit for video, audio, images and PDFs that runs entirely in your browser.**
Record, edit, retouch, voice, clean up, caption, reframe, compress, convert, merge and sign without uploading a single file,
without an account and without a watermark. Every tool works with every other one: what one tool
makes, the next one can open.

**Try it:** https://framelumo.com/

## What's in the box

| Tool | What it does |
| --- | --- |
| [Video Editor](https://framelumo.com/video-editor/) | Multi-track editor: cut, trim, text, transitions, keyframes, auto captions, export MP4/WebM/GIF |
| [Audio Editor](https://framelumo.com/audio-editor/) | Cut, trim, fade and join audio, record a voice-over, waveform and spectrogram views, effects you hear while you tweak them (EQ, compressor, reverb, echo, AI noise reduction, speed, pitch); MP3/WAV/M4A/OGG/FLAC |
| [Music Mixer](https://framelumo.com/music-mixer/) | Mix songs into one seamless track: tempo, beats and key detected, smooth song order, beat-matched transitions (blend, bass swap, filter, echo out), even loudness; mixes of any length to MP3/WAV/M4A/OGG/FLAC with a tracklist and CUE sheet |
| [Image Editor](https://framelumo.com/image-editor/) | Crop, straighten, GPU light & colour adjustments, tone curve, colour mixer, 24 filters, auto-enhance; masks (brush, radial, linear, AI subject/background) with background blur and removal; text, shapes, drawing, stickers, blur/pixelate, layers; saved as you work; PNG/JPG/WebP/AVIF |
| [Text to Speech](https://framelumo.com/text-to-speech/) | Natural AI voices on your device (Kokoro, Supertonic): voice-overs, dialogues with a voice per speaker, subtitles to a timed voice-over |
| [Screen Recorder](https://framelumo.com/screen-recorder/) | Screen, window, tab or an area, with a camera bubble and mic + system audio, no time limit |
| [Video Compressor & Converter](https://framelumo.com/video-compressor/) | Hit any size limit (Discord's 20 MB…), convert between MP4, WebM, MOV, MKV, GIF, MP3 |
| [Subtitle Generator](https://framelumo.com/subtitle-generator/) | Speech to subtitles with Whisper on your device, 30+ languages, SRT/VTT or burned in |
| [Audio Cleaner](https://framelumo.com/audio-cleaner/) | AI noise removal, leveler, -16/-14 LUFS loudness, shorter pauses, for audio and videos |
| [Social Reframe](https://framelumo.com/social-reframe/) | Landscape to 9:16 / 1:1 / 4:5 for Shorts, Reels and TikTok; the crop follows faces |
| [Background Remover](https://framelumo.com/background-remover/) | Cut out people, products and pets; transparent PNG, colour, blur or a new photo |
| [Image Compressor](https://framelumo.com/image-compressor/) | JPG, PNG, WebP and AVIF with the Squoosh codecs, to a quality or a size limit, in batches |
| [Music Visualizer](https://framelumo.com/music-visualizer/) | Beat-synced music visualizer: 50+ looks, kick and drop detection, MP4 export |
| [Vocal Remover](https://framelumo.com/vocal-remover/) | Vocals and instrumental (karaoke) or four stems with HT-Demucs on your device; videos keep their picture |
| [Object Remover](https://framelumo.com/object-remover/) | Paint over people, objects or blemishes and LaMa fills them in, at full resolution, with undo |
| [Image Upscaler](https://framelumo.com/image-upscaler/) | 2× or 4× with Real-ESRGAN on your device, before/after compare, batch + ZIP |
| [Image to Text (OCR)](https://framelumo.com/image-to-text/) | Copy the text out of screenshots, photos and scanned PDFs with PaddleOCR on your device, 60+ languages, in reading order; searchable PDFs |
| [Zip & Unzip](https://framelumo.com/zip/) | Make ZIP, 7Z, TAR.GZ (AES-256 passwords, folders, huge files); open ZIP, RAR, 7Z, TAR, XZ, ZST, ISO… |
| [Quick video tools](https://framelumo.com/video-tools/) | Stabilize shaky videos, rotate & flip, remove audio, change speed, merge, extract frames, media info |
| [PDF Tools](https://framelumo.com/pdf/) | 20 PDF tools in one place: merge, split, organize, compress, edit (text, pictures, shapes, highlights), sign, fill in forms, redact, crop, page numbers, watermarks, protect/unlock, PDF ↔ JPG/PNG, PDF to text |

## Why tools that run in the browser?

Most "free online" media tools upload your file to a server, process it there and send it back.
Framelumo does the work on your own device instead, and that changes a lot:

- **Private by design.** Your files never leave your computer or phone. There is no upload, no copy
  on someone else's server, nothing to leak and nothing to delete later. Client footage, contracts,
  voice notes and family videos stay yours. (Open the network tab and check.)
- **No waiting for uploads.** A 2 GB screen recording starts processing the moment you drop it, and
  the result is ready on your disk the moment it's done. No upload bar, no download link, no queue.
- **Free for real.** Without servers doing the heavy lifting there is no compute bill to pass on:
  no credits, no paywall after three files, no size caps, no sign-up, no watermark.
- **Fast, on your own hardware.** WebCodecs drives your graphics card's video encoder, WebGPU runs
  the AI models, WebGL renders photo edits, and WebAssembly runs the same codecs the pros use
  (MozJPEG, libavif, RNNoise, ONNX Runtime). Large files stream from and to disk, so they don't have
  to fit in memory.
- **Works offline.** Every tool is an installable web app with an offline cache: once it has loaded
  (and its AI model has been downloaded, once), it works on a plane.
- **Nothing to install, everywhere.** Windows, macOS, Linux, ChromeOS and Android, in any modern
  browser. Install a tool as an app and it shows up in "Open with…" and the share sheet.
- **Open and cheap to run.** It's a static website on GitHub Pages: every visitor brings their own
  computing power, so it scales to any number of users for free, and all the code is right here.

The honest trade-offs: you need a recent browser (Chrome, Edge, Firefox or Safari), heavy jobs are
only as fast as your device, and the AI tools download their model the first time (from Hugging Face
or Google's model storage; your files are never sent anywhere).

## AI agents can use every tool (WebMCP)

Every page offers its features as [WebMCP](https://webmachinelearning.github.io/webmcp/) tools, so
an AI agent in the browser (built into the browser or an extension) can use Framelumo the way a
person would: "make this photo brighter, crop it to 4:5 and add a title", "read this script with a
British voice and put it under my screen recording", "compress these videos for Discord".

- The tools call the same code as the buttons, so the user sees every step on the page, and the
  image editor's edits can be undone like any other.
- Files go in and out through **My files**: tools take a My files key (or a URL) and save their
  results there, so one tool's output is the next one's input. `list_my_files`,
  `open_framelumo_tool` and `list_framelumo_tools` are on every page.
- It costs nothing in browsers without WebMCP: pages only check whether `document.modelContext` (or
  the older `navigator.modelContext`) exists. The tools themselves are separate chunks, downloaded
  only when it does and only after the page has rendered. Nothing is polyfilled.
- Input is checked against each tool's JSON Schema first; problems come back as messages the agent
  can act on, and long jobs report their result when they finish.
- [`llms.txt`](https://framelumo.com/llms.txt) tells AI assistants about WebMCP and lists every
  tool with its WebMCP tools, from the same directory `list_framelumo_tools` returns
  (`packages/webmcp/src/directory.ts`).

## Everything works together

The tools are one site, so they share one place on your device to keep files: **My files**.

- **Save any result** with "Save to My files": a compressed video, a cleaned-up podcast, a cut-out
  photo, a reframed clip, extracted frames. Screen recordings land there automatically.
- **Open it in any tool** with the "My files" button (in every tool's header and drop zone), or send
  a result straight on with **"Open in…"**: record your screen, shorten the pauses in the Audio
  Cleaner, add subtitles, reframe it to 9:16 and compress it for Discord, without downloading and
  re-uploading anything in between.
- **Manage it** in the same dialog or on the home page: thumbnails, sizes, which tool made what,
  rename, download, delete, plus a storage overview (recordings, AI models, offline copies…) with a
  button to free each kind of space.

Files are kept in your browser's private storage for this site (the Origin Private File System),
read from disk when a tool opens them, and never synced or uploaded. Installed as an app, the tools
also accept files from outside: "Open with…" on the desktop and the share sheet on phones.

---

# For developers

A monorepo of client-side web tools, built into **one static website** and deployed to **GitHub Pages**.

| URL                      | Source                    | What it is                                                           |
| ------------------------ | ------------------------- | -------------------------------------------------------------------- |
| `/`                      | `apps/home`               | Tool list, quick tools, PDF tools, My files & storage                |
| `/video-editor/`         | `apps/video-editor`       | Multi-track video & audio editor                                     |
| `/audio-editor/`         | `apps/audio-editor`       | Waveform editor: piece-table edits, Web Audio live effects, RNNoise   |
| `/music-mixer/`          | `apps/music-mixer`        | DJ mixer: beat/key analysis, beat-matched rendering in a worker → AudioWorklet, streamed export |
| `/image-editor/`         | `apps/image-editor`       | Photo editor and design canvas: WebGL2 pipeline, Canvas 2D layers    |
| `/text-to-speech/`       | `apps/text-to-speech`     | Kokoro and Supertonic voices (Transformers.js) in a worker           |
| `/music-visualizer/`     | `apps/music-visualizer`   | Beat-synced music visualizer                                         |
| `/video-compressor/`     | `apps/video-compressor`   | Compress to a size limit, convert, GIF, extract audio                |
| `/social-reframe/`       | `apps/social-reframe`     | Reframing with face tracking (MediaPipe) and on-device captions      |
| `/subtitle-generator/`   | `apps/subtitle-generator` | Whisper speech-to-text on the device; edit, SRT/VTT, burn-in, MKV    |
| `/audio-cleaner/`        | `apps/audio-cleaner`      | RNNoise, leveler, LUFS normalization, pause shortening               |
| `/screen-recorder/`      | `apps/screen-recorder`    | Screen/window/tab or an area + camera bubble + mic/system audio → MP4 |
| `/background-remover/`   | `apps/background-remover` | Segmentation models (Transformers.js) and canvas compositing         |
| `/image-compressor/`     | `apps/image-compressor`   | Squoosh codecs (`@jsquash/*`) in a pool of workers                   |
| `/vocal-remover/`        | `apps/vocal-remover`      | HT-Demucs stem separation (ONNX Runtime Web) with JS STFT/iSTFT       |
| `/object-remover/`       | `apps/object-remover`     | LaMa inpainting (ONNX Runtime Web) on a painted mask                 |
| `/image-upscaler/`       | `apps/image-upscaler`     | Real-ESRGAN in tiles (ONNX Runtime Web)                              |
| `/image-to-text/`        | `apps/image-to-text`      | PaddleOCR (ONNX Runtime Web) in a worker, layout analysis, searchable PDFs |
| `/zip/`                  | `apps/zip`                | zip.js, a TAR writer/reader, browser gzip, 7-Zip in WebAssembly      |
| `/video-tools/…`         | `apps/video-tools`        | Quick tools, one page each (a multi-page Vite app)                   |
| `/pdf/…`                 | `apps/pdf`                | PDF tools, one page each: pdf.js to view, pdf-lib in a worker to edit |

The site is live at `https://framelumo.com/` (GitHub Pages, DNS on Cloudflare).

**Stack:** [pnpm workspaces](https://pnpm.io/workspaces) + [Turborepo](https://turborepo.com) (task running and caching).
Each app is an independent Vite project with its own dependencies (one app can stay on React 18 / Vite 5 while
another uses React 19 / Vite 8).

## Getting started

Needs Node 22.18+ (`.nvmrc`; the site build loads a TypeScript file directly). pnpm comes from
Corepack, pinned in `package.json`:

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
audio-cleaner 5180, social-reframe 5181, video-tools 5182, image-editor 5183, text-to-speech 5184,
zip 5185, vocal-remover 5186, image-upscaler 5187, object-remover 5188, audio-editor 5189, pdf 5190,
music-mixer 5191, image-to-text 5192.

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
pnpm test:e2e                    # build, then drive every tool in Chrome (see "End-to-end tests")
```

```bash
pnpm size                        # after pnpm build: first-load and total size of every app vs. its budget
```

Run any script of one app with `pnpm --filter @framelumo/<app> <script>`, for example
`pnpm --filter @framelumo/video-editor fixtures`.

## End-to-end tests

`e2e/` holds [Playwright](https://playwright.dev) tests that use each tool the way a person would,
in a real browser, against the assembled site (`dist/`, served under `/framelumo/` like GitHub
Pages): open a file, run the tool's main job, download the result and check it. Results are
checked outside the page: videos with Mediabunny in Node (container, codecs, size, length),
pictures by their pixels, ZIPs by their contents, PDFs with pdf.js in Node (pages, text, pictures,
passwords, form values).

| Spec | Covers |
| --- | --- |
| `home` | Every tool and quick tool is listed; every page starts without errors or outside requests |
| `video-editor` | Import a clip, trim it with the keyboard, export MP4 |
| `image-editor` | Crop 1:1 + B&W filter → PNG; blank canvas + text + undo → resized JPG; radial mask darkens the export, tone curve, the edit reopening after a reload |
| `audio-editor` | Cut/undo/redo/fade → MP3; shorter pauses → WAV; volume, echo, normalize, noise reduction, speed, pitch, tones checked in the saved audio; M4A/OGG; joining files; copy/paste; recording; a tone at the right row of the spectrogram |
| `video-compressor` | Fit Discord's 20 MB (H.264/AAC MP4); convert to WebM (VP9/Opus) |
| `video-tools` | Media info, remove audio, rotate, 2× speed, merge two clips, extract frames, stabilize a shaky clip (shake removed, size and sound kept) |
| `audio-cleaner` | Noise removal + -16 LUFS, with the voice still in time; shortening a long pause |
| `music-visualizer` | Tempo detection (120 BPM), MP4 render |
| `music-mixer` | Tempo detection of three songs, ordering by tempo, playback, beat-matched MP3 export with tracklist and CUE sheet; a transition edit and undo; the mix reopening after a reload, its songs found again by name and size |
| `screen-recorder` | Record Chrome's fake screen with sound to MP4 |
| `subtitle-generator` | Import SRT, edit, export SRT/VTT; burn captions into the video |
| `social-reframe` | Landscape to 9:16 MP4 |
| `image-compressor` | JPG → smaller WebP; batch under 20 kB each as a ZIP |
| `pdf` | Open files on the hub, merge them, compress the result via "Continue with"; split into a ZIP; turn and delete pages; compress photos; pictures → PDF → JPGs; add text; sign; fill in a form; password on and off; page numbers; watermark; redact emails; save the text; change title and author |
| `my-files` | Save to My files, find it on the home page, open it in another tool; "Open in…" hand-off |
| `gpu` | A software WebGPU adapter isn't taken for a graphics card; the no-GPU notice and the Linux flags hint |
| `ai` (opt-in) | Background removal (and in the Image Editor), text to speech, speech to subtitles with Whisper, reading the text in a picture (OCR) and making it a searchable PDF |

```bash
pnpm test:e2e                                                # build the site, then run every test
```

```bash
pnpm --filter @framelumo/e2e e2e tests/video-tools.spec.ts   # run some tests against the current dist/
```

```bash
pnpm --filter @framelumo/e2e e2e:ui                          # Playwright's UI: watch, step through, pick tests
```

```bash
E2E_AI=1 pnpm --filter @framelumo/e2e e2e tests/ai.spec.ts   # AI tools: downloads ~200 MB of models once
```

```bash
E2E_AI=1 E2E_GPU=1 pnpm --filter @framelumo/e2e e2e tests/ai.spec.ts   # the same on the graphics card
```

- The tests run in Google Chrome (`channel: 'chrome'`), not Playwright's bundled Chromium, because
  the tools read and write H.264 and AAC. If Chrome isn't installed:
  `pnpm --filter @framelumo/e2e exec playwright install chrome`. `E2E_CHANNEL=msedge` uses Edge.
- Requests to other hosts are blocked, so the tests also check that nothing is uploaded; a test that
  needs the network says so with `test.use({ allowNetwork: true })`. Uncaught page errors fail a test.
- The AI tests run in a Chrome profile kept in `e2e/.cache/`, so the models are downloaded once and
  then cached like a visitor's browser caches them. Headless Chrome has no WebGPU, so the models
  run on the CPU there. With `E2E_GPU=1` they run in a visible Chrome window started with
  `--enable-unsafe-webgpu --enable-features=Vulkan` (what Chrome on Linux needs for WebGPU), and
  the tests check that every model reported the GPU and never fell back to the CPU. The GPU models
  are bigger downloads (about 550 MB the first time).
- Headless Chrome draws WebGL in software, so the music visualizer test renders only half a second.
- Fixtures are small committed files in `e2e/fixtures/` (regenerate them with
  `pnpm --filter @framelumo/e2e fixtures`, needs ffmpeg); audio clips are synthesized in
  `e2e/support/media.ts`, PDFs with pdf-lib in `e2e/support/pdf.ts`.
- On failure, the trace and a screenshot are in `e2e/test-results/`;
  `pnpm --filter @framelumo/e2e e2e:report` opens the HTML report.

## How the site is assembled

1. `turbo run build` builds every app into its own `apps/<app>/dist/`.
2. `scripts/assemble-site.mjs` copies `apps/home/dist` to `dist/`, each tool's build to `dist/<slug>/` and
   `site-root/` (social preview images and icons) to `dist/`, then:
   - adds what search engines and social sites read to every page, and an About section to tool pages
     (see [SEO](#seo)),
   - writes `sitemap.xml`, `robots.txt`, `llms.txt`, a self-contained `404.html`, `.nojekyll`, and `CNAME`
     when a custom domain is set.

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
  "category": "UtilitiesApplication", // optional, schema.org applicationCategory (default MultimediaApplication)
  "about": false,               // optional, for apps that fill the window: no static About section (see SEO)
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
4. Give its `index.html` a `<title>`, a meta description, `og:title` and `og:description` (copy an existing
   app's), and render it with `AppShell` (`@framelumo/ui`) or give it an `<h1>` of its own.
5. `pnpm install`, then `pnpm og` (its social preview image), then `pnpm build && pnpm preview`. It appears
   on the home page, in the sitemap and in every other tool's About section.

Shared code goes in `packages/<name>` and is added to an app with `"@framelumo/<name>": "workspace:*"`.

To let AI agents use the tool, give it a `src/webmcp.ts` that makes its tools (see any app) and call
`useWebMcpTools(() => import('./webmcp'), (m) => m.myTools(…))` in its component, so the tools load
only in browsers with WebMCP (import nothing else from `./webmcp` except types); describe each tool
for an agent, take files with `resolveFileInput` and save results with `saveOutput`
(`@framelumo/webmcp/site`), and add its tool names to `DIRECTORY` in `packages/webmcp/src/directory.ts`.

To accept files from outside, call `useIncomingFiles` (`@framelumo/ui`) once, give `AppShell` its
`tool` slug and a `library` import config (for the "My files" picker), add the tool to `TOOL_ACTIONS` and
`TOOL_TITLES` in `packages/media/src/tools.ts` (so other tools offer it in their "Open in…" menu),
and give its `manifest.webmanifest` `file_handlers` and a `share_target` (copy one from an existing
tool) with `shareTarget: true` in its `offlineServiceWorker` options.

### Multi-page apps (quick tools)

`apps/video-tools` is one Vite build with one HTML page per tool (`rotate-video/index.html`, …), so
each task has its own URL, title and description for search engines while sharing code chunks. The
pages are listed in `framelumo.pages`; the site build gives each a canonical link, a sitemap
entry, its own preview image and structured data, and the home page lists them under
"Quick tools". Deeper pages declare where the site root is with
`<meta name="framelumo:root" content="../../">` (used by the header link and hand-offs).

## Shared packages

Packages are plain TypeScript source (no build step): apps compile them with their own Vite and `tsc`, so a
change in a package shows up in every app immediately. Each package has `typecheck` and (where it has tests)
`test` scripts, run by Turborepo with the rest.

| Package              | What it holds                                                                                                         |
| -------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `@framelumo/ui`      | React UI kit: `AppShell` (header, privacy badge, footer), drop zone + page-wide drop/paste, buttons, segmented controls, choice tiles, trim slider, dialogs, toasts, hooks, the "Open in…" menu (`OpenInMenu`, `OpenInList`), My files (`MyFilesButton`, `LibraryDialog`, `SaveToLibraryButton`), `useIncomingFiles` and `BrowserSupport` (explains missing browser features up front). Import `@framelumo/ui/styles.css` once. |
| `@framelumo/media`   | Media helpers on Mediabunny/WebCodecs: `probe`, `convertMedia` / `convertToSize` (re-encodes until a file fits a size limit), `convertWith` (custom conversions), `videoToGif`, size/bitrate planning (`planForSize`), codec checks with WASM AAC/MP3 fallbacks, OPFS storage, downloads, ZIP, My files (the shared library), hand-off between tools and the tool registry, incoming files (hand-off, share target, file handlers), feature checks. Audio: streaming decode (`streamAudio`), LUFS meter (BS.1770), look-ahead limiter, silence detection, time-stretch. Framework-free modules are also exported on their own (`@framelumo/media/handoff`, `/tools`, `/storage`, …) for apps that don't need Mediabunny. |
| `@framelumo/webmcp`  | WebMCP: `registerTools` (feature detection, AbortSignal unregistering, the older `navigator.modelContext`), input validation against each tool's JSON Schema, results (`jsonResult`, `imageResult`, `ToolError`), `waitFor`. `@framelumo/webmcp/site` holds the tools every page shares (tool list, My files, opening another tool) and `resolveFileInput` / `saveOutput` for taking files from agents and handing results back. `@framelumo/webmcp/detect` is the only part pages load up front. React tools use `useWebMcpTools` from `@framelumo/ui`; `AppShell` registers the shared tools. |
| `@framelumo/whisper` | On-device speech recognition: the Whisper worker (Transformers.js + ONNX Runtime, WebGPU or WASM), `decodeSpeechAudio`, `transcribeAudio`, caption grouping, caption styles (`drawCaption`), SRT/VTT parsing and writing. Used by the subtitle generator, the video editor and social reframe. |

`scripts/vite-offline.mjs` is a Vite plugin that gives a tool an offline service worker (`offlineServiceWorker({ cachePrefix })`).

### My files and passing files between tools

Every tool is served from the same origin, so they share the browser's Origin Private File System.

**My files** (`packages/media/src/library.ts`) is the shared library on top of it: `saveToLibrary(file,
{ from })` keeps a copy (with a thumbnail) in `library/`, and `listLibrary()` returns it together with the
screen recorder's `recordings/` and the temporary hand-offs, newest first. `onLibraryChange` fires in every
open tab when something changes (BroadcastChannel). In React tools, pass `tool` and `library={{ accept,
onFiles, multiple }}` to `AppShell` (and `library` to `DropZone`) to get the "My files" button and picker;
`SaveToLibraryButton` and the "Open in…" menu save results. Apps on other UI stacks (the video editor and
music visualizer) use the same functions with their own dialogs.

To hand a file to another tool directly, a tool
calls `sendToTool('video-compressor', file, { intent: 'discord' })`; the file is stored in OPFS and the other
tool opens with `#handoff=<id>` and picks it up with `listenForIncomingFiles()` (or the `useIncomingFiles`
hook). Nothing is uploaded. The "Open in…" menu (`OpenInMenu` in `@framelumo/ui`) lists every tool that
accepts the file's kind, from the registry in `packages/media/src/tools.ts`, so results can move on to
the next tool (compress, add subtitles, clean the sound, reframe, remove a background…). Hand-offs are
temporary (a day); My files lists them with a "Keep" button. The home page shows My files with a storage
overview and buttons to free each kind of space. In development each app runs on its own port (a separate origin), so hand-off only works in the assembled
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

The site is served at `framelumo.com`, with `www.framelumo.com` redirecting to it. How it is wired:

1. **DNS (Cloudflare, all records "DNS only", not proxied):** `A` records on `@` →
   `185.199.108.153`, `185.199.109.153`, `185.199.110.153`, `185.199.111.153`; `AAAA` records on `@` →
   `2606:50c0:8000::153` … `2606:50c0:8003::153`; `CNAME` `www` → `maurerkrisztian.github.io`.
   Turning on Cloudflare's proxy would stop GitHub from renewing the HTTPS certificate.
2. **Settings → Pages → Custom domain:** `framelumo.com`, with **Enforce HTTPS** on. With a GitHub Actions
   deploy this setting is what counts; the `dist/CNAME` file is only informational.
3. **Settings → Secrets and variables → Actions → Variables:** `SITE_URL` = `https://framelumo.com` and
   `CUSTOM_DOMAIN` = `framelumo.com` (the same values are the defaults in `site.config.mjs`). The build uses
   them for canonical links, `og:url`, the sitemap and `dist/CNAME`.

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

## SEO

Titles and descriptions are written by hand in each app's `index.html` (`<title>`, meta description,
`og:title`, `og:description`). Everything else is generated when the site is assembled
(`scripts/seo.mjs`), from those and the `framelumo` field of each `package.json`:

- **Every page:** canonical URL, `robots` (large image previews allowed), Open Graph and Twitter card tags
  with a 1200×630 preview image, and structured data (JSON-LD): the site and its publisher on every page,
  each tool as a free `WebApplication` with its features, and breadcrumbs. The home page lists every tool
  (`ItemList`).
- **Tool pages:** an About section (the page's title and description, its tags as highlights, why it is
  private and free, and links to every other tool and quick tool). It is static HTML after `#root`, so
  crawlers that don't run JavaScript read it too; `AppShell` moves it between the tool and the footer, and it
  stays hidden until then. Apps that fill the window (`"about": false`) skip it.
- **`sitemap.xml`** with each page's `<lastmod>` from the date of its app's last commit (the workflow checks
  out the full history for that), **`robots.txt`** pointing to it, and **`llms.txt`** describing the site,
  its tools and the WebMCP tools AI agents can call on each page.

The preview images (`site-root/og/`), the logo for structured data (`site-root/logo.png`),
`apple-touch-icon.png` and `favicon.ico` are rendered from each tool's title, description, tags, accent
colours and preview art, with the site's fonts, and committed. Run `pnpm og` after changing any of those or
adding a tool (it uses Google Chrome through Playwright, like the e2e tests). A page without its own image
uses the home page's, and the build warns about it.

`e2e/tests/seo.spec.ts` checks the assembled site: every page in the sitemap has one canonical URL, the
social tags, an existing preview image and valid structured data, and every link in the About sections
works.

After deploying, add the site to [Google Search Console](https://search.google.com/search-console) and
[Bing Webmaster Tools](https://www.bing.com/webmasters) (it can import from Search Console) and submit
`https://framelumo.com/sitemap.xml`. The tools get no software-app rich results, which need ratings or
reviews, so Search Console may list them as "missing aggregateRating". The breadcrumbs, site name and
logo work without those.

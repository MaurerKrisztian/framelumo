# Video Editor

A fast, private video & audio editor that runs **entirely in your browser**. Nothing is uploaded — files are read
straight from your disk, edited on your GPU and exported locally.

Easy for quick jobs (trim a clip, cut out the boring part, export in seconds), with enough depth for real projects
(multi-track timeline, keyframes, color grading, chroma key, transitions, text).

## Features

**Cutting & editing**
- Drop in video, audio or images (MP4, MOV, WebM, MKV, MP3, WAV, OGG, FLAC, AAC, PNG/JPG/WebP/SVG…) — multi-GB files are read lazily, never loaded into memory.
- Multi-track timeline with a **magnetic main track** (clips stay packed; drag to reorder), free overlay & audio tracks.
- Split (`S`), ripple trim to playhead (`Q` / `W`), delete with or without closing the gap, duplicate, copy/paste, nudge.
- In/out range: cut a range out of every track or keep only the range.
- Snapping to cuts, playhead, markers and range; markers; marquee selection; zoom at cursor; undo/redo for everything.
- Speed 0.1×–8×, detach audio, freeze frame, solid color clips.

**Look & sound**
- GPU (WebGL2) compositor: position/scale/rotation/opacity with an on-canvas transform tool, crop, fit/fill/stretch,
  blurred-background fill (great for 9:16), blend modes.
- Color: exposure, brightness, contrast, saturation, temperature, tint, hue, highlights, shadows, 16 filter looks,
  blur, sharpen, vignette, film grain, **chroma key** (green screen) with eyedropper.
- **Keyframes** for position, scale, rotation, opacity and volume with easing.
- 13 transitions (crossfade, dips, wipes, slides, zoom, iris, blur) centred on the cut using clip handles, with
  equal-power audio crossfades.
- Text with 14 bundled fonts, outline, shadow, background box and in/out animations (incl. typewriter).
- Volume (drag the line on a clip or use the inspector), fades (drag the handles on the clip), normalize, **remove silences**
  automatically, record a voiceover.

**Auto subtitles (speech-to-text)**
- Runs **Whisper on your device** (WebGPU when available, otherwise WebAssembly in a worker) — audio is never uploaded.
- Word-timed captions grouped into readable two-line subtitles on a "Subtitles" track; edit any caption like normal text.
- 30+ languages, optional translation to English, three model sizes (~41 / 77 / 249 MB, downloaded once and cached).
- Caption styles sized for 16:9, 1:1 and 9:16, burned in on export or saved as `.srt` / `.vtt`.

**Export**
- MP4, WebM, MOV, MKV, GIF, MP3, WAV, M4A, OGG — H.264, HEVC, VP9, AV1 where the browser can encode them.
- Hardware-accelerated decoding & encoding via **WebCodecs**; frames are composited on the GPU.
- **Lossless fast export**: plain cuts of a single file are exported by copying the original packets — no
  re-encoding, finished in milliseconds.
- Export the whole timeline or just the in/out range, any resolution / frame rate / quality.

**Everything else**
- Autosave + session restore (projects and media are stored in IndexedDB on this device), multiple projects.
- Works offline once loaded, responsive layout down to phones, keyboard shortcuts (`?`).
- Falls back to a Canvas 2D renderer when WebGL2 is unavailable.

## Tech

- **React 19 + TypeScript + Vite**, state in **Zustand** + **Immer** (structural sharing for cheap undo history).
- **[Mediabunny](https://mediabunny.dev)** for demuxing/muxing on top of the **WebCodecs** API (WASM AAC/MP3 encoders
  are lazy-loaded only when the browser lacks a native one).
- **WebGL2** shaders for compositing, colour, keying, masks and separable Gaussian blur.
- A **Web Worker** generates filmstrip thumbnails (key-frame decoding when zoomed out) and waveform peaks.
- **Transformers.js + ONNX Runtime Web** run Whisper for subtitles in another worker; the runtime is bundled with the
  app and only loaded when you generate subtitles.
- Playback uses the AudioContext clock as master; each visible clip has a streaming decoder with frame dropping and
  pre-roll before cuts. Scrubbing fetches exact frames with request coalescing.

```
src/
  core/       data model, timeline operations, scene builder, keyframes, presets (pure, unit tested)
  media/      import & probing, thumbnail/waveform worker, sample generator
  render/     WebGL2 compositor, Canvas 2D fallback, text rasterizer
  playback/   real-time engine (video readers + Web Audio scheduling)
  export/     render export, lossless packet copy, GIF, offline audio mixer
  state/      store with undo/redo, actions, IndexedDB persistence
  ui/         timeline, preview, inspector, panels, dialogs
```

## Development

Part of the framelumo monorepo (see the root README). From the repository root:

```bash
pnpm install
pnpm dev:video-editor                           # http://localhost:5173
pnpm --filter @framelumo/video-editor test      # unit tests (Vitest)
pnpm --filter @framelumo/video-editor typecheck
pnpm --filter @framelumo/video-editor build     # production build in apps/video-editor/dist/
pnpm --filter @framelumo/video-editor fixtures  # optional: generate test media with ffmpeg into test-fixtures/
```

## Deploying

The build uses relative asset paths, so it works at any path. The root workflow deploys it to `/video-editor/`
of the framelumo site on GitHub Pages. No special headers (COOP/COEP) are required.

## Browser support

Recent **Chrome, Edge, Opera, Brave** (best: hardware encode/decode, all codecs), **Safari 17+** and **Firefox 130+**.
Codec availability depends on the browser and OS (e.g. HEVC decoding needs platform support). The app detects what
your browser can encode and only offers those options.

## Privacy

There is no server component. Media never leaves your device; projects are stored in your browser's IndexedDB and can
be deleted from the Projects dialog.

The only network request the app ever makes to another server is downloading the speech-recognition model from
Hugging Face the first time you generate subtitles (model files only — your audio is processed locally).

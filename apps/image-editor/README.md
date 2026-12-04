# Image Editor

A photo editor and design canvas that runs in the browser. Nothing is uploaded.

- **Edits stay editable:** the document (`src/editor/doc.ts`) is a plain description: source
  picture, geometry, adjustments, tone curve, colour mixer, filter, masks, layers, export size. It
  has an undo history; quick successive edits from one control (a slider drag, typing) become one
  undo step.
- **Saved as you work** (`src/editor/autosave.ts`): the document, its pictures (the original
  files) and a thumbnail go to IndexedDB a moment after each edit, so a refresh or a closed tab
  loses nothing; the start page lists the last 12 edited pictures under "Continue editing".
- **GPU pipeline** (`src/editor/gl.ts`, WebGL 2): one pass maps every output pixel back to the
  source (crop, straightening, quarter turns and flips in one matrix, from a mipmapped texture)
  and applies the colour work in linear light where it matters; blur, sharpening and clarity use
  separable Gaussian blurs on mipmapped copies; vignette and grain come last. The screen renders
  only what is visible at screen resolution; export renders the same pipeline at full size.
  The tone curve (master and per channel) is a 256-entry lookup texture; the colour mixer shifts
  hue, saturation and luminance of eight colour ranges, blended smoothly between them.
- **Masks** (`src/editor/masks.ts`, `src/editor/mask-actions.ts`): local adjustments (light,
  colour, clarity, sharpening, and a portrait-lens blur) through a brush, a radial or a linear
  gradient, or the subject or background found by AI. Each mask is one GPU pass after the global
  ones; masks live in source pixels, so they stay on the content whatever the crop or rotation.
  Brush strokes are stored as points and rasterised incrementally into a mask texture, with only
  the changed area uploaded while painting. The masked blur weights before blurring, so the
  subject's colour never bleeds into a blurred background.
- **AI subject** (`src/ai/`): a segmentation model (ORMBG via Transformers.js) runs in a worker,
  on the GPU with WebGPU or on the CPU with WebAssembly, once per picture. It powers Subject and
  Background masks, "Blur background", "Darken background", "Make the subject pop" and "Remove
  background". The model (44 MB on the CPU) is downloaded the first time it is used.
- **Layers** (`src/editor/layers.ts`, Canvas 2D): text (bundled web fonts, loaded on demand),
  shapes and arrows, pressure-sensitive drawing (perfect-freehand), emoji stickers, pictures and
  redactions (pixelate, blur, cover), in image space so they stay on the content when cropping.
- **Export** (`src/editor/export.ts`): JPG, PNG and WebP with the browser's encoders; AVIF (and
  WebP where the browser lacks it) with the Squoosh codecs in a worker.
- **WebMCP** (`src/webmcp.ts`): `editor_*` tools let AI agents in the browser open, adjust, crop,
  add masks, set curves and the colour mixer, remove the background, annotate, preview and export,
  through the same document and undo history as the buttons.

Shortcuts: V move, C crop, A adjust, F filters, M masks, T text, B draw, S shapes, E stickers,
R blur, L layers; Ctrl+Z / Ctrl+Shift+Z undo/redo; Delete removes a layer (or the mask in Masks);
Ctrl+D duplicates; arrows nudge (Shift ×10); `[` and `]` change the brush size; Alt while painting
a mask erases; O shows the mask in red; Space+drag pans; Ctrl+wheel or pinch zooms; Ctrl+0 fits;
hold `\` to compare; Ctrl+E exports.

```bash
pnpm --filter @framelumo/image-editor dev     # http://localhost:5183
pnpm --filter @framelumo/image-editor test
```

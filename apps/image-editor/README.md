# Image Editor

A photo editor and design canvas that runs in the browser. Nothing is uploaded.

- **Edits stay editable:** the document (`src/editor/doc.ts`) is a plain description: source
  picture, geometry, adjustments, filter, layers, export size. It has an undo history; quick
  successive edits from one control (a slider drag, typing) become one undo step.
- **GPU pipeline** (`src/editor/gl.ts`, WebGL 2): one pass maps every output pixel back to the
  source (crop, straightening, quarter turns and flips in one matrix, from a mipmapped texture)
  and applies the colour work in linear light where it matters; blur, sharpening and clarity use
  separable Gaussian blurs on mipmapped copies; vignette and grain come last. The screen renders
  only what is visible at screen resolution; export renders the same pipeline at full size.
- **Layers** (`src/editor/layers.ts`, Canvas 2D): text (bundled web fonts, loaded on demand),
  shapes and arrows, pressure-sensitive drawing (perfect-freehand), emoji stickers, pictures and
  redactions (pixelate, blur, cover), in image space so they stay on the content when cropping.
- **Export** (`src/editor/export.ts`): JPG, PNG and WebP with the browser's encoders; AVIF (and
  WebP where the browser lacks it) with the Squoosh codecs in a worker.
- **WebMCP** (`src/webmcp.ts`): `editor_*` tools let AI agents in the browser open, adjust, crop,
  annotate, preview and export, through the same document and undo history as the buttons.

Shortcuts: V move, C crop, A adjust, F filters, T text, B draw, S shapes, E stickers, R blur,
L layers; Ctrl+Z / Ctrl+Shift+Z undo/redo; Delete removes a layer; Ctrl+D duplicates; arrows
nudge (Shift ×10); Space+drag pans; Ctrl+wheel or pinch zooms; Ctrl+0 fits; hold `\` to compare;
Ctrl+E exports.

```bash
pnpm --filter @framelumo/image-editor dev     # http://localhost:5183
pnpm --filter @framelumo/image-editor test
```

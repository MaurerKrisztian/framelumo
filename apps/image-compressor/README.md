# Image Compressor & Converter

Compresses and converts images entirely in the browser: JPG (MozJPEG), PNG (OxiPNG, optional 256-colour reduction), WebP and AVIF, using the Squoosh codecs compiled to WebAssembly (`@jsquash/*`). Encoding runs in a pool of Web Workers.

- Quality or size-limit mode (binary search on quality, then downscaling when needed)
- Resize by longest side, background colour for transparency when saving as JPG
- Keeps the original when the result would be bigger
- Before/after comparison, download one by one or all as a ZIP

```bash
pnpm dev:image-compressor   # http://localhost:5178
```

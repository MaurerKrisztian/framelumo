# Zip & Unzip

Makes and opens archives in the browser. Nothing is uploaded.

| | Makes | Opens |
| --- | --- | --- |
| ZIP | Deflate (store / fast / normal / best), AES-256 or ZipCrypto password, Zip64 | Yes, also AES/ZipCrypto, and Deflate64/BZip2/LZMA/Zstandard entries through 7-Zip |
| 7Z | LZMA2, AES-256 password, optionally encrypted file names | Yes, with passwords |
| TAR, TAR.GZ, GZ | Yes (TAR written here, gzip by the browser) | Yes |
| TAR.XZ, TAR.BZ2 | Yes (7-Zip) | Yes, also TAR.ZST |
| RAR, XZ, BZ2, ZST, ISO, CAB, WIM, LZH, ARJ, CPIO, RPM, DMG… | – | Yes (7-Zip), RAR with passwords |

How it works:

- A worker (`src/archive.worker.ts`) does all the work. ZIP goes through [zip.js](https://github.com/gildas-lormeau/zip.js)
  (BSD-3-Clause), TAR through a small reader/writer (`src/tar.ts`) and the browser's own
  `CompressionStream` / `DecompressionStream`. ZIP and TAR.GZ are streamed to a scratch file in
  the Origin Private File System, so archives of many gigabytes work.
- Everything else uses [7-Zip](https://www.7-zip.org) 24.09 compiled to WebAssembly
  ([7z-wasm](https://github.com/use-strict/7z-wasm), 1.6 MB, loaded only when needed). It reads the
  archive straight from the file (Emscripten `WORKERFS`) but builds results in memory, so those
  formats are limited to about 1.5 GB.
- Photos, videos, music and archives are stored without compression in ZIP (except at "Best"):
  deflating them again saves almost nothing.
- An open archive is browsed as a folder tree: preview images, video, audio, PDF and text, extract
  single files, a selection or everything, straight into a folder (Chrome, Edge) or as one ZIP,
  and convert it to another format.

7-Zip is licensed under the GNU LGPL with the unRAR restriction: the unRAR code it contains may
not be used to make a RAR (WinRAR) compatible archiver. This tool only reads RAR files.

```bash
pnpm dev:zip   # http://localhost:5185
```

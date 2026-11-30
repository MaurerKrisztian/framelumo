# Video Compressor & Converter

Shrink videos to fit a size limit (Discord's 20 MB, Nitro, email…), make them smaller at a chosen quality,
convert between formats, turn clips into GIFs or save the sound, all in the browser. Nothing is uploaded.

## What it does

- **Fit a size**: pick Discord (20 MB), Nitro Basic (50 MB), Nitro (500 MB), 10 MB, 25 MB or any custom size.
  Resolution, frame rate and bitrate are chosen to look as good as possible within the limit. Encoders never hit
  a bitrate exactly, so the result is measured and, if it is too big, encoded again with a corrected bitrate
  (a clear overshoot is caught while encoding and restarted early). Files that already fit are copied as-is.
- **Shrink**: High / Balanced / Smallest quality presets that never ask for more bitrate than the source had.
- **Convert**: MP4, WebM, MOV, MKV. Compatible video and sound are copied without re-encoding (seconds, lossless).
- **GIF**: width, frame rate and looping, with a reminder to trim long clips.
- **Audio**: MP3, M4A (AAC), WAV or OGG (Opus); low-bitrate sources are copied instead of re-encoded bigger.
- **Trim** any file with a preview before processing; size estimates update live.
- **Batch**: queue many files, download all, share (on phones), or send a result to the Video Editor or
  Subtitle Generator.
- Big files are streamed from disk and results are written to on-device storage (OPFS), so multi-gigabyte
  videos work. Works offline after the first visit.

## How it works

`src/plan.ts` turns the settings and a probed file into a plan (codecs, size, frame rate, bitrates, estimate,
warnings). It is pure and covered by `plan.test.ts`. `src/jobs.ts` is the queue; it runs plans with
`convertMedia` / `convertToSize` / `videoToGif` from [`@framelumo/media`](../../packages/media), which use
Mediabunny's `Conversion` on top of WebCodecs (hardware encoders where available; WebAssembly AAC/MP3 encoders
are loaded only when the browser lacks one).

```bash
pnpm --filter @framelumo/video-compressor dev     # http://localhost:5175
pnpm --filter @framelumo/video-compressor test
```

In development `window.__vc` exposes the job queue and media helpers for debugging.

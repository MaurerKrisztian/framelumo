# Subtitle Generator

Automatic subtitles for any video or audio file with Whisper running on your own device. Edit them with a live
preview, then download SRT, VTT or a transcript, burn them into the video, or add them as a subtitle track.

## What it does

- **Transcribe** in 30+ languages (auto-detected) or **translate to English**, with three model sizes
  (Fast 41 MB, Balanced 77 MB, Accurate 249 MB; downloaded once, then cached and usable offline).
  Runs on the GPU with WebGPU when available, otherwise on the CPU with WebAssembly. Captions appear while the
  file is still being transcribed.
- **Edit**: text, line breaks and start/end times; split at the cursor, merge, delete, add; find & replace;
  shift all timings; regroup into short / normal / long captions; undo and redo (Ctrl+Z, Ctrl+Shift+Z).
  Click a caption to jump there; the caption being played is highlighted. Edits are saved automatically per file.
- **Import** existing `.srt` / `.vtt` files to edit or burn them in.
- **Export**: SRT, VTT, plain transcript, copy text; **burn into the video** (MP4) in four styles with size and
  position options; or **add as a track** to an MKV without re-encoding.
- The preview over the player and the burned-in video use the same drawing code (`src/captionStyle.ts`), so the
  export looks exactly like the preview.

## How it works

Speech recognition lives in [`@framelumo/whisper`](../../packages/whisper): `decodeSpeechAudio` turns any file
into 16 kHz mono with Mediabunny, `transcribeAudio` splits it into ≤ 28 s windows at quiet moments (skipping
silence) and runs the Whisper worker, and `groupWords` builds readable captions from the word timings.
`src/store.ts` holds the session (captions with undo history, progress, autosave); `src/export.ts` writes files.

```bash
pnpm --filter @framelumo/subtitle-generator dev   # http://localhost:5176
```

In development `window.__sg` exposes the store for debugging.

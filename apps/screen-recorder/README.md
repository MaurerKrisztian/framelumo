# Screen Recorder

Record the screen, a window or a browser tab with your camera and microphone, straight to an MP4 (or WebM) file
on your device. No sign-up, no time limit, no watermark, nothing uploaded.

## What it does

- **Sources**: screen, window or tab (the browser's own picker), or camera only. Optional **camera bubble**
  (circle or rounded, three sizes, any corner, movable while recording).
- **Record an area**: after choosing what to share, draw a box on a live preview (free, 16:9, 9:16, 1:1 or
  4:3) to record only that part. It is cropped while recording, scales with a resized window, and is
  remembered for next time (`src/recorder/area.ts`, `src/components/AreaSelector.tsx`).
- **Sound**: microphone (with noise suppression and a level meter) and computer/tab sound (Chrome and Edge),
  mixed into one track.
- **Recording**: 3-second countdown, pause and resume, timer and file size, **floating controls** that stay on
  top of other windows (Document Picture-in-Picture, Chrome and Edge), and automatic stop when you stop sharing.
- **Quality**: 720p to 4K, 30 or 60 fps; resized or switched windows are letterboxed into a fixed frame size.
- **Saved as you record**: the file is written to on-device storage (OPFS) while recording, so long recordings
  don't fill up memory. Recordings stay in "Your recordings" until deleted.
- **Next steps**: download, share, or send to the Video Compressor (set to Discord's 20 MB), Subtitle Generator
  or Video Editor in one click.

## How it works

- `src/recorder/recorder.ts` encodes the tracks with Mediabunny's `MediaStreamVideoTrackSource` /
  `MediaStreamAudioTrackSource` (WebCodecs, hardware when available) into an MP4 streamed to OPFS.
- `src/recorder/compositor.ts` draws the camera bubble onto the screen. In Chrome and Edge it reads frames with
  `MediaStreamTrackProcessor` and writes them to a `MediaStreamTrackGenerator`, so it is driven by frame arrival
  and keeps full speed when the tab is in the background. Other browsers use a canvas timed by a worker.
- `src/recorder/mixer.ts` mixes the microphone and computer sound with Web Audio.
- `src/recorder/library.ts` keeps finished recordings (file, details and thumbnail) in OPFS.
- `src/session.ts` is the state machine: setup → countdown → recording → saving → review.

Camera and microphone are only requested when you turn them on (or start recording), unless the site already
has permission.

```bash
pnpm --filter @framelumo/screen-recorder dev      # http://localhost:5177
pnpm --filter @framelumo/screen-recorder test
```

In development `window.__sr` exposes the session for debugging.

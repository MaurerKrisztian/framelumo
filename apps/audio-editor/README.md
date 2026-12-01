# Audio Editor

A waveform audio editor that runs entirely in the browser: open any audio file (or the sound of a
video), select with the mouse, cut, copy, paste, delete, trim, fade, join files, record from a
microphone, and shape the sound with effects you hear while you change them. Saves MP3, WAV
(16/24/32-bit), M4A, OGG (Opus) and FLAC (where the browser can encode it), keeping the title,
artist and cover art of the original.

```bash
pnpm dev:audio-editor   # http://localhost:5189
```

## How it works

- **Piece table** (`src/engine/doc.ts`). The audio is a list of segments, each a slice of an
  immutable block of samples (at most 2^20 frames). Cut, paste, delete, trim and undo only
  rearrange segments, so they are instant on hour-long files and the undo history (200 steps)
  never copies audio. Effects make new blocks for the part they change. Deletes join with a 6 ms
  equal-power crossfade, so cuts don't click and the length stays exact.
- **Blocks live in AudioBuffers** (`blocks.ts`): playback plays the same memory, with no second
  copy. Decoding (Mediabunny + WebCodecs, the browser's own decoder as a fallback) streams straight
  into blocks at the file's own sample rate. Very long recordings are opened in mono (or at a lower
  rate) to stay under about 1.2 GB of samples, with a notice.
- **Waveform** (`peaks.ts`, `ui/Waveform.tsx`). Each block keeps a min/max/mean-square pyramid
  (128 frames per bucket, 8× coarser per level), so any zoom draws in a few lookups per pixel
  column, with the RMS shown inside the peaks; zoomed in past one pixel per sample, the samples
  are drawn as a line with dots.
- **Spectrogram** (`ui/spectrogram.ts`, `engine/fft.ts`, `engine/spectro.worker.ts`). Waveform,
  spectrogram or both (`S`). A worker computes one Hann-windowed real FFT per pixel column (1024, 2048
  or 4096 points), shown with the inferno colour map on a logarithmic or linear frequency scale.
  Spectra are cached by their place on the timeline, so scrolling only computes new columns and an
  edit only recomputes from the changed point; while zooming, the last picture is stretched until
  the new columns arrive, and when zoomed in past the spectra's spacing, neighbours are blended.
  The pointer shows the frequency and time under it.
- **Playback** (`player.ts`). One AudioBufferSourceNode per segment, scheduled back to back 1.5 s
  ahead, in an AudioContext at the document's sample rate (sample-exact), with loop, a playhead that
  accounts for output latency, and level meters.
- **Effects** (`src/effects.ts`). Effects built from Web Audio nodes (volume, EQ, low/high cut,
  hum notches, compressor, reverb with a generated room response, echo) are heard live while their
  sliders move (an "insert" in the playback chain) and rendered with an OfflineAudioContext, so the
  result is exactly what was heard. Reverb and echo tails ring on into what follows (or past the
  end). Effects that run as code (fades, normalize to a peak or to LUFS with a limiter, speed and
  pitch with WSOLA plus a windowed-sinc resampler, RNNoise noise reduction with its 20 ms delay
  taken back out, channel changes) run in a worker (`fx.worker.ts`); their preview renders up to
  20 s and plays it in a loop. "Shorten pauses" finds silences from the peak data and shows them in
  red before cutting.
- **Recording** (`recorder.ts`): an AudioWorklet copies the microphone's raw samples into blocks
  (no lossy encoding); the browser's voice processing is off unless asked for.
- **Export** (`encode.ts`): the document is read in one-second chunks, mixed to the chosen channel
  count, optionally limited at 0 dBFS (only samples that would clip are touched), resampled when the
  codec needs it, and encoded into a file on disk.

Effects, edits and saving are also offered to AI agents through WebMCP (`src/webmcp.ts`).

## Tests

```bash
pnpm --filter @framelumo/audio-editor test               # piece table, peaks, FFT, resampler, fades, limiter, LUFS, speed, pitch
pnpm --filter @framelumo/e2e e2e tests/audio-editor.spec.ts   # the editor in Chrome (after pnpm build)
```

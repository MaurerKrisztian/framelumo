# Audio Cleaner & Podcast Leveler

Cleans up speech in audio and video files, entirely in the browser.

1. **Analysis pass:** the sound is decoded at 48 kHz (Mediabunny), filtered (80 Hz high-pass), denoised with RNNoise (WebAssembly, `@shiguredo/rnnoise-wasm`; its 20 ms delay is taken back out in `denoise.ts`, so the sound stays in sync), measured (ITU-R BS.1770-4 loudness) and parked on disk (OPFS) so hour-long files don't need to fit in memory.
2. **Render pass:** long pauses are shortened, a leveler evens out quiet and loud passages (3 s short-term loudness), the result is normalized to the target (-16 LUFS podcast, -14 LUFS streaming, -23 LUFS broadcast) and a look-ahead limiter keeps peaks under -1 dBTP.

Videos keep their picture: it is copied without re-encoding, or re-encoded with the pauses cut out when pause shortening is on. The DSP lives in `@framelumo/media` (`audio.ts`, `audio-io.ts`).

```bash
pnpm dev:audio-cleaner   # http://localhost:5180
```

# Text to Speech

Natural speech from text, made on the device. Nothing is uploaded: only the voice models are
downloaded (once, then cached for offline use).

- **Voices** (`src/tts/voices.ts`): [Kokoro 82M](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX)
  (Apache-2.0) for American and British English, and
  [Supertonic 2](https://huggingface.co/onnx-community/Supertonic-TTS-2-ONNX) (OpenRAIL) for
  English, Spanish, French, Portuguese and Korean. Both run with Transformers.js in a worker
  (`src/tts/tts.worker.ts`): WebGPU when available, WebAssembly otherwise, with a fallback when a
  GPU fails at run time.
- **English text** is normalised (money, years, times, decimals, abbreviations) and, for Kokoro,
  turned into phonemes with eSpeak NG ([phonemizer](https://www.npmjs.com/package/phonemizer),
  which bundles eSpeak NG, licensed GPL-3.0). The Kokoro steps follow kokoro-js (Apache-2.0).
- **Scripts** (`src/tts/text.ts`): sentences are spoken one by one with natural pauses; a blank line
  is a paragraph break; `[pause]` or `[pause 2s]` inserts silence. Dialogue mode reads `Name: line`
  with a voice per speaker; subtitle mode speaks each SRT/VTT line at its start time (reading a
  line faster when it would overrun its slot).
- **Output** (`src/tts/generate.ts`, `src/tts/audio.ts`): pieces are trimmed, put on one timeline,
  levelled and saved as MP3, WAV or M4A, with matching SRT subtitles. Playback starts after the
  first sentence.
- **WebMCP** (`src/webmcp.ts`): `tts_list_voices`, `tts_get_status`, `tts_speak`,
  `tts_voiceover_from_subtitles`.

```bash
pnpm --filter @framelumo/text-to-speech dev     # http://localhost:5184
pnpm --filter @framelumo/text-to-speech test
```

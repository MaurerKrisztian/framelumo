# Vocal Remover

Separates music with [HT-Demucs](https://github.com/facebookresearch/demucs) v4 (Meta AI, MIT
license) running on the device: ONNX Runtime Web on the graphics card (WebGPU) when there is one,
WebAssembly otherwise. The 174 MB model ([Ghilda/htdemucs-onnx](https://huggingface.co/Ghilda/htdemucs-onnx),
MIT, pinned to a revision) is downloaded from Hugging Face once and kept in Cache Storage
(`framelumo-models`); the audio never leaves the device.

- **Vocals + music**: the vocals (a cappella) and everything else (karaoke instrumental).
- **Four stems**: vocals, drums, bass and other.
- Videos keep their picture (copied, not re-encoded) with each new sound, so the music can be taken
  out from under a voice, or the voice out of a clip.

How it works (`src/separate.worker.ts`, `src/demucs.ts`):

1. The sound is decoded at 44.1 kHz stereo with Mediabunny and parked on disk (OPFS).
2. It is cut into 7.8 s pieces overlapping by a quarter. For each piece the complex spectrogram is
   computed in JavaScript exactly like HT-Demucs's `torch.stft` call (the model's graph leaves the
   Fourier transforms out), the model returns a spectrogram and a waveform per stem, and the
   spectrogram is turned back into sound (`torch.istft` equivalent) and added to the waveform.
   Pieces are blended with triangular weights like `demucs.apply`; finished stretches go to disk.
3. Each output is encoded to MP3, M4A or WAV, or muxed back into the video.

On a processor a 7.8 s piece takes about 10–15 s (WebAssembly runs single-threaded on GitHub
Pages, which can't send the headers for threads), so a 3-minute song takes several minutes; a
graphics card is roughly ten times faster.

```bash
pnpm dev:vocal-remover   # http://localhost:5186
```

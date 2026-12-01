/**
 * Streaming noise reduction with RNNoise. RNNoise works on 480-sample frames of 16-bit-scaled audio
 * at 48 kHz, and what comes out is 960 samples (20 ms) late. That delay is taken back out here, so
 * the output lines up with the input sample for sample: the original mixed in at gentler settings
 * is the same moment (not 20 ms earlier, which would sound like an echo), a video's picture stays
 * in sync, and the end of the recording isn't cut off.
 */

/** How late RNNoise's output is, in samples at 48 kHz (two frames, measured). */
export const RNNOISE_DELAY = 960;

/** The parts of @shiguredo/rnnoise-wasm used here. */
export interface RnnoiseLike {
  readonly frameSize: number;
  createDenoiseState(): { processFrame(frame: Float32Array): number; destroy(): void };
}

export interface Denoiser {
  /** Denoises a chunk; returns the audio that is ready (it lags the input by up to ~25 ms). */
  process(planes: Float32Array[]): Float32Array[];
  /** Returns the rest, so the total output is exactly as long as the input. */
  flush(): Float32Array[];
  destroy(): void;
}

function concat(parts: Float32Array[][], channels: number): Float32Array[] {
  const n = parts.reduce((s, p) => s + p[0].length, 0);
  return Array.from({ length: channels }, (_, c) => {
    const out = new Float32Array(n);
    let o = 0;
    for (const p of parts) {
      out.set(p[c], o);
      o += p[c].length;
    }
    return out;
  });
}

/**
 * A denoiser for `channels` channels. `mix` is the share of the denoised sound (1 = only the
 * denoised sound; less keeps some of the original). `delay` is RNNoise's latency.
 */
export function denoiserFrom(rn: RnnoiseLike, channels: number, mix: number, delay = RNNOISE_DELAY): Denoiser {
  const F = rn.frameSize;
  const states = Array.from({ length: channels }, () => rn.createDenoiseState());
  const pending = Array.from({ length: channels }, () => new Float32Array(F));
  // The original, `delay` samples back, to mix with the (late) denoised sound.
  const dryLine = Array.from({ length: channels }, () => new Float32Array(Math.max(1, delay)));
  const frame = new Float32Array(F);
  let filled = 0;
  let linePos = 0;
  let received = 0;
  /** Samples the denoiser has produced (warm-up included). */
  let produced = 0;
  /** Samples handed out (the warm-up dropped). */
  let emitted = 0;

  /** Runs one frame and returns the samples that line up with the input (at most `limit`). */
  const runFrame = (limit: number): Float32Array[] => {
    const start = produced;
    produced += F;
    // The first `delay` samples out of RNNoise come before the input started.
    const skip = Math.max(0, Math.min(F, delay - start));
    const count = Math.max(0, Math.min(F - skip, limit));
    const outs = Array.from({ length: channels }, () => new Float32Array(count));
    for (let c = 0; c < channels; c++) {
      const src = pending[c];
      for (let i = 0; i < F; i++) frame[i] = src[i] * 32768;
      states[c].processFrame(frame);
      const line = dryLine[c];
      const out = outs[c];
      let pos = linePos;
      for (let i = 0; i < F; i++) {
        const dry = delay > 0 ? line[pos] : src[i];
        if (delay > 0) {
          line[pos] = src[i];
          pos = pos + 1 === delay ? 0 : pos + 1;
        }
        const j = i - skip;
        if (j >= 0 && j < count) out[j] = (frame[i] / 32768) * mix + dry * (1 - mix);
      }
    }
    linePos = delay > 0 ? (linePos + F) % delay : 0;
    emitted += count;
    return outs;
  };

  return {
    process(planes) {
      const n = planes[0]?.length ?? 0;
      const outs: Float32Array[][] = [];
      let i = 0;
      while (i < n) {
        const take = Math.min(F - filled, n - i);
        for (let c = 0; c < channels; c++) pending[c].set((planes[c] ?? planes[0]).subarray(i, i + take), filled);
        filled += take;
        i += take;
        received += take;
        if (filled === F) {
          outs.push(runFrame(F));
          filled = 0;
        }
      }
      return concat(outs, channels);
    },
    flush() {
      const outs: Float32Array[][] = [];
      // Pad the last partial frame, then feed silence until the delayed end has come out.
      while (emitted < received) {
        for (let c = 0; c < channels; c++) pending[c].fill(0, filled);
        filled = 0;
        outs.push(runFrame(received - emitted));
      }
      return concat(outs, channels);
    },
    destroy() {
      states.forEach((s) => s.destroy());
    },
  };
}

/** Loads RNNoise (WebAssembly, bundled with the app) and makes a denoiser. */
export async function createDenoiser(channels: number, mix: number): Promise<Denoiser> {
  const { Rnnoise } = await import('@shiguredo/rnnoise-wasm');
  return denoiserFrom(await Rnnoise.load(), channels, mix);
}

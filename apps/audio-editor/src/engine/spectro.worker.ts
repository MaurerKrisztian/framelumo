/// <reference lib="webworker" />
/** Computes spectrogram columns off the main thread: windows of audio in, spectra (bytes) out. */
import { SpectrumAnalyzer } from './fft';

export interface SpectroRequest {
  id: number;
  size: number;
  /** Audio per channel; window i of a channel starts at `starts[i]` in its array. */
  channels: Float32Array[];
  starts: Int32Array;
}

export interface SpectroResponse {
  id: number;
  /** Per channel: one spectrum of `size / 2` bytes per window, in order. */
  spectra: Uint8Array[];
}

const scope = self as unknown as DedicatedWorkerGlobalScope;
const analyzers = new Map<number, SpectrumAnalyzer>();

scope.onmessage = (e: MessageEvent<SpectroRequest>) => {
  const { id, size, channels, starts } = e.data;
  let analyzer = analyzers.get(size);
  if (!analyzer) {
    analyzer = new SpectrumAnalyzer(size);
    analyzers.set(size, analyzer);
  }
  const a = analyzer;
  const spectra = channels.map((data) => {
    const out = new Uint8Array(starts.length * a.bins);
    for (let i = 0; i < starts.length; i++) a.analyze(data, starts[i], out, i * a.bins);
    return out;
  });
  const res: SpectroResponse = { id, spectra };
  scope.postMessage(res, spectra.map((s) => s.buffer));
};

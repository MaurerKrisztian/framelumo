/**
 * Transcribes 16 kHz mono audio of any length: splits it into ≤ 28 s windows at quiet moments,
 * skips silence (where Whisper tends to hallucinate) and runs each window through the worker.
 */
import { rms, splitWindows, type Word } from './captions';
import type { WhisperClient, WhisperDevice } from './client';
import { MODELS, type ModelSize } from './models';

export const SAMPLE_RATE = 16000;
const SILENCE_RMS = 0.004;

export interface TranscribeOptions {
  language: string | null;
  task: 'transcribe' | 'translate';
  model: ModelSize;
  preferGpu: boolean;
}

export type TranscribeProgress =
  | { stage: 'loading' }
  | { stage: 'downloading'; loaded: number; total: number }
  | { stage: 'transcribing'; window: number; windows: number; device: WhisperDevice };

export interface TranscribeRun {
  client: WhisperClient;
  /** Seconds added to every word time (where the audio starts on the timeline). */
  offset?: number;
  onProgress?: (p: TranscribeProgress) => void;
  /** Called with each window's words as soon as they are recognised. */
  onWords?: (words: Word[]) => void;
  signal?: AbortSignal;
}

const aborted = () => new DOMException('Canceled', 'AbortError');

export async function transcribeAudio(audio: Float32Array, opts: TranscribeOptions, run: TranscribeRun): Promise<{ words: Word[]; device: WhisperDevice }> {
  const { client, signal } = run;
  if (signal?.aborted) throw aborted();
  const onAbort = () => client.terminate();
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    run.onProgress?.({ stage: 'loading' });
    const device = await client.load(MODELS[opts.model].id, opts.preferGpu, (loaded, total) => run.onProgress?.({ stage: 'downloading', loaded, total }));
    const windows = splitWindows(audio, SAMPLE_RATE, 28, 8);
    const words: Word[] = [];
    const offset = run.offset ?? 0;
    for (let i = 0; i < windows.length; i++) {
      if (signal?.aborted) throw aborted();
      run.onProgress?.({ stage: 'transcribing', window: i, windows: windows.length, device: client.device ?? device });
      const w = windows[i];
      if (rms(audio, w.start, w.end) < SILENCE_RMS) continue; // silence: nothing to say, avoids hallucinations
      const chunk = audio.slice(w.start, w.end);
      const at = offset + w.start / SAMPLE_RATE;
      const found = (await client.transcribe(chunk, opts.language, opts.task)).map((x) => ({ text: x.text, start: x.start + at, end: x.end + at }));
      words.push(...found);
      run.onWords?.(found);
    }
    return { words, device: client.device ?? device };
  } catch (e) {
    if (signal?.aborted) throw aborted();
    throw e;
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}

/** The separation model and what the tool makes with it. No DOM use: the worker imports it. */

export type Device = 'webgpu' | 'wasm';

/**
 * HT-Demucs v4 (Meta AI, MIT license), exported to ONNX for ONNX Runtime Web with the Fourier
 * transforms left out (done in demucs.ts). Pinned to a revision, so the file can't change under us.
 */
export const MODEL = {
  url: 'https://huggingface.co/Ghilda/htdemucs-onnx/resolve/850cd89461d0817276337061c29e6abceb86d75f/htdemucs.onnx',
  bytes: 174_300_000,
  name: 'HT-Demucs v4',
  license: 'MIT',
};

/** Two files (vocals and the rest) or the four stems the model makes. */
export type Mode = 'two' | 'four';
export const isMode = (v: unknown): v is Mode => v === 'two' || v === 'four';

export type OutputId = 'vocals' | 'instrumental' | 'drums' | 'bass' | 'other';

export interface OutputDef {
  id: OutputId;
  label: string;
  hint: string;
  /** Indices of the model's stems: drums 0, bass 1, other 2, vocals 3. */
  stems: readonly number[];
}

export const OUTPUTS: Record<Mode, OutputDef[]> = {
  two: [
    { id: 'vocals', label: 'Vocals', hint: 'A cappella: just the singing or speech', stems: [3] },
    { id: 'instrumental', label: 'Instrumental', hint: 'Karaoke: everything except the voice', stems: [0, 1, 2] },
  ],
  four: [
    { id: 'vocals', label: 'Vocals', hint: 'Singing and speech', stems: [3] },
    { id: 'drums', label: 'Drums', hint: 'Kick, snare, hi-hats and percussion', stems: [0] },
    { id: 'bass', label: 'Bass', hint: 'Bass guitar and synth bass', stems: [1] },
    { id: 'other', label: 'Other', hint: 'Guitars, keys, strings and the rest', stems: [2] },
  ],
};

export const OUTPUT_LABELS: Record<OutputId, string> = { vocals: 'Vocals', instrumental: 'Instrumental', drums: 'Drums', bass: 'Bass', other: 'Other' };

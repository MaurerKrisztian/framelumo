/** Messages between the page, the engine worker and the audio worklet. */
import type { Planes } from './dsp';
import type { AudioFileInfo } from './source';
import type { Analysis, Plan } from './types';

export type EngineRequest =
  | { op: 'open'; id: string; file: Blob }
  | { op: 'close'; id: string }
  | { op: 'plan'; plan: Plan; limiter: boolean }
  /** The worklet's end of a channel: rendered blocks go straight to it. */
  | { op: 'port'; port: MessagePort }
  | { op: 'play'; epoch: number; frame: number }
  | { op: 'stop' }
  | { op: 'export'; job: number; plan: Plan; limiter: boolean; from: number; to: number }
  | { op: 'ack'; job: number }
  | { op: 'cancel'; job: number };

export type EngineMessage =
  | { re: number; ok: true; value?: unknown }
  | { re: number; ok: false; error: string }
  /** The renderer is waiting for the decoder (playback would stall). */
  | { ev: 'buffering'; on: boolean }
  /** Playback reached the end of the mix: the last frame was handed to the worklet. */
  | { ev: 'end'; epoch: number; frame: number }
  /** A file stopped decoding part way. */
  | { ev: 'file-error'; id: string; error: string }
  | { ev: 'chunk'; job: number; frame: number; planes: Planes }
  | { ev: 'done'; job: number }
  | { ev: 'failed'; job: number; error: string };

/** What the engine sends to the worklet. */
export interface Block {
  epoch: number;
  /** Mix frame of the first sample. */
  frame: number;
  L: Float32Array;
  R: Float32Array;
}

/** What the worklet tells the engine (frames of the current epoch it has played). */
export interface Played {
  epoch: number;
  played: number;
}

/** What the worklet tells the page. */
export interface WorkletReport {
  epoch: number;
  /** Mix frame playing at `time` (the AudioContext's clock), or -1 when nothing is queued. */
  frame: number;
  time: number;
  starved: boolean;
}

export type AnalysisRequest = { id: number; file: Blob };
export type AnalysisMessage =
  | { id: number; progress: number }
  | { id: number; analysis: Analysis; info: AudioFileInfo }
  | { id: number; error: string };

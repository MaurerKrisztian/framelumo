/**
 * Turning a script into one recording: the text is cut into sentence-sized pieces, each is spoken
 * by its voice (models load on first use), trimmed, put on one timeline with natural pauses (or at
 * its subtitle's start time) and levelled.
 */
import type { Caption } from '@framelumo/whisper/captions';
import { normalizePeak, resample, trimSilence } from './audio';
import { tts, type Device } from './client';
import { parseDialogue, PAUSES, scriptPieces } from './text';
import { ENGINES, type Engine, type Voice } from './voices';

export interface SpeakPiece {
  text: string;
  voice: Voice;
  /** Silence after it, in seconds. */
  pause: number;
  speaker?: string;
  /** Subtitles: when the piece should start, and when its slot ends. */
  at?: number;
  until?: number;
}

export interface Rendered {
  samples: Float32Array;
  sampleRate: number;
  duration: number;
  /** Where each piece ended up (for subtitles of the recording). */
  timeline: { start: number; end: number; text: string; speaker?: string }[];
  /** Subtitles mode: pieces that had to start later than their cue. */
  late: number;
  devices: Partial<Record<Engine, Device>>;
}

export interface GenerateOptions {
  speed: number;
  /** Supertonic quality (denoising steps). */
  steps: number;
  preferGpu: boolean;
  signal?: AbortSignal;
  onProgress?: (p: { phase: 'loading' | 'speaking'; done: number; total: number; engine?: Engine }) => void;
  /** Each finished piece as it is ready, for playback while the rest is made. */
  onPiece?: (samples: Float32Array, sampleRate: number, startsAt: number) => void;
}

/** Longest piece per model (Kokoro reads up to 510 phonemes). */
const MAX_CHARS: Record<Engine, number> = { kokoro: 260, supertonic: 240 };

/** Most text a single run takes (about an hour of speech). */
export const MAX_TEXT = 60_000;

export function piecesForText(text: string, voice: Voice): SpeakPiece[] {
  return scriptPieces(text, MAX_CHARS[voice.engine]).map((p) => ({ ...p, voice }));
}

export function piecesForDialogue(text: string, cast: Record<string, Voice>, fallback: Voice): SpeakPiece[] {
  const out: SpeakPiece[] = [];
  for (const line of parseDialogue(text)) {
    const voice = cast[line.speaker] ?? fallback;
    const pieces = scriptPieces(line.text, MAX_CHARS[voice.engine], line.speaker);
    if (!pieces.length) continue;
    pieces[pieces.length - 1].pause = Math.max(pieces[pieces.length - 1].pause, PAUSES.speaker);
    out.push(...pieces.map((p) => ({ ...p, voice })));
  }
  return out;
}

export function piecesForSubtitles(caps: Caption[], voice: Voice): SpeakPiece[] {
  return caps
    .map((c, i) => ({ text: c.text.replace(/\s*\n\s*/g, ' ').trim(), voice, pause: 0, at: c.start, until: Math.max(c.end, caps[i + 1]?.start ?? c.end) }))
    .filter((p) => p.text);
}

const abortError = () => new DOMException('Canceled', 'AbortError');

export async function synthesize(pieces: SpeakPiece[], opts: GenerateOptions): Promise<Rendered> {
  const spoken = pieces.filter((p) => p.text.trim());
  if (!spoken.length) throw new Error('There is nothing to read. Type or paste some text first.');
  const engines = [...new Set(spoken.map((p) => p.voice.engine))];
  const rate = engines.includes('supertonic') ? ENGINES.supertonic.sampleRate : ENGINES.kokoro.sampleRate;
  const devices: Rendered['devices'] = {};
  for (const engine of engines) {
    opts.onProgress?.({ phase: 'loading', done: 0, total: spoken.length, engine });
    devices[engine] = await tts.load(engine, opts.preferGpu);
    if (opts.signal?.aborted) throw abortError();
  }

  const clips: { start: number; samples: Float32Array }[] = [];
  const timeline: Rendered['timeline'] = [];
  let cursor = 0;
  let late = 0;
  let done = 0;
  const speak = async (p: SpeakPiece, speed: number) => {
    const r = await tts.speak({ engine: p.voice.engine, text: p.text, voice: p.voice.key, lang: p.voice.lang, speed, steps: opts.steps });
    return resample(trimSilence(r.audio, r.sampleRate), r.sampleRate, rate);
  };

  for (const p of pieces) {
    if (opts.signal?.aborted) throw abortError();
    if (!p.text.trim()) {
      cursor += p.pause;
      continue;
    }
    opts.onProgress?.({ phase: 'speaking', done, total: spoken.length });
    let samples = await speak(p, opts.speed);
    // Subtitles: a line that runs past its slot is read again, faster (up to 1.7×).
    if (p.at !== undefined && p.until !== undefined) {
      const slot = Math.max(0.2, p.until - p.at);
      const length = samples.length / rate;
      if (length > slot * 1.03) {
        const faster = Math.min(1.7, opts.speed * (length / slot) * 1.02);
        if (faster > opts.speed * 1.05) samples = await speak(p, faster);
      }
    }
    if (opts.signal?.aborted) throw abortError();
    const start = p.at !== undefined ? Math.max(p.at, cursor) : cursor;
    if (p.at !== undefined && start > p.at + 0.25) late++;
    clips.push({ start, samples });
    const end = start + samples.length / rate;
    timeline.push({ start, end, text: p.text, speaker: p.speaker });
    opts.onPiece?.(samples, rate, start);
    cursor = end + (p.at !== undefined ? 0.05 : p.pause);
    done++;
  }
  opts.onProgress?.({ phase: 'speaking', done, total: spoken.length });

  const last = timeline[timeline.length - 1];
  const total = Math.ceil(((last?.end ?? 0) + 0.25) * rate);
  const out = new Float32Array(total);
  for (const c of clips) out.set(c.samples.subarray(0, Math.max(0, total - Math.round(c.start * rate))), Math.round(c.start * rate));
  const samples = normalizePeak(out);
  return { samples, sampleRate: rate, duration: total / rate, timeline, late, devices };
}

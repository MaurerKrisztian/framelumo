/**
 * Text to Speech tools for AI agents (WebMCP). They run the same generation as the Generate button,
 * show the text in the editor and the result in the list, and save the recording to My files.
 */
import { defineTool, jsonResult, ToolError, type AnyTool } from '@framelumo/webmcp';
import { parseSubtitles } from '@framelumo/whisper/subtitles';
import type { Mode, Result } from './App';
import { AUDIO_FORMATS, type AudioFormat } from './tts/audio';
import type { EnginePhase } from './tts/client';
import { MAX_TEXT } from './tts/generate';
import { parseDialogue, speakersOf } from './tts/text';
import { castVoices, DEFAULT_VOICE, ENGINES, LANGUAGES, VOICE_MAP, VOICES, voicesFor, type Engine, type LangId, type Voice } from './tts/voices';


export interface RunRequest {
  mode: Mode;
  text: string;
  voice: Voice;
  cast?: Record<string, string>;
  speed: number;
  steps: number;
  format: AudioFormat;
  gpu: boolean;
  live: boolean;
}

interface ToolDeps {
  run: (req: RunRequest) => Promise<Result>;
  state: () => {
    prefs: { lang: LangId; voice: string; speed: number; steps: number; format: AudioFormat; gpu: boolean };
    mode: Mode;
    phase: { kind: string };
    results: Result[];
    phases: Record<Engine, EnginePhase>;
    voice: Voice;
  };
}

const site = () => import('@framelumo/webmcp/site');
const LANG_IDS = LANGUAGES.map((l) => l.id);

const describeVoice = (v: Voice) => ({ id: v.id, name: v.name, language: v.lang, gender: v.gender, ...(v.style ? { style: v.style } : {}), model: ENGINES[v.engine].label, ...(v.grade ? { quality_grade: v.grade } : {}) });

function pickVoice(voice: string | undefined, language: LangId | undefined, fallback: Voice): Voice {
  if (voice) {
    const v = VOICE_MAP[voice] ?? VOICES.find((x) => x.name.toLowerCase() === voice.toLowerCase() && (!language || x.lang === language));
    if (!v) throw new ToolError(`There is no voice "${voice}". Call tts_list_voices to see them.`);
    if (language && v.lang !== language) throw new ToolError(`${v.name} speaks ${v.lang}, not ${language}. Pick a voice for ${language} (tts_list_voices).`);
    return v;
  }
  if (language) return VOICE_MAP[DEFAULT_VOICE[language]];
  return fallback;
}

async function finish(result: Result, download?: boolean) {
  const { saveOutput } = await site();
  const saved = await saveOutput(result.file, { from: 'text-to-speech', download });
  return jsonResult({ ...saved, duration_seconds: Math.round(result.duration * 100) / 100, voice: result.voice, ...(result.late ? { lines_starting_late: result.late } : {}), subtitles_srt: result.srt.length < 4000 ? result.srt : undefined }, `Made ${Math.round(result.duration)} s of speech.`);
}

const COMMON = {
  speed: { type: 'number', minimum: 0.5, maximum: 2, description: 'Speaking speed (1 = normal).' },
  format: { type: 'string', enum: Object.keys(AUDIO_FORMATS), description: 'mp3 (default), wav or m4a.' },
  download: { type: 'boolean', description: "Also download the file to the user's device (it is always saved to My files)." },
};

export function ttsTools(deps: ToolDeps): AnyTool[] {
  return [
    defineTool<{ language?: LangId }>({
      name: 'tts_list_voices',
      title: 'List voices',
      description: `Lists the AI voices (they run on the device). Languages: ${LANGUAGES.map((l) => `${l.id} (${l.label})`).join(', ')}. Kokoro voices are the most natural English ones; grades A and B are the best.`,
      inputSchema: { type: 'object', properties: { language: { type: 'string', enum: LANG_IDS } } },
      annotations: { readOnlyHint: true },
      execute: ({ language }) => jsonResult({ voices: (language ? voicesFor(language) : VOICES).map(describeVoice), defaults: DEFAULT_VOICE }),
    }),
    defineTool({
      name: 'tts_get_status',
      title: 'Text to Speech status',
      description: 'The current voice and settings, whether the voice models are downloaded and loaded, and the recordings made in this session.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
      execute: () => {
        const s = deps.state();
        return jsonResult({
          busy: s.phase.kind === 'running',
          mode: s.mode,
          voice: describeVoice(s.voice),
          settings: { speed: s.prefs.speed, quality_steps: s.prefs.steps, format: s.prefs.format, use_gpu: s.prefs.gpu },
          models: Object.fromEntries(Object.entries(s.phases).map(([e, p]) => [ENGINES[e as Engine].label, p.phase === 'ready' ? `ready (${p.device})` : p.phase])),
          recordings: s.results.map((r) => ({ name: r.file.name, duration_seconds: Math.round(r.duration), voice: r.voice })),
        });
      },
    }),
    defineTool<{ text: string; voice?: string; language?: LangId; speed?: number; format?: AudioFormat; download?: boolean; dialogue?: boolean; cast?: Record<string, string> }>({
      name: 'tts_speak',
      title: 'Read text aloud',
      description: `Turns text into a speech recording (saved to My files, ready for the video editor or other tools). Write [pause] or [pause 2s] for breaks; blank lines make paragraph pauses. For a conversation set dialogue to true and write lines as "Name: text"; cast maps speaker names to voice ids (others get distinct voices). Up to ${MAX_TEXT.toLocaleString()} characters. The first run downloads the voice model (90–330 MB), so it can take a while.`,
      inputSchema: {
        type: 'object',
        properties: {
          text: { type: 'string', minLength: 1, maxLength: MAX_TEXT },
          voice: { type: 'string', description: 'Voice id or name (see tts_list_voices); default is the current voice, or the best voice for the language.' },
          language: { type: 'string', enum: LANG_IDS },
          ...COMMON,
          dialogue: { type: 'boolean', description: 'The text is a dialogue of "Name: line" lines.' },
          cast: { type: 'object', description: 'Speaker name → voice id, for dialogues.' },
        },
        required: ['text'],
      },
      execute: async (a) => {
        const s = deps.state();
        const voice = pickVoice(a.voice, a.language, s.voice);
        let cast: Record<string, string> | undefined;
        if (a.dialogue) {
          const speakers = speakersOf(parseDialogue(a.text));
          const auto = castVoices(voice.lang, speakers.length);
          cast = Object.fromEntries(speakers.map((sp, i) => [sp, a.cast?.[sp] && VOICE_MAP[a.cast[sp]] ? a.cast[sp] : i === 0 ? voice.id : auto[i]]));
        }
        const result = await deps.run({ mode: a.dialogue ? 'dialogue' : 'text', text: a.text, voice, cast, speed: a.speed ?? s.prefs.speed, steps: s.prefs.steps, format: a.format ?? s.prefs.format, gpu: s.prefs.gpu, live: false });
        return finish(result, a.download);
      },
    }),
    defineTool<{ subtitles: string; voice?: string; language?: LangId; speed?: number; format?: AudioFormat; download?: boolean }>({
      name: 'tts_voiceover_from_subtitles',
      title: 'Voice-over from subtitles',
      description: 'Speaks each line of SRT or WebVTT subtitles at its start time, so the recording lines up with the video it was made for (lines that are too long are read faster). Saved to My files; put it under the video in the video editor.',
      inputSchema: {
        type: 'object',
        properties: {
          subtitles: { type: 'string', minLength: 1, description: 'The SRT or VTT text.' },
          voice: { type: 'string' },
          language: { type: 'string', enum: LANG_IDS },
          ...COMMON,
        },
        required: ['subtitles'],
      },
      execute: async (a) => {
        try {
          parseSubtitles(a.subtitles);
        } catch (e) {
          throw new ToolError(`Those subtitles can't be read: ${(e as Error).message}`);
        }
        const s = deps.state();
        const voice = pickVoice(a.voice, a.language, s.voice);
        const result = await deps.run({ mode: 'subtitles', text: a.subtitles, voice, speed: a.speed ?? s.prefs.speed, steps: s.prefs.steps, format: a.format ?? s.prefs.format, gpu: s.prefs.gpu, live: false });
        return finish(result, a.download);
      },
    }),
  ];
}

/** Subtitle Generator tools for AI agents (WebMCP): the same file, speech recognition and exports as the page. */
import type { CaptionLook } from '@framelumo/whisper';
import { LANGUAGES, MODELS } from '@framelumo/whisper';
import { defineTool, fileInputProperties, jsonResult, ToolError, waitFor, type AnyTool } from '@framelumo/webmcp';
import { burnInSubtitles, embedSubtitles, subtitleText, type TextFormat } from './export';
import { generate, getState, LENGTHS, type GenerateOptions } from './store';

const site = () => import('@framelumo/webmcp/site');
const LANG_CODES = LANGUAGES.map((l) => l.code).filter((c): c is string => !!c);

const summary = () => {
  const s = getState();
  return {
    file: s.file ? { name: s.file.name, bytes: s.file.size, ...(s.info ? { duration_seconds: Math.round(s.info.duration * 10) / 10, has_video: !!s.info.video } : {}) } : null,
    captions: s.cues.length,
    ...(s.cues.length ? { first_caption: s.cues[0].text } : {}),
    busy: s.busy,
    ...(s.progress ? { progress: { label: s.progress.label, percent: s.progress.value === null ? null : Math.round(s.progress.value * 100) } } : {}),
    ...(s.error ? { error: s.error } : {}),
  };
};

export interface SubtitleDeps {
  openFiles: (files: File[]) => Promise<void>;
  options: GenerateOptions;
  setOptions: (o: GenerateOptions) => void;
  look: CaptionLook;
}

export function subtitleTools(d: SubtitleDeps): AnyTool[] {
  const loaded = async (signal: AbortSignal) =>
    waitFor(
      () => {
        const s = getState();
        if (s.error && !s.loading) throw new ToolError(s.error);
        return !s.loading && s.file && s.info ? s : null;
      },
      { signal, timeout: 120_000, what: 'the file to be read' },
    );
  const open = async (a: { file?: string; url?: string }, signal: AbortSignal) => {
    const { resolveFileInput } = await site();
    await d.openFiles([await resolveFileInput(a, ['video', 'audio'], signal)]);
    return loaded(signal);
  };

  return [
    defineTool<{ file?: string; url?: string }>({
      name: 'subtitles_open_file',
      title: 'Open a video or recording',
      description: 'Opens a video or audio file in the Subtitle Generator (from My files or a URL). Earlier edits of the same file are restored.',
      inputSchema: { type: 'object', properties: fileInputProperties(['video', 'audio']) },
      execute: async (a, { signal }) => {
        await open(a, signal);
        return jsonResult(summary(), 'Opened.');
      },
    }),
    defineTool<{ file?: string; url?: string; language?: string; translate_to_english?: boolean; model?: GenerateOptions['model']; length?: GenerateOptions['length'] }>({
      name: 'subtitles_transcribe',
      title: 'Make subtitles',
      description: `Recognises the speech (Whisper, on the device) and makes timed subtitles. Opens the file given, or uses the one on the page. Models: ${Object.entries(MODELS).map(([k, m]) => `${k} (${m.mb} MB, ${m.hint})`).join('; ')}. The first run downloads the model. Returns the subtitles as SRT.`,
      inputSchema: {
        type: 'object',
        properties: {
          ...fileInputProperties(['video', 'audio']),
          language: { type: 'string', enum: LANG_CODES, description: 'Spoken language (default: detect it).' },
          translate_to_english: { type: 'boolean', description: 'Make English subtitles from speech in another language.' },
          model: { type: 'string', enum: Object.keys(MODELS) },
          length: { type: 'string', enum: Object.keys(LENGTHS), description: 'Caption length: short (social video), normal or long.' },
        },
      },
      execute: async (a, { signal }) => {
        if (getState().busy) throw new ToolError('Subtitles are being made already.');
        if (a.file || a.url) await open(a, signal);
        else if (!getState().file) throw new ToolError('Give a file (a My files key) or a url.');
        const options: GenerateOptions = {
          ...d.options,
          ...(a.language !== undefined ? { language: a.language } : {}),
          ...(a.translate_to_english !== undefined ? { task: a.translate_to_english ? 'translate' : 'transcribe' } : {}),
          ...(a.model ? { model: a.model } : {}),
          ...(a.length ? { length: a.length } : {}),
        };
        d.setOptions(options);
        await generate(options);
        const s = getState();
        if (s.error) throw new ToolError(s.error);
        const srt = subtitleText(s.cues, 'srt');
        return jsonResult({ ...summary(), srt: srt.length <= 20000 ? srt : `${srt.slice(0, 20000)}\n… (use subtitles_get_text for all of it)` }, `Made ${s.cues.length} captions.`);
      },
    }),
    defineTool({
      name: 'subtitles_get_state',
      title: 'Subtitle Generator status',
      description: 'The open file, how many captions there are, and the progress of speech recognition.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
      execute: () => jsonResult(summary()),
    }),
    defineTool<{ format?: TextFormat }>({
      name: 'subtitles_get_text',
      title: 'Get the subtitles',
      description: 'Returns the current subtitles (including the user\'s edits) as SRT, WebVTT or a plain transcript.',
      inputSchema: { type: 'object', properties: { format: { type: 'string', enum: ['srt', 'vtt', 'txt'] } } },
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      execute: ({ format = 'srt' }) => {
        const s = getState();
        if (!s.cues.length) throw new ToolError('There are no subtitles yet. Use subtitles_transcribe.');
        return subtitleText(s.cues, format);
      },
    }),
    defineTool<{ kind: 'srt' | 'vtt' | 'txt' | 'burn' | 'mkv'; download?: boolean }>({
      name: 'subtitles_export',
      title: 'Export subtitles',
      description: 'Saves the subtitles to My files: as an SRT/VTT/TXT file, burned into the video ("burn", re-encodes, shows everywhere), or as a switchable track in an MKV copy ("mkv", takes seconds).',
      inputSchema: { type: 'object', properties: { kind: { type: 'string', enum: ['srt', 'vtt', 'txt', 'burn', 'mkv'] }, download: { type: 'boolean' } }, required: ['kind'] },
      execute: async ({ kind, download }, { signal }) => {
        const s = getState();
        if (!s.file || !s.info) throw new ToolError('No file is open.');
        if (!s.cues.length) throw new ToolError('There are no subtitles yet. Use subtitles_transcribe.');
        const { saveOutput } = await site();
        let out: File;
        const base = s.info.name.replace(/\.[^.]+$/, '');
        if (kind === 'burn') out = await burnInSubtitles(s.file, s.info, s.cues, d.look, { signal });
        else if (kind === 'mkv') out = await embedSubtitles(s.file, s.info, s.cues, { signal });
        else out = new File([subtitleText(s.cues, kind)], `${base}.${kind}`, { type: kind === 'vtt' ? 'text/vtt' : kind === 'srt' ? 'application/x-subrip' : 'text/plain' });
        return jsonResult(await saveOutput(out, { from: 'subtitle-generator', download }), `Saved "${out.name}".`);
      },
    }),
  ];
}

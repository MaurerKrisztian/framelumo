/** Audio Cleaner tools for AI agents (WebMCP): the same file, settings and processing as the page. */
import type { FormatId, MediaInfo } from '@framelumo/media';
import { defineTool, fileInputProperties, jsonResult, ToolError, waitFor, type AnyTool } from '@framelumo/webmcp';
import { outputChoices, sanitizeOptions, TARGETS, type CleanOptions } from './options';

const site = () => import('@framelumo/webmcp/site');

export type PhaseLike = { kind: string; message?: string; progress?: number; file?: File; stats?: unknown };

export interface CleanerDeps {
  open: (f: File) => Promise<void>;
  start: (o: { options: CleanOptions; output: FormatId }) => void;
  phase: () => PhaseLike;
  file: () => File | null;
  info: () => MediaInfo | null;
  options: CleanOptions;
  setOptions: (o: CleanOptions) => void;
  output: FormatId;
  setOutput: (f: FormatId) => void;
}

const SETTINGS = {
  noise_reduction: { type: 'string', enum: ['off', 'light', 'full'], description: 'AI noise removal: off, light (gentle) or full (strong).' },
  remove_rumble: { type: 'boolean', description: 'Cut hum, thumps and wind below 80 Hz.' },
  level: { type: 'boolean', description: 'Even out quiet and loud passages.' },
  loudness: { type: 'string', enum: Object.keys(TARGETS), description: Object.entries(TARGETS).map(([k, t]) => `${k}: ${t.hint}`).join('; ') },
  shorten_pauses: { type: 'boolean' },
  max_pause: { type: 'number', minimum: 0.2, maximum: 3, description: 'Longest pause kept, in seconds (with shorten_pauses).' },
  output: { type: 'string', enum: ['mp4', 'webm', 'mkv', 'mp3', 'm4a', 'wav', 'ogg'], description: 'mp3, m4a, wav or ogg for audio; for a video file, its own video format keeps the picture.' },
};

type SettingsInput = { noise_reduction?: CleanOptions['denoise']; remove_rumble?: boolean; level?: boolean; loudness?: CleanOptions['target']; shorten_pauses?: boolean; max_pause?: number; output?: FormatId };

const describeInfo = (f: File | null, i: MediaInfo | null) =>
  f ? { name: f.name, bytes: f.size, ...(i ? { duration_seconds: Math.round(i.duration * 10) / 10, has_video: !!i.video, channels: i.audio?.channels } : {}) } : null;

export function cleanerTools(d: CleanerDeps): AnyTool[] {
  const ready = () => {
    const p = d.phase();
    if (p.kind === 'error') throw new ToolError(p.message ?? 'The file could not be read.');
    return p.kind === 'ready' || p.kind === 'done' ? p : null;
  };
  return [
    defineTool<{ file?: string; url?: string; download?: boolean } & SettingsInput>({
      name: 'audio_cleaner_clean',
      title: 'Clean up audio',
      description:
        'Cleans the sound of an audio or video file: AI noise removal, rumble filter, levelling, loudness (podcast -16 LUFS, YouTube -14), optional pause shortening. Opens the file given (or uses the one on the page), runs, and saves the result to My files.',
      inputSchema: { type: 'object', properties: { ...fileInputProperties(['audio', 'video']), ...SETTINGS, download: { type: 'boolean' } } },
      execute: async (a, { signal }) => {
        if (a.file || a.url) {
          const { resolveFileInput } = await site();
          await d.open(await resolveFileInput(a, ['audio', 'video'], signal));
        } else if (!d.file()) throw new ToolError('Give a file (a My files key) or a url.');
        await waitFor(ready, { signal, timeout: 120_000, what: 'the file to be read' });
        const info = d.info();
        const options = sanitizeOptions({
          ...d.options,
          ...(a.noise_reduction ? { denoise: a.noise_reduction } : {}),
          ...(a.remove_rumble !== undefined ? { rumble: a.remove_rumble } : {}),
          ...(a.level !== undefined ? { level: a.level } : {}),
          ...(a.loudness ? { target: a.loudness } : {}),
          ...(a.shorten_pauses !== undefined ? { shortenPauses: a.shorten_pauses } : {}),
          ...(a.max_pause !== undefined ? { maxPause: a.max_pause } : {}),
        });
        const choices = outputChoices(!!info?.video, d.file()!.name).map((c) => c.value);
        const output = a.output ?? d.output;
        if (!choices.includes(output)) throw new ToolError(`For this file the output can be: ${choices.join(', ')}.`);
        d.setOptions(options);
        d.setOutput(output);
        d.start({ options, output });
        const done = await waitFor(
          () => {
            const p = d.phase();
            if (p.kind === 'error') throw new ToolError(p.message ?? 'Cleaning failed.');
            return p.kind === 'done' ? p : null;
          },
          { signal, timeout: 60 * 60_000, what: 'the cleanup', interval: 400 },
        );
        const { saveOutput } = await site();
        const saved = await saveOutput(done.file!, { from: 'audio-cleaner', download: a.download });
        return jsonResult({ ...saved, stats: done.stats }, 'Cleaned.');
      },
    }),
    defineTool<{ file?: string; url?: string }>({
      name: 'audio_cleaner_open_file',
      title: 'Open a recording',
      description: 'Opens an audio or video file in the Audio Cleaner (from My files or a URL) and reports its length and tracks.',
      inputSchema: { type: 'object', properties: fileInputProperties(['audio', 'video']) },
      execute: async (a, { signal }) => {
        const { resolveFileInput } = await site();
        await d.open(await resolveFileInput(a, ['audio', 'video'], signal));
        await waitFor(ready, { signal, timeout: 120_000, what: 'the file to be read' });
        return jsonResult({ file: describeInfo(d.file(), d.info()) }, 'Opened.');
      },
    }),
    defineTool({
      name: 'audio_cleaner_get_state',
      title: 'Audio Cleaner status',
      description: 'The open file, the settings and the progress or result.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
      execute: () => {
        const p = d.phase();
        return jsonResult({
          file: describeInfo(d.file(), d.info()),
          settings: { noise_reduction: d.options.denoise, remove_rumble: d.options.rumble, level: d.options.level, loudness: d.options.target, shorten_pauses: d.options.shortenPauses, max_pause: d.options.maxPause, output: d.output },
          status: p.kind,
          ...(p.progress !== undefined ? { progress: Math.round(p.progress * 100) } : {}),
          ...(p.kind === 'done' ? { result: { name: p.file?.name, bytes: p.file?.size, stats: p.stats } } : {}),
          ...(p.message ? { error: p.message } : {}),
        });
      },
    }),
  ];
}

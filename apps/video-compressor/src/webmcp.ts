/** Video Compressor tools for AI agents (WebMCP): the same queue, settings and conversions as the page. */
import { defineTool, jsonResult, ToolError, waitFor, type AnyTool } from '@framelumo/webmcp';
import { addFiles, getJobs, isRunning, runQueue, setTrim, type Job } from './jobs';
import { sanitizeSettings, SIZE_PRESETS, sizeLimitLabel, type Settings } from './settings';

const site = () => import('@framelumo/webmcp/site');

const describe = (j: Job) => ({
  id: j.id,
  name: j.file.name,
  bytes: j.file.size,
  status: j.status,
  ...(j.info ? { duration_seconds: Math.round(j.info.duration * 10) / 10, ...(j.info.video ? { width: j.info.video.width, height: j.info.video.height } : {}) } : {}),
  ...(j.trim ? { trim: j.trim } : {}),
  ...(j.status === 'running' ? { progress: Math.round(j.progress * 100) } : {}),
  ...(j.error ? { error: j.error } : {}),
  ...(j.result ? { result: { name: j.result.file.name, bytes: j.result.file.size, ...(j.result.fits !== null ? { under_size_limit: j.result.fits } : {}), ...(j.result.warnings.length ? { warnings: j.result.warnings } : {}) } } : {}),
});

const OPTIONS = {
  goal: { type: 'string', enum: ['size', 'shrink', 'convert', 'gif', 'audio'], description: 'size: fit under a size limit; shrink: smaller at a quality; convert: change format; gif: animated GIF; audio: extract the sound.' },
  size_limit_mb: { type: 'number', minimum: 0.5, maximum: 100000, description: 'For goal "size": the limit in MB (Discord free is 20).' },
  size_preset: { type: 'string', enum: SIZE_PRESETS.filter((p) => p.mb !== null).map((p) => p.id), description: SIZE_PRESETS.filter((p) => p.mb !== null).map((p) => `${p.id}: ${p.hint}`).join('; ') },
  quality: { type: 'string', enum: ['high', 'balanced', 'small'] },
  format: { type: 'string', enum: ['mp4', 'webm', 'mov', 'mkv'], description: 'Video container.' },
  audio_format: { type: 'string', enum: ['mp3', 'm4a', 'wav', 'ogg'], description: 'For goal "audio".' },
  audio_kbps: { type: 'integer', minimum: 32, maximum: 320 },
  max_height: { type: 'integer', minimum: 144, maximum: 4320, description: 'Shrink so the short side is at most this (e.g. 720 for 720p).' },
  fps: { type: 'integer', minimum: 1, maximum: 120 },
  keep_audio: { type: 'boolean' },
  gif_width: { type: 'integer', minimum: 64, maximum: 1920 },
  gif_fps: { type: 'integer', minimum: 1, maximum: 50 },
  trim_start: { type: 'number', minimum: 0, description: 'Keep from this time (seconds).' },
  trim_end: { type: 'number', minimum: 0, description: 'Keep until this time (seconds).' },
};

type OptionInput = {
  goal?: Settings['goal'];
  size_limit_mb?: number;
  size_preset?: string;
  quality?: Settings['quality'];
  format?: Settings['format'];
  audio_format?: Settings['audioFormat'];
  audio_kbps?: number;
  max_height?: number;
  fps?: number;
  keep_audio?: boolean;
  gif_width?: number;
  gif_fps?: number;
  trim_start?: number;
  trim_end?: number;
};

function merged(s: Settings, a: OptionInput): Settings {
  return sanitizeSettings({
    ...s,
    ...(a.goal ? { goal: a.goal } : {}),
    ...(a.size_preset ? { sizePreset: a.size_preset, goal: a.goal ?? 'size' } : {}),
    ...(a.size_limit_mb !== undefined ? { sizePreset: 'custom', customMB: a.size_limit_mb, goal: a.goal ?? 'size' } : {}),
    ...(a.quality ? { quality: a.quality } : {}),
    ...(a.format ? { format: a.format } : {}),
    ...(a.audio_format ? { audioFormat: a.audio_format } : {}),
    ...(a.audio_kbps ? { audioKbps: a.audio_kbps } : {}),
    ...(a.max_height ? { resolution: a.max_height } : {}),
    ...(a.fps ? { fps: a.fps } : {}),
    ...(a.keep_audio !== undefined ? { keepAudio: a.keep_audio } : {}),
    ...(a.gif_width ? { gifWidth: a.gif_width } : {}),
    ...(a.gif_fps ? { gifFps: a.gif_fps } : {}),
  });
}

const settingsOut = (s: Settings) => ({ goal: s.goal, size_limit: s.goal === 'size' ? sizeLimitLabel(s) : undefined, quality: s.quality, format: s.format, audio_format: s.audioFormat, max_height: s.resolution, fps: s.fps, keep_audio: s.keepAudio });

export function compressorTools({ settings, setSettings }: { settings: Settings; setSettings: (s: Settings) => void }): AnyTool[] {
  return [
    defineTool<{ files?: string[]; urls?: string[]; download?: boolean } & OptionInput>({
      name: 'compressor_compress',
      title: 'Compress or convert videos',
      description:
        'Compresses or converts videos or audio (My files keys or URLs; without any, the files already on the page) and saves the results to My files: fit under a size limit (e.g. Discord 20 MB), shrink at a quality, change the format (MP4, WebM, MOV, MKV), make a GIF, or extract the audio (MP3, M4A, WAV, OGG). Optional trim.',
      inputSchema: { type: 'object', properties: { files: { type: 'array', items: { type: 'string' } }, urls: { type: 'array', items: { type: 'string' } }, ...OPTIONS, download: { type: 'boolean' } } },
      execute: async (a, { signal }) => {
        if (isRunning()) throw new ToolError('Files are being processed already. Wait for them (compressor_get_state).');
        const { resolveFileInput, saveOutput } = await site();
        const inputs = [...(a.files ?? []).map((file) => ({ file })), ...(a.urls ?? []).map((url) => ({ url }))];
        if (!inputs.length && !getJobs().length) throw new ToolError('Give files: "files" (My files keys) or "urls".');
        const files: File[] = [];
        for (const i of inputs) files.push(await resolveFileInput(i, ['video', 'audio'], signal));
        const next = merged(settings, a);
        setSettings(next);
        const before = new Set(getJobs().map((j) => j.id));
        addFiles(files);
        // Without files, everything already on the page is processed.
        const ids = getJobs()
          .filter((j) => !files.length || !before.has(j.id))
          .map((j) => j.id);
        // Wait until the files are read.
        const ready = await waitFor(
          () => {
            const jobs = getJobs().filter((j) => ids.includes(j.id));
            return jobs.every((j) => j.status !== 'probing') ? jobs : null;
          },
          { signal, timeout: 120_000, what: 'the files to be read' },
        );
        if (a.trim_start !== undefined || a.trim_end !== undefined) for (const j of ready) if (j.info) setTrim(j.id, { start: a.trim_start ?? 0, end: Math.min(j.info.duration, a.trim_end ?? j.info.duration) });
        await runQueue(next);
        const jobs = getJobs().filter((j) => ids.includes(j.id));
        const saved = [];
        for (const j of jobs) if (j.result) saved.push((await saveOutput(j.result.file, { from: 'video-compressor', download: a.download })).saved_to_my_files);
        return jsonResult({ settings: settingsOut(next), files: jobs.map(describe), saved_to_my_files: saved }, `Done: ${saved.length} of ${jobs.length} file(s).`);
      },
    }),
    defineTool({
      name: 'compressor_get_state',
      title: 'Compressor status',
      description: 'The settings and the files on the page, with progress and results.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
      execute: () => jsonResult({ running: isRunning(), settings: settingsOut(settings), files: getJobs().map(describe) }),
    }),
    defineTool<{ file?: string; url?: string }>({
      name: 'compressor_open_file',
      title: 'Add a file',
      description: 'Adds a video or audio file to the page (from My files or a URL) without processing it yet.',
      inputSchema: { type: 'object', properties: { file: { type: 'string' }, url: { type: 'string' } } },
      execute: async (a, { signal }) => {
        const { resolveFileInput } = await site();
        const f = await resolveFileInput(a, ['video', 'audio'], signal);
        addFiles([f]);
        return `Added "${f.name}". Run compressor_compress without files to process what's on the page.`;
      },
    }),
  ];
}

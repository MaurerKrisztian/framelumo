/** Vocal Remover tools for AI agents (WebMCP): the same separation as the page, shown on the page. */
import { defineTool, jsonResult, ToolError, waitFor, type AnyTool } from '@framelumo/webmcp';
import type { FormatId, MediaInfo } from '@framelumo/media';
import { outputChoices, type Phase } from './options';
import { OUTPUTS, type Mode } from './model';

const site = () => import('@framelumo/webmcp/site');

export interface VocalsDeps {
  open: (file: File) => Promise<void>;
  start: (override?: { mode?: Mode; output?: FormatId }) => void;
  phase: () => Phase;
  file: () => File | null;
  info: () => MediaInfo | null;
  mode: Mode;
  setMode: (m: Mode) => void;
  setOutput: (f: FormatId) => void;
}

const describePhase = (p: Phase) =>
  p.kind === 'running' ? { status: 'running', step: p.step, progress: p.progress } : p.kind === 'error' ? { status: 'error', message: p.message } : { status: p.kind };

export function vocalsTools(d: VocalsDeps): AnyTool[] {
  return [
    defineTool<{ file?: string; url?: string; mode?: Mode; format?: 'audio' | 'video' | 'mp3' | 'm4a' | 'wav'; download?: boolean }>({
      name: 'vocals_separate',
      title: 'Separate vocals and music',
      description:
        'Splits a song or a video\'s sound (My files key or URL) with AI on the device. mode "two" makes Vocals (a cappella) and Instrumental (karaoke); "four" makes Vocals, Drums, Bass and Other. For a video, format "video" keeps the picture with each new sound (e.g. a vlog without its background music). Results are saved to My files. The first run downloads a 174 MB model; on a processor without WebGPU a 3-minute song takes several minutes.',
      inputSchema: {
        type: 'object',
        properties: {
          file: { type: 'string', description: 'My files key of the song or video.' },
          url: { type: 'string', description: 'URL of the song or video.' },
          mode: { type: 'string', enum: ['two', 'four'], description: `two: ${OUTPUTS.two.map((o) => o.label).join(' + ')}. four: ${OUTPUTS.four.map((o) => o.label).join(', ')}.` },
          format: { type: 'string', enum: ['video', 'mp3', 'm4a', 'wav'], description: 'Output format (default: video for videos, mp3 for audio).' },
          download: { type: 'boolean', description: 'Also download the results.' },
        },
      },
      execute: async (a, { signal }) => {
        const { resolveFileInput, saveOutput } = await site();
        if (a.file || a.url) await d.open(await resolveFileInput(a, ['audio', 'video'], signal));
        else if (!d.file()) throw new ToolError('Give a song or video: "file" (a My files key) or "url".');
        // The page shows the file once it has been read.
        await waitFor(
          () => {
            const p = d.phase();
            if (p.kind === 'error') throw new ToolError(p.message);
            return p.kind === 'ready' || p.kind === 'done' ? p : null;
          },
          { signal, timeout: 120_000, what: 'the file to be read' },
        );
        const file = d.file()!;
        const info = d.info()!;
        const choices = outputChoices(!!info.video, file.name);
        const output = a.format === 'video' ? choices.find((c) => c.label === 'Video')?.value : (a.format as FormatId | undefined);
        if (a.format === 'video' && !output) throw new ToolError('This file has no picture; choose mp3, m4a or wav.');
        if (a.mode) d.setMode(a.mode);
        if (output) d.setOutput(output);
        const before = d.phase();
        d.start({ mode: a.mode, output: output ?? choices[0].value });
        // Phases are new objects on every change: anything but `before` comes from this run.
        const done = await waitFor(
          () => {
            const p = d.phase();
            if (p === before) return null;
            if (p.kind === 'error') throw new ToolError(p.message);
            if (p.kind === 'ready') throw new ToolError('The user stopped the separation.');
            return p.kind === 'done' ? p : null;
          },
          { signal, timeout: 3 * 60 * 60_000, what: 'the separation', interval: 500 },
        );
        const saved = [];
        for (const o of done.outputs) saved.push({ part: o.id, ...(await saveOutput(o.file, { from: 'vocal-remover', download: a.download })).saved_to_my_files });
        return jsonResult({ device: done.device, seconds: Math.round(done.ms / 1000), saved_to_my_files: saved }, `Separated ${file.name} into ${done.outputs.map((o) => o.id).join(', ')}.`);
      },
    }),
    defineTool({
      name: 'vocals_get_state',
      title: 'Vocal Remover status',
      description: 'The file open on the page, the chosen mode, and the progress of a separation.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
      execute: () => {
        const f = d.file();
        const i = d.info();
        return jsonResult({ file: f ? { name: f.name, size_bytes: f.size, duration_seconds: i?.duration, has_video: !!i?.video } : null, mode: d.mode, ...describePhase(d.phase()) });
      },
    }),
  ];
}

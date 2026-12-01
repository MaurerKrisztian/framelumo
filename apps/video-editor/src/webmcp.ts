/**
 * Video Editor tools for AI agents (WebMCP). Loaded only when the browser has WebMCP. They edit the
 * open project through the same actions as the editor (with undo) and export with the same code
 * as the Export dialog.
 */
import type { QualityLevel } from 'mediabunny';
import { defineTool, jsonResult, registerTools, ToolError, type AnyTool } from '@framelumo/webmcp';
import type { TEXT_PRESETS } from './core/presets';
import type { projectDuration } from './core/timeline';
import type { ExportFormat } from './export/formats';
import type { engine } from './playback/engine';
import type { addAssetToTimeline, addTextClip, importFiles } from './state/actions';
import type { getProject, useEditor } from './state/store';

/**
 * The parts of the editor the tools use. main.tsx hands them over rather than this module importing
 * them, so adding the tools doesn't make the build split the editor's own code into more files.
 */
export interface EditorApi {
  TEXT_PRESETS: typeof TEXT_PRESETS;
  projectDuration: typeof projectDuration;
  engine: typeof engine;
  addAssetToTimeline: typeof addAssetToTimeline;
  addTextClip: typeof addTextClip;
  importFiles: typeof importFiles;
  getProject: typeof getProject;
  useEditor: typeof useEditor;
}

type Formats = typeof import('./export/formats');

const site = () => import('@framelumo/webmcp/site');
const r2 = (v: number) => Math.round(v * 100) / 100;
const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

function describeProject(ed: EditorApi) {
  const p = ed.getProject();
  return {
    name: p.name,
    size: { width: p.width, height: p.height },
    fps: p.fps,
    duration_seconds: r2(ed.projectDuration(p)),
    tracks: p.tracks.map((t) => ({
      id: t.id,
      kind: t.kind,
      name: t.name,
      clips: Object.values(p.clips)
        .filter((c) => c.trackId === t.id)
        .sort((a, b) => a.start - b.start)
        .map((c) => ({ id: c.id, type: c.type, name: c.name, start: r2(c.start), duration: r2(c.duration), ...(c.type === 'text' ? { text: c.text } : {}), ...(c.assetId ? { asset: c.assetId } : {}) })),
    })),
    media: Object.values(p.assets).map((a) => ({ id: a.id, name: a.name, kind: a.kind, duration_seconds: r2(a.duration), ...(a.width ? { width: a.width, height: a.height } : {}) })),
  };
}

const QUALITIES: QualityLevel[] = ['low', 'medium', 'high', 'very-high'];

function tools(ed: EditorApi, { encodableVideoCodecs, FORMAT_MAP }: Formats): AnyTool[] {
  return [
    defineTool({
      name: 'video_editor_get_project',
      title: 'Describe the project',
      description: 'Describes the open video project: size, frame rate, length, tracks with their clips (times in seconds) and the imported media.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
      execute: () => jsonResult(describeProject(ed)),
    }),
    defineTool<{ files?: string[]; urls?: string[]; add_to_timeline?: boolean }>({
      name: 'video_editor_add_media',
      title: 'Add media',
      description: 'Imports videos, audio or images (My files keys or URLs) into the project and, unless add_to_timeline is false, places them one after another at the end of the timeline (audio on an audio track).',
      inputSchema: {
        type: 'object',
        properties: {
          files: { type: 'array', items: { type: 'string' }, description: 'My files keys, in order.' },
          urls: { type: 'array', items: { type: 'string' } },
          add_to_timeline: { type: 'boolean' },
        },
      },
      execute: async (a, { signal }) => {
        const { resolveFileInput } = await site();
        const inputs = [...(a.files ?? []).map((file) => ({ file })), ...(a.urls ?? []).map((url) => ({ url }))];
        if (!inputs.length) throw new ToolError('Give media: "files" (My files keys) or "urls".');
        const files: File[] = [];
        for (const i of inputs) files.push(await resolveFileInput(i, ['video', 'audio', 'image'], signal));
        const ids = await ed.importFiles(files, { addToTimeline: false });
        if (a.add_to_timeline !== false) for (const id of ids) ed.addAssetToTimeline(id, { append: true });
        if (ids.length < files.length) throw new ToolError(`Imported ${ids.length} of ${files.length} files; the others couldn't be read.`);
        return jsonResult(describeProject(ed), `Added ${ids.length} file(s).`);
      },
    }),
    defineTool<{ text: string; style?: string; start?: number; duration?: number; y?: number }>({
      name: 'video_editor_add_text',
      title: 'Add text',
      description: `Adds a text clip on an overlay track. Styles: ${ed.TEXT_PRESETS.map((p) => `${p.id} (${p.name})`).join(', ')}. start and duration in seconds (default: at the playhead, a few seconds long); y is the vertical position, 0 top to 1 bottom.`,
      inputSchema: {
        type: 'object',
        properties: {
          text: { type: 'string', minLength: 1 },
          style: { type: 'string', enum: ed.TEXT_PRESETS.map((p) => p.id) },
          start: { type: 'number', minimum: 0 },
          duration: { type: 'number', minimum: 0.1, maximum: 3600 },
          y: { type: 'number', minimum: 0, maximum: 1 },
        },
        required: ['text'],
      },
      execute: (a) => {
        ed.addTextClip(ed.TEXT_PRESETS.find((p) => p.id === a.style) ?? ed.TEXT_PRESETS[0]);
        const id = ed.useEditor.getState().selection[0];
        if (!id) throw new ToolError('The text could not be added.');
        ed.useEditor.getState().update((d) => {
          const c = d.clips[id];
          if (!c) return;
          c.text = a.text;
          c.name = a.text.split('\n')[0].slice(0, 40);
          if (a.start !== undefined) c.start = a.start;
          if (a.duration !== undefined) c.duration = a.duration;
          if (a.y !== undefined) c.transform.y = a.y;
        });
        const c = ed.getProject().clips[id];
        return jsonResult({ clip: { id, start: r2(c.start), duration: r2(c.duration), text: c.text } }, 'Added the text.');
      },
    }),
    defineTool<{ format?: ExportFormat; quality?: QualityLevel; height?: number; start?: number; end?: number; name?: string; download?: boolean }>({
      name: 'video_editor_export',
      title: 'Export the video',
      description: 'Exports the project (or a time range) as MP4, WebM, MOV, MKV, GIF or audio only (MP3, WAV, M4A, OGG) and saves it to My files.',
      inputSchema: {
        type: 'object',
        properties: {
          format: { type: 'string', enum: Object.keys(FORMAT_MAP), description: 'Default mp4.' },
          quality: { type: 'string', enum: QUALITIES },
          height: { type: 'integer', minimum: 120, maximum: 4320, description: 'Output height in pixels (width follows). Default: the project size.' },
          start: { type: 'number', minimum: 0 },
          end: { type: 'number', minimum: 0 },
          name: { type: 'string' },
          download: { type: 'boolean' },
        },
      },
      execute: async (a, { signal }) => {
        const p = ed.getProject();
        const total = ed.projectDuration(p);
        if (total <= 0) throw new ToolError('The timeline is empty. Add media first (video_editor_add_media).');
        const format = a.format ?? 'mp4';
        const fmt = FORMAT_MAP[format];
        const scale = a.height ? a.height / p.height : 1;
        const w = even(p.width * scale);
        const h = even(p.height * scale);
        const codecs = fmt.kind === 'video' ? await encodableVideoCodecs(fmt, w, h) : [];
        if (fmt.kind === 'video' && !codecs.length) throw new ToolError(`This browser can't encode ${fmt.label} video at ${w}×${h}.`);
        if (ed.engine.isPlaying) ed.engine.pause();
        const range = { start: Math.max(0, a.start ?? 0), end: Math.min(total, a.end ?? total) };
        if (range.end <= range.start) throw new ToolError('The range is empty.');
        const { ExportCanceled, runExport } = await import('./export/exporter');
        try {
          const r = await runExport(
            p,
            {
              format,
              width: fmt.kind === 'gif' ? even(Math.min(w, 640)) : w,
              height: fmt.kind === 'gif' ? even((Math.min(w, 640) / w) * h) : h,
              fps: fmt.kind === 'gif' ? 15 : p.fps,
              videoCodec: codecs[0] ?? null,
              audioCodec: null,
              quality: a.quality ?? 'high',
              videoBitrate: null,
              audioBitrate: 192_000,
              range,
              includeAudio: true,
              hardware: 'no-preference',
              lossless: false,
              gifLoop: true,
              filename: a.name?.trim() || p.name || 'video',
            },
            () => {},
            signal,
          );
          const { saveOutput } = await site();
          return jsonResult(await saveOutput(new File([r.blob], r.filename, { type: r.mimeType }), { from: 'video-editor', download: a.download }), `Exported "${r.filename}" in ${Math.round(r.elapsed / 1000)} s.`);
        } catch (e) {
          if (e instanceof ExportCanceled || signal.aborted) throw new ToolError('Export canceled.');
          throw e;
        }
      },
    }),
  ];
}

/** Registers the editor's tools and the shared ones. */
export async function registerEditorTools(editor: EditorApi): Promise<void> {
  const [formats, shared] = await Promise.all([import('./export/formats'), site()]);
  registerTools(tools(editor, formats));
  shared.registerSiteTools('video-editor');
}

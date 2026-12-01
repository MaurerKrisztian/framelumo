/** Audio Editor tools for AI agents (WebMCP): the same document, edits, effects and saving as the page. */
import { defineTool, fileInputProperties, jsonResult, ToolError, type AnyTool } from '@framelumo/webmcp';
import { EFFECTS, EFFECT_MAP, effectAvailable, type Params } from './effects';
import { EXPORT_FORMATS, isExportFormat, type ExportFormat } from './engine/formats';
import type { Editor } from './store';

const site = () => import('@framelumo/webmcp/site');

const round = (v: number, d = 3) => Math.round(v * 10 ** d) / 10 ** d;

function describe(editor: Editor) {
  const s = editor.state;
  const doc = s.doc;
  if (!doc) return { open: false };
  const sec = (f: number) => round(f / doc.sampleRate);
  return {
    open: true,
    name: s.file?.base,
    duration_seconds: sec(doc.length),
    sample_rate: doc.sampleRate,
    channels: doc.channels,
    selection: s.selection ? { start: sec(s.selection.start), end: sec(s.selection.end) } : null,
    cursor_seconds: sec(s.cursor),
    can_undo: s.undoLabel,
    can_redo: s.redoLabel,
    unsaved_changes: s.dirty,
    busy: s.busy ? s.busy.label : null,
  };
}

/** Sets the selection from seconds, or clears it (whole file) when both are missing. */
function selectSeconds(editor: Editor, start?: number, end?: number) {
  const doc = editor.state.doc;
  if (!doc) throw new ToolError('Open a file first (audio_editor_open_file).');
  if (start === undefined && end === undefined) return;
  const a = Math.max(0, start ?? 0) * doc.sampleRate;
  const b = Math.min(doc.length / doc.sampleRate, end ?? doc.length / doc.sampleRate) * doc.sampleRate;
  if (b - a < 1) throw new ToolError('The end must be after the start.');
  editor.select({ start: a, end: b });
}

export function audioEditorTools(editor: Editor): AnyTool[] {
  const need = () => {
    if (!editor.state.doc) throw new ToolError('Open a file first (audio_editor_open_file).');
  };
  return [
    defineTool<{ file?: string; url?: string; mode?: 'open' | 'insert' | 'append' }>({
      name: 'audio_editor_open_file',
      title: 'Open audio',
      description:
        'Opens an audio file (or the sound of a video) in the Audio Editor, from My files or a URL. mode "open" (default) replaces what is open; "insert" puts it at the cursor; "append" adds it to the end (to join files).',
      inputSchema: { type: 'object', properties: { ...fileInputProperties(['audio', 'video']), mode: { type: 'string', enum: ['open', 'insert', 'append'] } } },
      execute: async (a, { signal }) => {
        const { resolveFileInput } = await site();
        const file = await resolveFileInput(a, ['audio', 'video'], signal);
        const ok = a.mode === 'insert' || a.mode === 'append' ? await editor.insertFiles([file], a.mode === 'append' ? 'end' : 'cursor') : await editor.open([file]);
        if (!ok) throw new ToolError(`"${file.name}" could not be opened.`);
        return jsonResult(describe(editor), 'Opened.');
      },
    }),
    defineTool({
      name: 'audio_editor_get_state',
      title: 'Audio Editor status',
      description: 'The open audio: name, length, sample rate, channels, selection, cursor and undo state.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
      execute: () => jsonResult(describe(editor)),
    }),
    defineTool<{ start?: number; end?: number; cursor?: number }>({
      name: 'audio_editor_select',
      title: 'Select a part',
      description: 'Selects from start to end (seconds). With only "cursor", clears the selection and puts the cursor there. With nothing, clears the selection (effects then apply to the whole file).',
      inputSchema: { type: 'object', properties: { start: { type: 'number', minimum: 0 }, end: { type: 'number', minimum: 0 }, cursor: { type: 'number', minimum: 0 } } },
      execute: (a) => {
        need();
        const doc = editor.state.doc!;
        if (a.start !== undefined || a.end !== undefined) selectSeconds(editor, a.start, a.end);
        else if (a.cursor !== undefined) editor.setCursor(a.cursor * doc.sampleRate);
        else editor.select(null);
        return jsonResult(describe(editor), 'Selected.');
      },
    }),
    defineTool<{ action: 'cut' | 'copy' | 'paste' | 'delete' | 'trim' | 'silence' | 'undo' | 'redo'; start?: number; end?: number }>({
      name: 'audio_editor_edit',
      title: 'Edit',
      description:
        'Edits the audio. cut/copy/delete/trim (keep only the part)/silence work on start..end seconds (or the current selection). paste inserts the copied audio at the cursor (or over the selection). undo/redo step through the history.',
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['cut', 'copy', 'paste', 'delete', 'trim', 'silence', 'undo', 'redo'] },
          start: { type: 'number', minimum: 0 },
          end: { type: 'number', minimum: 0 },
        },
        required: ['action'],
      },
      execute: async (a) => {
        need();
        selectSeconds(editor, a.start, a.end);
        const needsSel = ['cut', 'copy', 'delete', 'trim', 'silence'].includes(a.action);
        if (needsSel && !editor.state.selection) throw new ToolError(`Give start and end (seconds) for ${a.action}.`);
        switch (a.action) {
          case 'cut':
            editor.cut();
            break;
          case 'copy':
            editor.copy();
            break;
          case 'paste':
            if (!editor.state.hasClip) throw new ToolError('Nothing has been copied yet.');
            await editor.paste();
            break;
          case 'delete':
            editor.deleteSelection();
            break;
          case 'trim':
            editor.trim();
            break;
          case 'silence':
            editor.mute();
            break;
          case 'undo':
            editor.undo();
            break;
          case 'redo':
            editor.redo();
            break;
        }
        return jsonResult(describe(editor), 'Done.');
      },
    }),
    defineTool({
      name: 'audio_editor_list_effects',
      title: 'List effects',
      description: 'The effects audio_editor_apply_effect can use, with their settings (ranges and choices) and presets.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
      execute: () =>
        jsonResult({
          effects: EFFECTS.filter((e) => !editor.state.doc || effectAvailable(e, editor.state.doc.channels)).map((e) => ({
            id: e.id,
            name: e.name,
            does: e.blurb,
            needs_selection: !!e.needsSelection,
            settings: Object.fromEntries(
              e.controls.flatMap((c) =>
                c.kind === 'eq'
                  ? [['b0..b9', 'EQ gain in dB (-12..12) for 31, 62, 125, 250, 500, 1k, 2k, 4k, 8k and 16k Hz']]
                  : c.kind === 'slider'
                    ? [[c.key, `${c.label}: ${c.min}..${c.max}`]]
                    : c.kind === 'choice'
                      ? [[c.key, `${c.label}: ${c.options.map((o) => o.value).join(' | ')}`]]
                      : [[c.key, `${c.label}: true or false`]],
              ),
            ),
            defaults: e.defaults,
            presets: e.presets?.map((p) => p.label),
          })),
        }),
    }),
    defineTool<{ effect: string; settings?: Params; preset?: string; start?: number; end?: number }>({
      name: 'audio_editor_apply_effect',
      title: 'Apply an effect',
      description:
        'Applies an effect (see audio_editor_list_effects) to start..end seconds, or to the current selection, or to the whole file when nothing is selected. Settings not given use the defaults (or the preset).',
      inputSchema: {
        type: 'object',
        properties: {
          effect: { type: 'string', enum: EFFECTS.map((e) => e.id) },
          settings: { type: 'object' },
          preset: { type: 'string' },
          start: { type: 'number', minimum: 0 },
          end: { type: 'number', minimum: 0 },
        },
        required: ['effect'],
      },
      execute: async (a) => {
        need();
        const effect = EFFECT_MAP[a.effect];
        if (!effect) throw new ToolError(`Unknown effect "${a.effect}".`);
        if (!effectAvailable(effect, editor.state.doc!.channels)) throw new ToolError(`${effect.name} doesn't apply to ${editor.state.doc!.channels === 1 ? 'mono' : 'stereo'} audio.`);
        selectSeconds(editor, a.start, a.end);
        const preset = a.preset ? effect.presets?.find((p) => p.label.toLowerCase() === a.preset!.toLowerCase()) : undefined;
        if (a.preset && !preset) throw new ToolError(`${effect.name} has no preset "${a.preset}". Presets: ${effect.presets?.map((p) => p.label).join(', ') || 'none'}.`);
        const params: Params = { ...effect.defaults, ...(preset?.params ?? {}), ...(a.settings ?? {}) };
        const ok = await editor.applyEffect(effect, params);
        if (!ok) throw new ToolError(`${effect.name} was not applied.`);
        return jsonResult(describe(editor), `${effect.name} applied.`);
      },
    }),
    defineTool<{ format?: ExportFormat; bitrate_kbps?: number; selection_only?: boolean; name?: string; download?: boolean }>({
      name: 'audio_editor_save',
      title: 'Save the audio',
      description: 'Saves the edited audio as MP3, WAV, M4A, OGG or FLAC to My files (and downloads it when asked). Defaults: the format of the opened file, the whole file.',
      inputSchema: {
        type: 'object',
        properties: {
          format: { type: 'string', enum: Object.keys(EXPORT_FORMATS) },
          bitrate_kbps: { type: 'number', minimum: 32, maximum: 320 },
          selection_only: { type: 'boolean' },
          name: { type: 'string', description: 'File name without the extension.' },
          download: { type: 'boolean' },
        },
      },
      execute: async (a) => {
        need();
        const s = editor.state;
        const format: ExportFormat = a.format && isExportFormat(a.format) ? a.format : (s.file?.format ?? 'mp3');
        const info = EXPORT_FORMATS[format];
        const file = await editor.exportFile(
          { format, bitrate: (a.bitrate_kbps ?? (info.defaultBitrate ?? 192_000) / 1000) * 1000, wavDepth: 16, sampleRate: 0, channels: 0, preventClipping: true },
          { name: a.name ?? s.file?.base ?? 'audio', tags: info.tags ? s.file?.tags ?? null : null, selectionOnly: !!a.selection_only },
        );
        if (!file) throw new ToolError('Saving failed.');
        const { saveOutput } = await site();
        return jsonResult(await saveOutput(file, { from: 'audio-editor', download: a.download }), 'Saved.');
      },
    }),
  ];
}

/** Social Reframe tools for AI agents (WebMCP): the same video, face tracking, captions and export as the page. */
import type { MediaInfo } from '@framelumo/media';
import { defineTool, fileInputProperties, jsonResult, ToolError, waitFor, type AnyTool } from '@framelumo/webmcp';
import { LANGUAGES, MODELS, STYLES, type Caption, type CaptionStyleId, type ModelSize } from '@framelumo/whisper';
import type { FaceSample } from './faces';
import { ASPECTS, type AspectId, type Camera } from './path';
import { OUTPUT_SIZES } from './sizes';

const site = () => import('@framelumo/webmcp/site');

export interface ReframePrefs {
  aspect: AspectId;
  camera: Camera;
  offset: number;
  size: string;
  captions: boolean;
  style: CaptionStyleId;
  model: ModelSize;
  language: string | null;
}

export interface ReframeLive {
  file: File | null;
  info: MediaInfo | null;
  error: string | null;
  faces: FaceSample[] | null;
  captions: Caption[] | null;
  busy: { kind: string } | null;
  result: File | null;
  prefs: ReframePrefs;
  out: { width: number; height: number } | null;
  generateCaptions: () => Promise<void>;
  exportVideo: () => Promise<File | string>;
}

const OPTIONS = {
  aspect: { type: 'string', enum: Object.keys(ASPECTS), description: Object.entries(ASPECTS).map(([k, a]) => `${k}: ${a.hint}`).join('; ') },
  camera: { type: 'string', enum: ['steady', 'follow', 'fixed'], description: 'steady: smooth pans that keep faces in frame; follow: tracks faces closely; fixed: one framing.' },
  position: { type: 'number', minimum: 0, maximum: 1, description: 'With camera "fixed" (or no faces): where the frame sits, 0 = left/top, 1 = right/bottom.' },
  size: { type: 'string', enum: Object.keys(OUTPUT_SIZES), description: 'The short side in pixels: 1080 makes 1080×1920 at 9:16, 1080×1080 at 1:1 and 1080×1350 at 4:5.' },
  captions: { type: 'boolean', description: 'Burn in captions made from the speech (Whisper, on the device).' },
  caption_style: { type: 'string', enum: STYLES.map((s) => s.id), description: STYLES.map((s) => `${s.id}: ${s.hint}`).join('; ') },
  speech_model: { type: 'string', enum: Object.keys(MODELS) },
  language: { type: 'string', enum: LANGUAGES.map((l) => l.code).filter(Boolean) as string[] },
};

type OptionInput = { aspect?: AspectId; camera?: Camera; position?: number; size?: string; captions?: boolean; caption_style?: CaptionStyleId; speech_model?: ModelSize; language?: string };

export function reframeTools(d: { live: () => ReframeLive; open: (files: File[]) => Promise<void>; setPrefs: (p: ReframePrefs) => void }): AnyTool[] {
  const describe = () => {
    const s = d.live();
    return {
      file: s.file ? { name: s.file.name, bytes: s.file.size, ...(s.info?.video ? { width: s.info.video.width, height: s.info.video.height, duration_seconds: Math.round(s.info.duration * 10) / 10 } : {}) } : null,
      settings: { aspect: s.prefs.aspect, camera: s.prefs.camera, position: s.prefs.offset, size: s.prefs.size, captions: s.prefs.captions, caption_style: s.prefs.style },
      output_size: s.out,
      faces_found: s.faces ? s.faces.filter((f) => f.faces.length).length > 0 : null,
      captions_made: s.captions?.length ?? 0,
      busy: s.busy?.kind ?? null,
      ...(s.result ? { result: { name: s.result.name, bytes: s.result.size } } : {}),
      ...(s.error ? { error: s.error } : {}),
    };
  };
  const analysed = (signal: AbortSignal) =>
    waitFor(
      () => {
        const s = d.live();
        if (s.error) throw new ToolError(s.error);
        return s.info && s.faces !== null && s.busy?.kind !== 'faces' ? s : null;
      },
      { signal, timeout: 30 * 60_000, what: 'the video to be read and faces to be found', interval: 400 },
    );
  const openFrom = async (a: { file?: string; url?: string }, signal: AbortSignal) => {
    const { resolveFileInput } = await site();
    await d.open([await resolveFileInput(a, ['video'], signal)]);
    return analysed(signal);
  };
  /** Applies the options and waits until the page has rendered with them, so its state and actions use them. */
  const applyOptions = async (a: OptionInput, signal: AbortSignal): Promise<ReframePrefs> => {
    const p = d.live().prefs;
    const next: ReframePrefs = {
      ...p,
      ...(a.aspect ? { aspect: a.aspect } : {}),
      ...(a.camera ? { camera: a.camera } : {}),
      ...(a.position !== undefined ? { offset: a.position } : {}),
      ...(a.size ? { size: a.size } : {}),
      ...(a.captions !== undefined ? { captions: a.captions } : {}),
      ...(a.caption_style ? { style: a.caption_style } : {}),
      ...(a.speech_model ? { model: a.speech_model } : {}),
      ...(a.language ? { language: a.language } : {}),
    };
    d.setPrefs(next);
    const want = JSON.stringify(next);
    await waitFor(() => (d.live().prefs === next || JSON.stringify(d.live().prefs) === want ? true : null), { signal, timeout: 10_000, interval: 16, what: 'the new settings' });
    return next;
  };

  return [
    defineTool<{ file?: string; url?: string }>({
      name: 'reframe_open_video',
      title: 'Open a video',
      description: 'Opens a video in Social Reframe (from My files or a URL) and finds the faces in it, so the vertical crop can follow them.',
      inputSchema: { type: 'object', properties: fileInputProperties(['video']) },
      execute: async (a, { signal }) => {
        await openFrom(a, signal);
        return jsonResult(describe(), 'Opened.');
      },
    }),
    defineTool({
      name: 'reframe_get_state',
      title: 'Social Reframe status',
      description: 'The open video, the framing settings, output size, captions and progress.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
      execute: () => jsonResult(describe()),
    }),
    defineTool<OptionInput>({
      name: 'reframe_set_options',
      title: 'Change the framing',
      description: 'Changes the aspect ratio, camera movement, position, size and captions.',
      inputSchema: { type: 'object', properties: OPTIONS },
      execute: async (a, { signal }) => {
        await applyOptions(a, signal);
        return jsonResult(describe());
      },
    }),
    defineTool<{ file?: string; url?: string; download?: boolean } & OptionInput>({
      name: 'reframe_export',
      title: 'Make the vertical video',
      description:
        'Reframes a video for Shorts, Reels or TikTok (9:16, 1:1, 4:5, or 16:9 from vertical) with a crop that follows faces, optionally with burned-in captions, and saves the MP4 to My files. Opens the file given, or uses the one on the page.',
      inputSchema: { type: 'object', properties: { ...fileInputProperties(['video']), ...OPTIONS, download: { type: 'boolean' } } },
      execute: async (a, { signal }) => {
        if (a.file || a.url) await openFrom(a, signal);
        else if (!d.live().file) throw new ToolError('Give a video (a My files key) or a url.');
        else await analysed(signal);
        const prefs = await applyOptions(a, signal);
        if (prefs.captions && !d.live().captions) {
          await d.live().generateCaptions();
          // Wait for the page to render the captions, so the export uses them.
          const made = await waitFor(() => (d.live().busy ? null : { captions: d.live().captions }), { signal, timeout: 10_000, interval: 16, what: 'the captions' });
          if (!made.captions) throw new ToolError('The captions could not be made.');
        }
        const out = d.live().out;
        const made = await d.live().exportVideo();
        if (typeof made === 'string') throw new ToolError(made);
        const { saveOutput } = await site();
        return jsonResult({ ...(await saveOutput(made, { from: 'social-reframe', download: a.download })), output_size: out }, `Made "${made.name}".`);
      },
    }),
  ];
}

/**
 * WebMCP tools every Framelumo page shares: the list of tools on the site, My files (the library
 * all tools share), and opening another tool, optionally with a file. Plus helpers the tools use to
 * take files from agents (a My files key or a URL) and to hand results back.
 *
 * Apps import this module only when the browser has WebMCP (see `registerSiteToolsWhenAvailable`
 * in @framelumo/ui, or a dynamic import), so it adds nothing to their first load.
 */
import { downloadFile } from '@framelumo/media/download';
import { safeFilename } from '@framelumo/media/format';
import { sendToTool } from '@framelumo/media/handoff';
import { libraryFile, listLibrary, removeLibraryItem, saveToLibrary, type LibraryItem } from '@framelumo/media/library';
import { siteUrl } from '@framelumo/media/site';
import { fileKind, toolTitle, type MediaKind, type ToolSlug } from '@framelumo/media/tools';
import { defineTool, jsonResult, registerTools, ToolError, type AnyTool, type JsonSchema } from './index';

export { fileInputProperties } from './index';

// ---------------------------------------------------------------------------
// The site's tools, described for agents
// ---------------------------------------------------------------------------

export interface DirectoryEntry {
  /** URL folder relative to the site root ("" for the home page). */
  slug: string;
  title: string;
  /** What it does, in a sentence or two. */
  does: string;
  /** Kinds of files it opens. */
  accepts: MediaKind[];
  /** Names of the WebMCP tools the page offers (besides the shared ones). */
  tools: string[];
}

export const DIRECTORY: DirectoryEntry[] = [
  {
    slug: 'image-editor',
    title: 'Image Editor',
    does: 'Edit photos and make graphics: crop, straighten, rotate, light and colour adjustments, filters, auto-enhance, text, shapes, drawing, stickers, blur or pixelate areas, resize, and export as PNG, JPG, WebP or AVIF. Can also start from a blank canvas.',
    accepts: ['image'],
    tools: ['editor_open_image', 'editor_new_canvas', 'editor_get_state', 'editor_auto_enhance', 'editor_adjust', 'editor_apply_filter', 'editor_crop', 'editor_rotate', 'editor_flip', 'editor_resize', 'editor_add_text', 'editor_add_shape', 'editor_add_sticker', 'editor_add_image', 'editor_redact', 'editor_update_layer', 'editor_delete_layer', 'editor_undo', 'editor_redo', 'editor_preview', 'editor_export'],
  },
  {
    slug: 'text-to-speech',
    title: 'Text to Speech',
    does: 'Turns text into natural speech with AI voices that run on the device (American and British English, Spanish, French, Portuguese, Korean). Also voices dialogues with a voice per speaker, and turns subtitles (SRT/VTT) into a timed voice-over.',
    accepts: [],
    tools: ['tts_list_voices', 'tts_get_status', 'tts_speak', 'tts_voiceover_from_subtitles'],
  },
  {
    slug: 'video-editor',
    title: 'Video Editor',
    does: 'Multi-track editor for video, audio and images: cut, trim, text, transitions, keyframes, auto captions; exports MP4, WebM or GIF.',
    accepts: ['video', 'audio', 'image'],
    tools: ['video_editor_get_project', 'video_editor_add_media', 'video_editor_add_text', 'video_editor_export'],
  },
  {
    slug: 'music-visualizer',
    title: 'Music Visualizer',
    does: 'Makes a beat-synced visualizer video for a song or podcast: 50+ looks, kick and drop detection, MP4 export.',
    accepts: ['audio'],
    tools: ['visualizer_get_state', 'visualizer_open_audio', 'visualizer_list_looks', 'visualizer_set_look', 'visualizer_set_text', 'visualizer_export'],
  },
  {
    slug: 'video-compressor',
    title: 'Video Compressor & Converter',
    does: 'Compresses a video to a size limit (e.g. 10 MB, Discord 20 MB) or a quality, and converts between MP4, WebM, MOV, MKV, GIF and audio formats (MP3, M4A, WAV, OGG).',
    accepts: ['video', 'audio'],
    tools: ['compressor_open_file', 'compressor_get_state', 'compressor_compress'],
  },
  {
    slug: 'subtitle-generator',
    title: 'Subtitle Generator',
    does: 'Transcribes speech in a video or audio file with Whisper on the device (30+ languages) and produces SRT/VTT subtitles, or a video with the subtitles burned in.',
    accepts: ['video', 'audio'],
    tools: ['subtitles_open_file', 'subtitles_get_state', 'subtitles_transcribe', 'subtitles_get_text', 'subtitles_export'],
  },
  {
    slug: 'screen-recorder',
    title: 'Screen Recorder',
    does: 'Records the screen, a window, a tab or an area with an optional camera bubble, microphone and system audio. Recordings land in My files.',
    accepts: [],
    tools: ['recorder_get_state', 'recorder_list_recordings', 'recorder_pause', 'recorder_stop'],
  },
  {
    slug: 'image-compressor',
    title: 'Image Compressor',
    does: 'Compresses and converts images to JPG, PNG, WebP or AVIF, to a quality or a size limit, with resizing, in batches.',
    accepts: ['image'],
    tools: ['image_compressor_compress', 'image_compressor_get_state', 'image_compressor_set_options', 'image_compressor_save_results'],
  },
  {
    slug: 'background-remover',
    title: 'Background Remover',
    does: 'Removes the background from photos with AI on the device: transparent PNG, or the subject on a colour, a blur or another photo; can crop to the subject.',
    accepts: ['image'],
    tools: ['bg_remove', 'bg_get_state', 'bg_set_look', 'bg_save_results'],
  },
  {
    slug: 'audio-cleaner',
    title: 'Audio Cleaner',
    does: 'Cleans up voice recordings and the sound of videos: AI noise removal, rumble filter, volume leveling, loudness to -16/-14 LUFS, shorter pauses.',
    accepts: ['video', 'audio'],
    tools: ['audio_cleaner_open_file', 'audio_cleaner_get_state', 'audio_cleaner_clean'],
  },
  {
    slug: 'social-reframe',
    title: 'Social Reframe',
    does: 'Turns a landscape video into 9:16, 1:1 or 4:5 for Shorts, Reels and TikTok; the crop follows faces. Can add captions.',
    accepts: ['video'],
    tools: ['reframe_open_video', 'reframe_get_state', 'reframe_set_options', 'reframe_export'],
  },
  {
    slug: 'audio-editor',
    title: 'Audio Editor',
    does: 'Edits audio (or the sound of a video): cut, copy, paste, delete, trim, join files, fades, volume, normalize (LUFS), EQ, compressor, reverb, echo, filters, AI noise reduction, hum removal, shorter pauses, speed and pitch; saves MP3, WAV, M4A, OGG or FLAC.',
    accepts: ['audio', 'video'],
    tools: ['audio_editor_open_file', 'audio_editor_get_state', 'audio_editor_select', 'audio_editor_edit', 'audio_editor_list_effects', 'audio_editor_apply_effect', 'audio_editor_save'],
  },
  {
    slug: 'vocal-remover',
    title: 'Vocal Remover',
    does: 'Separates a song or a video\'s sound with AI on the device (HT-Demucs): vocals and instrumental (karaoke), or vocals, drums, bass and other. Videos keep their picture with the new sound.',
    accepts: ['audio', 'video'],
    tools: ['vocals_separate', 'vocals_get_state'],
  },
  {
    slug: 'object-remover',
    title: 'Object Remover',
    does: 'Erases people, objects, text or blemishes from a photo with AI inpainting on the device (LaMa); the rest of the photo keeps its full resolution.',
    accepts: ['image'],
    tools: ['eraser_open_image', 'eraser_preview', 'eraser_remove_areas', 'eraser_undo', 'eraser_save', 'eraser_get_state'],
  },
  {
    slug: 'image-upscaler',
    title: 'Image Upscaler',
    does: 'Makes images 2× or 4× bigger with AI on the device (Real-ESRGAN), adding detail instead of blur.',
    accepts: ['image'],
    tools: ['upscaler_upscale', 'upscaler_get_state'],
  },
  {
    slug: 'zip',
    title: 'Zip & Unzip',
    does: 'Makes ZIP, 7Z, TAR.GZ, TAR.XZ, TAR.BZ2, TAR and GZ archives (ZIP and 7Z with AES-256 passwords) and opens ZIP, RAR, 7Z, TAR, GZ, XZ, BZ2, ZST, ISO, CAB and more.',
    accepts: [],
    tools: ['zip_create_archive', 'zip_open_archive', 'zip_extract', 'zip_get_state'],
  },
  { slug: 'video-tools/rotate-video', title: 'Rotate & Flip Video', does: 'Rotates a video by 90/180/270 degrees or mirrors it, losslessly when possible.', accepts: ['video'], tools: ['quick_tool_run'] },
  { slug: 'video-tools/mute-video', title: 'Remove Audio', does: 'Removes the sound track from a video without re-encoding the picture.', accepts: ['video'], tools: ['quick_tool_run'] },
  { slug: 'video-tools/change-video-speed', title: 'Change Video Speed', does: 'Speeds a video up or slows it down (0.25× to 16×), keeping natural voices or changing their pitch.', accepts: ['video'], tools: ['quick_tool_run'] },
  { slug: 'video-tools/merge-videos', title: 'Merge Videos', does: 'Joins several clips into one video in a chosen order.', accepts: ['video'], tools: ['quick_tool_run'] },
  { slug: 'video-tools/extract-frames', title: 'Extract Frames', does: 'Saves stills from a video (every few seconds, a number of frames, or one moment) and contact sheets.', accepts: ['video'], tools: ['quick_tool_run'] },
  { slug: 'video-tools/media-info', title: 'Media Info', does: 'Shows what is inside a video or audio file: container, codecs, bitrate, frame rate, resolution, tracks and tags.', accepts: ['video', 'audio'], tools: ['quick_tool_run'] },
];

/** The shared tools, registered on every page. */
export const SHARED_TOOL_NAMES = ['list_framelumo_tools', 'open_framelumo_tool', 'list_my_files', 'save_url_to_my_files', 'download_my_file', 'delete_my_file'];

// ---------------------------------------------------------------------------
// Files from agents, results back to them
// ---------------------------------------------------------------------------

/** A My files item as agents see it. */
export function describeItem(item: LibraryItem) {
  return {
    key: item.key,
    name: item.name,
    kind: item.kind,
    type: item.type,
    size_bytes: item.size,
    created: new Date(item.createdAt).toISOString(),
    ...(item.from ? { made_with: toolTitle(item.from) ?? item.from } : {}),
    ...(item.duration ? { duration_seconds: Math.round(item.duration * 100) / 100 } : {}),
    ...(item.width && item.height ? { width: item.width, height: item.height } : {}),
    ...(item.temporary ? { temporary: true } : {}),
  };
}

/** Finds a My files item by key (or, failing that, by exact or case-insensitive name). */
export async function findLibraryItem(ref: string): Promise<LibraryItem> {
  const items = await listLibrary();
  const want = ref.trim();
  const found = items.find((i) => i.key === want) ?? items.find((i) => i.name === want) ?? items.find((i) => i.name.toLowerCase() === want.toLowerCase());
  if (!found) throw new ToolError(`There is no "${ref}" in My files. Call list_my_files to see the keys of the files that are there.`);
  return found;
}

function nameFromUrl(url: string, type: string): string {
  try {
    const u = new URL(url);
    if (u.protocol !== 'data:') {
      const last = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() ?? '');
      if (last && /\.[a-z0-9]{2,5}$/i.test(last)) return safeFilename(last);
    }
  } catch {
    /* fall through */
  }
  const ext = type.split('/')[1]?.split(/[+;]/)[0]?.replace('jpeg', 'jpg').replace('mpeg', 'mp3') || 'bin';
  return `download.${ext}`;
}

/** Downloads a URL (https: or data:) into a File. */
export async function fetchFile(url: string, signal?: AbortSignal): Promise<File> {
  if (!/^(https?|data|blob):/i.test(url.trim())) throw new ToolError('The url must start with https:, http:, data: or blob:.');
  let res: Response;
  try {
    res = await fetch(url.trim(), { signal });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new ToolError(`Could not download ${url.slice(0, 120)}: the site doesn't allow downloads from other pages (CORS) or is unreachable. Ask the user to save the file and open it here, or to add it to My files.`);
  }
  if (!res.ok) throw new ToolError(`Could not download ${url.slice(0, 120)} (HTTP ${res.status}).`);
  const blob = await res.blob();
  const type = blob.type || res.headers.get('content-type') || '';
  return new File([blob], nameFromUrl(url, type), { type, lastModified: Date.now() });
}

/**
 * The file a tool should open, from `{ file }` (a My files key) or `{ url }`. Checks that it is
 * one of `kinds` (video, audio, image).
 */
export async function resolveFileInput(input: { file?: unknown; url?: unknown }, kinds: MediaKind[], signal?: AbortSignal): Promise<File> {
  let file: File;
  if (typeof input.file === 'string' && input.file.trim()) file = await libraryFile(await findLibraryItem(input.file));
  else if (typeof input.url === 'string' && input.url.trim()) file = await fetchFile(input.url, signal);
  else throw new ToolError('Give a file: "file" (a key from list_my_files) or "url".');
  const kind = fileKind(file);
  if (kinds.length && (!kind || !kinds.includes(kind))) {
    throw new ToolError(`"${file.name}" is ${kind ? `a ${kind} file` : 'not a media file'}; this tool takes ${kinds.join(' or ')}.`);
  }
  return file;
}

/** Saves a result to My files (and downloads it when asked). Returns what to tell the agent. */
export async function saveOutput(file: File, opts: { from: ToolSlug; download?: boolean }) {
  const item = await saveToLibrary(file, { from: opts.from });
  if (opts.download) downloadFile(file, file.name);
  return { saved_to_my_files: describeItem(item), downloaded: !!opts.download };
}

/** Input properties for tools that produce a file. */
export const OUTPUT_PROPERTIES: Record<string, JsonSchema> = {
  download: { type: 'boolean', description: 'Also download the result to the user\'s device (default false; it is always saved to My files).' },
};

// ---------------------------------------------------------------------------
// The shared tools
// ---------------------------------------------------------------------------

const KINDS = ['video', 'audio', 'image'];

function sharedTools(current: string): AnyTool[] {
  const slugs = DIRECTORY.map((d) => d.slug);
  return [
    defineTool({
      name: 'list_framelumo_tools',
      title: 'List Framelumo tools',
      description:
        'Lists the tools of Framelumo, a site of free media tools that run in the browser (nothing is uploaded): what each does, which files it opens, and the WebMCP tools its page offers. Use open_framelumo_tool to go to one. All tools share My files.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
      execute: () =>
        jsonResult({
          current_page: current || 'home',
          tools: DIRECTORY.map((d) => ({ tool: d.slug, title: d.title, does: d.does, opens: d.accepts, url: siteUrl(`${d.slug}/`), webmcp_tools: d.tools, ...(d.slug === current ? { current: true } : {}) })),
          shared_tools_on_every_page: SHARED_TOOL_NAMES,
        }),
    }),
    defineTool<{ tool: string; file?: string }>({
      name: 'open_framelumo_tool',
      title: 'Open a Framelumo tool',
      description:
        'Navigates this tab to another Framelumo tool, optionally opening a file from My files in it (e.g. open a recording in the video compressor). The page reloads, so its tools change: list them again afterwards.',
      inputSchema: {
        type: 'object',
        properties: {
          tool: { type: 'string', enum: slugs, description: 'Which tool to open.' },
          file: { type: 'string', description: 'Optional: key of a My files item to open there.' },
        },
        required: ['tool'],
      },
      execute: async ({ tool, file }) => {
        const entry = DIRECTORY.find((d) => d.slug === tool)!;
        if (file) {
          const item = await findLibraryItem(file);
          if (item.kind && entry.accepts.length && !entry.accepts.includes(item.kind)) throw new ToolError(`${entry.title} doesn't open ${item.kind} files.`);
          const data = await libraryFile(item);
          // Navigate after the result has been delivered.
          setTimeout(() => void sendToTool(tool as ToolSlug, data, { from: current || undefined, path: item.path }), 60);
          return `Opening "${item.name}" in ${entry.title}. The page is reloading; its own tools will be available once it has loaded.`;
        }
        setTimeout(() => window.location.assign(siteUrl(`${tool}/`)), 60);
        return `Opening ${entry.title}. The page is reloading; its own tools will be available once it has loaded.`;
      },
    }),
    defineTool<{ kind?: MediaKind; search?: string; limit?: number }>({
      name: 'list_my_files',
      title: 'List My files',
      description:
        'Lists the files kept in "My files", the on-device library every Framelumo tool shares (results saved from tools, screen recordings, files passed between tools), newest first. Use a file\'s "key" to open it in a tool.',
      inputSchema: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: KINDS, description: 'Only this kind of file.' },
          search: { type: 'string', description: 'Only files whose name contains this text.' },
          limit: { type: 'integer', minimum: 1, maximum: 500, description: 'At most this many (default 50).' },
        },
      },
      annotations: { readOnlyHint: true },
      execute: async ({ kind, search, limit = 50 }) => {
        const q = search?.trim().toLowerCase();
        const items = (await listLibrary()).filter((i) => (!kind || i.kind === kind) && (!q || i.name.toLowerCase().includes(q)));
        return jsonResult({ count: items.length, files: items.slice(0, limit).map(describeItem) });
      },
    }),
    defineTool<{ url: string; name?: string }>({
      name: 'save_url_to_my_files',
      title: 'Save a URL to My files',
      description: 'Downloads a video, audio or image from a URL (https: or data:) into My files, so any tool can open it. The site must allow downloads from other pages (CORS).',
      inputSchema: {
        type: 'object',
        properties: {
          url: { type: 'string', minLength: 1, description: 'Where to download the file from.' },
          name: { type: 'string', description: 'File name to keep it under (with extension).' },
        },
        required: ['url'],
      },
      execute: async ({ url, name }, { signal }) => {
        const file = await fetchFile(url, signal);
        if (!fileKind(file)) throw new ToolError(`That URL returned "${file.type || 'unknown data'}", not a video, audio or image.`);
        const item = await saveToLibrary(file, { name: name?.trim() || file.name });
        return jsonResult({ saved: describeItem(item) }, `Saved "${item.name}" to My files.`);
      },
    }),
    defineTool<{ file: string }>({
      name: 'download_my_file',
      title: 'Download a file',
      description: "Downloads a file from My files to the user's device (their Downloads folder).",
      inputSchema: { type: 'object', properties: { file: { type: 'string', minLength: 1, description: 'Key of the My files item.' } }, required: ['file'] },
      execute: async ({ file }) => {
        const item = await findLibraryItem(file);
        const data = await libraryFile(item);
        downloadFile(data, data.name);
        return `Downloading "${data.name}".`;
      },
    }),
    defineTool<{ file: string }>({
      name: 'delete_my_file',
      title: 'Delete a file',
      description: 'Deletes a file from My files for good. Only do this when the user asked for it.',
      inputSchema: { type: 'object', properties: { file: { type: 'string', minLength: 1, description: 'Key of the My files item.' } }, required: ['file'] },
      annotations: { consequentialHint: true },
      execute: async ({ file }) => {
        const item = await findLibraryItem(file);
        await removeLibraryItem(item);
        return `Deleted "${item.name}" from My files.`;
      },
    }),
  ];
}

/** Registers the shared tools for the page of `current` (a tool slug, or "" for the home page). */
export function registerSiteTools(current: string): () => void {
  return registerTools(sharedTools(current));
}

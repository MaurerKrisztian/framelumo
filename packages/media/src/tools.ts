/**
 * The tools a file can be sent to ("Open in…"), and what each one accepts. Framework-free, so the
 * React UI kit, the home page and apps on other React versions can all use it.
 */

export type MediaKind = 'video' | 'audio' | 'image' | 'pdf';

/** URL folders (relative to the site root) of the tools that can receive files. */
export type ToolSlug =
  | 'video-editor'
  | 'audio-editor'
  | 'music-mixer'
  | 'image-editor'
  | 'text-to-speech'
  | 'video-compressor'
  | 'subtitle-generator'
  | 'screen-recorder'
  | 'music-visualizer'
  | 'audio-cleaner'
  | 'background-remover'
  | 'image-compressor'
  | 'social-reframe'
  | 'vocal-remover'
  | 'image-upscaler'
  | 'image-to-text'
  | 'object-remover'
  | 'zip'
  | 'video-tools'
  | 'video-tools/stabilize-video'
  | 'video-tools/rotate-video'
  | 'video-tools/mute-video'
  | 'video-tools/change-video-speed'
  | 'video-tools/merge-videos'
  | 'video-tools/extract-frames'
  | 'video-tools/media-info'
  | 'pdf'
  | 'pdf/merge-pdf'
  | 'pdf/split-pdf'
  | 'pdf/organize-pdf'
  | 'pdf/rotate-pdf'
  | 'pdf/delete-pdf-pages'
  | 'pdf/extract-pdf-pages'
  | 'pdf/edit-pdf'
  | 'pdf/sign-pdf'
  | 'pdf/fill-pdf-form'
  | 'pdf/watermark-pdf'
  | 'pdf/add-page-numbers'
  | 'pdf/crop-pdf'
  | 'pdf/redact-pdf'
  | 'pdf/image-to-pdf'
  | 'pdf/pdf-to-image'
  | 'pdf/pdf-to-text'
  | 'pdf/compress-pdf'
  | 'pdf/protect-pdf'
  | 'pdf/unlock-pdf'
  | 'pdf/pdf-metadata';

export interface ToolAction {
  /** Unique id, e.g. "video-compressor" or "video-compressor:discord". Also used to pick an icon. */
  id: string;
  slug: ToolSlug;
  /** Button text, e.g. "Compress for Discord". */
  label: string;
  /** One short sentence shown under the label. */
  hint: string;
  accepts: MediaKind[];
  /** Passed to the receiving tool (e.g. a preset). */
  intent?: string;
  /** Main tools are listed first; quick tools in a second group. */
  group: 'main' | 'quick';
}

export const TOOL_ACTIONS: ToolAction[] = [
  { id: 'video-editor', slug: 'video-editor', label: 'Edit in Video Editor', hint: 'Cut, add text, music and transitions', accepts: ['video', 'audio', 'image'], group: 'main' },
  { id: 'audio-editor', slug: 'audio-editor', label: 'Edit in Audio Editor', hint: 'Cut, fade, record and add effects', accepts: ['audio', 'video'], group: 'main' },
  { id: 'video-compressor:discord', slug: 'video-compressor', intent: 'discord', label: 'Compress for Discord', hint: 'Shrink under the 20 MB limit', accepts: ['video'], group: 'main' },
  { id: 'video-compressor', slug: 'video-compressor', label: 'Compress or convert', hint: 'Any size limit, MP4, WebM, GIF, MP3…', accepts: ['video', 'audio'], group: 'main' },
  { id: 'subtitle-generator', slug: 'subtitle-generator', label: 'Add subtitles', hint: 'Speech to captions with on-device AI', accepts: ['video', 'audio'], group: 'main' },
  { id: 'audio-cleaner', slug: 'audio-cleaner', label: 'Clean up the sound', hint: 'Remove noise, even out the volume', accepts: ['video', 'audio'], group: 'main' },
  { id: 'vocal-remover', slug: 'vocal-remover', label: 'Separate vocals and music', hint: 'Karaoke, a cappella or stems with AI', accepts: ['audio', 'video'], group: 'main' },
  { id: 'social-reframe', slug: 'social-reframe', label: 'Reframe for Shorts & Reels', hint: 'Vertical 9:16 that follows faces', accepts: ['video'], group: 'main' },
  { id: 'music-visualizer', slug: 'music-visualizer', label: 'Make a visualizer video', hint: 'Beat-synced visuals for the track', accepts: ['audio'], group: 'main' },
  { id: 'music-mixer', slug: 'music-mixer', label: 'Mix with other songs', hint: 'A seamless, beat-matched DJ mix', accepts: ['audio'], group: 'main' },
  { id: 'image-editor', slug: 'image-editor', label: 'Edit in Image Editor', hint: 'Crop, adjust, filters, text and drawing', accepts: ['image'], group: 'main' },
  { id: 'background-remover', slug: 'background-remover', label: 'Remove the background', hint: 'Transparent PNG with on-device AI', accepts: ['image'], group: 'main' },
  { id: 'object-remover', slug: 'object-remover', label: 'Remove objects', hint: 'Paint over things and AI erases them', accepts: ['image'], group: 'main' },
  { id: 'image-upscaler', slug: 'image-upscaler', label: 'Upscale with AI', hint: 'Make it 2× or 4× bigger and sharper', accepts: ['image'], group: 'main' },
  { id: 'image-to-text', slug: 'image-to-text', label: 'Copy the text (OCR)', hint: 'Read the text in it with on-device AI', accepts: ['image'], group: 'main' },
  { id: 'image-compressor', slug: 'image-compressor', label: 'Compress or convert', hint: 'JPG, PNG, WebP or AVIF, any size', accepts: ['image'], group: 'main' },
  { id: 'pdf/image-to-pdf', slug: 'pdf/image-to-pdf', label: 'Make a PDF', hint: 'Put pictures into one PDF document', accepts: ['image'], group: 'main' },
  { id: 'pdf/edit-pdf', slug: 'pdf/edit-pdf', label: 'Edit PDF', hint: 'Add text, images, shapes and drawings', accepts: ['pdf'], group: 'main' },
  { id: 'pdf/sign-pdf', slug: 'pdf/sign-pdf', label: 'Sign PDF', hint: 'Draw, type or upload a signature', accepts: ['pdf'], group: 'main' },
  { id: 'pdf/fill-pdf-form', slug: 'pdf/fill-pdf-form', label: 'Fill in the form', hint: 'Type into the fields, tick the boxes', accepts: ['pdf'], group: 'main' },
  { id: 'pdf/compress-pdf', slug: 'pdf/compress-pdf', label: 'Compress PDF', hint: 'Make the file smaller to send', accepts: ['pdf'], group: 'main' },
  { id: 'pdf/merge-pdf', slug: 'pdf/merge-pdf', label: 'Merge with other PDFs', hint: 'Combine several files into one', accepts: ['pdf'], group: 'main' },
  { id: 'pdf/split-pdf', slug: 'pdf/split-pdf', label: 'Split PDF', hint: 'Pages or ranges into separate files', accepts: ['pdf'], group: 'main' },
  { id: 'pdf/organize-pdf', slug: 'pdf/organize-pdf', label: 'Organize pages', hint: 'Reorder, rotate, delete or add pages', accepts: ['pdf'], group: 'main' },
  { id: 'pdf/pdf-to-image', slug: 'pdf/pdf-to-image', label: 'Convert to images', hint: 'Every page as a JPG or PNG', accepts: ['pdf'], group: 'main' },
  { id: 'pdf/protect-pdf', slug: 'pdf/protect-pdf', label: 'Protect with a password', hint: 'Lock it with AES-256 encryption', accepts: ['pdf'], group: 'main' },
  { id: 'zip', slug: 'zip', label: 'Put in a ZIP', hint: 'One file to send, with a password if you like', accepts: ['video', 'audio', 'image', 'pdf'], group: 'main' },
  { id: 'video-tools/stabilize-video', slug: 'video-tools/stabilize-video', label: 'Stabilize', hint: 'Take the shake out', accepts: ['video'], group: 'quick' },
  { id: 'video-tools/rotate-video', slug: 'video-tools/rotate-video', label: 'Rotate or flip', hint: 'Fix sideways phone videos', accepts: ['video'], group: 'quick' },
  { id: 'video-tools/change-video-speed', slug: 'video-tools/change-video-speed', label: 'Change speed', hint: 'Slow motion or time-lapse', accepts: ['video'], group: 'quick' },
  { id: 'video-tools/mute-video', slug: 'video-tools/mute-video', label: 'Remove sound', hint: 'Mute without re-encoding', accepts: ['video'], group: 'quick' },
  { id: 'video-tools/merge-videos', slug: 'video-tools/merge-videos', label: 'Merge with other clips', hint: 'Join videos into one file', accepts: ['video'], group: 'quick' },
  { id: 'video-tools/extract-frames', slug: 'video-tools/extract-frames', label: 'Extract frames', hint: 'Stills or a contact sheet', accepts: ['video'], group: 'quick' },
  { id: 'video-tools/media-info', slug: 'video-tools/media-info', label: 'Show file details', hint: 'Codecs, bitrate, resolution', accepts: ['video', 'audio'], group: 'quick' },
  { id: 'pdf/rotate-pdf', slug: 'pdf/rotate-pdf', label: 'Rotate pages', hint: 'Turn sideways pages upright', accepts: ['pdf'], group: 'quick' },
  { id: 'pdf/add-page-numbers', slug: 'pdf/add-page-numbers', label: 'Add page numbers', hint: '1, 2, 3 or Page 1 of 9', accepts: ['pdf'], group: 'quick' },
  { id: 'pdf/watermark-pdf', slug: 'pdf/watermark-pdf', label: 'Add a watermark', hint: 'Stamp text or a logo on the pages', accepts: ['pdf'], group: 'quick' },
  { id: 'pdf/extract-pdf-pages', slug: 'pdf/extract-pdf-pages', label: 'Extract pages', hint: 'Keep only the pages you pick', accepts: ['pdf'], group: 'quick' },
  { id: 'pdf/delete-pdf-pages', slug: 'pdf/delete-pdf-pages', label: 'Delete pages', hint: 'Remove the pages you don’t need', accepts: ['pdf'], group: 'quick' },
  { id: 'pdf/crop-pdf', slug: 'pdf/crop-pdf', label: 'Crop pages', hint: 'Trim the margins', accepts: ['pdf'], group: 'quick' },
  { id: 'pdf/redact-pdf', slug: 'pdf/redact-pdf', label: 'Redact', hint: 'Black out text for good', accepts: ['pdf'], group: 'quick' },
  { id: 'pdf/unlock-pdf', slug: 'pdf/unlock-pdf', label: 'Remove the password', hint: 'Save a copy without a password', accepts: ['pdf'], group: 'quick' },
  { id: 'pdf/pdf-to-text', slug: 'pdf/pdf-to-text', label: 'Get the text', hint: 'Copy or save the text as .txt', accepts: ['pdf'], group: 'quick' },
  { id: 'image-to-text:pdf', slug: 'image-to-text', label: 'Read a scan (OCR)', hint: 'Copy its text, make it searchable', accepts: ['pdf'], group: 'quick' },
  { id: 'pdf/pdf-metadata', slug: 'pdf/pdf-metadata', label: 'Edit title and author', hint: 'Document properties', accepts: ['pdf'], group: 'quick' },
];

const VIDEO_EXT = /\.(mp4|m4v|mov|mkv|webm|ts|mts|m2ts|3gp|ogv)$/i;
const AUDIO_EXT = /\.(mp3|wav|m4a|aac|flac|ogg|oga|opus|weba|aiff?)$/i;
const IMAGE_EXT = /\.(png|jpe?g|webp|avif|gif|bmp|ico|svg|heic|heif|jxl|tiff?)$/i;
const PDF_EXT = /\.pdf$/i;

/** Video, audio, image or PDF, judged by type and file name. Null for anything else. */
export function fileKind(file: { type: string; name: string }): MediaKind | null {
  const t = file.type.toLowerCase();
  if (t === 'application/pdf' || t === 'application/x-pdf') return 'pdf';
  if (t.startsWith('video/')) return 'video';
  if (t.startsWith('audio/')) return 'audio';
  if (t.startsWith('image/')) return 'image';
  if (VIDEO_EXT.test(file.name)) return 'video';
  if (AUDIO_EXT.test(file.name)) return 'audio';
  if (IMAGE_EXT.test(file.name)) return 'image';
  if (PDF_EXT.test(file.name)) return 'pdf';
  return null;
}

/** Tools that accept this kind of file, main tools first. `exclude` hides the current tool. */
export function handoffActions(kind: MediaKind | null, opts: { exclude?: ToolSlug | ToolSlug[]; group?: ToolAction['group'] } = {}): ToolAction[] {
  if (!kind) return [];
  const exclude = new Set(Array.isArray(opts.exclude) ? opts.exclude : opts.exclude ? [opts.exclude] : []);
  return TOOL_ACTIONS.filter((a) => a.accepts.includes(kind) && !exclude.has(a.slug) && (!opts.group || a.group === opts.group));
}

/** Keeps only the files of the given kinds (e.g. the videos and audio among files shared to a tool). */
export function filterMedia<T extends { type: string; name: string }>(files: T[], kinds: MediaKind[]): T[] {
  return files.filter((f) => {
    const k = fileKind(f);
    return k !== null && kinds.includes(k);
  });
}

/** Display names of the tools, e.g. for "from Video Compressor". */
export const TOOL_TITLES: Record<string, string> = {
  'video-editor': 'Video Editor',
  'audio-editor': 'Audio Editor',
  'music-mixer': 'Music Mixer',
  'image-editor': 'Image Editor',
  'text-to-speech': 'Text to Speech',
  'video-compressor': 'Video Compressor',
  'subtitle-generator': 'Subtitle Generator',
  'screen-recorder': 'Screen Recorder',
  'music-visualizer': 'Music Visualizer',
  'audio-cleaner': 'Audio Cleaner',
  'background-remover': 'Background Remover',
  'image-compressor': 'Image Compressor',
  'social-reframe': 'Social Reframe',
  'vocal-remover': 'Vocal Remover',
  'image-upscaler': 'Image Upscaler',
  'image-to-text': 'Image to Text',
  'object-remover': 'Object Remover',
  zip: 'Zip & Unzip',
  'video-tools/stabilize-video': 'Stabilize Video',
  'video-tools/rotate-video': 'Rotate & Flip',
  'video-tools/mute-video': 'Remove Audio',
  'video-tools/change-video-speed': 'Change Speed',
  'video-tools/merge-videos': 'Merge Videos',
  'video-tools/extract-frames': 'Extract Frames',
  'video-tools/media-info': 'Media Info',
  pdf: 'PDF Tools',
  'pdf/merge-pdf': 'Merge PDF',
  'pdf/split-pdf': 'Split PDF',
  'pdf/organize-pdf': 'Organize PDF',
  'pdf/rotate-pdf': 'Rotate PDF',
  'pdf/delete-pdf-pages': 'Delete PDF Pages',
  'pdf/extract-pdf-pages': 'Extract PDF Pages',
  'pdf/edit-pdf': 'PDF Editor',
  'pdf/sign-pdf': 'Sign PDF',
  'pdf/fill-pdf-form': 'Fill PDF Form',
  'pdf/watermark-pdf': 'Add Watermark',
  'pdf/add-page-numbers': 'Add Page Numbers',
  'pdf/crop-pdf': 'Crop PDF',
  'pdf/redact-pdf': 'Redact PDF',
  'pdf/image-to-pdf': 'Image to PDF',
  'pdf/pdf-to-image': 'PDF to Image',
  'pdf/pdf-to-text': 'PDF to Text',
  'pdf/compress-pdf': 'Compress PDF',
  'pdf/protect-pdf': 'Protect PDF',
  'pdf/unlock-pdf': 'Unlock PDF',
  'pdf/pdf-metadata': 'PDF Metadata',
};

export const toolTitle = (slug: string | undefined): string | null => (slug ? (TOOL_TITLES[slug] ?? null) : null);

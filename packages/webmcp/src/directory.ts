/**
 * The site's tools, described for AI agents: what each page does, which files it opens and the
 * names of its WebMCP tools. `list_framelumo_tools` (site.ts) gives it to agents, and the site build
 * lists it in llms.txt (scripts/seo.mjs).
 *
 * Plain data with type-only imports, so Node can load this file as it is (it strips the types) when
 * the site is assembled. Add a new tool's WebMCP tool names here.
 */
import type { MediaKind } from '@framelumo/media/tools';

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

/** The WebMCP tools every PDF tool page offers (apps/pdf/src/webmcp.ts). */
const PDF_TOOLS = ['pdf_get_state', 'pdf_open_tool', 'pdf_merge', 'pdf_split', 'pdf_organize', 'pdf_compress', 'pdf_from_images', 'pdf_to_images', 'pdf_get_text', 'pdf_protect', 'pdf_unlock', 'pdf_watermark', 'pdf_add_page_numbers', 'pdf_metadata', 'pdf_list_form_fields', 'pdf_fill_form', 'pdf_add_text'];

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
    slug: 'music-mixer',
    title: 'Music Mixer',
    does: 'Mixes songs into one seamless DJ-style track of any length: detects tempo, beats and key, orders songs for smooth tempo and key changes, beat-matches transitions (blend, bass swap, filter sweep, echo out, cut or gap), evens out loudness, and exports MP3, WAV, M4A, OGG or FLAC with a tracklist and CUE sheet.',
    accepts: ['audio'],
    tools: ['mixer_add_song', 'mixer_get_state', 'mixer_order', 'mixer_set_transition', 'mixer_set_song', 'mixer_set_mix', 'mixer_playback', 'mixer_get_tracklist', 'mixer_export'],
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
    slug: 'image-to-text',
    title: 'Image to Text (OCR)',
    does: 'Reads the text in pictures, screenshots, photos of documents and scanned PDFs with AI on the device (PaddleOCR, 60+ languages), in reading order with columns and tables kept apart, and makes searchable PDFs.',
    accepts: ['image', 'pdf'],
    tools: ['ocr_read_text', 'ocr_make_searchable_pdf', 'ocr_get_state'],
  },
  {
    slug: 'zip',
    title: 'Zip & Unzip',
    does: 'Makes ZIP, 7Z, TAR.GZ, TAR.XZ, TAR.BZ2, TAR and GZ archives (ZIP and 7Z with AES-256 passwords) and opens ZIP, RAR, 7Z, TAR, GZ, XZ, BZ2, ZST, ISO, CAB and more.',
    accepts: [],
    tools: ['zip_create_archive', 'zip_open_archive', 'zip_extract', 'zip_get_state'],
  },
  {
    slug: 'pdf',
    title: 'PDF Tools',
    does: 'Every PDF tool in one place: merge, split, organize, rotate, delete and extract pages, edit, sign, fill forms, watermark, page numbers, crop, redact, convert to and from pictures and text, compress, protect, unlock and edit details. Files stay open from one PDF tool to the next.',
    accepts: ['pdf', 'image'],
    tools: PDF_TOOLS,
  },
  { slug: 'pdf/merge-pdf', title: 'Merge PDF', does: 'Combine PDFs and pictures into one document in the order you want, and choose which pages to take from each file.', accepts: ['pdf', 'image'], tools: ['pdf_get_state', 'pdf_merge'] },
  { slug: 'pdf/split-pdf', title: 'Split PDF', does: 'Cut a PDF into separate files: one per page, every few pages, or the page ranges you choose. Download them as a ZIP.', accepts: ['pdf'], tools: ['pdf_get_state', 'pdf_split'] },
  { slug: 'pdf/organize-pdf', title: 'Organize PDF', does: 'Rearrange pages with drag and drop, rotate, delete or duplicate them, and add blank pages or pages from other files.', accepts: ['pdf', 'image'], tools: ['pdf_get_state', 'pdf_organize'] },
  { slug: 'pdf/rotate-pdf', title: 'Rotate PDF', does: 'Turn sideways or upside-down pages upright, all at once or only the pages you pick. Nothing is re-rendered, so the quality stays the same.', accepts: ['pdf'], tools: ['pdf_get_state', 'pdf_organize'] },
  { slug: 'pdf/delete-pdf-pages', title: 'Delete PDF Pages', does: 'Remove the pages you don’t need: click them or type their numbers, then save the PDF without them.', accepts: ['pdf'], tools: ['pdf_get_state', 'pdf_organize'] },
  { slug: 'pdf/extract-pdf-pages', title: 'Extract PDF Pages', does: 'Copy the pages you need into a new PDF, together in one file or each page as its own PDF.', accepts: ['pdf'], tools: ['pdf_get_state', 'pdf_organize', 'pdf_split'] },
  { slug: 'pdf/edit-pdf', title: 'PDF Editor', does: 'Add and change text, insert images, shapes, highlights and drawings, white out mistakes and fill in forms, right on the page.', accepts: ['pdf'], tools: ['pdf_get_state', 'pdf_add_text', 'pdf_fill_form'] },
  { slug: 'pdf/sign-pdf', title: 'Sign PDF', does: 'Draw, type or upload your signature and place it on the document, with your initials and the date. Kept on your device for next time.', accepts: ['pdf'], tools: ['pdf_get_state', 'pdf_open_tool'] },
  { slug: 'pdf/fill-pdf-form', title: 'Fill PDF Form', does: 'Type into form fields, tick checkboxes and choose options, then save the filled-in form, still editable or flattened.', accepts: ['pdf'], tools: ['pdf_get_state', 'pdf_list_form_fields', 'pdf_fill_form'] },
  { slug: 'pdf/watermark-pdf', title: 'Add Watermark', does: 'Stamp text or a logo on your pages: choose its size, angle, transparency, position and which pages get it.', accepts: ['pdf'], tools: ['pdf_get_state', 'pdf_watermark'] },
  { slug: 'pdf/add-page-numbers', title: 'Add Page Numbers', does: 'Number your pages: pick the corner, the style (1, Page 1 of 9, i, ii…), the first number and which pages are numbered.', accepts: ['pdf'], tools: ['pdf_get_state', 'pdf_add_page_numbers'] },
  { slug: 'pdf/crop-pdf', title: 'Crop PDF', does: 'Trim the margins off your pages: drag the crop box or cut away white borders automatically, on every page or only some.', accepts: ['pdf'], tools: ['pdf_get_state', 'pdf_open_tool'] },
  { slug: 'pdf/redact-pdf', title: 'Redact PDF', does: 'Black out names, numbers and other private details: search for words or draw boxes. What you hide is removed from the file, not just covered.', accepts: ['pdf'], tools: ['pdf_get_state', 'pdf_open_tool'] },
  { slug: 'pdf/image-to-pdf', title: 'Image to PDF', does: 'Turn JPG, PNG, WebP and other pictures into a PDF: one page per picture, any page size and margin, in the order you choose.', accepts: ['image'], tools: ['pdf_get_state', 'pdf_from_images'] },
  { slug: 'pdf/pdf-to-image', title: 'PDF to Image', does: 'Save pages as JPG, PNG or WebP pictures at the resolution you need, or pull out the photos inside the PDF.', accepts: ['pdf'], tools: ['pdf_get_state', 'pdf_to_images'] },
  { slug: 'pdf/pdf-to-text', title: 'PDF to Text', does: 'Get the text out of a PDF: read it page by page, copy it, or save it as a .txt file.', accepts: ['pdf'], tools: ['pdf_get_state', 'pdf_get_text'] },
  { slug: 'pdf/compress-pdf', title: 'Compress PDF', does: 'Make PDFs smaller to email or upload: the pictures inside are shrunk and leftovers removed, while the text stays sharp.', accepts: ['pdf'], tools: ['pdf_get_state', 'pdf_compress'] },
  { slug: 'pdf/protect-pdf', title: 'Protect PDF', does: 'Lock a PDF with a password (AES-256) and choose whether it may be printed, copied or changed.', accepts: ['pdf'], tools: ['pdf_get_state', 'pdf_protect'] },
  { slug: 'pdf/unlock-pdf', title: 'Unlock PDF', does: 'Remove the password from a PDF you can open, and the limits on printing and copying, to get an ordinary copy.', accepts: ['pdf'], tools: ['pdf_get_state', 'pdf_unlock'] },
  { slug: 'pdf/pdf-metadata', title: 'Edit PDF Metadata', does: 'See and change a PDF’s title, author, subject and keywords, or wipe the hidden details before you share it.', accepts: ['pdf'], tools: ['pdf_get_state', 'pdf_metadata'] },
  { slug: 'video-tools/stabilize-video', title: 'Stabilize Video', does: 'Takes the shake out of handheld, walking and action-camera videos: smooth (keeps intended pans) or locked (tripod-like), zooming in only as much as needed or filling the edges.', accepts: ['video'], tools: ['quick_tool_run'] },
  { slug: 'video-tools/rotate-video', title: 'Rotate & Flip Video', does: 'Rotates a video by 90/180/270 degrees or mirrors it, losslessly when possible.', accepts: ['video'], tools: ['quick_tool_run'] },
  { slug: 'video-tools/mute-video', title: 'Remove Audio', does: 'Removes the sound track from a video without re-encoding the picture.', accepts: ['video'], tools: ['quick_tool_run'] },
  { slug: 'video-tools/change-video-speed', title: 'Change Video Speed', does: 'Speeds a video up or slows it down (0.25× to 16×), keeping natural voices or changing their pitch.', accepts: ['video'], tools: ['quick_tool_run'] },
  { slug: 'video-tools/merge-videos', title: 'Merge Videos', does: 'Joins several clips into one video in a chosen order.', accepts: ['video'], tools: ['quick_tool_run'] },
  { slug: 'video-tools/extract-frames', title: 'Extract Frames', does: 'Saves stills from a video (every few seconds, a number of frames, or one moment) and contact sheets.', accepts: ['video'], tools: ['quick_tool_run'] },
  { slug: 'video-tools/media-info', title: 'Media Info', does: 'Shows what is inside a video or audio file: container, codecs, bitrate, frame rate, resolution, tracks and tags.', accepts: ['video', 'audio'], tools: ['quick_tool_run'] },
];

/** The shared tools, registered on every page. */
export const SHARED_TOOL_NAMES = ['list_framelumo_tools', 'open_framelumo_tool', 'list_my_files', 'save_url_to_my_files', 'download_my_file', 'delete_my_file'];

/** Image Compressor tools for AI agents (WebMCP): the same queue, settings and results as the page. */
import { defineTool, jsonResult, ToolError, waitFor, type AnyTool } from '@framelumo/webmcp';
import { addFiles, getImages, removeImage, type ImageJob } from './images';
import { sanitizeSettings, type Settings } from './settings';

const site = () => import('@framelumo/webmcp/site');

const describe = (j: ImageJob) => ({
  id: j.id,
  name: j.file.name,
  original_bytes: j.file.size,
  status: j.status,
  ...(j.error ? { error: j.error } : {}),
  ...(j.result
    ? {
        result: {
          name: j.result.file.name,
          bytes: j.result.file.size,
          format: j.result.format,
          width: j.result.width,
          height: j.result.height,
          ...(j.result.quality !== null ? { quality: j.result.quality } : {}),
          ...(j.result.fits ? {} : { size_limit_reached: false }),
          ...(j.result.keptOriginal ? { kept_original_because_smaller: true } : {}),
          saved_percent: Math.round((1 - j.result.file.size / j.file.size) * 100),
        },
      }
    : {}),
});

const OPTIONS = {
  format: { type: 'string', enum: ['auto', 'jpeg', 'webp', 'avif', 'png'], description: '"auto" keeps each image\'s format.' },
  mode: { type: 'string', enum: ['quality', 'size'], description: 'Compress to a quality, or to a file-size limit.' },
  quality: { type: 'integer', minimum: 1, maximum: 100 },
  max_kb: { type: 'integer', minimum: 10, maximum: 100000, description: 'Size limit in kB (with mode "size").' },
  max_side: { type: 'integer', minimum: 0, maximum: 16384, description: 'Resize so the longest side is at most this many pixels (0 = keep).' },
  png_colors: { type: 'boolean', description: 'PNG: reduce to 256 colours (much smaller, good for screenshots and graphics).' },
  background: { type: 'string', description: 'JPG: colour for transparent areas, e.g. "#ffffff".' },
  keep_smaller: { type: 'boolean', description: 'Keep the original when it is already smaller.' },
};

type OptionInput = { format?: Settings['format']; mode?: Settings['mode']; quality?: number; max_kb?: number; max_side?: number; png_colors?: boolean; background?: string; keep_smaller?: boolean };

function merged(settings: Settings, o: OptionInput): Settings {
  return sanitizeSettings({
    ...settings,
    ...(o.format ? { format: o.format } : {}),
    ...(o.mode ? { mode: o.mode } : {}),
    ...(o.quality !== undefined ? { quality: o.quality } : {}),
    ...(o.max_kb !== undefined ? { maxKb: o.max_kb, mode: o.mode ?? 'size' } : {}),
    ...(o.max_side !== undefined ? { maxSide: o.max_side } : {}),
    ...(o.png_colors !== undefined ? { pngColors: o.png_colors } : {}),
    ...(o.background ? { background: o.background } : {}),
    ...(o.keep_smaller !== undefined ? { keepSmaller: o.keep_smaller } : {}),
  });
}

const settled = (ids?: string[]) => {
  const jobs = getImages().filter((j) => !ids || ids.includes(j.id));
  return jobs.every((j) => j.status === 'done' || j.status === 'error') ? jobs : null;
};

export function compressorTools({ settings, setSettings }: { settings: Settings; setSettings: (s: Settings) => void }): AnyTool[] {
  const settingsOut = (s: Settings) => ({ format: s.format, mode: s.mode, quality: s.quality, max_kb: s.maxKb, max_side: s.maxSide, png_colors: s.pngColors, background: s.background, keep_smaller: s.keepSmaller });
  return [
    defineTool<{ files?: string[]; urls?: string[] } & OptionInput & { download?: boolean }>({
      name: 'image_compressor_compress',
      title: 'Compress images',
      description:
        'Compresses or converts images in one step: adds them (My files keys or URLs), applies the options (they become the page settings), waits, and saves the results to My files. JPG/WebP/AVIF/PNG; a quality or a size limit (max_kb); optional resize (max_side).',
      inputSchema: {
        type: 'object',
        properties: {
          files: { type: 'array', items: { type: 'string' }, description: 'Keys of images in My files.' },
          urls: { type: 'array', items: { type: 'string' }, description: 'Or image URLs (https: or data:).' },
          ...OPTIONS,
          download: { type: 'boolean', description: "Also download the results to the user's device." },
        },
      },
      execute: async (a, { signal }) => {
        const { resolveFileInput, saveOutput } = await site();
        const inputs = [...(a.files ?? []).map((file) => ({ file })), ...(a.urls ?? []).map((url) => ({ url }))];
        if (!inputs.length) throw new ToolError('Give images: "files" (My files keys) or "urls".');
        const files: File[] = [];
        for (const i of inputs) files.push(await resolveFileInput(i, ['image'], signal));
        const next = merged(settings, a);
        setSettings(next);
        const before = new Set(getImages().map((j) => j.id));
        addFiles(files, next);
        const ids = getImages()
          .filter((j) => !before.has(j.id))
          .map((j) => j.id);
        const jobs = await waitFor(() => settled(ids), { signal, what: 'the images' });
        const saved = [];
        for (const j of jobs) if (j.result) saved.push((await saveOutput(j.result.file, { from: 'image-compressor', download: a.download })).saved_to_my_files);
        return jsonResult({ settings: settingsOut(next), images: jobs.map(describe), saved_to_my_files: saved }, `Compressed ${saved.length} of ${jobs.length} image(s).`);
      },
    }),
    defineTool({
      name: 'image_compressor_get_state',
      title: 'Image Compressor status',
      description: 'The current settings and the images on the page with their results (sizes, formats, savings).',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
      execute: () => jsonResult({ settings: settingsOut(settings), images: getImages().map(describe) }),
    }),
    defineTool<OptionInput>({
      name: 'image_compressor_set_options',
      title: 'Change compression settings',
      description: 'Changes the settings; every image on the page is compressed again with them.',
      inputSchema: { type: 'object', properties: OPTIONS },
      execute: (a) => {
        const next = merged(settings, a);
        setSettings(next);
        return jsonResult({ settings: settingsOut(next) }, 'Settings changed; the images are being compressed again.');
      },
    }),
    defineTool<{ ids?: string[]; download?: boolean; remove?: boolean }>({
      name: 'image_compressor_save_results',
      title: 'Save the results',
      description: 'Waits for the images on the page to finish and saves their results to My files (all, or the given ids). remove takes them off the page afterwards.',
      inputSchema: { type: 'object', properties: { ids: { type: 'array', items: { type: 'string' } }, download: { type: 'boolean' }, remove: { type: 'boolean' } } },
      execute: async (a, { signal }) => {
        const { saveOutput } = await site();
        const jobs = await waitFor(() => settled(a.ids), { signal, what: 'the images' });
        if (!jobs.length) throw new ToolError('There are no images on the page. Use image_compressor_compress.');
        const saved = [];
        for (const j of jobs) {
          if (!j.result) continue;
          saved.push((await saveOutput(j.result.file, { from: 'image-compressor', download: a.download })).saved_to_my_files);
          if (a.remove) removeImage(j.id);
        }
        return jsonResult({ saved_to_my_files: saved, failed: jobs.filter((j) => !j.result).map(describe) });
      },
    }),
  ];
}

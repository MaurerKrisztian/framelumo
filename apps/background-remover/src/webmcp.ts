/** Background Remover tools for AI agents (WebMCP): the same queue, model and look as the page. */
import { defineTool, jsonResult, ToolError, waitFor, type AnyTool } from '@framelumo/webmcp';
import type { Look } from './compose';
import { MODELS, type ModelId } from './models';
import { addFiles, getState, type Job } from './store';

const site = () => import('@framelumo/webmcp/site');

const describe = (j: Job) => ({
  id: j.id,
  name: j.file.name,
  status: j.status,
  ...(j.bitmap ? { width: j.bitmap.width, height: j.bitmap.height } : {}),
  ...(j.error ? { error: j.error } : {}),
  ...(j.ms ? { seconds: Math.round(j.ms / 100) / 10 } : {}),
});

const LOOK = {
  background: { type: 'string', enum: ['transparent', 'color', 'blur', 'image'], description: 'What goes behind the subject: nothing, a colour, the original blurred, or another photo.' },
  color: { type: 'string', description: 'Background colour as #rrggbb (with background "color").' },
  background_image: { type: 'string', description: 'My files key of a photo to put behind the subject (with background "image").' },
  blur: { type: 'number', minimum: 1, maximum: 10, description: 'Background blur strength.' },
  edge_softness: { type: 'number', minimum: 0, maximum: 10 },
  crop_padding: { type: 'number', minimum: -1, maximum: 50, description: 'Crop to the subject with this much padding (% of its size); -1 keeps the whole frame.' },
  format: { type: 'string', enum: ['png', 'webp', 'jpeg'], description: 'png or webp keep transparency; jpeg does not.' },
};

type LookInput = { background?: Look['backdrop']; color?: string; background_image?: string; blur?: number; edge_softness?: number; crop_padding?: number; format?: Look['format'] };

export interface BgDeps {
  look: Look;
  setLook: (l: Look) => void;
  model: ModelId;
  setModel: (m: ModelId) => void;
  setBackground: (file: File) => Promise<void>;
  exportJob: (job: Job) => Promise<File>;
}

export function bgTools(d: BgDeps): AnyTool[] {
  const applyLook = async (a: LookInput, signal: AbortSignal) => {
    if (a.background_image) {
      const { resolveFileInput } = await site();
      await d.setBackground(await resolveFileInput({ file: a.background_image }, ['image'], signal));
    }
    const look: Look = {
      ...d.look,
      ...(a.background ? { backdrop: a.background } : a.background_image ? { backdrop: 'image' as const } : a.color ? { backdrop: 'color' as const } : {}),
      ...(a.color ? { color: a.color } : {}),
      ...(a.blur !== undefined ? { blur: a.blur } : {}),
      ...(a.edge_softness !== undefined ? { feather: a.edge_softness } : {}),
      ...(a.crop_padding !== undefined ? { crop: a.crop_padding } : {}),
      ...(a.format ? { format: a.format } : {}),
    };
    if (look.backdrop === 'image' && !a.background_image && d.look.backdrop !== 'image') throw new ToolError('Give background_image (a My files key) for a photo background.');
    d.setLook(look);
    return look;
  };
  const settled = (ids: string[]) => {
    const jobs = getState().jobs.filter((j) => ids.includes(j.id));
    return jobs.every((j) => j.status === 'done' || j.status === 'error') ? jobs : null;
  };
  const model = { type: 'string', enum: Object.keys(MODELS), description: Object.entries(MODELS).map(([id, m]) => `${id}: ${m.hint}`).join(' ') };

  return [
    defineTool<{ files?: string[]; urls?: string[]; model?: ModelId; download?: boolean } & LookInput>({
      name: 'bg_remove',
      title: 'Remove backgrounds',
      description:
        'Removes the background from images (My files keys or URLs) with AI on the device, puts the subject on the chosen background, and saves the results to My files. The first run downloads the AI model (26–224 MB).',
      inputSchema: {
        type: 'object',
        properties: { files: { type: 'array', items: { type: 'string' } }, urls: { type: 'array', items: { type: 'string' } }, model, ...LOOK, download: { type: 'boolean' } },
      },
      execute: async (a, { signal }) => {
        const { resolveFileInput, saveOutput } = await site();
        const inputs = [...(a.files ?? []).map((file) => ({ file })), ...(a.urls ?? []).map((url) => ({ url }))];
        if (!inputs.length) throw new ToolError('Give images: "files" (My files keys) or "urls".');
        const files: File[] = [];
        for (const i of inputs) files.push(await resolveFileInput(i, ['image'], signal));
        if (a.model) d.setModel(a.model);
        await applyLook(a, signal);
        const before = new Set(getState().jobs.map((j) => j.id));
        addFiles(files);
        const ids = getState()
          .jobs.filter((j) => !before.has(j.id))
          .map((j) => j.id);
        const jobs = await waitFor(() => settled(ids), { signal, timeout: 20 * 60_000, what: 'the background removal' });
        const saved = [];
        for (const j of jobs) if (j.status === 'done') saved.push((await saveOutput(await d.exportJob(j), { from: 'background-remover', download: a.download })).saved_to_my_files);
        return jsonResult({ images: jobs.map(describe), saved_to_my_files: saved }, `Removed the background from ${saved.length} of ${jobs.length} image(s).`);
      },
    }),
    defineTool({
      name: 'bg_get_state',
      title: 'Background Remover status',
      description: 'The model, the look (background, crop, format) and the images on the page.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
      execute: () => {
        const s = getState();
        return jsonResult({ model: d.model, model_phase: s.model.phase, look: d.look, images: s.jobs.map(describe) });
      },
    }),
    defineTool<LookInput>({
      name: 'bg_set_look',
      title: 'Change the new background',
      description: 'Changes what goes behind the subject, edge softness, cropping and file format for every image on the page.',
      inputSchema: { type: 'object', properties: LOOK },
      execute: async (a, { signal }) => jsonResult({ look: await applyLook(a, signal) }),
    }),
    defineTool<{ ids?: string[]; download?: boolean }>({
      name: 'bg_save_results',
      title: 'Save the results',
      description: 'Waits for the images on the page and saves them, with the current look, to My files.',
      inputSchema: { type: 'object', properties: { ids: { type: 'array', items: { type: 'string' } }, download: { type: 'boolean' } } },
      execute: async (a, { signal }) => {
        const { saveOutput } = await site();
        const ids = a.ids ?? getState().jobs.map((j) => j.id);
        if (!ids.length) throw new ToolError('There are no images on the page. Use bg_remove.');
        const jobs = await waitFor(() => settled(ids), { signal, timeout: 20 * 60_000, what: 'the background removal' });
        const saved = [];
        for (const j of jobs) if (j.status === 'done') saved.push((await saveOutput(await d.exportJob(j), { from: 'background-remover', download: a.download })).saved_to_my_files);
        return jsonResult({ saved_to_my_files: saved });
      },
    }),
  ];
}

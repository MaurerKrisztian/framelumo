/** Image Upscaler tools for AI agents (WebMCP): the same queue and models as the page. */
import { defineTool, jsonResult, ToolError, waitFor, type AnyTool } from '@framelumo/webmcp';
import { MODELS, type ModelId, type Scale } from './models';
import { addFiles, getState, type Job, type OutFormat } from './store';

const site = () => import('@framelumo/webmcp/site');

interface Prefs {
  model: ModelId;
  scale: Scale;
  gpu: boolean;
  format: OutFormat | null;
}

export interface UpscalerDeps {
  prefs: Prefs;
  setPrefs: (p: Partial<Prefs>) => void;
  exportJob: (job: Job) => Promise<File>;
}

const describe = (j: Job) => ({
  id: j.id,
  name: j.file.name,
  status: j.status,
  width: j.width,
  height: j.height,
  ...(j.result ? { result: { width: j.result.width, height: j.result.height, scale: j.result.scale, model: j.result.model, seconds: Math.round(j.result.ms / 100) / 10 } } : {}),
  ...(j.error ? { error: j.error } : {}),
});

export function upscalerTools(d: UpscalerDeps): AnyTool[] {
  return [
    defineTool<{ files?: string[]; urls?: string[]; scale?: Scale; model?: ModelId; format?: OutFormat; download?: boolean }>({
      name: 'upscaler_upscale',
      title: 'Upscale images',
      description:
        'Makes images (My files keys or URLs) 2× or 4× bigger with AI on the device (Real-ESRGAN), adding detail instead of blur, and saves the results to My files. The first run downloads the model (5 MB "fast", 67 MB "photo"; "photo" is slow without a graphics card).',
      inputSchema: {
        type: 'object',
        properties: {
          files: { type: 'array', items: { type: 'string' } },
          urls: { type: 'array', items: { type: 'string' } },
          scale: { type: 'integer', enum: [2, 4], description: 'Default 4.' },
          model: { type: 'string', enum: Object.keys(MODELS), description: Object.entries(MODELS).map(([id, m]) => `${id}: ${m.hint}`).join(' ') },
          format: { type: 'string', enum: ['png', 'jpeg', 'webp'], description: 'Default: the same as each original.' },
          download: { type: 'boolean' },
        },
      },
      execute: async (a, { signal }) => {
        const { resolveFileInput, saveOutput } = await site();
        const inputs = [...(a.files ?? []).map((file) => ({ file })), ...(a.urls ?? []).map((url) => ({ url }))];
        if (!inputs.length) throw new ToolError('Give images: "files" (My files keys) or "urls".');
        const files: File[] = [];
        for (const i of inputs) files.push(await resolveFileInput(i, ['image'], signal));
        d.setPrefs({ ...(a.scale ? { scale: a.scale } : {}), ...(a.model ? { model: a.model } : {}), ...(a.format ? { format: a.format } : {}) });
        // Let the new settings reach the queue before adding the pictures.
        await new Promise((r) => setTimeout(r, 50));
        const ids = await addFiles(files);
        const jobs = await waitFor(
          () => {
            const list = getState().jobs.filter((j) => ids.includes(j.id));
            return list.every((j) => j.status === 'done' || j.status === 'error') ? list : null;
          },
          { signal, timeout: 60 * 60_000, what: 'the upscaling', interval: 500 },
        );
        const saved = [];
        for (const j of jobs) if (j.status === 'done') saved.push((await saveOutput(await d.exportJob(j), { from: 'image-upscaler', download: a.download })).saved_to_my_files);
        return jsonResult({ images: jobs.map(describe), saved_to_my_files: saved }, `Upscaled ${saved.length} of ${jobs.length} image(s).`);
      },
    }),
    defineTool({
      name: 'upscaler_get_state',
      title: 'Image Upscaler status',
      description: 'The settings (model, scale, format) and the images on the page with their progress.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
      execute: () => {
        const s = getState();
        return jsonResult({ settings: d.prefs, model_phase: s.model.phase, images: s.jobs.map(describe) });
      },
    }),
  ];
}

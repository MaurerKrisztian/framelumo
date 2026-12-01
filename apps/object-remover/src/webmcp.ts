/** Object Remover tools for AI agents (WebMCP): the same brush and model as the page, shown on the page. */
import { defineTool, imageResult, jsonResult, ToolError, type AnyTool } from '@framelumo/webmcp';
import type { Area, Picture } from './App';

const site = () => import('@framelumo/webmcp/site');

export interface EraserDeps {
  open: (file: File) => Promise<void>;
  state: () => { picture: Picture | null; edits: number; undoable: number; redoable: number; working: boolean };
  paintAreas: (areas: Area[]) => void;
  clearPaint: () => void;
  remove: () => Promise<number>;
  undo: () => void;
  exportFile: () => Promise<File>;
  preview: () => HTMLCanvasElement | null;
}

const AREA = {
  type: 'object',
  properties: {
    x: { type: 'number', minimum: 0, maximum: 100, description: 'Left edge, in percent of the picture width.' },
    y: { type: 'number', minimum: 0, maximum: 100, description: 'Top edge, in percent of the picture height.' },
    width: { type: 'number', minimum: 0.1, maximum: 100, description: 'Width in percent of the picture width.' },
    height: { type: 'number', minimum: 0.1, maximum: 100, description: 'Height in percent of the picture height.' },
    shape: { type: 'string', enum: ['rectangle', 'ellipse'], description: 'Default rectangle.' },
  },
  required: ['x', 'y', 'width', 'height'],
};

export function eraserTools(d: EraserDeps): AnyTool[] {
  const needPicture = () => {
    const s = d.state();
    if (!s.picture) throw new ToolError('No picture is open. Use eraser_open_image first.');
    return s;
  };
  return [
    defineTool<{ file?: string; url?: string }>({
      name: 'eraser_open_image',
      title: 'Open a photo',
      description: 'Opens a photo (My files key or URL) in the Object Remover, replacing the one on the page.',
      inputSchema: { type: 'object', properties: { file: { type: 'string', description: 'My files key.' }, url: { type: 'string' } } },
      execute: async (a, { signal }) => {
        const { resolveFileInput } = await site();
        await d.open(await resolveFileInput(a, ['image'], signal));
        const p = d.state().picture;
        return jsonResult({ opened: p ? { name: p.file.name, width: p.width, height: p.height } : null });
      },
    }),
    defineTool({
      name: 'eraser_preview',
      title: 'See the photo',
      description: 'A small JPEG of the photo as it is now, to find what to erase (positions are in percent of its width and height).',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
      execute: async () => {
        needPicture();
        const c = d.preview();
        if (!c) throw new ToolError('The photo isn’t shown yet.');
        const scale = Math.min(1, 768 / Math.max(c.width, c.height));
        const small = new OffscreenCanvas(Math.round(c.width * scale), Math.round(c.height * scale));
        small.getContext('2d')!.drawImage(c, 0, 0, small.width, small.height);
        return imageResult(await small.convertToBlob({ type: 'image/jpeg', quality: 0.8 }), `The photo, ${c.width}×${c.height} pixels.`);
      },
    }),
    defineTool<{ areas: { x: number; y: number; width: number; height: number; shape?: 'rectangle' | 'ellipse' }[] }>({
      name: 'eraser_remove_areas',
      title: 'Erase areas',
      description:
        'Erases things from the open photo: paints the given areas (percent of the picture; cover the whole object with a little margin) and lets the AI (LaMa, on the device) fill them in to match the surroundings. Erase separate objects in separate calls for the best result. Can be undone with eraser_undo.',
      inputSchema: { type: 'object', properties: { areas: { type: 'array', minItems: 1, maxItems: 20, items: AREA } }, required: ['areas'] },
      execute: async (a) => {
        const s = needPicture();
        if (s.working) throw new ToolError('The page is busy erasing something; try again in a moment.');
        d.clearPaint();
        d.paintAreas(a.areas);
        try {
          const ms = await d.remove();
          return jsonResult({ erased_areas: a.areas.length, seconds: Math.round(ms / 100) / 10, edits: d.state().edits }, 'Done. Use eraser_preview to check it, eraser_undo to take it back.');
        } catch (e) {
          d.clearPaint();
          throw new ToolError((e as Error).message);
        }
      },
    }),
    defineTool({
      name: 'eraser_undo',
      title: 'Undo the last erase',
      description: 'Takes back the last erase.',
      inputSchema: { type: 'object', properties: {} },
      execute: () => {
        const s = needPicture();
        if (!s.undoable) throw new ToolError('There is nothing to undo.');
        d.undo();
        return 'Undone.';
      },
    }),
    defineTool<{ download?: boolean }>({
      name: 'eraser_save',
      title: 'Save the photo',
      description: 'Saves the edited photo to My files (and downloads it when asked).',
      inputSchema: { type: 'object', properties: { download: { type: 'boolean' } } },
      execute: async (a) => {
        needPicture();
        const { saveOutput } = await site();
        return jsonResult(await saveOutput(await d.exportFile(), { from: 'object-remover', download: a.download }));
      },
    }),
    defineTool({
      name: 'eraser_get_state',
      title: 'Object Remover status',
      description: 'The open photo and how many edits it has.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
      execute: () => {
        const s = d.state();
        return jsonResult({ picture: s.picture ? { name: s.picture.file.name, width: s.picture.width, height: s.picture.height } : null, edits: s.edits, can_undo: s.undoable > 0, can_redo: s.redoable > 0, busy: s.working });
      },
    }),
  ];
}

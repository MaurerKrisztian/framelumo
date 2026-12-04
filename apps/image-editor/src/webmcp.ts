/**
 * The editor's tools for AI agents (WebMCP). They drive the same document and undo history as the
 * buttons, so the user sees every step on screen and can undo it.
 *
 * Coordinates are pixels of the picture as it is cropped now: (0, 0) is its top-left corner and
 * editor_get_state tells its size. Layer positions are their centres.
 */
import { defineTool, imageResult, jsonResult, ToolError, type AnyTool } from '@framelumo/webmcp';
import { addImageLayer, addSticker, addText, autoEnhance, newCanvas } from './editor/actions';
import { createMask, MASK_LOOKS, QUICK_FIXES, removeBackground, runQuickFix, toSource, type NewMaskKind } from './editor/mask-actions';
import {
  ADJUST_DEFAULTS,
  ADJUST_KEYS,
  ADJUST_SPECS,
  addLayer,
  arrangeLayer,
  cleanCurve,
  CURVE_PRESETS,
  cropToAspect,
  isIdentityCurve,
  isNeutralMix,
  LOCAL_DEFAULTS,
  LOCAL_KEYS,
  LOCAL_SPECS,
  MIX_BANDS,
  removeMask,
  setCurves,
  setCutout,
  setMix,
  updateMask,
  type ColorMix,
  type CurveChannel,
  type CurvePoint,
  type LocalAdjust,
  type Mask,
  flip,
  getState,
  imageSize,
  newLayerId,
  outputSize,
  redo,
  removeLayer,
  rotate90,
  setAdjust,
  setAngle,
  setCrop,
  setFilter,
  setOutputSize,
  undo,
  updateLayer,
  type Adjust,
  type Doc,
  type Layer,
  type RedactLayer,
  type ShapeKind,
  type ShapeLayer,
} from './editor/doc';
import { exportImage, editedName, FORMAT_INFO, type ExportFormat } from './editor/export';
import { FILTER_MAP, FILTERS } from './editor/filters';
import { FONTS, fontInfo, loadFontsFor } from './editor/fonts';
import { apply, constrainRect, DEG, imageToSource, largestRect, roundRect, sourceToImage } from './editor/geometry';
import { layerBox } from './editor/layers';
import { toolUnit } from './editor/options';
import { previewBlob } from './editor/render';
import { DEFAULT_TEXT_STYLE, TEXT_PRESETS } from './editor/text-styles';
import { CANVAS_PRESETS } from './components/Dialogs';

const site = () => import('@framelumo/webmcp/site');

function needDoc(): Doc {
  const doc = getState().doc;
  if (!doc) throw new ToolError('No picture is open. Use editor_open_image or editor_new_canvas first.');
  return doc;
}

const r1 = (v: number) => Math.round(v * 10) / 10;
const toImage = (doc: Doc, x: number, y: number): [number, number] => [doc.geometry.crop.x + x, doc.geometry.crop.y + y];

function describeLayer(doc: Doc, l: Layer) {
  const b = layerBox(l);
  const c = doc.geometry.crop;
  const base = { id: l.id, type: l.type, x: r1(b.x - c.x), y: r1(b.y - c.y), width: r1(b.w), height: r1(b.h), rotation: l.rotation, opacity: l.opacity, ...(l.hidden ? { hidden: true } : {}), ...(l.locked ? { locked: true } : {}) };
  switch (l.type) {
    case 'text':
      return { ...base, text: l.text, font: l.font, size: Math.round(l.size), weight: l.weight, color: l.color, ...(l.bg ? { background: l.bg } : {}), ...(l.stroke ? { outline: l.strokeColor } : {}) };
    case 'shape':
      return { ...base, shape: l.shape, fill: l.fill, stroke: l.stroke, stroke_width: r1(l.strokeWidth) };
    case 'sticker':
      return { ...base, emoji: l.emoji };
    case 'redact':
      return { ...base, mode: l.mode, shape: l.shape };
    case 'image':
      return { ...base, name: l.name };
    default:
      return { ...base, name: l.name, strokes: l.strokes.length };
  }
}

/** Mask rotation as seen ↔ stored in source space (mirroring reverses the direction). */
function maskFrame(doc: Doc): { angle: number; mirrored: boolean } {
  const m = imageToSource(doc.srcW, doc.srcH, doc.geometry);
  return { angle: Math.atan2(m[1], m[0]) / DEG, mirrored: m[0] * m[3] - m[1] * m[2] < 0 };
}

const changedLocal = (a: LocalAdjust) => Object.fromEntries(LOCAL_KEYS.filter((k) => a[k]).map((k) => [k, a[k]]));

function describeMask(doc: Doc, m: Mask) {
  const toImg = sourceToImage(doc.srcW, doc.srcH, doc.geometry);
  const c = doc.geometry.crop;
  const pt = (x: number, y: number) => {
    const [ix, iy] = apply(toImg, x, y);
    return [r1(ix - c.x), r1(iy - c.y)];
  };
  const base = { id: m.id, name: m.name, adjustments: changedLocal(m.adjust), ...(m.hidden ? { hidden: true } : {}), ...(m.strokes.length ? { brush_strokes: m.strokes.length } : {}) };
  switch (m.kind) {
    case 'subject':
      return { ...base, kind: m.invert ? 'background' : 'subject' };
    case 'radial': {
      const f = maskFrame(doc);
      const [x, y] = pt(m.x, m.y);
      return { ...base, kind: 'radial', x, y, width: r1(m.rx * 2), height: r1(m.ry * 2), rotation: r1((f.mirrored ? f.angle - m.rotation : m.rotation - f.angle) % 360), feather: m.feather, affects: m.invert ? 'outside' : 'inside' };
    }
    case 'linear': {
      const [x0, y0] = pt(m.x0, m.y0);
      const [x1, y1] = pt(m.x1, m.y1);
      return { ...base, kind: 'linear', from: [x0, y0], to: [x1, y1], ...(m.invert ? { inverted: true } : {}) };
    }
    default:
      return { ...base, kind: 'brush', ...(m.invert ? { inverted: true } : {}) };
  }
}

const CURVE_CHANNELS: Record<string, CurveChannel> = { rgb: 'rgb', red: 'r', green: 'g', blue: 'b' };

function describeColour(doc: Doc) {
  const curves = Object.fromEntries(Object.entries(CURVE_CHANNELS).filter(([, ch]) => !isIdentityCurve(doc.curves[ch])).map(([name, ch]) => [name, doc.curves[ch]]));
  const mix: Record<string, Record<string, number>> = {};
  if (!isNeutralMix(doc.mix))
    MIX_BANDS.forEach((b, i) => {
      const v = { hue: doc.mix.hue[i], saturation: doc.mix.sat[i], luminance: doc.mix.lum[i] };
      const set = Object.fromEntries(Object.entries(v).filter(([, n]) => n));
      if (Object.keys(set).length) mix[b.id] = set;
    });
  return { curves, mix };
}

function describeState() {
  const s = getState();
  const doc = s.doc;
  if (!doc) return { open: false, hint: 'Open a picture with editor_open_image (from My files or a URL) or start with editor_new_canvas.' };
  const out = outputSize(doc);
  const img = imageSize(doc);
  const changed = Object.fromEntries(ADJUST_KEYS.filter((k) => doc.adjust[k] !== 0).map((k) => [k, doc.adjust[k]]));
  return {
    open: true,
    name: s.name,
    blank_canvas: doc.blank,
    picture: { width: Math.round(doc.geometry.crop.w), height: Math.round(doc.geometry.crop.h), note: 'Coordinates are pixels of the cropped picture, (0,0) top-left.' },
    full_image: { width: img.w, height: img.h },
    crop: roundRect(doc.geometry.crop),
    rotated_degrees: doc.geometry.turns * 90,
    mirrored: doc.geometry.flipX,
    flipped_vertically: doc.geometry.flipY,
    straighten_degrees: doc.geometry.angle,
    export_size: out,
    adjustments: changed,
    filter: doc.filter.id === 'none' ? null : { filter: doc.filter.id, strength: Math.round(doc.filter.amount * 100) },
    tone_curve: describeColour(doc).curves,
    color_mixer: describeColour(doc).mix,
    masks: doc.masks.map((m) => describeMask(doc, m)),
    background_removed: !!doc.cutout,
    layers: doc.layers.map((l) => describeLayer(doc, l)),
    selected_layer: s.selected,
    can_undo: s.past.length > 0,
    can_redo: s.future.length > 0,
  };
}

const POSITIONS = ['top', 'center', 'bottom', 'top-left', 'top-right', 'bottom-left', 'bottom-right', 'left', 'right'] as const;
type Position = (typeof POSITIONS)[number];

/** A centre point for a layer of `w`×`h` at a named spot, with a margin. */
function placeAt(doc: Doc, pos: Position, w: number, h: number): [number, number] {
  const c = doc.geometry.crop;
  const m = Math.min(c.w, c.h) * 0.06;
  const x = pos.includes('left') ? c.x + m + w / 2 : pos.includes('right') ? c.x + c.w - m - w / 2 : c.x + c.w / 2;
  const y = pos.startsWith('top') ? c.y + m + h / 2 : pos.startsWith('bottom') ? c.y + c.h - m - h / 2 : c.y + c.h / 2;
  return [x, y];
}

const color = { type: 'string', description: 'CSS colour, e.g. "#ff3b5c", "white" or "rgba(0,0,0,0.5)".' };
const xy = (what: string) => ({
  x: { type: 'number', description: `Horizontal centre of the ${what} in pixels from the left edge of the picture.` },
  y: { type: 'number', description: `Vertical centre of the ${what} in pixels from the top edge of the picture.` },
});

const ADJUST_PROPS = Object.fromEntries(ADJUST_SPECS.map((s) => [s.key, { type: 'number', minimum: s.min, maximum: s.max, description: `${s.label} (${s.min} to ${s.max}, 0 = unchanged)${s.hint ? `: ${s.hint}` : ''}.` }]));

const LOCAL_PROPS = Object.fromEntries(LOCAL_SPECS.map((s) => [s.key, { type: 'number', minimum: s.min, maximum: s.max, description: `${s.label} here only (${s.min} to ${s.max})${s.hint ? `: ${s.hint}` : ''}.` }]));
const MIX_PROP = { type: 'object', description: 'Colour → value (−100…100).', properties: Object.fromEntries(MIX_BANDS.map((b) => [b.id, { type: 'number', minimum: -100, maximum: 100 }])), additionalProperties: false };

const pickLocal = (a: Record<string, unknown>): Partial<LocalAdjust> => Object.fromEntries(LOCAL_KEYS.filter((k) => typeof a[k] === 'number').map((k) => [k, a[k] as number]));

/** The shape fields of an agent's mask request, in source space. */
function shapePatch(doc: Doc, m: Mask, a: { x?: number; y?: number; width?: number; height?: number; rotation?: number; feather?: number; outside?: boolean; from?: [number, number]; to?: [number, number] }): Partial<Mask> {
  const c = doc.geometry.crop;
  const src = (x: number, y: number) => toSource(doc, c.x + x, c.y + y);
  if (m.kind === 'radial') {
    const patch: Record<string, number | boolean> = {};
    if (a.x !== undefined || a.y !== undefined) {
      const cur = describeMask(doc, m) as { x: number; y: number };
      const [x, y] = src(a.x ?? cur.x, a.y ?? cur.y);
      Object.assign(patch, { x, y });
    }
    if (a.width) patch.rx = a.width / 2;
    if (a.height) patch.ry = a.height / 2;
    if (a.rotation !== undefined) {
      const f = maskFrame(doc);
      patch.rotation = f.mirrored ? f.angle - a.rotation : f.angle + a.rotation;
    }
    if (a.feather !== undefined) patch.feather = a.feather;
    if (a.outside !== undefined) patch.invert = a.outside;
    return patch as Partial<Mask>;
  }
  if (m.kind === 'linear') {
    const patch: Record<string, number> = {};
    if (a.from) [patch.x0, patch.y0] = src(a.from[0], a.from[1]);
    if (a.to) [patch.x1, patch.y1] = src(a.to[0], a.to[1]);
    return patch as Partial<Mask>;
  }
  return {};
}

export function editorTools({ openFile }: { openFile: (f: File) => Promise<void> }): AnyTool[] {
  return [
    defineTool<{ file?: string; url?: string }>({
      name: 'editor_open_image',
      title: 'Open a picture',
      description: 'Opens a picture in the image editor (replacing the one that is open). Give the key of an image in My files (see list_my_files) or a URL.',
      inputSchema: { type: 'object', properties: { file: { type: 'string', description: 'Key of an image in My files.' }, url: { type: 'string', description: 'Or an https: or data: URL of an image.' } } },
      execute: async (input, { signal }) => {
        const { resolveFileInput } = await site();
        const file = await resolveFileInput(input, ['image'], signal);
        await openFile(file);
        if (!getState().doc) throw new ToolError(`"${file.name}" could not be opened.`);
        return jsonResult(describeState(), `Opened "${file.name}".`);
      },
    }),
    defineTool<{ preset?: string; width?: number; height?: number; background?: string }>({
      name: 'editor_new_canvas',
      title: 'New blank canvas',
      description: `Starts a blank design (replacing what is open): a preset size (${CANVAS_PRESETS.map((p) => `${p.id} ${p.w}×${p.h}`).join(', ')}) or width and height, with a background colour or "transparent".`,
      inputSchema: {
        type: 'object',
        properties: {
          preset: { type: 'string', enum: CANVAS_PRESETS.map((p) => p.id) },
          width: { type: 'integer', minimum: 16, maximum: 8192 },
          height: { type: 'integer', minimum: 16, maximum: 8192 },
          background: { type: 'string', description: 'CSS colour or "transparent" (default white).' },
        },
      },
      execute: ({ preset, width, height, background }) => {
        const p = CANVAS_PRESETS.find((x) => x.id === preset);
        const w = width ?? p?.w ?? 1080;
        const h = height ?? p?.h ?? 1080;
        newCanvas(w, h, background === 'transparent' ? null : (background ?? '#ffffff'), p?.label.toLowerCase().replace(/\s+/g, '-') ?? 'design');
        return jsonResult(describeState(), `Created a ${w}×${h} canvas.`);
      },
    }),
    defineTool({
      name: 'editor_get_state',
      title: 'Describe the edit',
      description: 'Describes what is open in the image editor: picture size, crop, rotation, export size, adjustments, filter, tone curve, colour mixer, masks (ids for editor_update_mask) and every layer (ids for editor_update_layer). Call editor_preview to see it.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
      execute: () => jsonResult(describeState()),
    }),
    defineTool({
      name: 'editor_auto_enhance',
      title: 'Auto enhance',
      description: "Analyses the picture and sets exposure, contrast, highlights, shadows, white balance, vibrance and clarity to fix its light and colour (replaces the current adjustments). A good first step for photos.",
      inputSchema: { type: 'object', properties: {} },
      execute: () => {
        needDoc();
        autoEnhance();
        return jsonResult({ adjustments: Object.fromEntries(ADJUST_KEYS.filter((k) => getState().doc!.adjust[k] !== 0).map((k) => [k, getState().doc!.adjust[k]])) }, 'Enhanced. Use editor_preview to look at it.');
      },
    }),
    defineTool<Partial<Adjust> & { reset?: boolean }>({
      name: 'editor_adjust',
      title: 'Adjust light and colour',
      description: 'Sets photo adjustments (absolute values; 0 is unchanged). Only the ones given change, unless reset is true (then all others go back to 0). Exposure ±100 is ±2 stops.',
      inputSchema: { type: 'object', properties: { ...ADJUST_PROPS, reset: { type: 'boolean', description: 'Set everything not given back to 0 first.' } } },
      execute: ({ reset, ...values }) => {
        needDoc();
        const patch = Object.fromEntries(Object.entries(values).filter(([k, v]) => (ADJUST_KEYS as readonly string[]).includes(k) && typeof v === 'number')) as Partial<Adjust>;
        setAdjust(reset ? { ...ADJUST_DEFAULTS, ...patch } : patch);
        const doc = getState().doc!;
        return jsonResult({ adjustments: Object.fromEntries(ADJUST_KEYS.filter((k) => doc.adjust[k] !== 0).map((k) => [k, doc.adjust[k]])) });
      },
    }),
    defineTool<{ filter: string; strength?: number }>({
      name: 'editor_apply_filter',
      title: 'Apply a filter',
      description: `Gives the picture a look: ${FILTERS.map((f) => `${f.id} (${f.name})`).join(', ')}. "none" removes it.`,
      inputSchema: {
        type: 'object',
        properties: { filter: { type: 'string', enum: FILTERS.map((f) => f.id) }, strength: { type: 'number', minimum: 0, maximum: 100, description: 'Percent (default 100).' } },
        required: ['filter'],
      },
      execute: ({ filter, strength = 100 }) => {
        needDoc();
        setFilter({ id: filter, amount: strength / 100 });
        return `Filter: ${FILTER_MAP[filter]?.name ?? filter}${filter !== 'none' ? ` at ${strength}%` : ''}.`;
      },
    }),
    defineTool<{ aspect?: string; x?: number; y?: number; width?: number; height?: number; straighten?: number; reset?: boolean }>({
      name: 'editor_crop',
      title: 'Crop and straighten',
      description:
        'Crops the picture: to an aspect ratio (as large as possible), or to a rectangle given in pixels of the full uncropped image (see full_image in editor_get_state). "straighten" rotates by a small angle (−45…45°) and trims the empty corners. reset restores the whole picture.',
      inputSchema: {
        type: 'object',
        properties: {
          aspect: { type: 'string', enum: ['original', '1:1', '4:5', '5:4', '9:16', '16:9', '3:2', '2:3', '4:3', '3:4', '21:9', '3:1'] },
          x: { type: 'number', description: 'Left edge in pixels of the full image.' },
          y: { type: 'number', description: 'Top edge in pixels of the full image.' },
          width: { type: 'number', minimum: 1 },
          height: { type: 'number', minimum: 1 },
          straighten: { type: 'number', minimum: -45, maximum: 45 },
          reset: { type: 'boolean' },
        },
      },
      execute: ({ aspect, x, y, width, height, straighten, reset }) => {
        let doc = needDoc();
        const img = imageSize(doc);
        if (reset) setCrop({ x: 0, y: 0, w: img.w, h: img.h });
        if (straighten !== undefined) {
          doc = getState().doc!;
          setAngle(straighten, doc.geometry.crop);
        }
        doc = getState().doc!;
        if (aspect) {
          const ratio = aspect === 'original' ? img.w / img.h : (([a, b]) => a / b)(aspect.split(':').map(Number));
          cropToAspect(ratio);
        } else if (width !== undefined && height !== undefined) {
          const wanted = { x: x ?? (img.w - width) / 2, y: y ?? (img.h - height) / 2, w: width, h: height };
          const fitted = largestRect(img.w, img.h, doc.geometry.angle, wanted.w / wanted.h, wanted.x + wanted.w / 2, wanted.y + wanted.h / 2);
          setCrop(constrainRect(fitted, wanted, img.w, img.h, doc.geometry.angle));
        }
        const out = getState().doc!.geometry.crop;
        return jsonResult({ crop: roundRect(out), picture: { width: Math.round(out.w), height: Math.round(out.h) } }, 'Cropped.');
      },
    }),
    defineTool<{ direction: 'left' | 'right' | '180' }>({
      name: 'editor_rotate',
      title: 'Rotate 90°',
      description: 'Turns the picture a quarter turn left or right, or upside down (layers turn with it).',
      inputSchema: { type: 'object', properties: { direction: { type: 'string', enum: ['left', 'right', '180'] } }, required: ['direction'] },
      execute: ({ direction }) => {
        needDoc();
        if (direction === 'left') rotate90(-1);
        else if (direction === 'right') rotate90(1);
        else {
          rotate90(1);
          rotate90(1);
        }
        return jsonResult({ picture: outputSize(getState().doc!) }, 'Rotated.');
      },
    }),
    defineTool<{ axis: 'horizontal' | 'vertical' }>({
      name: 'editor_flip',
      title: 'Mirror or flip',
      description: 'Mirrors the picture left-to-right (horizontal) or flips it upside down (vertical). Text stays readable.',
      inputSchema: { type: 'object', properties: { axis: { type: 'string', enum: ['horizontal', 'vertical'] } }, required: ['axis'] },
      execute: ({ axis }) => {
        needDoc();
        flip(axis === 'horizontal' ? 'x' : 'y');
        return 'Done.';
      },
    }),
    defineTool<{ width?: number; height?: number; percent?: number; reset?: boolean }>({
      name: 'editor_resize',
      title: 'Set the export size',
      description: 'Sets the size the picture is exported at: a width or height in pixels (the other follows the proportions unless both are given), or a percentage. reset exports at the cropped size.',
      inputSchema: { type: 'object', properties: { width: { type: 'integer', minimum: 1, maximum: 16384 }, height: { type: 'integer', minimum: 1, maximum: 16384 }, percent: { type: 'number', minimum: 1, maximum: 400 }, reset: { type: 'boolean' } } },
      execute: ({ width, height, percent, reset }) => {
        const doc = needDoc();
        const c = doc.geometry.crop;
        if (reset) setOutputSize(null);
        else if (percent) setOutputSize({ w: (c.w * percent) / 100, h: (c.h * percent) / 100 });
        else if (width && height) setOutputSize({ w: width, h: height });
        else if (width) setOutputSize({ w: width, h: (width * c.h) / c.w });
        else if (height) setOutputSize({ w: (height * c.w) / c.h, h: height });
        else throw new ToolError('Give width, height, percent or reset.');
        return jsonResult({ export_size: outputSize(getState().doc!) });
      },
    }),
    defineTool<{ text: string; style?: string; position?: Position; x?: number; y?: number; font?: string; size?: number; weight?: number; color?: string; outline_color?: string; outline_width?: number; background?: string; align?: 'left' | 'center' | 'right'; max_width?: number; rotation?: number; uppercase?: boolean; shadow?: number }>({
      name: 'editor_add_text',
      title: 'Add text',
      description: `Adds a text layer. Pick a style (${TEXT_PRESETS.map((p) => p.id).join(', ')}) and/or set font (${FONTS.map((f) => f.id).join(', ')}), size in pixels, colour, outline, label background. Place it with position or x/y. Use "\\n" for line breaks and max_width to wrap.`,
      inputSchema: {
        type: 'object',
        properties: {
          text: { type: 'string', minLength: 1 },
          style: { type: 'string', enum: TEXT_PRESETS.map((p) => p.id) },
          position: { type: 'string', enum: [...POSITIONS], description: 'Where to put it (default center).' },
          ...xy('text'),
          font: { type: 'string', enum: FONTS.map((f) => f.id) },
          size: { type: 'number', minimum: 4, maximum: 4000, description: 'Font size in pixels.' },
          weight: { type: 'integer', minimum: 100, maximum: 900 },
          color,
          outline_color: color,
          outline_width: { type: 'number', minimum: 0, maximum: 25, description: 'Outline as a percentage of the font size (e.g. 7 for a meme outline).' },
          background: { ...color, description: 'Colour of a label behind the text.' },
          align: { type: 'string', enum: ['left', 'center', 'right'] },
          max_width: { type: 'number', minimum: 10, description: 'Wrap lines at this width in pixels.' },
          rotation: { type: 'number', minimum: -180, maximum: 180 },
          uppercase: { type: 'boolean' },
          shadow: { type: 'number', minimum: 0, maximum: 100, description: 'Shadow or glow blur, percent of the font size.' },
        },
        required: ['text'],
      },
      execute: async (a) => {
        const doc = needDoc();
        const preset = TEXT_PRESETS.find((p) => p.id === a.style)?.style ?? {};
        const style = { ...DEFAULT_TEXT_STYLE, ...preset };
        const font = a.font ? fontInfo(a.font) : fontInfo(style.font);
        const layer = addText(
          {
            ...style,
            font: font.id,
            weight: a.weight ?? (font.weights.includes(style.weight) ? style.weight : font.weights[0]),
            sizeRel: a.size ? a.size / toolUnit(doc) : style.sizeRel,
            color: a.color ?? style.color,
            strokeColor: a.outline_color ?? style.strokeColor,
            stroke: a.outline_width !== undefined ? a.outline_width / 100 : a.outline_color ? 0.06 : style.stroke,
            bg: a.background ?? style.bg,
            align: a.align ?? style.align,
            uppercase: a.uppercase ?? style.uppercase,
            shadow: a.shadow !== undefined ? a.shadow / 100 : style.shadow,
          },
          a.text,
        );
        if (!layer) throw new ToolError('Could not add the text.');
        await loadFontsFor([layer]);
        const patch: Partial<Layer> = {};
        if (a.max_width) Object.assign(patch, { boxWidth: a.max_width });
        if (a.rotation) patch.rotation = a.rotation;
        if (Object.keys(patch).length) updateLayer(layer.id, patch);
        const placed = getState().doc!.layers.find((l) => l.id === layer.id)!;
        const box = layerBox(placed);
        const [x, y] = a.x !== undefined || a.y !== undefined ? toImage(doc, a.x ?? doc.geometry.crop.w / 2, a.y ?? doc.geometry.crop.h / 2) : placeAt(doc, a.position ?? 'center', box.w, box.h);
        updateLayer(layer.id, { x, y });
        return jsonResult({ layer: describeLayer(getState().doc!, getState().doc!.layers.find((l) => l.id === layer.id)!) }, 'Added the text.');
      },
    }),
    defineTool<{ shape: ShapeKind; x?: number; y?: number; width?: number; height?: number; x1?: number; y1?: number; x2?: number; y2?: number; fill?: string; stroke?: string; stroke_width?: number; rotation?: number; corner_radius?: number }>({
      name: 'editor_add_shape',
      title: 'Add a shape',
      description: 'Adds a shape: rect, ellipse, triangle, star, heart or bubble (centre x/y with width/height), or a line or arrow (from x1,y1 to x2,y2; the arrow points at x2,y2). Use fill and/or stroke colours.',
      inputSchema: {
        type: 'object',
        properties: {
          shape: { type: 'string', enum: ['rect', 'ellipse', 'line', 'arrow', 'triangle', 'star', 'heart', 'bubble'] },
          ...xy('shape'),
          width: { type: 'number', minimum: 1 },
          height: { type: 'number', minimum: 1 },
          x1: { type: 'number' },
          y1: { type: 'number' },
          x2: { type: 'number' },
          y2: { type: 'number' },
          fill: color,
          stroke: color,
          stroke_width: { type: 'number', minimum: 0, description: 'Outline or line width in pixels.' },
          rotation: { type: 'number', minimum: -180, maximum: 180 },
          corner_radius: { type: 'number', minimum: 0, maximum: 50, description: 'Rectangle corner radius, percent of the shorter side.' },
        },
        required: ['shape'],
      },
      execute: (a) => {
        const doc = needDoc();
        const c = doc.geometry.crop;
        const unit = toolUnit(doc);
        const line = a.shape === 'line' || a.shape === 'arrow';
        let layer: ShapeLayer;
        const common = { id: newLayerId(), type: 'shape' as const, name: a.shape[0].toUpperCase() + a.shape.slice(1), opacity: 1, shape: a.shape, radius: (a.corner_radius ?? (a.shape === 'rect' ? 8 : 0)) / 100 };
        if (line) {
          const [x1, y1] = toImage(doc, a.x1 ?? c.w * 0.3, a.y1 ?? c.h * 0.5);
          const [x2, y2] = toImage(doc, a.x2 ?? c.w * 0.7, a.y2 ?? c.h * 0.5);
          layer = { ...common, x: (x1 + x2) / 2, y: (y1 + y2) / 2, w: Math.max(1, Math.hypot(x2 - x1, y2 - y1)), h: 1, rotation: (Math.atan2(y2 - y1, x2 - x1) * 180) / Math.PI, fill: null, stroke: a.stroke ?? a.fill ?? '#ffd60a', strokeWidth: a.stroke_width ?? 8 * unit };
        } else {
          const w = a.width ?? Math.min(c.w, c.h) * 0.3;
          const h = a.height ?? w;
          const [x, y] = toImage(doc, a.x ?? c.w / 2, a.y ?? c.h / 2);
          layer = { ...common, x, y, w, h, rotation: a.rotation ?? 0, fill: a.fill ?? null, stroke: a.stroke ?? (a.fill ? null : '#ffd60a'), strokeWidth: a.stroke_width ?? 8 * unit };
        }
        addLayer(layer);
        return jsonResult({ layer: describeLayer(getState().doc!, layer) }, 'Added the shape.');
      },
    }),
    defineTool<{ emoji: string; x?: number; y?: number; position?: Position; size?: number; rotation?: number }>({
      name: 'editor_add_sticker',
      title: 'Add a sticker',
      description: 'Adds an emoji sticker (any emoji, e.g. "🔥", "❤️", "👍"). size is its width in pixels.',
      inputSchema: {
        type: 'object',
        properties: { emoji: { type: 'string', minLength: 1, maxLength: 16 }, ...xy('sticker'), position: { type: 'string', enum: [...POSITIONS] }, size: { type: 'number', minimum: 4 }, rotation: { type: 'number', minimum: -180, maximum: 180 } },
        required: ['emoji'],
      },
      execute: (a) => {
        const doc = needDoc();
        const s = a.size ?? Math.round(Math.min(doc.geometry.crop.w, doc.geometry.crop.h) * 0.2);
        const at = a.x !== undefined || a.y !== undefined ? toImage(doc, a.x ?? doc.geometry.crop.w / 2, a.y ?? doc.geometry.crop.h / 2) : placeAt(doc, a.position ?? 'center', s, s);
        const layer = addSticker(a.emoji, at, s);
        if (layer && a.rotation) updateLayer(layer.id, { rotation: a.rotation });
        return jsonResult({ layer: layer && describeLayer(getState().doc!, getState().doc!.layers.find((l) => l.id === layer.id)!) }, 'Added the sticker.');
      },
    }),
    defineTool<{ file?: string; url?: string; x?: number; y?: number; position?: Position; width?: number; opacity?: number }>({
      name: 'editor_add_image',
      title: 'Add a picture or logo',
      description: 'Places another picture on top (a logo, a watermark, a photo) from My files or a URL. width in pixels (height follows); default is half the picture.',
      inputSchema: {
        type: 'object',
        properties: { file: { type: 'string', description: 'Key of an image in My files.' }, url: { type: 'string' }, ...xy('picture'), position: { type: 'string', enum: [...POSITIONS] }, width: { type: 'number', minimum: 1 }, opacity: { type: 'number', minimum: 0, maximum: 100 } },
      },
      execute: async (a, { signal }) => {
        const doc = needDoc();
        const { resolveFileInput } = await site();
        const file = await resolveFileInput(a, ['image'], signal);
        const layer = await addImageLayer(file, { width: a.width });
        if (!layer) throw new ToolError('Could not add the picture.');
        const at = a.x !== undefined || a.y !== undefined ? toImage(doc, a.x ?? doc.geometry.crop.w / 2, a.y ?? doc.geometry.crop.h / 2) : placeAt(doc, a.position ?? 'center', layer.w, layer.h);
        updateLayer(layer.id, { x: at[0], y: at[1], ...(a.opacity !== undefined ? { opacity: a.opacity / 100 } : {}) });
        return jsonResult({ layer: describeLayer(getState().doc!, getState().doc!.layers.find((l) => l.id === layer.id)!) }, `Added "${file.name}".`);
      },
    }),
    defineTool<{ x: number; y: number; width: number; height: number; mode?: RedactLayer['mode']; shape?: 'rect' | 'ellipse'; strength?: number }>({
      name: 'editor_redact',
      title: 'Hide an area',
      description: 'Pixelates, blurs or covers an area (faces, number plates, names, screens). x/y is the area\'s centre in pixels. Pixelate or cover for anything sensitive.',
      inputSchema: {
        type: 'object',
        properties: { ...xy('area'), width: { type: 'number', minimum: 1 }, height: { type: 'number', minimum: 1 }, mode: { type: 'string', enum: ['pixelate', 'blur', 'solid'] }, shape: { type: 'string', enum: ['rect', 'ellipse'] }, strength: { type: 'number', minimum: 1, maximum: 100 } },
        required: ['x', 'y', 'width', 'height'],
      },
      execute: (a) => {
        const doc = needDoc();
        const [x, y] = toImage(doc, a.x, a.y);
        const mode = a.mode ?? 'pixelate';
        const layer: RedactLayer = { id: newLayerId(), type: 'redact', name: mode === 'blur' ? 'Blur' : mode === 'solid' ? 'Cover' : 'Pixelate', x, y, w: a.width, h: a.height, rotation: 0, opacity: 1, mode, shape: a.shape ?? 'rect', strength: a.strength ?? 50, color: '#000000' };
        addLayer(layer);
        return jsonResult({ layer: describeLayer(getState().doc!, layer) }, 'Area hidden.');
      },
    }),
    defineTool<{ id: string; x?: number; y?: number; width?: number; height?: number; rotation?: number; opacity?: number; hidden?: boolean; locked?: boolean; text?: string; color?: string; size?: number; font?: string; fill?: string; stroke?: string; background?: string; arrange?: 'front' | 'back' | 'up' | 'down' }>({
      name: 'editor_update_layer',
      title: 'Change a layer',
      description: 'Changes a layer by id (from editor_get_state): position (centre), size, rotation, opacity (0–100), visibility, and for text its text, colour, size, font and background; for shapes fill and stroke. arrange moves it in the stack.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', minLength: 1 },
          ...xy('layer'),
          width: { type: 'number', minimum: 1 },
          height: { type: 'number', minimum: 1 },
          rotation: { type: 'number', minimum: -180, maximum: 180 },
          opacity: { type: 'number', minimum: 0, maximum: 100 },
          hidden: { type: 'boolean' },
          locked: { type: 'boolean' },
          text: { type: 'string' },
          color,
          size: { type: 'number', minimum: 2, description: 'Text size in pixels.' },
          font: { type: 'string', enum: FONTS.map((f) => f.id) },
          fill: color,
          stroke: color,
          background: color,
          arrange: { type: 'string', enum: ['front', 'back', 'up', 'down'] },
        },
        required: ['id'],
      },
      execute: async (a) => {
        const doc = needDoc();
        const l = doc.layers.find((x) => x.id === a.id);
        if (!l) throw new ToolError(`There is no layer "${a.id}". Layers: ${doc.layers.map((x) => x.id).join(', ') || 'none'}.`);
        const patch: Record<string, unknown> = {};
        if (a.x !== undefined || a.y !== undefined) {
          const [x, y] = toImage(doc, a.x ?? l.x - doc.geometry.crop.x, a.y ?? l.y - doc.geometry.crop.y);
          Object.assign(patch, { x, y });
        }
        if (a.rotation !== undefined) patch.rotation = a.rotation;
        if (a.opacity !== undefined) patch.opacity = a.opacity / 100;
        if (a.hidden !== undefined) patch.hidden = a.hidden;
        if (a.locked !== undefined) patch.locked = a.locked;
        if (l.type === 'text') {
          if (a.text !== undefined) Object.assign(patch, { text: a.text, name: a.text.split('\n')[0].slice(0, 40) || 'Text' });
          if (a.color) patch.color = a.color;
          if (a.size) patch.size = a.size;
          if (a.font) patch.font = a.font;
          if (a.background !== undefined) patch.bg = a.background || null;
          if (a.width) patch.boxWidth = a.width;
        } else if (l.type === 'sticker') {
          if (a.width || a.height) Object.assign(patch, { w: a.width ?? a.height, h: a.width ?? a.height });
        } else {
          if (a.width) patch.w = a.width;
          if (a.height && !(l.type === 'shape' && (l.shape === 'line' || l.shape === 'arrow'))) patch.h = a.height;
          if (l.type === 'image' && a.width && !a.height) patch.h = (a.width / l.w) * l.h;
          if (l.type === 'shape') {
            if (a.fill !== undefined) patch.fill = a.fill || null;
            if (a.stroke !== undefined) patch.stroke = a.stroke || null;
            if (a.color) patch[l.shape === 'line' || l.shape === 'arrow' ? 'stroke' : 'fill'] = a.color;
          }
        }
        if (Object.keys(patch).length) updateLayer(l.id, patch as Partial<Layer>);
        if (a.arrange) arrangeLayer(l.id, a.arrange);
        const now = getState().doc!;
        await loadFontsFor(now.layers);
        return jsonResult({ layer: describeLayer(now, now.layers.find((x) => x.id === l.id)!) }, 'Updated.');
      },
    }),
    defineTool<{ id: string }>({
      name: 'editor_delete_layer',
      title: 'Delete a layer',
      description: 'Removes a layer (it can be brought back with editor_undo).',
      inputSchema: { type: 'object', properties: { id: { type: 'string', minLength: 1 } }, required: ['id'] },
      execute: ({ id }) => {
        const doc = needDoc();
        if (!doc.layers.some((l) => l.id === id)) throw new ToolError(`There is no layer "${id}".`);
        removeLayer(id);
        return 'Deleted.';
      },
    }),
    defineTool<{ kind?: NewMaskKind; fix?: string; name?: string; x?: number; y?: number; width?: number; height?: number; rotation?: number; feather?: number; outside?: boolean; from?: [number, number]; to?: [number, number]; invert?: boolean; look?: string } & Partial<LocalAdjust>>({
      name: 'editor_add_mask',
      title: 'Edit part of the picture',
      description:
        'Adds a mask: adjustments that apply to one part of the picture only. kind "subject" or "background" finds the main subject with AI on this device (the first time downloads a model); "radial" is an oval that fades out (x, y centre, width, height, rotation, feather 0–100, outside to affect everything but the oval); "linear" is a graduated filter, full effect at "from" fading to none at "to" (points in picture pixels; e.g. from the top edge to the horizon for a sky). Or give "fix", a one-click recipe: ' +
        QUICK_FIXES.map((f) => `${f.id} (${f.label})`).join(', ') +
        '. Then give adjustments (−100…100, blur 0–100 for a portrait-lens blur) or a look: ' +
        MASK_LOOKS.map((l) => l.id).join(', ') +
        '.',
      inputSchema: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['subject', 'background', 'radial', 'linear'] },
          fix: { type: 'string', enum: QUICK_FIXES.map((f) => f.id) },
          name: { type: 'string' },
          ...xy('oval'),
          width: { type: 'number', minimum: 1, description: 'Radial: width of the oval in pixels.' },
          height: { type: 'number', minimum: 1, description: 'Radial: height of the oval in pixels.' },
          rotation: { type: 'number', minimum: -180, maximum: 180, description: 'Radial: degrees clockwise.' },
          feather: { type: 'number', minimum: 0, maximum: 100, description: 'Radial: how soft the edge is (default 60).' },
          outside: { type: 'boolean', description: 'Radial: affect everything outside the oval (a vignette or spotlight).' },
          from: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2, description: 'Linear: [x, y] with the full effect.' },
          to: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2, description: 'Linear: [x, y] where the effect has faded out.' },
          invert: { type: 'boolean', description: 'Affect the opposite area.' },
          look: { type: 'string', enum: MASK_LOOKS.map((l) => l.id) },
          ...LOCAL_PROPS,
        },
      },
      execute: async (a) => {
        let doc = needDoc();
        const fix = a.fix ? QUICK_FIXES.find((f) => f.id === a.fix) : null;
        if (a.fix && !fix) throw new ToolError(`Unknown fix "${a.fix}".`);
        const kind = fix?.kind ?? a.kind;
        if (!kind) throw new ToolError('Give a kind (subject, background, radial or linear) or a fix.');
        const adjust: Partial<LocalAdjust> = { ...fix?.adjust, ...MASK_LOOKS.find((l) => l.id === a.look)?.adjust, ...pickLocal(a) };
        let mask: Mask;
        try {
          mask = fix ? await runQuickFix({ ...fix, adjust }) : await createMask(kind, { name: a.name, adjust, invert: a.invert });
        } catch (e) {
          throw new ToolError((e as Error).message);
        }
        doc = getState().doc!;
        const shape = shapePatch(doc, mask, a);
        if (Object.keys(shape).length) updateMask(mask.id, shape as Partial<Mask>);
        doc = getState().doc!;
        return jsonResult({ mask: describeMask(doc, doc.masks.find((m) => m.id === mask.id)!) }, 'Mask added. Use editor_preview to look at it, editor_update_mask to change it.');
      },
    }),
    defineTool<{ id: string; name?: string; hidden?: boolean; invert?: boolean; reset?: boolean; look?: string; x?: number; y?: number; width?: number; height?: number; rotation?: number; feather?: number; outside?: boolean; from?: [number, number]; to?: [number, number] } & Partial<LocalAdjust>>({
      name: 'editor_update_mask',
      title: 'Change a mask',
      description: 'Changes a mask by id (see masks in editor_get_state): its adjustments (only those given change; reset sets the others to 0), a look, visibility, invert, and the shape of radial and linear masks (same fields as editor_add_mask).',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', minLength: 1 },
          name: { type: 'string' },
          hidden: { type: 'boolean' },
          invert: { type: 'boolean', description: 'true flips the area it affects (subject ↔ background, inside ↔ outside).' },
          reset: { type: 'boolean' },
          look: { type: 'string', enum: MASK_LOOKS.map((l) => l.id) },
          ...xy('oval'),
          width: { type: 'number', minimum: 1 },
          height: { type: 'number', minimum: 1 },
          rotation: { type: 'number', minimum: -180, maximum: 180 },
          feather: { type: 'number', minimum: 0, maximum: 100 },
          outside: { type: 'boolean' },
          from: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 },
          to: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 },
          ...LOCAL_PROPS,
        },
        required: ['id'],
      },
      execute: (a) => {
        const doc = needDoc();
        const m = doc.masks.find((x) => x.id === a.id);
        if (!m) throw new ToolError(`There is no mask "${a.id}". Masks: ${doc.masks.map((x) => x.id).join(', ') || 'none'}.`);
        const adjust = { ...(a.reset ? LOCAL_DEFAULTS : m.adjust), ...MASK_LOOKS.find((l) => l.id === a.look)?.adjust, ...pickLocal(a) };
        const patch: Record<string, unknown> = { adjust, ...shapePatch(doc, m, a) };
        if (a.name !== undefined) patch.name = a.name;
        if (a.hidden !== undefined) patch.hidden = a.hidden;
        if (a.invert) patch.invert = !m.invert;
        updateMask(m.id, patch as Partial<Mask>);
        const now = getState().doc!;
        return jsonResult({ mask: describeMask(now, now.masks.find((x) => x.id === m.id)!) }, 'Updated.');
      },
    }),
    defineTool<{ id: string }>({
      name: 'editor_delete_mask',
      title: 'Delete a mask',
      description: 'Removes a mask and its adjustments (editor_undo brings it back).',
      inputSchema: { type: 'object', properties: { id: { type: 'string', minLength: 1 } }, required: ['id'] },
      execute: ({ id }) => {
        const doc = needDoc();
        if (!doc.masks.some((m) => m.id === id)) throw new ToolError(`There is no mask "${id}".`);
        removeMask(id);
        return 'Deleted.';
      },
    }),
    defineTool<{ restore?: boolean }>({
      name: 'editor_remove_background',
      title: 'Remove the background',
      description: 'Keeps only the main subject (found with AI on this device) and makes the background transparent; export as PNG or WebP to keep the transparency. restore puts the background back.',
      inputSchema: { type: 'object', properties: { restore: { type: 'boolean' } } },
      execute: async ({ restore }) => {
        const doc = needDoc();
        if (restore) {
          if (doc.cutout) setCutout(null);
          return 'The background is back.';
        }
        try {
          await removeBackground();
        } catch (e) {
          throw new ToolError((e as Error).message);
        }
        return 'Background removed. Export as PNG or WebP to keep it transparent.';
      },
    }),
    defineTool<{ channel?: string; preset?: string; points?: CurvePoint[]; reset?: boolean }>({
      name: 'editor_tone_curve',
      title: 'Tone curve',
      description:
        'Sets the tone curve of the whole picture (rgb) or of one colour channel: points [input, output] in 0–255, e.g. [[0,0],[64,48],[192,208],[255,255]] adds contrast; lifting [0,0] to [0,30] fades the blacks. Or a preset: ' +
        CURVE_PRESETS.map((p) => `${p.id} (${p.label})`).join(', ') +
        '. reset makes every channel straight again.',
      inputSchema: {
        type: 'object',
        properties: {
          channel: { type: 'string', enum: Object.keys(CURVE_CHANNELS), description: 'Default rgb.' },
          preset: { type: 'string', enum: CURVE_PRESETS.map((p) => p.id) },
          points: { type: 'array', items: { type: 'array', items: { type: 'number', minimum: 0, maximum: 255 }, minItems: 2, maxItems: 2 }, minItems: 2, maxItems: 14 },
          reset: { type: 'boolean' },
        },
      },
      execute: ({ channel = 'rgb', preset, points, reset }) => {
        const doc = needDoc();
        const ch = CURVE_CHANNELS[channel];
        if (!ch) throw new ToolError(`Unknown channel "${channel}".`);
        const base = reset ? { rgb: CURVE_PRESETS[0].points, r: CURVE_PRESETS[0].points, g: CURVE_PRESETS[0].points, b: CURVE_PRESETS[0].points } : doc.curves;
        const pts = points ?? CURVE_PRESETS.find((p) => p.id === preset)?.points;
        if (preset && !pts) throw new ToolError(`Unknown preset "${preset}".`);
        setCurves(pts ? { ...base, [ch]: cleanCurve(pts) } : base);
        return jsonResult({ tone_curve: describeColour(getState().doc!).curves });
      },
    }),
    defineTool<{ hue?: Record<string, number>; saturation?: Record<string, number>; luminance?: Record<string, number>; reset?: boolean }>({
      name: 'editor_color_mixer',
      title: 'Colour mixer',
      description:
        'Changes one colour range at a time (' +
        MIX_BANDS.map((b) => b.id).join(', ') +
        '): hue shifts it towards its neighbours, saturation makes it richer or greyer, luminance lighter or darker. Values −100…100 by colour, e.g. {"saturation": {"blue": 30}, "luminance": {"blue": -25}} for a deeper sky, {"hue": {"green": -40}} for warmer foliage. Only the given ranges change, unless reset.',
      inputSchema: {
        type: 'object',
        properties: {
          hue: MIX_PROP,
          saturation: MIX_PROP,
          luminance: MIX_PROP,
          reset: { type: 'boolean' },
        },
      },
      execute: (a) => {
        const doc = needDoc();
        const mix: ColorMix = a.reset ? { hue: Array(8).fill(0), sat: Array(8).fill(0), lum: Array(8).fill(0) } : { hue: [...doc.mix.hue], sat: [...doc.mix.sat], lum: [...doc.mix.lum] };
        const put = (into: number[], values?: Record<string, number>) => {
          for (const [band, v] of Object.entries(values ?? {})) {
            const i = MIX_BANDS.findIndex((b) => b.id === band);
            if (i < 0) throw new ToolError(`Unknown colour "${band}". Colours: ${MIX_BANDS.map((b) => b.id).join(', ')}.`);
            into[i] = Math.round(Math.max(-100, Math.min(100, v)));
          }
        };
        put(mix.hue, a.hue);
        put(mix.sat, a.saturation);
        put(mix.lum, a.luminance);
        setMix(mix);
        return jsonResult({ color_mixer: describeColour(getState().doc!).mix });
      },
    }),
    defineTool<{ steps?: number }>({
      name: 'editor_undo',
      title: 'Undo',
      description: 'Undoes the last edit(s).',
      inputSchema: { type: 'object', properties: { steps: { type: 'integer', minimum: 1, maximum: 50 } } },
      execute: ({ steps = 1 }) => {
        needDoc();
        for (let i = 0; i < steps; i++) undo();
        return `Undone. ${getState().past.length} more step(s) can be undone.`;
      },
    }),
    defineTool<{ steps?: number }>({
      name: 'editor_redo',
      title: 'Redo',
      description: 'Redoes what was undone.',
      inputSchema: { type: 'object', properties: { steps: { type: 'integer', minimum: 1, maximum: 50 } } },
      execute: ({ steps = 1 }) => {
        needDoc();
        for (let i = 0; i < steps; i++) redo();
        return 'Redone.';
      },
    }),
    defineTool<{ max_size?: number }>({
      name: 'editor_preview',
      title: 'Look at the result',
      description: 'Returns a JPEG preview of the edited picture (with all layers), so you can check your work.',
      inputSchema: { type: 'object', properties: { max_size: { type: 'integer', minimum: 64, maximum: 1600, description: 'Longest side in pixels (default 768).' } } },
      annotations: { readOnlyHint: true },
      execute: async ({ max_size = 768 }) => {
        const doc = needDoc();
        const blob = await previewBlob(doc, max_size);
        const out = outputSize(doc);
        return imageResult(blob, `Preview of the ${out.w}×${out.h} result.`);
      },
    }),
    defineTool<{ format?: ExportFormat; quality?: number; name?: string; download?: boolean }>({
      name: 'editor_export',
      title: 'Export the picture',
      description: 'Renders the edited picture at its export size and saves it to My files (so other tools can open it), optionally downloading it too. JPG has no transparency.',
      inputSchema: {
        type: 'object',
        properties: {
          format: { type: 'string', enum: Object.keys(FORMAT_INFO), description: 'jpeg (default for photos), png (default for designs with transparency), webp or avif.' },
          quality: { type: 'integer', minimum: 30, maximum: 100, description: 'For jpeg, webp and avif (default 88).' },
          name: { type: 'string', description: 'File name without extension.' },
          download: { type: 'boolean', description: "Also download it to the user's device." },
        },
      },
      execute: async ({ format, quality = 88, name, download }) => {
        const doc = needDoc();
        const fmt: ExportFormat = format ?? (doc.blank ? 'png' : 'jpeg');
        const file = await exportImage(doc, name?.trim() || editedName(getState().name), { format: fmt, quality, background: null });
        const { saveOutput } = await site();
        const result = await saveOutput(file, { from: 'image-editor', download });
        return jsonResult({ ...result, size: outputSize(doc) }, `Exported "${file.name}".`);
      },
    }),
  ];
}

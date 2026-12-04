/**
 * The edit: a plain, serializable description (source image, geometry, adjustments, filter,
 * layers, export size) kept with an undo history. The pixels are only made when the canvas is
 * drawn or exported, so every change is non-destructive and undo is instant.
 */
import { apply, DEG, fitCrop, invert, largestRect, orientedSize, roundRect, sourceToImage, type Geometry, type Rect, type Turns } from './geometry';

// ---------------------------------------------------------------------------
// Adjustments
// ---------------------------------------------------------------------------

export const ADJUST_KEYS = [
  'exposure',
  'brightness',
  'contrast',
  'highlights',
  'shadows',
  'whites',
  'blacks',
  'temperature',
  'tint',
  'vibrance',
  'saturation',
  'hue',
  'clarity',
  'sharpness',
  'blur',
  'vignette',
  'grain',
  'fade',
] as const;

export type AdjustKey = (typeof ADJUST_KEYS)[number];
export type Adjust = Record<AdjustKey, number>;

export interface AdjustSpec {
  key: AdjustKey;
  label: string;
  min: number;
  max: number;
  group: 'Light' | 'Colour' | 'Detail' | 'Effects';
  hint?: string;
}

export const ADJUST_SPECS: AdjustSpec[] = [
  { key: 'exposure', label: 'Exposure', min: -100, max: 100, group: 'Light', hint: '±2 stops of light' },
  { key: 'brightness', label: 'Brightness', min: -100, max: 100, group: 'Light' },
  { key: 'contrast', label: 'Contrast', min: -100, max: 100, group: 'Light' },
  { key: 'highlights', label: 'Highlights', min: -100, max: 100, group: 'Light', hint: 'Lower to bring back a bright sky' },
  { key: 'shadows', label: 'Shadows', min: -100, max: 100, group: 'Light', hint: 'Raise to see into dark areas' },
  { key: 'whites', label: 'Whites', min: -100, max: 100, group: 'Light' },
  { key: 'blacks', label: 'Blacks', min: -100, max: 100, group: 'Light' },
  { key: 'temperature', label: 'Temperature', min: -100, max: 100, group: 'Colour', hint: 'Cooler (blue) or warmer (yellow)' },
  { key: 'tint', label: 'Tint', min: -100, max: 100, group: 'Colour', hint: 'Greener or more magenta' },
  { key: 'vibrance', label: 'Vibrance', min: -100, max: 100, group: 'Colour', hint: 'Boosts dull colours more than bright ones' },
  { key: 'saturation', label: 'Saturation', min: -100, max: 100, group: 'Colour' },
  { key: 'hue', label: 'Hue', min: -180, max: 180, group: 'Colour' },
  { key: 'clarity', label: 'Clarity', min: -100, max: 100, group: 'Detail', hint: 'Mid-tone contrast: crisper or softer' },
  { key: 'sharpness', label: 'Sharpen', min: 0, max: 100, group: 'Detail' },
  { key: 'blur', label: 'Blur', min: 0, max: 100, group: 'Detail' },
  { key: 'vignette', label: 'Vignette', min: -100, max: 100, group: 'Effects', hint: 'Darker or lighter corners' },
  { key: 'grain', label: 'Grain', min: 0, max: 100, group: 'Effects' },
  { key: 'fade', label: 'Fade', min: 0, max: 100, group: 'Effects', hint: 'A soft, washed-out film look' },
];

export const ADJUST_DEFAULTS: Adjust = Object.fromEntries(ADJUST_KEYS.map((k) => [k, 0])) as Adjust;

export const isNeutral = (a: Adjust): boolean => ADJUST_KEYS.every((k) => a[k] === 0);

// ---------------------------------------------------------------------------
// Local adjustments (masks)
// ---------------------------------------------------------------------------

/** The adjustments a mask can make to its part of the picture. */
export const LOCAL_KEYS = ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks', 'temperature', 'tint', 'vibrance', 'saturation', 'clarity', 'sharpness', 'blur'] as const;
export type LocalKey = (typeof LOCAL_KEYS)[number];
export type LocalAdjust = Record<LocalKey, number>;

export const LOCAL_DEFAULTS: LocalAdjust = Object.fromEntries(LOCAL_KEYS.map((k) => [k, 0])) as LocalAdjust;

const LOCAL_HINTS: Partial<Record<LocalKey, string>> = {
  blur: 'Blurs just this part, like a portrait lens (try it on the background)',
  exposure: 'Lighter or darker, here only',
};

export const LOCAL_SPECS: AdjustSpec[] = LOCAL_KEYS.map((k) => {
  const spec = ADJUST_SPECS.find((s) => s.key === k)!;
  return { ...spec, hint: LOCAL_HINTS[k] ?? spec.hint };
});

export const isLocalNeutral = (a: LocalAdjust): boolean => LOCAL_KEYS.every((k) => !a[k]);

/**
 * Masks live in source space (pixels of the opened picture), so they stay on the same content
 * whatever the crop, turns, flips or straightening.
 */
export type MaskKind = 'subject' | 'brush' | 'radial' | 'linear';

/** A brush stroke that paints a mask in (`add`) or out (`erase`). */
export interface MaskStroke {
  mode: 'add' | 'erase';
  /** Diameter in source pixels. */
  size: number;
  /** 0 = soft edge, 1 = hard edge. */
  hardness: number;
  /** 0–1: how much one stroke paints. */
  flow: number;
  /** x, y pairs in source pixels. */
  points: number[];
}

interface MaskBase {
  id: string;
  name: string;
  hidden?: boolean;
  /** Affect everything except the shape (subject → background, inside → outside). */
  invert: boolean;
  /** Brush strokes on top of the shape (the whole mask for brush masks). */
  strokes: MaskStroke[];
  adjust: LocalAdjust;
}

/** The main subject, found by AI; `asset` is its mask (white = subject). */
export interface SubjectMask extends MaskBase {
  kind: 'subject';
  asset: string;
}

export interface BrushMask extends MaskBase {
  kind: 'brush';
}

/** An ellipse that fades out towards its edge. */
export interface RadialMask extends MaskBase {
  kind: 'radial';
  x: number;
  y: number;
  rx: number;
  ry: number;
  /** Degrees, clockwise. */
  rotation: number;
  /** 0–100: how much of the radius fades. */
  feather: number;
}

/** A graduated filter: full effect at (x0, y0), fading to none at (x1, y1). */
export interface LinearMask extends MaskBase {
  kind: 'linear';
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export type Mask = SubjectMask | BrushMask | RadialMask | LinearMask;

// ---------------------------------------------------------------------------
// Tone curve and colour mixer
// ---------------------------------------------------------------------------

export type CurvePoint = [number, number];
export type CurveChannel = 'rgb' | 'r' | 'g' | 'b';
/** Points (0–255 in, 0–255 out) of the master curve and of each channel. */
export type Curves = Record<CurveChannel, CurvePoint[]>;

export const IDENTITY_CURVE: CurvePoint[] = [
  [0, 0],
  [255, 255],
];
export const CURVES_DEFAULT: Curves = { rgb: IDENTITY_CURVE, r: IDENTITY_CURVE, g: IDENTITY_CURVE, b: IDENTITY_CURVE };

export const MAX_CURVE_POINTS = 14;

export const CURVE_PRESETS: { id: string; label: string; points: CurvePoint[] }[] = [
  { id: 'linear', label: 'Linear', points: IDENTITY_CURVE },
  { id: 'soft', label: 'Soft contrast', points: [[0, 0], [64, 56], [192, 200], [255, 255]] },
  { id: 'strong', label: 'Strong contrast', points: [[0, 0], [64, 42], [192, 214], [255, 255]] },
  { id: 'matte', label: 'Matte', points: [[0, 34], [64, 72], [192, 196], [255, 240]] },
  { id: 'bright', label: 'Brighter', points: [[0, 0], [118, 146], [255, 255]] },
  { id: 'dark', label: 'Darker', points: [[0, 0], [138, 110], [255, 255]] },
];

/** Curve points within 0–255, sorted, one per input level, with both ends: safe to store. */
export function cleanCurve(points: CurvePoint[]): CurvePoint[] {
  const byX = new Map<number, number>();
  for (const [x, y] of points) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    byX.set(Math.round(Math.min(255, Math.max(0, x))), Math.round(Math.min(255, Math.max(0, y))));
  }
  let pts = [...byX].sort((a, b) => a[0] - b[0]) as CurvePoint[];
  if (!pts.length) return IDENTITY_CURVE;
  if (pts[0][0] > 0) pts.unshift([0, 0]);
  if (pts[pts.length - 1][0] < 255) pts.push([255, 255]);
  if (pts.length > MAX_CURVE_POINTS) pts = [pts[0], ...pts.slice(1, -1).slice(0, MAX_CURVE_POINTS - 2), pts[pts.length - 1]];
  return pts;
}

export const isIdentityCurve = (pts: CurvePoint[]): boolean => pts.every(([x, y]) => x === y);
export const isNeutralCurves = (c: Curves): boolean => isIdentityCurve(c.rgb) && isIdentityCurve(c.r) && isIdentityCurve(c.g) && isIdentityCurve(c.b);

/** The colour ranges of the mixer, with their centre hue in degrees. */
export const MIX_BANDS = [
  { id: 'red', label: 'Reds', hue: 0, color: '#ff453a' },
  { id: 'orange', label: 'Oranges', hue: 30, color: '#ff9f0a' },
  { id: 'yellow', label: 'Yellows', hue: 60, color: '#ffd60a' },
  { id: 'green', label: 'Greens', hue: 120, color: '#30d158' },
  { id: 'aqua', label: 'Aquas', hue: 180, color: '#40c8e0' },
  { id: 'blue', label: 'Blues', hue: 240, color: '#0a84ff' },
  { id: 'purple', label: 'Purples', hue: 270, color: '#bf5af2' },
  { id: 'magenta', label: 'Magentas', hue: 300, color: '#ff2d92' },
] as const;

/** Per colour range: hue shift, saturation and luminance, −100…100 each. */
export interface ColorMix {
  hue: number[];
  sat: number[];
  lum: number[];
}

export const MIX_DEFAULT: ColorMix = { hue: [0, 0, 0, 0, 0, 0, 0, 0], sat: [0, 0, 0, 0, 0, 0, 0, 0], lum: [0, 0, 0, 0, 0, 0, 0, 0] };
export const isNeutralMix = (m: ColorMix): boolean => [...m.hue, ...m.sat, ...m.lum].every((v) => !v);

// ---------------------------------------------------------------------------
// Layers
// ---------------------------------------------------------------------------

export const BLEND_MODES = ['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn', 'soft-light', 'hard-light', 'difference', 'luminosity'] as const;
export type BlendMode = (typeof BLEND_MODES)[number];

interface LayerBase {
  id: string;
  name: string;
  /** Centre, in image space. */
  x: number;
  y: number;
  /** Degrees, clockwise. */
  rotation: number;
  /** 0–1. */
  opacity: number;
  hidden?: boolean;
  locked?: boolean;
  blend?: BlendMode;
}

export interface TextLayer extends LayerBase {
  type: 'text';
  text: string;
  font: string;
  /** Font size in image pixels. */
  size: number;
  weight: number;
  italic: boolean;
  color: string;
  align: 'left' | 'center' | 'right';
  lineHeight: number;
  /** Letter spacing in em. */
  spacing: number;
  /** Outline width as a fraction of the font size (0 = none). */
  stroke: number;
  strokeColor: string;
  /** Shadow blur as a fraction of the font size (0 = none). */
  shadow: number;
  shadowColor: string;
  /** Label behind the text, or null. */
  bg: string | null;
  uppercase: boolean;
  /** Wrap width in image pixels, or null for one line per paragraph. */
  boxWidth: number | null;
}

export type ShapeKind = 'rect' | 'ellipse' | 'line' | 'arrow' | 'triangle' | 'star' | 'heart' | 'bubble';

export interface ShapeLayer extends LayerBase {
  type: 'shape';
  shape: ShapeKind;
  /** Box size; for lines and arrows `w` is the length and the box is rotated. */
  w: number;
  h: number;
  fill: string | null;
  stroke: string | null;
  /** Outline width in image pixels. */
  strokeWidth: number;
  /** Corner radius for rectangles, as a fraction of the shorter side (0–0.5). */
  radius: number;
}

export type BrushKind = 'pen' | 'marker' | 'highlighter' | 'eraser';

export interface Stroke {
  kind: BrushKind;
  color: string;
  /** Brush size in image pixels. */
  size: number;
  opacity: number;
  /** x, y, pressure triples relative to the layer's natural box centre. */
  points: number[];
}

export interface DrawLayer extends LayerBase {
  type: 'draw';
  strokes: Stroke[];
  /** Natural size of the strokes' bounds; `w`/`h` divided by these is the scale. */
  bw: number;
  bh: number;
  w: number;
  h: number;
}

export interface ImageLayer extends LayerBase {
  type: 'image';
  asset: string;
  w: number;
  h: number;
  flipX?: boolean;
}

export interface StickerLayer extends LayerBase {
  type: 'sticker';
  emoji: string;
  /** Square size in image pixels. */
  w: number;
  h: number;
}

export type RedactMode = 'pixelate' | 'blur' | 'solid';

export interface RedactLayer extends LayerBase {
  type: 'redact';
  mode: RedactMode;
  shape: 'rect' | 'ellipse';
  w: number;
  h: number;
  /** 1–100: block size or blur strength. */
  strength: number;
  color: string;
}

export type Layer = TextLayer | ShapeLayer | DrawLayer | ImageLayer | StickerLayer | RedactLayer;
export type LayerType = Layer['type'];

// ---------------------------------------------------------------------------
// The document
// ---------------------------------------------------------------------------

export interface FilterRef {
  id: string;
  /** 0–1. */
  amount: number;
}

export interface Doc {
  /** Asset id of the base picture. */
  source: string;
  /** Size of the source picture. */
  srcW: number;
  srcH: number;
  /** Made from scratch (a blank canvas), not from a photo. */
  blank: boolean;
  geometry: Geometry;
  adjust: Adjust;
  filter: FilterRef;
  layers: Layer[];
  /** Local adjustments, applied in order. */
  masks: Mask[];
  curves: Curves;
  mix: ColorMix;
  /** Asset id of a mask that cuts the subject out (transparent background), or null. */
  cutout: string | null;
  /** Export size; null = the crop's own size. */
  output: { w: number; h: number } | null;
}

export type ToolId = 'select' | 'crop' | 'adjust' | 'filter' | 'mask' | 'text' | 'draw' | 'shape' | 'sticker' | 'redact' | 'layers';

/** Pictures used by the document (the base image and image layers), by id. */
export const assets = new Map<string, ImageBitmap | HTMLCanvasElement>();
let assetCounter = 0;
/** The file a picture came from (or its PNG), kept for saving the edit in the browser. */
export const assetFiles = new Map<string, Blob>();
/** Ids are unique across visits too, so a restored edit never meets a stale texture or mask under its ids. */
export function addAsset(img: ImageBitmap | HTMLCanvasElement, file?: Blob): string {
  const id = `a${(++assetCounter).toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  assets.set(id, img);
  if (file) assetFiles.set(id, file);
  return id;
}

/** Puts back a picture under its saved id (restoring a saved edit). */
export function restoreAsset(id: string, img: ImageBitmap | HTMLCanvasElement, file?: Blob) {
  assets.set(id, img);
  if (file) assetFiles.set(id, file);
}

let layerCounter = 0;
export const newLayerId = () => `L${(++layerCounter).toString(36)}${Math.random().toString(36).slice(2, 5)}`;

export function newDoc(source: string, srcW: number, srcH: number, blank = false): Doc {
  return {
    source,
    srcW,
    srcH,
    blank,
    geometry: { turns: 0, flipX: false, flipY: false, angle: 0, crop: { x: 0, y: 0, w: srcW, h: srcH } },
    adjust: { ...ADJUST_DEFAULTS },
    filter: { id: 'none', amount: 1 },
    layers: [],
    masks: [],
    curves: CURVES_DEFAULT,
    mix: MIX_DEFAULT,
    cutout: null,
    output: null,
  };
}

/** Fills in what documents saved by older versions lack. */
export function normalizeDoc(d: Doc): Doc {
  return { ...d, masks: d.masks ?? [], curves: d.curves ?? CURVES_DEFAULT, mix: d.mix ?? MIX_DEFAULT, cutout: d.cutout ?? null };
}

/** Pictures a document uses: the base image, picture layers and AI masks. */
export function docAssets(d: Doc): Set<string> {
  const used = new Set<string>([d.source]);
  for (const l of d.layers) if (l.type === 'image') used.add(l.asset);
  for (const m of d.masks) if (m.kind === 'subject') used.add(m.asset);
  if (d.cutout) used.add(d.cutout);
  return used;
}

/** Size of image space (the source after quarter turns). */
export const imageSize = (d: Doc) => orientedSize(d.srcW, d.srcH, d.geometry.turns);

/** Size of the exported picture. */
export function outputSize(d: Doc): { w: number; h: number } {
  if (d.output) return d.output;
  return { w: Math.max(1, Math.round(d.geometry.crop.w)), h: Math.max(1, Math.round(d.geometry.crop.h)) };
}

// ---------------------------------------------------------------------------
// Store with undo history
// ---------------------------------------------------------------------------

export interface EditorState {
  doc: Doc | null;
  past: Doc[];
  future: Doc[];
  selected: string | null;
  /** The mask being edited. */
  mask: string | null;
  tool: ToolId;
  /** Name of the opened file (for the exported file name). */
  name: string;
  /** Id of this edit in the browser's saved edits. */
  edit: string;
  /** Bumped on every change, so the canvas knows when to redraw. */
  version: number;
}

const HISTORY = 120;
/** Edits within this time with the same merge key become one undo step (slider drags, typing). */
const MERGE_MS = 1200;

let state: EditorState = { doc: null, past: [], future: [], selected: null, mask: null, tool: 'adjust', name: 'image', edit: '', version: 0 };

export const newEditId = () => `e${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const listeners = new Set<() => void>();
let lastMerge: { key: string; at: number } | null = null;

export const getState = () => state;

export function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

function set(patch: Partial<EditorState>) {
  state = { ...state, ...patch, version: state.version + 1 };
  listeners.forEach((l) => l());
}

/** Frees pictures no document in the history uses (after a new picture replaced everything). */
function releaseUnused(doc: Doc | null) {
  const used = doc ? docAssets(doc) : new Set<string>();
  for (const [id, img] of assets) {
    if (used.has(id)) continue;
    if ('close' in img) img.close();
    assets.delete(id);
    assetFiles.delete(id);
  }
}

/** Replaces the document (a new picture, or a saved edit with its `edit` id), clearing the history. */
export function loadDoc(doc: Doc, name: string, edit = newEditId()) {
  doc = normalizeDoc(doc);
  releaseUnused(doc);
  lastMerge = null;
  set({ doc, past: [], future: [], selected: null, mask: null, name, edit, tool: state.tool === 'layers' ? 'adjust' : state.tool });
}

export function closeDoc() {
  releaseUnused(null);
  lastMerge = null;
  set({ doc: null, past: [], future: [], selected: null, mask: null });
}

/**
 * Applies an edit. Edits with the same `merge` key in quick succession (one slider drag, one
 * text being typed) share one undo step.
 */
export function commit(update: (d: Doc) => Doc, merge?: string) {
  const doc = state.doc;
  if (!doc) return;
  const next = update(doc);
  if (next === doc) return;
  const now = performance.now();
  const merging = !!merge && lastMerge?.key === merge && now - lastMerge.at < MERGE_MS && state.past.length > 0;
  lastMerge = merge ? { key: merge, at: now } : null;
  const selected = state.selected && next.layers.some((l) => l.id === state.selected) ? state.selected : null;
  const mask = state.mask && next.masks.some((m) => m.id === state.mask) ? state.mask : null;
  set({ doc: next, past: merging ? state.past : [...state.past.slice(-HISTORY + 1), doc], future: [], selected, mask });
}

/** Ends the current merge group, so the next edit is a new undo step. */
export function endMerge() {
  lastMerge = null;
}

export function undo() {
  const prev = state.past[state.past.length - 1];
  if (!prev || !state.doc) return;
  lastMerge = null;
  set({ doc: prev, past: state.past.slice(0, -1), future: [state.doc, ...state.future], selected: prev.layers.some((l) => l.id === state.selected) ? state.selected : null, mask: keepMask(prev) });
}

export function redo() {
  const next = state.future[0];
  if (!next || !state.doc) return;
  lastMerge = null;
  set({ doc: next, past: [...state.past, state.doc], future: state.future.slice(1), selected: next.layers.some((l) => l.id === state.selected) ? state.selected : null, mask: keepMask(next) });
}

/** After undo/redo: the edited mask if it still exists, else the newest one. */
function keepMask(d: Doc): string | null {
  if (state.mask && d.masks.some((m) => m.id === state.mask)) return state.mask;
  return state.tool === 'mask' ? (d.masks[d.masks.length - 1]?.id ?? null) : null;
}

export function select(id: string | null) {
  if (state.selected === id) return;
  set({ selected: id });
}

export function selectMask(id: string | null) {
  if (state.mask === id) return;
  lastMerge = null;
  set({ mask: id });
}

export function setTool(tool: ToolId) {
  if (state.tool === tool) return;
  lastMerge = null;
  set({ tool });
}

// ---------------------------------------------------------------------------
// Edits
// ---------------------------------------------------------------------------

export function setAdjust(patch: Partial<Adjust>, merge?: string) {
  commit((d) => ({ ...d, adjust: { ...d.adjust, ...patch } }), merge);
}

export function setFilter(filter: FilterRef, merge?: string) {
  commit((d) => ({ ...d, filter }), merge);
}

export function setCurves(curves: Curves, merge?: string) {
  commit((d) => ({ ...d, curves }), merge);
}

export function setMix(mix: ColorMix, merge?: string) {
  commit((d) => ({ ...d, mix }), merge);
}

/** Cuts the subject out with an AI mask (transparent background), or puts the background back. */
export function setCutout(asset: string | null) {
  commit((d) => ({ ...d, cutout: asset }));
}

export const newMaskId = () => `M${(++layerCounter).toString(36)}${Math.random().toString(36).slice(2, 5)}`;

export function addMask(mask: Mask, opts: { select?: boolean } = {}) {
  commit((d) => ({ ...d, masks: [...d.masks, mask] }));
  if (opts.select !== false) selectMask(mask.id);
}

export function updateMask(id: string, patch: Partial<Mask>, merge?: string) {
  commit((d) => ({ ...d, masks: d.masks.map((m) => (m.id === id ? ({ ...m, ...patch } as Mask) : m)) }), merge);
}

export function setMaskAdjust(id: string, patch: Partial<LocalAdjust>, merge?: string) {
  commit((d) => ({ ...d, masks: d.masks.map((m) => (m.id === id ? { ...m, adjust: { ...m.adjust, ...patch } } : m)) }), merge);
}

export function removeMask(id: string) {
  commit((d) => ({ ...d, masks: d.masks.filter((m) => m.id !== id) }));
}

export function duplicateMask(id: string): string | null {
  const m = state.doc?.masks.find((x) => x.id === id);
  if (!m) return null;
  const copy = { ...m, id: newMaskId(), name: `${m.name} copy` } as Mask;
  commit((d) => {
    const i = d.masks.findIndex((x) => x.id === id);
    const masks = [...d.masks];
    masks.splice(i + 1, 0, copy);
    return { ...d, masks };
  });
  selectMask(copy.id);
  return copy.id;
}

export function addLayer(layer: Layer, opts: { select?: boolean } = {}) {
  commit((d) => ({ ...d, layers: [...d.layers, layer] }));
  if (opts.select !== false) select(layer.id);
}

export function updateLayer(id: string, patch: Partial<Layer>, merge?: string) {
  commit((d) => ({ ...d, layers: d.layers.map((l) => (l.id === id ? ({ ...l, ...patch } as Layer) : l)) }), merge);
}

export function removeLayer(id: string) {
  commit((d) => ({ ...d, layers: d.layers.filter((l) => l.id !== id) }));
}

export function duplicateLayer(id: string): string | null {
  const doc = state.doc;
  const layer = doc?.layers.find((l) => l.id === id);
  if (!doc || !layer) return null;
  const shift = Math.max(12, Math.round(Math.min(doc.geometry.crop.w, doc.geometry.crop.h) * 0.03));
  const copy = { ...layer, id: newLayerId(), x: layer.x + shift, y: layer.y + shift } as Layer;
  commit((d) => {
    const i = d.layers.findIndex((l) => l.id === id);
    const layers = [...d.layers];
    layers.splice(i + 1, 0, copy);
    return { ...d, layers };
  });
  select(copy.id);
  return copy.id;
}

/** Moves a layer up (towards the front) or down the stack, or to the very front/back. */
export function arrangeLayer(id: string, to: 'up' | 'down' | 'front' | 'back') {
  commit((d) => {
    const i = d.layers.findIndex((l) => l.id === id);
    if (i < 0) return d;
    const layers = [...d.layers];
    const [l] = layers.splice(i, 1);
    const j = to === 'front' ? layers.length : to === 'back' ? 0 : to === 'up' ? Math.min(layers.length, i + 1) : Math.max(0, i - 1);
    if (j === i) return d;
    layers.splice(j, 0, l);
    return { ...d, layers };
  });
}

/** Rotates a point of image space for a quarter turn of the whole image (w×h before the turn). */
function turnPoint(x: number, y: number, w: number, h: number, dir: 1 | -1): [number, number] {
  return dir === 1 ? [h - y, x] : [y, w - x];
}

/** Turns the picture by 90° (layers and crop follow). */
export function rotate90(dir: 1 | -1) {
  commit((d) => {
    const { w, h } = imageSize(d);
    const g = d.geometry;
    // A quarter turn of the result, expressed in terms of the source: when the image is
    // mirrored, turning the result clockwise is turning the source the other way.
    const flipped = g.flipX !== g.flipY;
    const turns = (((g.turns + (flipped ? -dir : dir)) % 4) + 4) % 4 as Turns;
    const c = g.crop;
    const [ax, ay] = turnPoint(c.x, c.y, w, h, dir);
    const [bx, by] = turnPoint(c.x + c.w, c.y + c.h, w, h, dir);
    const crop = { x: Math.min(ax, bx), y: Math.min(ay, by), w: Math.abs(bx - ax), h: Math.abs(by - ay) };
    const layers = d.layers.map((l) => {
      const [x, y] = turnPoint(l.x, l.y, w, h, dir);
      return { ...l, x, y, rotation: normAngle(l.rotation + dir * 90) } as Layer;
    });
    const output = d.output ? { w: d.output.h, h: d.output.w } : null;
    return { ...d, geometry: { ...g, turns, crop }, layers, output };
  });
}

export const normAngle = (deg: number) => {
  let a = deg % 360;
  if (a > 180) a -= 360;
  if (a <= -180) a += 360;
  return a;
};

/** Mirrors the picture (layers move to the mirrored place but are not mirrored themselves). */
export function flip(axis: 'x' | 'y') {
  commit((d) => {
    const { w, h } = imageSize(d);
    const g = d.geometry;
    const c = g.crop;
    const crop = axis === 'x' ? { ...c, x: w - c.x - c.w } : { ...c, y: h - c.y - c.h };
    const layers = d.layers.map((l) => (axis === 'x' ? { ...l, x: w - l.x, rotation: normAngle(-l.rotation) } : { ...l, y: h - l.y, rotation: normAngle(-l.rotation) }) as Layer);
    return { ...d, geometry: { ...g, flipX: axis === 'x' ? !g.flipX : g.flipX, flipY: axis === 'y' ? !g.flipY : g.flipY, angle: -g.angle, crop }, layers };
  });
}

/**
 * Straightens by `angle` degrees. `base` is the crop before straightening started, so the crop
 * shrinks only as much as needed and grows back when the angle returns.
 */
export function setAngle(angle: number, base: Rect, merge?: string) {
  commit((d) => {
    const { w, h } = imageSize(d);
    const a = Math.max(-45, Math.min(45, angle));
    return { ...d, geometry: { ...d.geometry, angle: a, crop: fitCrop(base, w, h, a) } };
  }, merge);
}

export function setCrop(crop: Rect, merge?: string) {
  commit((d) => ({ ...d, geometry: { ...d.geometry, crop: roundRect(crop) }, output: null }), merge);
}

/** Crops to an aspect ratio (w/h), as large as possible around the current crop's centre; null = free. */
export function cropToAspect(aspect: number) {
  commit((d) => {
    const { w, h } = imageSize(d);
    const c = d.geometry.crop;
    const crop = roundRect(largestRect(w, h, d.geometry.angle, aspect, c.x + c.w / 2, c.y + c.h / 2));
    return { ...d, geometry: { ...d.geometry, crop }, output: null };
  });
}

/** Back to the picture as opened: no turns, flips, straightening or crop. Layers stay on the same content. */
export function resetGeometry() {
  commit((d) => {
    const g = d.geometry;
    const toSource = invert(sourceToImage(d.srcW, d.srcH, { ...g, angle: 0 }));
    const layers = d.layers.map((l) => {
      const [x, y] = apply(toSource, l.x, l.y);
      // The direction of the layer's x axis, seen in the source.
      const r = l.rotation * DEG;
      const dx = toSource[0] * Math.cos(r) + toSource[2] * Math.sin(r);
      const dy = toSource[1] * Math.cos(r) + toSource[3] * Math.sin(r);
      return { ...l, x, y, rotation: normAngle(Math.round((Math.atan2(dy, dx) / DEG) * 100) / 100) } as Layer;
    });
    return { ...d, geometry: { turns: 0, flipX: false, flipY: false, angle: 0, crop: { x: 0, y: 0, w: d.srcW, h: d.srcH } }, layers, output: null };
  });
}

export function setOutputSize(output: { w: number; h: number } | null) {
  commit((d) => ({ ...d, output: output && (output.w !== Math.round(d.geometry.crop.w) || output.h !== Math.round(d.geometry.crop.h)) ? { w: Math.max(1, Math.round(output.w)), h: Math.max(1, Math.round(output.h)) } : null }));
}

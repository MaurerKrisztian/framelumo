/** Making masks: sensible starting shapes, one-click fixes, and the AI subject. Shared by the panel and WebMCP. */
import { findSubject, subjectCoverage, type SubjectProgress } from '../ai/subject';
import { addMask, getState, LOCAL_DEFAULTS, newMaskId, setCutout, type Doc, type LocalAdjust, type Mask } from './doc';
import { apply, DEG, imageToSource } from './geometry';

export type NewMaskKind = 'subject' | 'background' | 'brush' | 'radial' | 'linear';

export const MASK_KIND_LABEL: Record<NewMaskKind, string> = {
  subject: 'Subject',
  background: 'Background',
  brush: 'Brush',
  radial: 'Radial',
  linear: 'Linear',
};

/** Image-space point → source pixels. */
export function toSource(doc: Doc, x: number, y: number): [number, number] {
  return apply(imageToSource(doc.srcW, doc.srcH, doc.geometry), x, y);
}

/** The direction of the picture's x axis (as seen now) in source space, in degrees. */
function screenAngle(doc: Doc): number {
  const m = imageToSource(doc.srcW, doc.srcH, doc.geometry);
  return Math.atan2(m[1], m[0]) / DEG;
}

/** "Radial", "Radial 2", … */
function uniqueName(doc: Doc, base: string): string {
  const names = new Set(doc.masks.map((m) => m.name));
  if (!names.has(base)) return base;
  let i = 2;
  while (names.has(`${base} ${i}`)) i++;
  return `${base} ${i}`;
}

export interface MaskOptions {
  name?: string;
  adjust?: Partial<LocalAdjust>;
  invert?: boolean;
  /** For subject masks: the AI mask asset. */
  asset?: string;
}

/** A new mask of a kind, placed on what is visible now. */
export function makeMask(doc: Doc, kind: NewMaskKind, opts: MaskOptions = {}): Mask {
  const c = doc.geometry.crop;
  const base = {
    id: newMaskId(),
    name: uniqueName(doc, opts.name ?? MASK_KIND_LABEL[kind]),
    invert: opts.invert ?? false,
    strokes: [],
    adjust: { ...LOCAL_DEFAULTS, ...opts.adjust },
  };
  switch (kind) {
    case 'radial': {
      const [x, y] = toSource(doc, c.x + c.w / 2, c.y + c.h / 2);
      return { ...base, kind: 'radial', x, y, rx: c.w * 0.3, ry: c.h * 0.36, rotation: Math.round(screenAngle(doc) * 100) / 100, feather: 60 };
    }
    case 'linear': {
      const [x0, y0] = toSource(doc, c.x + c.w / 2, c.y + c.h * 0.04);
      const [x1, y1] = toSource(doc, c.x + c.w / 2, c.y + c.h * 0.55);
      return { ...base, kind: 'linear', x0, y0, x1, y1 };
    }
    case 'brush':
      return { ...base, kind: 'brush' };
    default:
      if (!opts.asset) throw new Error('A subject mask needs the AI mask.');
      return { ...base, kind: 'subject', asset: opts.asset, invert: kind === 'background' ? !opts.invert : !!opts.invert };
  }
}

/** Adds a mask (finding the subject with AI first for subject and background masks) and selects it. */
export async function createMask(kind: NewMaskKind, opts: MaskOptions = {}, onProgress?: (p: SubjectProgress) => void): Promise<Mask> {
  let doc = getState().doc;
  if (!doc) throw new Error('No picture is open.');
  let asset = opts.asset;
  if (kind === 'subject' || kind === 'background') {
    asset ??= await findSubject(doc, onProgress);
    if (subjectCoverage(asset) < 0.002) throw new Error('No clear subject was found in this picture. Try a brush or radial mask instead.');
    doc = getState().doc;
    if (!doc) throw new Error('No picture is open.');
  }
  const mask = makeMask(doc, kind, { ...opts, asset });
  addMask(mask);
  return mask;
}

/** One-click fixes made of a mask and a few adjustments. */
export interface QuickFix {
  id: string;
  label: string;
  hint: string;
  kind: NewMaskKind;
  name: string;
  adjust: Partial<LocalAdjust>;
  invert?: boolean;
}

export const QUICK_FIXES: QuickFix[] = [
  { id: 'blur-background', label: 'Blur background', hint: 'A portrait look: the background goes soft, the subject stays sharp (AI)', kind: 'background', name: 'Background blur', adjust: { blur: 45 } },
  { id: 'pop-subject', label: 'Make the subject pop', hint: 'Brighter, crisper and a bit more colourful subject (AI)', kind: 'subject', name: 'Subject pop', adjust: { exposure: 12, shadows: 20, clarity: 18, vibrance: 15 } },
  { id: 'dim-background', label: 'Darken background', hint: 'Draws the eye to the subject (AI)', kind: 'background', name: 'Darker background', adjust: { exposure: -32, saturation: -18 } },
  { id: 'sky', label: 'Deepen the sky', hint: 'Darker, bluer top of the picture; drag the lines to fit your horizon', kind: 'linear', name: 'Sky', adjust: { exposure: -24, highlights: -40, vibrance: 22 } },
  { id: 'spotlight', label: 'Spotlight', hint: 'Darkens everything outside an oval you can move', kind: 'radial', name: 'Spotlight', adjust: { exposure: -38 }, invert: true },
];

export const runQuickFix = (fix: QuickFix, onProgress?: (p: SubjectProgress) => void) => createMask(fix.kind, { name: fix.name, adjust: fix.adjust, invert: fix.invert }, onProgress);

/** Adjustment looks for a mask, from the panel's chips. */
export const MASK_LOOKS: { id: string; label: string; adjust: Partial<LocalAdjust> }[] = [
  { id: 'brighter', label: 'Brighter', adjust: { exposure: 25, shadows: 15 } },
  { id: 'darker', label: 'Darker', adjust: { exposure: -30, highlights: -15 } },
  { id: 'warmer', label: 'Warmer', adjust: { temperature: 40, vibrance: 10 } },
  { id: 'cooler', label: 'Cooler', adjust: { temperature: -40 } },
  { id: 'pop', label: 'Pop', adjust: { contrast: 15, clarity: 25, vibrance: 20 } },
  { id: 'soften', label: 'Soften skin', adjust: { clarity: -45, sharpness: 0, highlights: -8 } },
  { id: 'mute', label: 'Muted', adjust: { saturation: -55 } },
  { id: 'blur', label: 'Blur', adjust: { blur: 45 } },
];

/** Cuts the subject out (transparent background), finding it with AI first if needed. */
export async function removeBackground(onProgress?: (p: SubjectProgress) => void): Promise<void> {
  const doc = getState().doc;
  if (!doc) throw new Error('No picture is open.');
  const asset = await findSubject(doc, onProgress);
  if (subjectCoverage(asset) < 0.002) throw new Error('No clear subject was found in this picture.');
  setCutout(asset);
}

/** Text styles: the defaults for new text and the one-click presets. */
import type { TextLayer } from './doc';

export type TextStyle = Omit<TextLayer, 'id' | 'name' | 'x' | 'y' | 'rotation' | 'type' | 'text' | 'boxWidth'> & { sizeRel: number };

export const DEFAULT_TEXT_STYLE: TextStyle = {
  font: 'montserrat',
  size: 0,
  sizeRel: 90,
  weight: 900,
  italic: false,
  color: '#ffffff',
  align: 'center',
  lineHeight: 1.15,
  spacing: 0,
  stroke: 0,
  strokeColor: '#000000',
  shadow: 0.12,
  shadowColor: 'rgba(0,0,0,0.55)',
  bg: null,
  uppercase: false,
  opacity: 1,
};

export const TEXT_PRESETS: { id: string; label: string; sample: string; style: Partial<TextStyle> }[] = [
  { id: 'headline', label: 'Headline', sample: 'Headline', style: { font: 'montserrat', weight: 900, sizeRel: 95, color: '#ffffff', shadow: 0.12, stroke: 0, bg: null, uppercase: false, italic: false, spacing: 0 } },
  { id: 'subtitle', label: 'Subtitle', sample: 'A short subtitle', style: { font: 'inter', weight: 600, sizeRel: 48, color: '#ffffff', shadow: 0.1, stroke: 0, bg: null, uppercase: false, italic: false, spacing: 0 } },
  { id: 'meme', label: 'Meme', sample: 'WHEN IT WORKS', style: { font: 'impact', weight: 400, sizeRel: 110, color: '#ffffff', stroke: 0.07, strokeColor: '#000000', shadow: 0, bg: null, uppercase: true, italic: false, spacing: 0.01 } },
  { id: 'label', label: 'Label', sample: 'New in stock', style: { font: 'inter', weight: 700, sizeRel: 46, color: '#ffffff', bg: '#111827', shadow: 0, stroke: 0, uppercase: false, italic: false, spacing: 0 } },
  { id: 'elegant', label: 'Elegant', sample: 'Summer evenings', style: { font: 'playfair', weight: 700, sizeRel: 85, color: '#ffffff', italic: true, shadow: 0.1, stroke: 0, bg: null, uppercase: false, spacing: 0 } },
  { id: 'poster', label: 'Poster', sample: 'BIG SALE', style: { font: 'bebas', weight: 400, sizeRel: 140, color: '#ffd60a', shadow: 0.08, stroke: 0, bg: null, uppercase: true, italic: false, spacing: 0.04 } },
  { id: 'hand', label: 'Handwritten', sample: 'see you soon!', style: { font: 'caveat', weight: 700, sizeRel: 95, color: '#ffffff', shadow: 0.1, stroke: 0, bg: null, uppercase: false, italic: false, spacing: 0 } },
  { id: 'neon', label: 'Neon', sample: 'Open late', style: { font: 'pacifico', weight: 400, sizeRel: 85, color: '#ffe4f3', shadow: 0.55, shadowColor: '#ff2d92', stroke: 0, bg: null, uppercase: false, italic: false, spacing: 0 } },
  { id: 'marker', label: 'Sticker', sample: 'wow!', style: { font: 'marker', weight: 400, sizeRel: 70, color: '#111111', bg: '#ffd60a', shadow: 0, stroke: 0, uppercase: false, italic: false, spacing: 0 } },
  { id: 'mono', label: 'Typewriter', sample: '09:41 · Day one', style: { font: 'mono', weight: 700, sizeRel: 40, color: '#ffffff', bg: 'rgba(0,0,0,0.6)', shadow: 0, stroke: 0, uppercase: false, italic: false, spacing: 0 } },
];

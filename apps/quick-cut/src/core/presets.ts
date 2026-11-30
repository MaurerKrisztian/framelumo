import type { AnimType, TextStyle, TransitionType } from './types';
import { DEFAULT_TEXT_STYLE } from './defaults';

// ---------------------------------------------------------------------------
// Colour filters (applied on the GPU as a 3x4 colour matrix, blended by intensity)
// ---------------------------------------------------------------------------

/** Row-major 3x4: [rr, rg, rb, roff, gr, gg, gb, goff, br, bg, bb, boff] */
export type ColorMatrix = number[];

const IDENTITY: ColorMatrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];

function mul(a: ColorMatrix, b: ColorMatrix): ColorMatrix {
  // (a * b): apply b first then a.
  const out = new Array(12).fill(0);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 4; c++) {
      let v = 0;
      for (let k = 0; k < 3; k++) v += a[r * 4 + k] * b[k * 4 + c];
      if (c === 3) v += a[r * 4 + 3];
      out[r * 4 + c] = v;
    }
  }
  return out;
}

function chain(...ms: ColorMatrix[]): ColorMatrix {
  return ms.reduce((acc, m) => mul(m, acc), IDENTITY);
}

function saturate(s: number): ColorMatrix {
  const lr = 0.2126 * (1 - s);
  const lg = 0.7152 * (1 - s);
  const lb = 0.0722 * (1 - s);
  return [lr + s, lg, lb, 0, lr, lg + s, lb, 0, lr, lg, lb + s, 0];
}

function contrast(c: number, pivot = 0.5): ColorMatrix {
  const o = pivot * (1 - c);
  return [c, 0, 0, o, 0, c, 0, o, 0, 0, c, o];
}

function brightness(b: number): ColorMatrix {
  return [1, 0, 0, b, 0, 1, 0, b, 0, 0, 1, b];
}

function scaleRGB(r: number, g: number, b: number): ColorMatrix {
  return [r, 0, 0, 0, 0, g, 0, 0, 0, 0, b, 0];
}

function offsetRGB(r: number, g: number, b: number): ColorMatrix {
  return [1, 0, 0, r, 0, 1, 0, g, 0, 0, 1, b];
}

const SEPIA: ColorMatrix = [0.393, 0.769, 0.189, 0, 0.349, 0.686, 0.168, 0, 0.272, 0.534, 0.131, 0];

export interface FilterPreset {
  id: string;
  name: string;
  matrix: ColorMatrix;
  /** Swatch gradient for the UI. */
  swatch: [string, string];
}

export const FILTERS: FilterPreset[] = [
  { id: 'vivid', name: 'Vivid', matrix: chain(saturate(1.45), contrast(1.12)), swatch: ['#ff3d6e', '#ffd23d'] },
  { id: 'warm', name: 'Warm', matrix: chain(scaleRGB(1.12, 1.02, 0.86), offsetRGB(0.02, 0.01, 0)), swatch: ['#ff9d4d', '#ffe3a1'] },
  { id: 'cool', name: 'Cool', matrix: chain(scaleRGB(0.88, 1.0, 1.15), offsetRGB(0, 0.01, 0.03)), swatch: ['#4da6ff', '#b8f0ff'] },
  {
    id: 'cinematic',
    name: 'Cinematic',
    matrix: chain(contrast(1.15), [1.08, 0.02, -0.06, 0.0, -0.02, 1.02, 0.02, 0.0, -0.08, 0.06, 1.0, 0.04], saturate(0.9)),
    swatch: ['#0f6b73', '#f0a050'],
  },
  { id: 'mono', name: 'Mono', matrix: saturate(0), swatch: ['#222', '#ddd'] },
  { id: 'noir', name: 'Noir', matrix: chain(saturate(0), contrast(1.45), brightness(-0.04)), swatch: ['#000', '#888'] },
  { id: 'sepia', name: 'Sepia', matrix: SEPIA, swatch: ['#5a3d1e', '#e8c99b'] },
  {
    id: 'vintage',
    name: 'Vintage',
    matrix: chain(SEPIA, saturate(1.4), contrast(0.82), offsetRGB(0.06, 0.04, 0.02)),
    swatch: ['#8a6a4a', '#f3dcb2'],
  },
  { id: 'fade', name: 'Faded', matrix: chain(contrast(0.78), offsetRGB(0.06, 0.06, 0.07), saturate(0.85)), swatch: ['#6b7280', '#e5e7eb'] },
  { id: 'dramatic', name: 'Dramatic', matrix: chain(contrast(1.35), saturate(0.7), brightness(-0.03)), swatch: ['#1f2937', '#9ca3af'] },
  { id: 'golden', name: 'Golden hour', matrix: chain(scaleRGB(1.15, 1.05, 0.78), saturate(1.15), offsetRGB(0.03, 0.02, 0)), swatch: ['#ff8a00', '#ffe08a'] },
  {
    id: 'cyber',
    name: 'Cyberpunk',
    matrix: chain(saturate(1.3), [1.1, 0, 0.15, 0.02, 0, 0.85, 0.1, 0, 0.1, 0.05, 1.25, 0.05], contrast(1.1)),
    swatch: ['#ff00c8', '#00e1ff'],
  },
  { id: 'matrix', name: 'Matrix', matrix: chain(saturate(0.4), scaleRGB(0.75, 1.2, 0.75), contrast(1.1)), swatch: ['#002b00', '#33ff66'] },
  { id: 'pastel', name: 'Pastel', matrix: chain(saturate(0.75), contrast(0.85), brightness(0.05)), swatch: ['#f9a8d4', '#a5f3fc'] },
  { id: 'chrome', name: 'Chrome', matrix: chain(contrast(1.2), saturate(1.2), scaleRGB(1.02, 1.02, 1.06)), swatch: ['#94a3b8', '#e2e8f0'] },
  { id: 'invert', name: 'Invert', matrix: [-1, 0, 0, 1, 0, -1, 0, 1, 0, 0, -1, 1], swatch: ['#fff', '#000'] },
];

export const FILTER_MAP: Record<string, FilterPreset> = Object.fromEntries(FILTERS.map((f) => [f.id, f]));

// ---------------------------------------------------------------------------
// Transitions & animations
// ---------------------------------------------------------------------------

export const TRANSITIONS: { type: TransitionType; name: string; hint: string }[] = [
  { type: 'crossfade', name: 'Crossfade', hint: 'Smooth dissolve' },
  { type: 'fade-black', name: 'Dip to black', hint: 'Fade out and in through black' },
  { type: 'fade-white', name: 'Dip to white', hint: 'Flash through white' },
  { type: 'wipe-left', name: 'Wipe left', hint: 'Hard edge sweeping left' },
  { type: 'wipe-right', name: 'Wipe right', hint: 'Hard edge sweeping right' },
  { type: 'wipe-up', name: 'Wipe up', hint: 'Edge sweeping upwards' },
  { type: 'wipe-down', name: 'Wipe down', hint: 'Edge sweeping downwards' },
  { type: 'slide-left', name: 'Slide left', hint: 'Next clip slides in from the right' },
  { type: 'slide-right', name: 'Slide right', hint: 'Next clip slides in from the left' },
  { type: 'push-up', name: 'Push up', hint: 'Both clips move up' },
  { type: 'zoom-in', name: 'Zoom', hint: 'Zoom through' },
  { type: 'circle', name: 'Iris', hint: 'Circle reveal' },
  { type: 'blur', name: 'Blur', hint: 'Blur dissolve' },
];

export const ANIMATIONS: { type: AnimType; name: string; textOnly?: boolean }[] = [
  { type: 'fade', name: 'Fade' },
  { type: 'slide-up', name: 'Slide up' },
  { type: 'slide-down', name: 'Slide down' },
  { type: 'slide-left', name: 'Slide left' },
  { type: 'slide-right', name: 'Slide right' },
  { type: 'zoom-in', name: 'Zoom in' },
  { type: 'zoom-out', name: 'Zoom out' },
  { type: 'pop', name: 'Pop' },
  { type: 'spin', name: 'Spin' },
  { type: 'blur', name: 'Blur' },
  { type: 'typewriter', name: 'Typewriter', textOnly: true },
];

// ---------------------------------------------------------------------------
// Text presets & fonts
// ---------------------------------------------------------------------------

export const FONTS: { family: string; label: string; weights: number[]; category: string }[] = [
  { family: 'Inter Variable', label: 'Inter', weights: [400, 600, 800], category: 'Sans' },
  { family: 'Montserrat', label: 'Montserrat', weights: [400, 700, 900], category: 'Sans' },
  { family: 'Poppins', label: 'Poppins', weights: [400, 600, 800], category: 'Sans' },
  { family: 'Bebas Neue', label: 'Bebas Neue', weights: [400], category: 'Display' },
  { family: 'Anton', label: 'Anton', weights: [400], category: 'Display' },
  { family: 'Oswald', label: 'Oswald', weights: [400, 700], category: 'Display' },
  { family: 'Playfair Display', label: 'Playfair', weights: [400, 700], category: 'Serif' },
  { family: 'Lobster', label: 'Lobster', weights: [400], category: 'Script' },
  { family: 'Pacifico', label: 'Pacifico', weights: [400], category: 'Script' },
  { family: 'Caveat', label: 'Caveat', weights: [400, 700], category: 'Handwriting' },
  { family: 'Permanent Marker', label: 'Marker', weights: [400], category: 'Handwriting' },
  { family: 'JetBrains Mono', label: 'Mono', weights: [400, 700], category: 'Mono' },
  { family: 'Georgia', label: 'Georgia', weights: [400, 700], category: 'System' },
  { family: 'Impact', label: 'Impact', weights: [400], category: 'System' },
];

export interface TextPreset {
  id: string;
  name: string;
  text: string;
  style: Partial<TextStyle>;
  y: number;
  animIn?: AnimType;
  animOut?: AnimType;
}

export const TEXT_PRESETS: TextPreset[] = [
  { id: 'title', name: 'Title', text: 'Your Title', style: { fontSize: 140, fontWeight: 800 }, y: 0.5, animIn: 'pop', animOut: 'fade' },
  {
    id: 'subtitle',
    name: 'Caption',
    text: 'Add your caption here',
    style: { fontSize: 64, fontWeight: 600, bgOpacity: 0.65, bgPadding: 18, bgRadius: 12, shadowBlur: 0, shadowOffset: 0 },
    y: 0.86,
    animIn: 'fade',
    animOut: 'fade',
  },
  {
    id: 'bold',
    name: 'Bold impact',
    text: 'BIG NEWS',
    style: { fontFamily: 'Anton', fontSize: 180, fontWeight: 400, strokeColor: '#000000', strokeWidth: 10, color: '#ffe600' },
    y: 0.5,
    animIn: 'zoom-in',
    animOut: 'zoom-out',
  },
  {
    id: 'lower-third',
    name: 'Lower third',
    text: 'Jane Doe\nProduct Designer',
    style: { fontSize: 56, fontWeight: 700, align: 'left', bgOpacity: 0.8, bgColor: '#7c5cff', bgPadding: 22, bgRadius: 10, shadowBlur: 0, shadowOffset: 0 },
    y: 0.8,
    animIn: 'slide-right',
    animOut: 'slide-left',
  },
  {
    id: 'cinema',
    name: 'Cinematic',
    text: 'CHAPTER ONE',
    style: { fontFamily: 'Playfair Display', fontSize: 110, fontWeight: 400, letterSpacing: 18, shadowBlur: 24 },
    y: 0.5,
    animIn: 'blur',
    animOut: 'fade',
  },
  {
    id: 'neon',
    name: 'Neon',
    text: 'Neon Nights',
    style: { fontFamily: 'Pacifico', fontSize: 130, fontWeight: 400, color: '#ff4fd8', shadowColor: '#ff4fd8', shadowBlur: 40, shadowOffset: 0 },
    y: 0.5,
    animIn: 'fade',
    animOut: 'fade',
  },
  {
    id: 'handwritten',
    name: 'Handwritten',
    text: 'summer vibes',
    style: { fontFamily: 'Caveat', fontSize: 150, fontWeight: 700, color: '#fff7d6' },
    y: 0.5,
    animIn: 'typewriter',
    animOut: 'fade',
  },
  {
    id: 'typewriter',
    name: 'Typewriter',
    text: 'Once upon a time…',
    style: { fontFamily: 'JetBrains Mono', fontSize: 72, fontWeight: 400, shadowBlur: 0, shadowOffset: 0 },
    y: 0.5,
    animIn: 'typewriter',
    animOut: 'fade',
  },
  {
    id: 'sticker',
    name: 'Sticker',
    text: 'WOW!',
    style: { fontFamily: 'Bebas Neue', fontSize: 170, fontWeight: 400, color: '#111111', bgColor: '#ffe600', bgOpacity: 1, bgPadding: 26, bgRadius: 28, shadowBlur: 0, shadowOffset: 0 },
    y: 0.3,
    animIn: 'pop',
    animOut: 'spin',
  },
];

export function textPresetStyle(preset: TextPreset): TextStyle {
  return { ...DEFAULT_TEXT_STYLE, ...preset.style };
}

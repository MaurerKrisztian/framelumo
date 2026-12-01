/**
 * Fonts for text layers. Web fonts are bundled with the app (Latin subsets, ~20 kB each) and only
 * downloaded when a text uses them; system fonts cost nothing.
 */
import interUrl from '@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?url';
import antonUrl from '@fontsource/anton/files/anton-latin-400-normal.woff2?url';
import bebasUrl from '@fontsource/bebas-neue/files/bebas-neue-latin-400-normal.woff2?url';
import caveat400 from '@fontsource/caveat/files/caveat-latin-400-normal.woff2?url';
import caveat700 from '@fontsource/caveat/files/caveat-latin-700-normal.woff2?url';
import mono400 from '@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff2?url';
import mono700 from '@fontsource/jetbrains-mono/files/jetbrains-mono-latin-700-normal.woff2?url';
import lobsterUrl from '@fontsource/lobster/files/lobster-latin-400-normal.woff2?url';
import montserrat400 from '@fontsource/montserrat/files/montserrat-latin-400-normal.woff2?url';
import montserrat700 from '@fontsource/montserrat/files/montserrat-latin-700-normal.woff2?url';
import montserrat900 from '@fontsource/montserrat/files/montserrat-latin-900-normal.woff2?url';
import oswald400 from '@fontsource/oswald/files/oswald-latin-400-normal.woff2?url';
import oswald700 from '@fontsource/oswald/files/oswald-latin-700-normal.woff2?url';
import pacificoUrl from '@fontsource/pacifico/files/pacifico-latin-400-normal.woff2?url';
import markerUrl from '@fontsource/permanent-marker/files/permanent-marker-latin-400-normal.woff2?url';
import playfair400 from '@fontsource/playfair-display/files/playfair-display-latin-400-normal.woff2?url';
import playfair700 from '@fontsource/playfair-display/files/playfair-display-latin-700-normal.woff2?url';
import playfair900 from '@fontsource/playfair-display/files/playfair-display-latin-900-normal.woff2?url';
import poppins400 from '@fontsource/poppins/files/poppins-latin-400-normal.woff2?url';
import poppins700 from '@fontsource/poppins/files/poppins-latin-700-normal.woff2?url';
import poppins900 from '@fontsource/poppins/files/poppins-latin-900-normal.woff2?url';

export interface FontInfo {
  id: string;
  label: string;
  /** CSS font-family list used for drawing. */
  family: string;
  kind: 'sans' | 'serif' | 'display' | 'script' | 'mono';
  /** Weights to offer (the first is the default). */
  weights: number[];
  /** Web font files by weight ('variable' covers all). */
  files?: Partial<Record<number | 'variable', string>>;
}

export const FONTS: FontInfo[] = [
  { id: 'inter', label: 'Inter', family: "'FL Inter', system-ui, sans-serif", kind: 'sans', weights: [700, 400, 600, 800, 900], files: { variable: interUrl } },
  { id: 'montserrat', label: 'Montserrat', family: "'FL Montserrat', sans-serif", kind: 'sans', weights: [700, 400, 900], files: { 400: montserrat400, 700: montserrat700, 900: montserrat900 } },
  { id: 'poppins', label: 'Poppins', family: "'FL Poppins', sans-serif", kind: 'sans', weights: [700, 400, 900], files: { 400: poppins400, 700: poppins700, 900: poppins900 } },
  { id: 'oswald', label: 'Oswald', family: "'FL Oswald', sans-serif", kind: 'display', weights: [700, 400], files: { 400: oswald400, 700: oswald700 } },
  { id: 'bebas', label: 'Bebas Neue', family: "'FL Bebas Neue', sans-serif", kind: 'display', weights: [400], files: { 400: bebasUrl } },
  { id: 'anton', label: 'Anton', family: "'FL Anton', sans-serif", kind: 'display', weights: [400], files: { 400: antonUrl } },
  { id: 'playfair', label: 'Playfair Display', family: "'FL Playfair Display', serif", kind: 'serif', weights: [700, 400, 900], files: { 400: playfair400, 700: playfair700, 900: playfair900 } },
  { id: 'lobster', label: 'Lobster', family: "'FL Lobster', cursive", kind: 'script', weights: [400], files: { 400: lobsterUrl } },
  { id: 'pacifico', label: 'Pacifico', family: "'FL Pacifico', cursive", kind: 'script', weights: [400], files: { 400: pacificoUrl } },
  { id: 'caveat', label: 'Caveat', family: "'FL Caveat', cursive", kind: 'script', weights: [700, 400], files: { 400: caveat400, 700: caveat700 } },
  { id: 'marker', label: 'Permanent Marker', family: "'FL Permanent Marker', cursive", kind: 'script', weights: [400], files: { 400: markerUrl } },
  { id: 'mono', label: 'JetBrains Mono', family: "'FL JetBrains Mono', ui-monospace, monospace", kind: 'mono', weights: [700, 400], files: { 400: mono400, 700: mono700 } },
  { id: 'impact', label: 'Impact', family: "Impact, 'Haettenschweiler', 'Arial Narrow Bold', sans-serif", kind: 'display', weights: [400] },
  { id: 'georgia', label: 'Georgia', family: "Georgia, 'Times New Roman', serif", kind: 'serif', weights: [400, 700] },
  { id: 'arial', label: 'Arial', family: 'Arial, Helvetica, sans-serif', kind: 'sans', weights: [400, 700] },
  { id: 'courier', label: 'Courier', family: "'Courier New', Courier, monospace", kind: 'mono', weights: [400, 700] },
];

export const FONT_MAP: Record<string, FontInfo> = Object.fromEntries(FONTS.map((f) => [f.id, f]));
export const fontInfo = (id: string): FontInfo => FONT_MAP[id] ?? FONTS[0];

/** The weight a font actually has that is closest to `weight`. */
export function nearestWeight(font: FontInfo, weight: number): number {
  if (font.files?.variable) return weight;
  return [...font.weights].sort((a, b) => Math.abs(a - weight) - Math.abs(b - weight))[0];
}

const loading = new Map<string, Promise<void>>();
const ready = new Set<string>();
const listeners = new Set<() => void>();

/** Called when a web font has loaded (so the canvas can redraw). */
export function onFontLoaded(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** True when the font is ready to draw with (system fonts always are). */
export function fontReady(id: string, weight: number): boolean {
  const f = fontInfo(id);
  if (!f.files) return true;
  return ready.has(`${f.id}:${f.files.variable ? 'v' : nearestWeight(f, weight)}`);
}

/** Loads a web font weight (once). Resolves when it can be drawn. */
export function loadFont(id: string, weight: number): Promise<void> {
  const f = fontInfo(id);
  if (!f.files || typeof FontFace === 'undefined') return Promise.resolve();
  const variable = f.files.variable;
  const w = variable ? 0 : nearestWeight(f, weight);
  const key = `${f.id}:${variable ? 'v' : w}`;
  if (ready.has(key)) return Promise.resolve();
  let p = loading.get(key);
  if (!p) {
    const url = variable ?? f.files[w]!;
    const family = f.family.match(/'([^']+)'/)?.[1] ?? f.label;
    const face = new FontFace(family, `url(${url}) format('woff2')`, { weight: variable ? '100 900' : String(w), style: 'normal', display: 'block' });
    p = face
      .load()
      .then((loaded) => {
        document.fonts.add(loaded);
        ready.add(key);
        listeners.forEach((l) => l());
      })
      .catch((e) => {
        loading.delete(key);
        console.warn('[editor] font failed to load', id, e);
      });
    loading.set(key, p);
  }
  return p;
}

/** Loads every font weight the given text layers use. */
export function loadFontsFor(layers: { type: string; font?: string; weight?: number }[]): Promise<void> {
  return Promise.all(layers.filter((l) => l.type === 'text' && l.font).map((l) => loadFont(l.font!, l.weight ?? 400))).then(() => {});
}

/** CSS font shorthand for canvas drawing. */
export function cssFont(id: string, weight: number, size: number, italic = false): string {
  const f = fontInfo(id);
  return `${italic ? 'italic ' : ''}${nearestWeight(f, weight)} ${Math.max(1, size)}px ${f.family}`;
}

export const EMOJI_FONT = "'Apple Color Emoji', 'Segoe UI Emoji', 'Noto Color Emoji', 'Twemoji Mozilla', 'EmojiOne Color', sans-serif";

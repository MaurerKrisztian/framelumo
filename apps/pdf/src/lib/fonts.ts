/**
 * The font files: where the PDF worker fetches them to embed, and on-screen faces so the editor
 * previews text exactly as it will be saved.
 */
import tinosR from '@expo-google-fonts/tinos/400Regular/Tinos_400Regular.ttf?url';
import tinosB from '@expo-google-fonts/tinos/700Bold/Tinos_700Bold.ttf?url';
import tinosI from '@expo-google-fonts/tinos/400Regular_Italic/Tinos_400Regular_Italic.ttf?url';
import tinosBI from '@expo-google-fonts/tinos/700Bold_Italic/Tinos_700Bold_Italic.ttf?url';
import cousineR from '@expo-google-fonts/cousine/400Regular/Cousine_400Regular.ttf?url';
import cousineB from '@expo-google-fonts/cousine/700Bold/Cousine_700Bold.ttf?url';
import cousineI from '@expo-google-fonts/cousine/400Regular_Italic/Cousine_400Regular_Italic.ttf?url';
import cousineBI from '@expo-google-fonts/cousine/700Bold_Italic/Cousine_700Bold_Italic.ttf?url';
import dancing from '@expo-google-fonts/dancing-script/700Bold/DancingScript_700Bold.ttf?url';
import greatVibes from '@expo-google-fonts/great-vibes/400Regular/GreatVibes_400Regular.ttf?url';
import caveat from '@expo-google-fonts/caveat/600SemiBold/Caveat_600SemiBold.ttf?url';
import type { FontFamily, FontKey, FontSpec } from '../engine/fonts';
import { asset } from './paths';

const abs = (u: string) => new URL(u, import.meta.url).href;

/** Every style of the three families, for the worker. */
export const FONT_URLS: Record<FontKey, string> = {
  sans: asset('pdfjs/standard_fonts/LiberationSans-Regular.ttf'),
  'sans-b': asset('pdfjs/standard_fonts/LiberationSans-Bold.ttf'),
  'sans-i': asset('pdfjs/standard_fonts/LiberationSans-Italic.ttf'),
  'sans-bi': asset('pdfjs/standard_fonts/LiberationSans-BoldItalic.ttf'),
  serif: abs(tinosR),
  'serif-b': abs(tinosB),
  'serif-i': abs(tinosI),
  'serif-bi': abs(tinosBI),
  mono: abs(cousineR),
  'mono-b': abs(cousineB),
  'mono-i': abs(cousineI),
  'mono-bi': abs(cousineBI),
};

export const FAMILIES: { value: FontFamily; label: string }[] = [
  { value: 'sans', label: 'Sans (Helvetica)' },
  { value: 'serif', label: 'Serif (Times)' },
  { value: 'mono', label: 'Mono (Courier)' },
];

/** CSS font-family of a family's on-screen face. */
export const cssFamily = (f: FontFamily) => `fl-pdf-${f}`;

const loaded = new Map<string, Promise<void>>();

function loadFace(family: string, url: string, descriptors: FontFaceDescriptors = {}): Promise<void> {
  const key = `${family}|${descriptors.weight ?? ''}|${descriptors.style ?? ''}`;
  let p = loaded.get(key);
  if (!p) {
    const face = new FontFace(family, `url(${url})`, descriptors);
    p = face.load().then((f) => {
      document.fonts.add(f);
    });
    p.catch(() => loaded.delete(key));
    loaded.set(key, p);
  }
  return p;
}

/** Loads the on-screen face of a style (the editor waits for it before measuring text). */
export function loadFontFace(spec: FontSpec): Promise<void> {
  const key = `${spec.family}${spec.bold || spec.italic ? `-${spec.bold ? 'b' : ''}${spec.italic ? 'i' : ''}` : ''}` as FontKey;
  return loadFace(cssFamily(spec.family), FONT_URLS[key], { weight: spec.bold ? '700' : '400', style: spec.italic ? 'italic' : 'normal' });
}

/** Handwriting fonts for typed signatures. */
export const SCRIPT_FONTS = [
  { id: 'dancing', label: 'Flowing', family: 'fl-sig-dancing', url: abs(dancing) },
  { id: 'vibes', label: 'Elegant', family: 'fl-sig-vibes', url: abs(greatVibes) },
  { id: 'caveat', label: 'Casual', family: 'fl-sig-caveat', url: abs(caveat) },
] as const;

export function loadScriptFonts(): Promise<void> {
  return Promise.all(SCRIPT_FONTS.map((f) => loadFace(f.family, f.url))).then(() => undefined);
}

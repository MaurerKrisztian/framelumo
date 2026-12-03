/** Font metrics of the three families (no PDF code, so the editor on the page can use them). */
import type { FontFamily } from './fonts';

/**
 * Ascent and descent (in ems) of each family: how far above and below the baseline a line's
 * letters reach. A line of text in a box `lineHeight` ems tall has its baseline at
 * (lineHeight − ascent − descent) / 2 + ascent from the top, as in CSS.
 */
export const METRICS: Record<FontFamily, { ascent: number; descent: number }> = {
  sans: { ascent: 1854 / 2048, descent: 434 / 2048 },
  serif: { ascent: 1825 / 2048, descent: 443 / 2048 },
  mono: { ascent: 1705 / 2048, descent: 615 / 2048 },
};

/** Distance from the top of a text box to the baseline of its line `i`. */
export function baselineOffset(family: FontFamily, size: number, lineHeight: number, i: number): number {
  const m = METRICS[family];
  const line = lineHeight * size;
  return i * line + (line - (m.ascent + m.descent) * size) / 2 + m.ascent * size;
}

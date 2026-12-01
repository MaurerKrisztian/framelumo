/**
 * One-click enhance: measures the picture (levels, spread, colour cast) on a small copy and picks
 * adjustments that a careful person would make: set the black and white points, centre the
 * exposure, add a little contrast where it's flat, open up shadows, pull back blown highlights,
 * neutralise a colour cast, and a touch of vibrance and clarity.
 */
import { ADJUST_DEFAULTS, type Adjust } from './doc';

const clamp = (v: number, lo: number, hi: number) => Math.round(Math.min(hi, Math.max(lo, v)));

export interface ImageStats {
  p01: number;
  p10: number;
  median: number;
  p90: number;
  p995: number;
  std: number;
  /** Mean of the mid-tones per channel (for the colour cast). */
  mean: [number, number, number];
  /** Share of pixels with colour (to skip white balance on black-and-white pictures). */
  colorful: number;
}

export function measure(data: Uint8ClampedArray): ImageStats {
  const hist = new Uint32Array(256);
  let n = 0;
  let sum = 0;
  let sum2 = 0;
  const mean = [0, 0, 0];
  let mid = 0;
  let colorful = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const l = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
    hist[l]++;
    n++;
    sum += l;
    sum2 += l * l;
    if (l > 40 && l < 215) {
      mean[0] += r;
      mean[1] += g;
      mean[2] += b;
      mid++;
    }
    if (Math.max(r, g, b) - Math.min(r, g, b) > 24) colorful++;
  }
  const at = (q: number) => {
    const target = q * n;
    let acc = 0;
    for (let i = 0; i < 256; i++) {
      acc += hist[i];
      if (acc >= target) return i / 255;
    }
    return 1;
  };
  const m = sum / Math.max(1, n);
  return {
    p01: at(0.01),
    p10: at(0.1),
    median: at(0.5),
    p90: at(0.9),
    p995: at(0.995),
    std: Math.sqrt(Math.max(0, sum2 / Math.max(1, n) - m * m)) / 255,
    mean: mid ? [mean[0] / mid / 255, mean[1] / mid / 255, mean[2] / mid / 255] : [0.5, 0.5, 0.5],
    colorful: colorful / Math.max(1, n),
  };
}

/** Adjustments that fix what `measure` found. */
export function autoAdjust(s: ImageStats): Adjust {
  const a: Adjust = { ...ADJUST_DEFAULTS };
  // Exposure: aim for a mid-tone median (50 units = one stop).
  a.exposure = clamp(Math.log2(0.46 / Math.max(0.02, s.median)) * 50 * 0.7, -45, 55);
  // Black and white points.
  a.blacks = clamp(-(s.p01 - 0.02) * 450, -35, 15);
  a.whites = clamp((0.97 - s.p995) * 260, -20, 35);
  // Flat pictures get contrast; already punchy ones are left alone.
  a.contrast = clamp((0.2 - s.std) * 220, -10, 30);
  // Open up shadows and recover highlights.
  a.shadows = clamp((0.16 - s.p10) * 160, 0, 35);
  a.highlights = clamp(-(s.p90 - 0.82) * 220, -40, 0);
  // Colour cast (only for colour pictures).
  if (s.colorful > 0.08) {
    const [r, g, b] = s.mean;
    // Gently: a blue sky or a green lawn also skews the average.
    a.temperature = clamp((b - r) * 90, -20, 20);
    a.tint = clamp((g - (r + b) / 2) * 90, -15, 15);
    a.vibrance = 18;
  }
  a.clarity = 10;
  a.sharpness = 15;
  return a;
}

/** Output sizes, named by their short side like video sizes are: 1080p is 1080 pixels wide at 9:16. */
export const OUTPUT_SIZES: Record<string, { label: string; short: number }> = {
  '1080': { label: '1080p', short: 1080 },
  '720': { label: '720p', short: 720 },
};

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/**
 * Output pixels for a shape: 9:16 at 1080p = 1080×1920, 1:1 = 1080×1080, 4:5 = 1080×1350 (the sizes
 * Shorts, Reels and Instagram use). Worked out from the ratio itself, not from the crop: that is in
 * whole source pixels (202.5 → 203 for 9:16 from 640×360), which would make 722×1280 out of 720×1280.
 */
export function outputDims(shape: { w: number; h: number }, short: number): { width: number; height: number } {
  const s = short / Math.min(shape.w, shape.h);
  return { width: even(shape.w * s), height: even(shape.h * s) };
}

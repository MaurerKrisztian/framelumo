export const OUTPUT_SIZES: Record<string, { label: string; long: number }> = {
  '1080': { label: '1080p', long: 1920 },
  '720': { label: '720p', long: 1280 },
};

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/** Output pixels for a crop, e.g. 9:16 at 1080p = 1080×1920. */
export function outputDims(cropW: number, cropH: number, long: number): { width: number; height: number } {
  const s = long / Math.max(cropW, cropH);
  return { width: even(cropW * s), height: even(cropH * s) };
}

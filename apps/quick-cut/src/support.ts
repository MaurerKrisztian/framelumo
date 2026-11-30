/** Returns human-readable names of required browser features that are missing. */
export function missingFeatures(): string[] {
  const out: string[] = [];
  if (typeof VideoDecoder === 'undefined') out.push('WebCodecs video decoding');
  else if (typeof VideoEncoder === 'undefined') out.push('WebCodecs video encoding');
  if (typeof AudioDecoder === 'undefined') out.push('WebCodecs audio');
  if (typeof indexedDB === 'undefined') out.push('IndexedDB');
  return out;
}

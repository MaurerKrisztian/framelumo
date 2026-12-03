/**
 * Musical keys: names, the Camelot wheel DJs use for harmonic mixing (8A → 8B, 7A or 9A sound good
 * together), and how well two keys fit.
 *
 * A key is a number: 0..11 are C major … B major, 12..23 are C minor … B minor.
 */

const NOTES = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
const MINOR_NOTES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'B♭', 'B'];

export const isMinor = (key: number): boolean => key >= 12;
export const tonic = (key: number): number => key % 12;

/** "A minor", "E♭ major". */
export function keyName(key: number | null): string {
  if (key === null || !(key >= 0 && key < 24)) return '';
  return isMinor(key) ? `${MINOR_NOTES[tonic(key)]} minor` : `${NOTES[tonic(key)]} major`;
}

/** Short name: "Am", "E♭". */
export function keyShort(key: number | null): string {
  if (key === null || !(key >= 0 && key < 24)) return '';
  return isMinor(key) ? `${MINOR_NOTES[tonic(key)]}m` : NOTES[tonic(key)];
}

/** Camelot number 1..12 and letter (A = minor, B = major). */
export function camelot(key: number): { n: number; minor: boolean } {
  const minor = isMinor(key);
  // A minor key shares its number with its relative major (three semitones up).
  const p = minor ? (tonic(key) + 3) % 12 : tonic(key);
  return { n: (((p * 7) % 12) + 7) % 12 + 1, minor };
}

/** "8A", "11B". */
export function camelotName(key: number | null): string {
  if (key === null || !(key >= 0 && key < 24)) return '';
  const c = camelot(key);
  return `${c.n}${c.minor ? 'A' : 'B'}`;
}

/** The key with a Camelot number and letter. */
export function fromCamelot(n: number, minor: boolean): number {
  for (let k = minor ? 12 : 0; k < (minor ? 24 : 12); k++) if (camelot(k).n === n) return k;
  return 0;
}

/**
 * How far apart two keys are for mixing: 0 = the same key, 1 = a neighbour on the wheel (one
 * step round, or the relative major/minor), 2 = two steps (still usable, e.g. an energy boost),
 * up to 6 for keys that clash.
 */
export function keyDistance(a: number | null, b: number | null): number {
  if (a === null || b === null) return 1.5;
  const ca = camelot(a);
  const cb = camelot(b);
  const ring = Math.min((ca.n - cb.n + 12) % 12, (cb.n - ca.n + 12) % 12);
  return ring + (ca.minor === cb.minor ? 0 : 1);
}

/** A short verdict for two keys in a row. */
export function keyMatch(a: number | null, b: number | null): 'same' | 'good' | 'ok' | 'clash' | null {
  if (a === null || b === null) return null;
  const d = keyDistance(a, b);
  return d === 0 ? 'same' : d === 1 ? 'good' : d === 2 ? 'ok' : 'clash';
}

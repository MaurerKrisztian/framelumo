/** Times for the editor: "1:23.456" clocks and ruler ticks. */

/** 83.456 → "1:23.456", 3725.5 → "1:02:05.500". `digits` = decimals of the seconds. */
export function formatClock(seconds: number, digits = 3): string {
  if (!isFinite(seconds) || seconds < 0) seconds = 0;
  const scale = 10 ** digits;
  const total = Math.round(seconds * scale);
  const frac = total % scale;
  const s = Math.floor(total / scale);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  const head = h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${m}:${pad(r)}`;
  return digits > 0 ? `${head}.${pad(frac, digits)}` : head;
}

/** Parses "1:23.5", "83.5", "1:02:05" into seconds; null when it isn't a time. */
export function parseClock(text: string): number | null {
  const t = text.trim().replace(',', '.');
  if (!t) return null;
  const parts = t.split(':');
  if (parts.length > 3 || parts.some((p) => !/^\d*(\.\d+)?$/.test(p) || p === '')) return null;
  let total = 0;
  for (const p of parts) total = total * 60 + Number(p);
  return isFinite(total) ? total : null;
}

/** A length for people: "0.25 s", "12.4 s", "3:05". */
export function formatLength(seconds: number): string {
  if (seconds < 1) return `${seconds.toFixed(2)} s`;
  if (seconds < 60) return `${seconds.toFixed(1)} s`;
  return formatClock(seconds, 0);
}

const STEPS = [0.0001, 0.0002, 0.0005, 0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200];

/** Ruler spacing: a major step at least `minSeconds` apart and the number of minor ticks in it. */
export function rulerStep(minSeconds: number): { major: number; minor: number } {
  const major = STEPS.find((s) => s >= minSeconds) ?? 7200;
  const divisions = [0.0002, 0.002, 0.02, 0.2, 2, 120].includes(major) ? 4 : major === 30 || major === 1800 ? 6 : 5;
  return { major, minor: major / divisions };
}

/** Label for a ruler tick, as short as the step allows. */
export function rulerLabel(t: number, step: number): string {
  const digits = step < 0.001 ? 4 : step < 0.01 ? 3 : step < 0.1 ? 2 : step < 1 ? 1 : 0;
  return formatClock(t, digits);
}

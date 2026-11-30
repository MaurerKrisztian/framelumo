/**
 * Human-friendly formatting of sizes, durations and bitrates.
 *
 * Sizes use decimal units (1 MB = 1,000,000 bytes) like macOS, browsers' upload limits and most
 * services. That is the conservative choice for size targets: 20 MB decimal is also under 20 MiB.
 */

export const MB = 1_000_000;

export function formatBytes(bytes: number, digits?: number): string {
  if (!isFinite(bytes) || bytes < 0) return '–';
  if (bytes < 1000) return `${Math.round(bytes)} B`;
  const units = ['kB', 'MB', 'GB', 'TB'];
  let v = bytes / 1000;
  let i = 0;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  const d = digits ?? (v < 10 ? 1 : 0);
  return `${v.toFixed(d)} ${units[i]}`;
}

/** 75 → "1:15", 3725 → "1:02:05". */
export function formatDuration(seconds: number): string {
  if (!isFinite(seconds) || seconds < 0) return '–:––';
  const s = Math.floor(seconds + 1e-6);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${m}:${pad(r)}`;
}

/** 75.25 → "1:15.25" (centiseconds), for precise editing of start/end times. */
export function formatTimePrecise(seconds: number): string {
  if (!isFinite(seconds) || seconds < 0) seconds = 0;
  const cs = Math.round(seconds * 100);
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  const r = cs % 100;
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${h > 0 ? `${h}:${pad(m)}` : m}:${pad(s)}.${pad(r)}`;
}

/** Parses "1:15", "1:15.5", "01:02:05,250", "75" or "75.5" into seconds; null when invalid. */
export function parseTime(text: string): number | null {
  const t = text.trim().replace(',', '.');
  if (!t) return null;
  const parts = t.split(':');
  if (parts.length > 3 || parts.some((p) => !/^\d+(\.\d+)?$/.test(p))) return null;
  let total = 0;
  for (const p of parts) total = total * 60 + Number(p);
  return isFinite(total) ? total : null;
}

/** 2_500_000 → "2.5 Mbps", 128_000 → "128 kbps". */
export function formatBitrate(bps: number): string {
  if (!isFinite(bps) || bps <= 0) return '–';
  if (bps >= 1_000_000) return `${(bps / 1_000_000).toFixed(bps >= 10_000_000 ? 0 : 1)} Mbps`;
  return `${Math.round(bps / 1000)} kbps`;
}

/** 29.97 → "29.97", 30 → "30", 23.976 → "23.98". */
export function formatFps(fps: number): string {
  if (!isFinite(fps) || fps <= 0) return '–';
  return Math.abs(fps - Math.round(fps)) < 0.01 ? String(Math.round(fps)) : fps.toFixed(2);
}

/** Removes characters that are not allowed in file names on common systems. */
export function safeFilename(name: string, fallback = 'file'): string {
  return (
    (name || fallback)
      .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^\.+/, '')
      .slice(0, 120) || fallback
  );
}

/** "My clip.final.mov" → "My clip.final". */
export function stripExtension(name: string): string {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(0, i) : name;
}

/** "My clip.MOV" → "mov" (lowercase, no dot); '' when there is none. */
export function extensionOf(name: string): string {
  const i = name.lastIndexOf('.');
  return i > 0 && i < name.length - 1 ? name.slice(i + 1).toLowerCase() : '';
}

/** Percentage change from `before` to `after`, e.g. 100 → 20 = -80. */
export function percentChange(before: number, after: number): number {
  if (!before) return 0;
  return ((after - before) / before) * 100;
}

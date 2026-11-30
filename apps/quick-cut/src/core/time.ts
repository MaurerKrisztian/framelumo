/** Time helpers. All times are in seconds. */

export const EPS = 1e-6;

export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

/** Round a time to the nearest frame boundary of the given fps. */
export function snapToFrame(t: number, fps: number): number {
  if (!fps || fps <= 0) return t;
  return Math.round(t * fps) / fps;
}

export function floorToFrame(t: number, fps: number): number {
  return Math.floor(t * fps + 1e-6) / fps;
}

function pad(n: number, w = 2): string {
  return String(Math.floor(n)).padStart(w, '0');
}

/** 1:02:03.45 / 02:03.45 */
export function formatTime(t: number, withFraction = true): string {
  if (!isFinite(t)) t = 0;
  const neg = t < 0;
  t = Math.abs(t);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = Math.floor(t % 60);
  const cs = Math.floor((t * 100) % 100);
  const base = h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
  return (neg ? '-' : '') + (withFraction ? `${base}.${pad(cs)}` : base);
}

/** Timecode with frames: 00:01:02:15 (or 01:02:15 without hours). */
export function formatTimecode(t: number, fps: number, withHours = true): string {
  if (!isFinite(t) || t < 0) t = 0;
  const totalFrames = Math.round(t * fps);
  const f = totalFrames % Math.round(fps);
  const totalSec = Math.floor(totalFrames / Math.round(fps));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (!withHours && h === 0) return `${pad(m)}:${pad(s)}:${pad(f)}`;
  return `${pad(h)}:${pad(m)}:${pad(s)}:${pad(f)}`;
}

/** Short human duration: 5s, 1m 05s, 1h 02m */
export function formatDuration(t: number): string {
  if (!isFinite(t) || t <= 0) return '0s';
  if (t < 10) return `${t.toFixed(1).replace(/\.0$/, '')}s`;
  if (t < 60) return `${Math.round(t)}s`;
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = Math.round(t % 60);
  if (h > 0) return `${h}h ${pad(m)}m`;
  return `${m}m ${pad(s)}s`;
}

/** Parse "1:02.5", "62.5", "00:01:02:12" (with fps) etc. Returns null when invalid. */
export function parseTime(input: string, fps = 30): number | null {
  const s = input.trim();
  if (!s) return null;
  if (/^-?\d+(\.\d+)?s?$/.test(s)) return parseFloat(s);
  const parts = s.split(':');
  if (parts.length < 2 || parts.length > 4) return null;
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !isFinite(n) || n < 0)) return null;
  if (parts.length === 4) {
    const [h, m, sec, f] = nums;
    return h * 3600 + m * 60 + sec + f / fps;
  }
  if (parts.length === 3) {
    const [h, m, sec] = nums;
    return h * 3600 + m * 60 + sec;
  }
  const [m, sec] = nums;
  return m * 60 + sec;
}

export function formatBytes(bytes: number): string {
  if (!isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const v = bytes / Math.pow(1024, i);
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

/**
 * Page ranges as people type them: "1-3, 5, 8-" (1-based). Also "odd", "even", "last", "all", and
 * "-3" (pages 1 to 3) or "8-" (page 8 to the end). Spaces, semicolons and en dashes are fine.
 */

/** Each comma-separated part as its own list of 0-based page indices; null when something is wrong. */
export function parseRangeGroups(text: string, count: number): number[][] | null {
  const parts = text
    .toLowerCase()
    .replace(/[–—]/g, '-')
    .split(/[,;]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (!parts.length) return null;
  const groups: number[][] = [];
  for (const part of parts) {
    const g = parsePart(part, count);
    if (!g) return null;
    groups.push(g);
  }
  return groups;
}

function parsePart(part: string, count: number): number[] | null {
  const all = Array.from({ length: count }, (_, i) => i);
  if (part === 'all') return all;
  if (part === 'odd') return all.filter((i) => i % 2 === 0);
  if (part === 'even') return all.filter((i) => i % 2 === 1);
  const num = (s: string): number | null => {
    s = s.trim();
    if (s === 'last' || s === 'end') return count;
    if (!/^\d+$/.test(s)) return null;
    return Number(s);
  };
  const m = /^(.*?)\s*-\s*(.*)$/.exec(part);
  if (!m) {
    const n = num(part);
    return n !== null && n >= 1 && n <= count ? [n - 1] : null;
  }
  const a = m[1] ? num(m[1]) : 1;
  const b = m[2] ? num(m[2]) : count;
  if (a === null || b === null || a < 1 || b < 1 || a > count || b > count) return null;
  const out: number[] = [];
  if (a <= b) for (let i = a; i <= b; i++) out.push(i - 1);
  else for (let i = a; i >= b; i--) out.push(i - 1);
  return out;
}

/** The pages a range text names, in order, without repeats; null when something is wrong. */
export function parseRanges(text: string, count: number): number[] | null {
  const groups = parseRangeGroups(text, count);
  if (!groups) return null;
  const seen = new Set<number>();
  const out: number[] = [];
  for (const i of groups.flat()) {
    if (!seen.has(i)) {
      seen.add(i);
      out.push(i);
    }
  }
  return out;
}

/** 0-based page indices as range text: [0, 1, 2, 4] → "1-3, 5". */
export function formatRanges(indices: Iterable<number>): string {
  const sorted = [...new Set(indices)].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const start = sorted[i];
    let end = start;
    while (i + 1 < sorted.length && sorted[i + 1] === end + 1) end = sorted[++i];
    parts.push(end > start ? `${start + 1}-${end + 1}` : `${start + 1}`);
  }
  return parts.join(', ');
}

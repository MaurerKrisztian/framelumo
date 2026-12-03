/**
 * Puts songs in an order that mixes well: neighbours close in tempo and in key (on the Camelot
 * wheel), with the tempo rising rather than falling. A greedy walk from the first song, then 2-opt
 * passes that reverse stretches of the order while that makes it smoother.
 */
import { keyDistance } from './keys';
import { tempoRatio } from './plan';

export type SortMode = 'smooth' | 'bpm-up' | 'bpm-down' | 'key' | 'title' | 'shuffle';

export interface SortItem {
  id: string;
  bpm: number | null;
  key: number | null;
  title: string;
}

/** How rough the step from a to b is (0 = perfect). */
export function stepCost(a: SortItem, b: SortItem): number {
  let cost = 0;
  if (a.bpm && b.bpm) {
    const { k } = tempoRatio(a.bpm, b.bpm);
    const d = Math.abs(Math.log(k));
    cost += 10 * d + (d > Math.log(1.12) ? 3 : 0);
    // Rising tempo builds energy; falling a little costs a little.
    if (k > 1) cost += 4 * d;
  } else if (a.bpm || b.bpm) cost += 1.5;
  cost += 0.6 * keyDistance(a.key, b.key);
  return cost;
}

/** Total roughness of an order. */
export function pathCost(order: SortItem[]): number {
  let c = 0;
  for (let i = 1; i < order.length; i++) c += stepCost(order[i - 1], order[i]);
  return c;
}

function smooth(items: SortItem[]): SortItem[] {
  const n = items.length;
  if (n < 3) return items;
  const C = new Float64Array(n * n);
  for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) if (a !== b) C[a * n + b] = stepCost(items[a], items[b]);
  // Greedy: always the easiest next song.
  const used = new Uint8Array(n);
  const order = [0];
  used[0] = 1;
  for (let s = 1; s < n; s++) {
    const last = order[s - 1];
    let best = -1;
    for (let b = 0; b < n; b++) if (!used[b] && (best < 0 || C[last * n + b] < C[last * n + best])) best = b;
    order.push(best);
    used[best] = 1;
  }
  // 2-opt: reverse order[i..j] while that lowers the cost. Costs are not symmetric, so the
  // reversed stretch is priced with prefix sums of the backward steps.
  const F = new Float64Array(n);
  const B = new Float64Array(n);
  for (let pass = 0; pass < 1000; pass++) {
    for (let t = 0; t < n - 1; t++) {
      F[t + 1] = F[t] + C[order[t] * n + order[t + 1]];
      B[t + 1] = B[t] + C[order[t + 1] * n + order[t]];
    }
    let found = false;
    for (let i = 1; i < n - 1 && !found; i++) {
      for (let j = i + 1; j < n; j++) {
        const tail = j + 1 < n;
        const before = C[order[i - 1] * n + order[i]] + (tail ? C[order[j] * n + order[j + 1]] : 0) + (F[j] - F[i]);
        const after = C[order[i - 1] * n + order[j]] + (tail ? C[order[i] * n + order[j + 1]] : 0) + (B[j] - B[i]);
        if (after < before - 1e-9) {
          for (let a = i, b = j; a < b; a++, b--) [order[a], order[b]] = [order[b], order[a]];
          found = true;
          break;
        }
      }
    }
    if (!found) break;
  }
  return order.map((i) => items[i]);
}

/** Tempo folded into 88–176 BPM, so half-tempo songs sort with their double-tempo friends. */
function folded(bpm: number | null): number {
  if (!bpm) return Infinity;
  let x = bpm;
  while (x < 88) x *= 2;
  while (x >= 176) x /= 2;
  return x;
}

/** A new order (track ids). 'smooth' keeps the first song where it is. */
export function sortTracks(items: SortItem[], mode: SortMode, random: () => number = Math.random): string[] {
  let out: SortItem[];
  switch (mode) {
    case 'smooth':
      out = smooth(items);
      break;
    case 'bpm-up':
      out = [...items].sort((a, b) => folded(a.bpm) - folded(b.bpm));
      break;
    case 'bpm-down':
      out = [...items].sort((a, b) => (folded(b.bpm) === Infinity ? -1 : folded(a.bpm) === Infinity ? 1 : folded(b.bpm) - folded(a.bpm)));
      break;
    case 'key':
      out = [...items].sort((a, b) => keyOrder(a.key) - keyOrder(b.key) || folded(a.bpm) - folded(b.bpm));
      break;
    case 'title':
      out = [...items].sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' }));
      break;
    case 'shuffle':
      out = [...items];
      for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [out[i], out[j]] = [out[j], out[i]];
      }
      break;
  }
  return out.map((x) => x.id);
}

/** Camelot order: 1A, 1B, 2A, 2B… (unknown keys last). */
function keyOrder(key: number | null): number {
  if (key === null) return 1000;
  const minor = key >= 12;
  const p = minor ? (key % 12 + 3) % 12 : key % 12;
  const n = (((p * 7) % 12) + 7) % 12 + 1;
  return n * 2 + (minor ? 0 : 1);
}

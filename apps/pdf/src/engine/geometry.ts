/** Shapes shared by the editor on screen and the PDF it saves (no PDF code, so the page can use them). */

interface Line {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  strokeWidth: number;
}

const n = (v: number) => Math.round(v * 100) / 100;

/** A smooth SVG path through a stroke's points (also how the editor draws it). */
export function inkPath(points: number[]): string {
  if (points.length < 2) return '';
  if (points.length < 6) {
    const [x, y] = points;
    const [x2, y2] = points.length >= 4 ? [points[2], points[3]] : [x + 0.01, y];
    return `M${n(x)} ${n(y)} L${n(x2)} ${n(y2)}`;
  }
  let d = `M${n(points[0])} ${n(points[1])}`;
  for (let i = 2; i < points.length - 2; i += 2) {
    const mx = (points[i] + points[i + 2]) / 2;
    const my = (points[i + 1] + points[i + 3]) / 2;
    d += ` Q${n(points[i])} ${n(points[i + 1])} ${n(mx)} ${n(my)}`;
  }
  d += ` L${n(points[points.length - 2])} ${n(points[points.length - 1])}`;
  return d;
}

/** The arrowhead of an arrow from (x1, y1) to (x2, y2), as an SVG path (also used on screen). */
export function arrowHead(o: Line): string {
  const len = Math.max(8, o.strokeWidth * 4);
  const a = Math.atan2(o.y2 - o.y1, o.x2 - o.x1);
  const p = (da: number) => `${n(o.x2 - len * Math.cos(a + da))} ${n(o.y2 - len * Math.sin(a + da))}`;
  return `M${p(-0.45)} L${n(o.x2)} ${n(o.y2)} L${p(0.45)} Z`;
}

/** Where an arrow's line stops, so its end doesn't poke through the head. */
export function arrowShaftEnd(o: Line): [number, number] {
  const len = Math.max(8, o.strokeWidth * 4) * 0.8;
  const a = Math.atan2(o.y2 - o.y1, o.x2 - o.x1);
  return [o.x2 - len * Math.cos(a), o.y2 - len * Math.sin(a)];
}

/** Page number labels ("Page 3 of 9", "iv"), shared by the preview and the PDF (no PDF code). */

export type NumberStyle = 'n' | 'page-n' | 'page-n-of' | 'n-of' | 'n-slash' | 'roman' | 'ROMAN' | 'dash';

export function toRoman(n: number): string {
  if (n <= 0 || n >= 4000) return String(n);
  const table: [number, string][] = [
    [1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'],
    [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i'],
  ];
  let out = '';
  for (const [v, s] of table) {
    while (n >= v) {
      out += s;
      n -= v;
    }
  }
  return out;
}

export function numberLabel(style: NumberStyle, n: number, total: number, word = 'Page', of = 'of'): string {
  switch (style) {
    case 'page-n':
      return `${word} ${n}`;
    case 'page-n-of':
      return `${word} ${n} ${of} ${total}`;
    case 'n-of':
      return `${n} ${of} ${total}`;
    case 'n-slash':
      return `${n} / ${total}`;
    case 'roman':
      return toRoman(n);
    case 'ROMAN':
      return toRoman(n).toUpperCase();
    case 'dash':
      return `- ${n} -`;
    default:
      return String(n);
  }
}

/**
 * Caption looks and the one function that draws them. The preview over the player and the burned-in
 * video both call `drawCaption`, so what you see is exactly what you get. The "Bold" look uses
 * Montserrat 900: apps that offer it import '@fontsource/montserrat/900.css'.
 */

export type CaptionStyleId = 'classic' | 'bold' | 'clean' | 'outline';
export type CaptionSize = 'small' | 'medium' | 'large';
export type CaptionPosition = 'bottom' | 'middle' | 'top';

export interface CaptionLook {
  style: CaptionStyleId;
  size: CaptionSize;
  position: CaptionPosition;
}

export const DEFAULT_LOOK: CaptionLook = { style: 'classic', size: 'medium', position: 'bottom' };

export const STYLES: { id: CaptionStyleId; name: string; hint: string }[] = [
  { id: 'classic', name: 'Classic', hint: 'White text on a dark box, easy to read anywhere' },
  { id: 'bold', name: 'Bold', hint: 'Big yellow capitals with a thick outline, for short videos' },
  { id: 'clean', name: 'Clean', hint: 'White text with a soft shadow' },
  { id: 'outline', name: 'Outline', hint: 'White text with a thin black outline, like TV subtitles' },
];

const SIZE_SCALE: Record<CaptionSize, number> = { small: 0.85, medium: 1, large: 1.22 };

interface Resolved {
  font: string;
  fontSize: number;
  uppercase: boolean;
  fill: string;
  stroke: { color: string; width: number } | null;
  shadow: { color: string; blur: number; y: number } | null;
  box: { color: string; padX: number; padY: number; radius: number } | null;
  lineHeight: number;
}

function resolve(look: CaptionLook, width: number, height: number): Resolved {
  const portrait = height > width * 1.1;
  // Size relative to the frame: the short side for landscape, a bit larger on tall videos.
  const base = (portrait ? width * 0.062 : Math.min(width, height) * 0.058) * SIZE_SCALE[look.size];
  const fontSize = Math.max(10, Math.round(base));
  switch (look.style) {
    case 'bold':
      return {
        font: `900 ${Math.round(fontSize * 1.08)}px Montserrat, 'Inter Variable', sans-serif`,
        fontSize: Math.round(fontSize * 1.08),
        uppercase: true,
        fill: '#ffe600',
        stroke: { color: '#000', width: fontSize * 0.2 },
        shadow: { color: 'rgba(0,0,0,0.55)', blur: fontSize * 0.25, y: fontSize * 0.08 },
        box: null,
        lineHeight: 1.12,
      };
    case 'clean':
      return {
        font: `700 ${fontSize}px 'Inter Variable', system-ui, sans-serif`,
        fontSize,
        uppercase: false,
        fill: '#ffffff',
        stroke: null,
        shadow: { color: 'rgba(0,0,0,0.85)', blur: fontSize * 0.35, y: fontSize * 0.06 },
        box: null,
        lineHeight: 1.22,
      };
    case 'outline':
      return {
        font: `600 ${fontSize}px 'Inter Variable', system-ui, sans-serif`,
        fontSize,
        uppercase: false,
        fill: '#ffffff',
        stroke: { color: '#000', width: Math.max(2, fontSize * 0.11) },
        shadow: null,
        box: null,
        lineHeight: 1.22,
      };
    default:
      return {
        font: `650 ${fontSize}px 'Inter Variable', system-ui, sans-serif`,
        fontSize,
        uppercase: false,
        fill: '#ffffff',
        stroke: null,
        shadow: null,
        box: { color: 'rgba(0,0,0,0.68)', padX: fontSize * 0.42, padY: fontSize * 0.16, radius: fontSize * 0.22 },
        lineHeight: 1.3,
      };
  }
}

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Splits text into lines that fit `maxWidth`, keeping the author's own line breaks. */
function layoutLines(ctx: Ctx, text: string, maxWidth: number): string[] {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    const words = para.split(/\s+/).filter(Boolean);
    let line = '';
    for (const w of words) {
      const next = line ? `${line} ${w}` : w;
      if (line && ctx.measureText(next).width > maxWidth) {
        out.push(line);
        line = w;
      } else line = next;
    }
    if (line) out.push(line);
  }
  return out;
}

/** Draws `text` as a caption onto a frame of `width` × `height` pixels. */
export function drawCaption(ctx: Ctx, text: string, width: number, height: number, look: CaptionLook): void {
  const trimmed = text.trim();
  if (!trimmed) return;
  const r = resolve(look, width, height);
  const content = r.uppercase ? trimmed.toUpperCase() : trimmed;
  ctx.save();
  ctx.font = r.font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;
  const lines = layoutLines(ctx, content, width * 0.86);
  const lh = r.fontSize * r.lineHeight;
  const blockH = lh * lines.length;
  const portrait = height > width * 1.1;
  const margin = height * (portrait ? 0.2 : 0.075);
  const centerY =
    look.position === 'top' ? margin + blockH / 2 : look.position === 'middle' ? height * (portrait ? 0.62 : 0.5) : height - margin - blockH / 2;
  const x = width / 2;
  lines.forEach((line, i) => {
    const y = centerY - blockH / 2 + lh * (i + 0.5);
    if (r.box) {
      const w = ctx.measureText(line).width + r.box.padX * 2;
      const h = lh - 2 + r.box.padY;
      ctx.fillStyle = r.box.color;
      ctx.beginPath();
      ctx.roundRect(x - w / 2, y - h / 2, w, h, r.box.radius);
      ctx.fill();
    }
    if (r.shadow) {
      ctx.shadowColor = r.shadow.color;
      ctx.shadowBlur = r.shadow.blur;
      ctx.shadowOffsetY = r.shadow.y;
    }
    if (r.stroke) {
      ctx.strokeStyle = r.stroke.color;
      ctx.lineWidth = r.stroke.width;
      ctx.strokeText(line, x, y);
      ctx.shadowColor = 'transparent';
    }
    ctx.fillStyle = r.fill;
    ctx.fillText(line, x, y);
    ctx.shadowColor = 'transparent';
  });
  ctx.restore();
}

/** Waits until the fonts a look needs are loaded, so the first frames don't use a fallback font. */
export async function loadLookFonts(look: CaptionLook): Promise<void> {
  if (typeof document === 'undefined' || !document.fonts) return;
  const family = look.style === 'bold' ? '900 40px Montserrat' : "700 40px 'Inter Variable'";
  try {
    await document.fonts.load(family, 'ÁBCabc');
  } catch {
    /* draw with a fallback font */
  }
}

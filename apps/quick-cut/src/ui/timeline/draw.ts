/**
 * Canvas rendering for the timeline: lane backgrounds, clip bodies, filmstrip thumbnails and
 * waveforms. Only the visible viewport is drawn, so cost doesn't grow with project length.
 */
import { clipEnd } from '../../core/timeline';
import type { Clip, ID, Project, Track } from '../../core/types';
import { media } from '../../media/media-manager';
import { peakRange, previews } from '../../media/previews';

/** Track header width (narrower on phones). */
export const HEADER_W = typeof window !== 'undefined' && window.innerWidth <= 640 ? 112 : 172;
export const RULER_H = 28;
export const NEW_TRACK_H = 46;

export interface RowLayout {
  track: Track;
  /** y offset from the top of the tracks area (below the ruler). */
  y: number;
  h: number;
}

export function computeRows(tracks: Track[]): { rows: RowLayout[]; total: number } {
  let y = 0;
  const rows = tracks.map((track) => {
    const r = { track, y, h: track.height };
    y += track.height;
    return r;
  });
  return { rows, total: y };
}

export interface Ghost {
  /** Clip id → [timeline start, row index] while dragging. */
  pos: Map<ID, { start: number; row: number }>;
}

export interface DrawState {
  project: Project;
  pps: number;
  scrollLeft: number;
  scrollTop: number;
  width: number;
  height: number;
  dpr: number;
  rows: RowLayout[];
  ghost: Ghost | null;
}

const COLORS: Record<string, [string, string]> = {
  video: ['#3a4b8c', '#2b386b'],
  audio: ['#1f6e57', '#174f40'],
  image: ['#61449a', '#4a3378'],
  text: ['#97416f', '#743255'],
  color: ['#4b5563', '#374151'],
};

const THUMB_LEVELS = [1 / 30, 0.1, 0.25, 0.5, 1, 2, 4, 8, 15, 30, 60, 120, 300, 600, 1200];

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export function drawLanes(ctx: CanvasRenderingContext2D, s: DrawState) {
  const { width, height, dpr, pps, scrollLeft, scrollTop } = s;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = '#0f1116';
  ctx.fillRect(0, 0, width, height);

  const t0 = scrollLeft / pps;
  const t1 = (scrollLeft + width) / pps;

  // Lanes
  s.rows.forEach((row, i) => {
    const y = row.y - scrollTop;
    if (y > height || y + row.h < 0) return;
    ctx.fillStyle = row.track.magnetic ? '#151a26' : i % 2 ? '#111319' : '#13151c';
    ctx.fillRect(0, y, width, row.h);
    ctx.fillStyle = '#191c24';
    ctx.fillRect(0, y + row.h - 1, width, 1);
  });

  // Second-based grid lines for orientation.
  const step = gridStep(pps);
  ctx.fillStyle = 'rgba(255,255,255,0.025)';
  for (let t = Math.floor(t0 / step) * step; t < t1; t += step) {
    const x = Math.round(t * pps - scrollLeft);
    ctx.fillRect(x, 0, 1, height);
  }

  const thumbRequests = new Map<ID, { times: Set<number>; keyOnly: boolean; height: number }>();

  // Clips
  const rowIndex = new Map(s.rows.map((r, i) => [r.track.id, i]));
  for (const id in s.project.clips) {
    const c = s.project.clips[id];
    let start = c.start;
    let ri = rowIndex.get(c.trackId);
    const g = s.ghost?.pos.get(id);
    if (g) {
      start = g.start;
      ri = g.row;
    }
    if (ri === undefined) continue;
    const row = s.rows[ri];
    const end = start + c.duration;
    if (end < t0 || start > t1) continue;
    const y = row.y - scrollTop + 3;
    const h = row.h - 6;
    if (y > height || y + h < 0) continue;
    const x = start * pps - scrollLeft;
    const w = Math.max(2, c.duration * pps);
    drawClip(ctx, s, c, x, y, w, h, row.track, thumbRequests, !!g);
  }

  for (const [assetId, req] of thumbRequests) {
    previews.requestThumbs(assetId, [...req.times], req.keyOnly, req.height);
  }
}

function gridStep(pps: number): number {
  const steps = [0.1, 0.5, 1, 5, 10, 30, 60, 300, 600, 1800, 3600];
  for (const st of steps) if (st * pps >= 60) return st;
  return 3600;
}

function drawClip(
  ctx: CanvasRenderingContext2D,
  s: DrawState,
  c: Clip,
  x: number,
  y: number,
  w: number,
  h: number,
  track: Track,
  thumbRequests: Map<ID, { times: Set<number>; keyOnly: boolean; height: number }>,
  ghost: boolean,
) {
  const [c1, c2] = COLORS[c.type] ?? COLORS.video;
  ctx.save();
  if (ghost) ctx.globalAlpha = 0.8;
  if (track.hidden && c.type !== 'audio') ctx.globalAlpha *= 0.45;
  if (track.muted && c.type === 'audio') ctx.globalAlpha *= 0.45;
  roundRect(ctx, x, y, w, h, 6);
  const grad = ctx.createLinearGradient(0, y, 0, y + h);
  grad.addColorStop(0, c1);
  grad.addColorStop(1, c2);
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.clip();

  const asset = c.assetId ? s.project.assets[c.assetId] : undefined;
  const visL = Math.max(x, 0);
  const visR = Math.min(x + w, s.width);

  if (c.type === 'color') {
    ctx.fillStyle = c.color;
    ctx.fillRect(x, y + 18, w, h - 18);
  } else if (c.type === 'text') {
    ctx.fillStyle = 'rgba(255,255,255,0.8)';
    ctx.font = '600 11px "Inter Variable", system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    const label = (c.text || '').replace(/\n/g, ' ');
    ctx.fillText(label.slice(0, 200), Math.max(x, 0) + 8, y + 18 + (h - 18) / 2);
  } else if (c.type === 'image' && asset) {
    const bmp = media.get(asset.id)?.image;
    if (bmp) {
      const th = h - 18;
      const tw = Math.max(8, th * (bmp.width / Math.max(1, bmp.height)));
      for (let tx = x + Math.floor((visL - x) / tw) * tw; tx < visR; tx += tw) {
        drawCover(ctx, bmp, tx, y + 18, tw, th);
      }
    }
  } else if ((c.type === 'video' || c.type === 'audio') && asset) {
    const ra = media.get(asset.id);
    const missing = !ra || ra.status !== 'ready';
    if (missing) {
      ctx.fillStyle = 'rgba(245, 158, 11, 0.18)';
      ctx.fillRect(x, y, w, h);
    }
    const audioH = c.type === 'audio' ? h - 18 : asset.hasAudio && !c.muted ? Math.max(12, Math.round(h * 0.32)) : 0;
    const filmH = c.type === 'video' ? h - audioH : 0;
    if (filmH > 8 && !missing && asset.hasVideo) {
      drawFilmstrip(ctx, s, c, asset.id, asset.width / Math.max(1, asset.height), x, y, w, filmH, visL, visR, thumbRequests);
    }
    if (audioH > 6 && !missing) {
      const ay = y + h - audioH;
      if (c.type === 'video') {
        ctx.fillStyle = 'rgba(8, 30, 24, 0.85)';
        ctx.fillRect(x, ay, w, audioH);
      }
      drawWaveform(ctx, s, c, asset.id, x, ay, audioH, visL, visR);
      drawFades(ctx, s, c, x, ay, w, audioH);
    }
  }
  ctx.restore();
}

function drawCover(ctx: CanvasRenderingContext2D, img: CanvasImageSource & { width: number; height: number }, x: number, y: number, w: number, h: number) {
  const ir = img.width / Math.max(1, img.height);
  const r = w / Math.max(1, h);
  let sw = img.width;
  let sh = img.height;
  let sx = 0;
  let sy = 0;
  if (ir > r) {
    sw = img.height * r;
    sx = (img.width - sw) / 2;
  } else {
    sh = img.width / r;
    sy = (img.height - sh) / 2;
  }
  ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
}

function drawFilmstrip(
  ctx: CanvasRenderingContext2D,
  s: DrawState,
  c: Clip,
  assetId: ID,
  aspect: number,
  x: number,
  y: number,
  w: number,
  h: number,
  visL: number,
  visR: number,
  thumbRequests: Map<ID, { times: Set<number>; keyOnly: boolean; height: number }>,
) {
  const tileW = Math.max(16, Math.min(240, h * (isFinite(aspect) && aspect > 0 ? aspect : 16 / 9)));
  const srcPerTile = (tileW / s.pps) * c.speed;
  const q = THUMB_LEVELS.find((l) => l >= srcPerTile * 0.85) ?? THUMB_LEVELS[THUMB_LEVELS.length - 1];
  const keyOnly = q >= 1.5;
  const reqH = [48, 72, 96, 144].find((v) => v >= h * s.dpr) ?? 144;
  const assetDur = s.project.assets[assetId]?.duration ?? Infinity;
  let req = thumbRequests.get(assetId);
  if (!req) {
    req = { times: new Set(), keyOnly, height: reqH };
    thumbRequests.set(assetId, req);
  }
  const firstTile = Math.floor((visL - x) / tileW);
  for (let k = Math.max(0, firstTile); ; k++) {
    const tx = x + k * tileW;
    if (tx >= visR || tx >= x + w) break;
    const local = (k * tileW + tileW / 2) / s.pps;
    const src = Math.min(assetDur - 0.05, Math.max(0, c.in + local * c.speed));
    const tq = Math.max(0, Math.floor(src / q) * q);
    const key = Number(tq.toFixed(4));
    const bmp = previews.getThumb(assetId, key) ?? previews.getNearestThumb(assetId, key);
    if (!previews.getThumb(assetId, key)) req.times.add(key);
    if (bmp) drawCover(ctx, bmp, tx, y, tileW + 0.5, h);
    else {
      ctx.fillStyle = 'rgba(0,0,0,0.15)';
      ctx.fillRect(tx, y, tileW - 1, h);
    }
  }
  // Subtle separation lines between tiles look like a film strip.
  ctx.fillStyle = 'rgba(0,0,0,0.25)';
  for (let k = Math.max(1, firstTile); ; k++) {
    const tx = x + k * tileW;
    if (tx >= visR || tx >= x + w) break;
    ctx.fillRect(Math.round(tx), y, 1, h);
  }
}

function drawWaveform(ctx: CanvasRenderingContext2D, s: DrawState, c: Clip, assetId: ID, x: number, y: number, h: number, visL: number, visR: number) {
  const peaks = previews.getPeaks(assetId);
  if (!peaks) {
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    ctx.fillRect(visL, y + h / 2, visR - visL, 1);
    return;
  }
  const mid = y + h / 2;
  const half = h / 2 - 1;
  const gain = Math.min(3, c.volume);
  const srcPerPx = c.speed / s.pps;
  const filledUntil = peaks.filled / peaks.rate;
  const x0 = Math.max(Math.floor(visL), Math.floor(x));
  const x1 = Math.min(Math.ceil(visR), Math.ceil(x + c.duration * s.pps));
  if (x1 <= x0) return;
  ctx.fillStyle = c.type === 'audio' ? 'rgba(170, 255, 214, 0.75)' : 'rgba(120, 230, 180, 0.7)';
  ctx.beginPath();
  const tops: number[] = [];
  const bots: number[] = [];
  for (let px = x0; px < x1; px++) {
    const src = c.in + ((px - x) / s.pps) * c.speed;
    if (src > filledUntil) {
      tops.push(mid);
      bots.push(mid);
      continue;
    }
    const [mn, mx] = peakRange(peaks, src, src + srcPerPx);
    const a = Math.min(1, mx * gain);
    const b = Math.max(-1, mn * gain);
    tops.push(mid - Math.max(0.5, a * half));
    bots.push(mid - Math.min(-0.5, b * half));
  }
  ctx.moveTo(x0, tops[0]);
  for (let i = 1; i < tops.length; i++) ctx.lineTo(x0 + i, tops[i]);
  for (let i = bots.length - 1; i >= 0; i--) ctx.lineTo(x0 + i, bots[i]);
  ctx.closePath();
  ctx.fill();
  if (!peaks.done) {
    const fx = x + ((filledUntil - c.in) / c.speed) * s.pps;
    if (fx < x1) {
      ctx.fillStyle = 'rgba(255,255,255,0.06)';
      ctx.fillRect(Math.max(fx, x0), mid, x1 - Math.max(fx, x0), 1);
    }
  }
}

function drawFades(ctx: CanvasRenderingContext2D, s: DrawState, c: Clip, x: number, y: number, w: number, h: number) {
  ctx.fillStyle = 'rgba(0,0,0,0.45)';
  if (c.fadeIn > 0) {
    const fw = c.fadeIn * s.pps;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + fw, y);
    ctx.lineTo(x, y + h);
    ctx.closePath();
    ctx.fill();
  }
  if (c.fadeOut > 0) {
    const fw = c.fadeOut * s.pps;
    ctx.beginPath();
    ctx.moveTo(x + w, y);
    ctx.lineTo(x + w - fw, y);
    ctx.lineTo(x + w, y + h);
    ctx.closePath();
    ctx.fill();
  }
}

// ---------------------------------------------------------------------------
// Ruler
// ---------------------------------------------------------------------------

export function rulerStep(pps: number, fps: number): { major: number; minor: number } {
  const majors = [1 / fps, 2 / fps, 5 / fps, 10 / fps, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200];
  for (const m of majors) {
    if (m * pps >= 72) {
      let minor = m / 5;
      if (m === 15 || m === 30 || m === 900 || m === 1800) minor = m / 3;
      if (m === 60 || m === 120 || m === 3600) minor = m / 4;
      if (m < 0.5) minor = 1 / fps;
      return { major: m, minor };
    }
  }
  return { major: 7200, minor: 1800 };
}

function rulerLabel(t: number, major: number, fps: number): string {
  if (major < 0.5) {
    const sec = Math.floor(t + 1e-6);
    const f = Math.round((t - sec) * fps);
    return f === 0 ? fmtClock(sec) : `${f}f`;
  }
  return fmtClock(t);
}

function fmtClock(t: number): string {
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = Math.floor(t % 60 + 1e-6);
  const ss = String(s).padStart(2, '0');
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${ss}`;
  return `${m}:${ss}`;
}

export function drawRuler(ctx: CanvasRenderingContext2D, width: number, height: number, dpr: number, pps: number, scrollLeft: number, fps: number) {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = '#14161d';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#262a35';
  ctx.fillRect(0, height - 1, width, 1);
  const { major, minor } = rulerStep(pps, fps);
  const t0 = scrollLeft / pps;
  const t1 = (scrollLeft + width) / pps;
  ctx.fillStyle = '#3a4050';
  for (let t = Math.floor(t0 / minor) * minor; t < t1; t += minor) {
    const x = Math.round(t * pps - scrollLeft) + 0.5;
    ctx.fillRect(x, height - 7, 1, 6);
  }
  ctx.fillStyle = '#6c7385';
  ctx.font = '500 10px "JetBrains Mono", ui-monospace, monospace';
  ctx.textBaseline = 'top';
  for (let t = Math.floor(t0 / major) * major; t < t1 + major; t += major) {
    const x = Math.round(t * pps - scrollLeft) + 0.5;
    ctx.fillRect(x, height - 13, 1, 12);
    ctx.fillText(rulerLabel(Math.max(0, t), major, fps), x + 4, 5);
  }
}

/** Timeline coordinates helper. */
export function clipRectX(c: Clip, pps: number): { left: number; width: number } {
  return { left: c.start * pps, width: Math.max(2, (clipEnd(c) - c.start) * pps) };
}

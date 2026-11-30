import {
  ArrowLeftRight,
  AudioLines,
  Copy,
  Eye,
  EyeOff,
  Film,
  Image as ImageIcon,
  Lock,
  Magnet,
  Plus,
  Scissors,
  Sparkles,
  Trash2,
  Type,
  Unlock,
  Volume2,
  VolumeX,
  Zap,
} from 'lucide-react';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createClip } from '../../core/defaults';
import { hasKeyframes } from '../../core/keyframes';
import {
  adjacentBefore,
  addTrack,
  clipEnd,
  editPoints,
  getTrack,
  moveClips,
  projectDuration,
  removeTrack,
  setClipSpeed,
  trackClips,
  trimClip,
} from '../../core/timeline';
import type { Clip, ID, Track } from '../../core/types';
import { previews } from '../../media/previews';
import { engine } from '../../playback/engine';
import {
  addAssetToTimeline,
  closeGap,
  copySelection,
  deleteSelection,
  detachAudioOfSelection,
  duplicateSelection,
  importFiles,
  paste,
  setTimelineViewportWidth,
  splitAtPlayhead,
} from '../../state/actions';
import { editClip } from '../../state/props';
import { useEditor, usePlayhead } from '../../state/store';
import { cls } from '../common/controls';
import { openContextMenu, type MenuItem } from '../common/menu';
import { computeRows, drawLanes, drawRuler, HEADER_W, NEW_TRACK_H, RULER_H, type Ghost, type RowLayout } from './draw';

/** Returns a function with a stable identity that always calls the latest `fn`. */
function useStableCallback<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const ref = useRef(fn);
  ref.current = fn;
  return useCallback((...args: A) => ref.current(...args), []);
}

/** Asset currently dragged from the media library (dataTransfer can't be read during dragover). */
export const mediaDrag: { assetId: ID | null } = { assetId: null };

type DragState =
  | {
      kind: 'move';
      ids: ID[];
      anchorId: ID;
      startX: number;
      startY: number;
      grabOffset: number;
      origStart: Map<ID, number>;
      origRow: Map<ID, number>;
      delta: number;
      rowOffset: number;
      newTrack: boolean;
      moved: boolean;
      additive: boolean;
    }
  | { kind: 'trim'; id: ID; edge: 'start' | 'end'; startX: number; moved: boolean }
  | { kind: 'fade'; id: ID; edge: 'in' | 'out' }
  | { kind: 'volume'; id: ID; startY: number; startVol: number; areaH: number }
  | { kind: 'marquee'; x0: number; y0: number; x1: number; y1: number; base: ID[]; moved: boolean }
  | { kind: 'scrub'; wasPlaying: boolean }
  | { kind: 'range'; anchor: number };

const SNAP_PX = 8;

/** Distance (px) between the volume line's 0%/200% positions and the waveform area's edges. */
const VOL_INSET = 6;

/** Which part of a clip a pointer-down landed on. */
type ClipTarget = 'body' | 'start' | 'end' | 'fade-in' | 'fade-out' | 'volume';

export function Timeline() {
  const project = useEditor((s) => s.project);
  const pps = useEditor((s) => s.pps);
  const selection = useEditor((s) => s.selection);
  const range = useEditor((s) => s.range);
  const snapping = useEditor((s) => s.snapping);
  const bodyRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rulerRef = useRef<HTMLCanvasElement>(null);
  const [view, setView] = useState({ w: 800, h: 240, scrollLeft: 0, scrollTop: 0 });
  const viewRef = useRef(view);
  viewRef.current = view;
  const dragRef = useRef<DragState | null>(null);
  const [drag, setDrag] = useState<DragState | null>(null);
  const [snapLine, setSnapLine] = useState<number | null>(null);
  const [insertMark, setInsertMark] = useState<{ row: number; t: number } | null>(null);
  const [dropGhost, setDropGhost] = useState<{ row: number | 'new'; t: number; dur: number } | null>(null);
  const pendingScroll = useRef<number | null>(null);

  const { rows, total: tracksH } = useMemo(() => computeRows(project.tracks), [project.tracks]);
  const duration = projectDuration(project);
  const contentW = Math.max(view.w - HEADER_W, (duration + Math.max(20, duration * 0.25)) * pps);
  const contentH = RULER_H + tracksH + NEW_TRACK_H;
  const selSet = useMemo(() => new Set(selection), [selection]);

  // ---------------------------------------------------------------- sizing
  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      setView((v) => ({ ...v, w: r.width, h: r.height }));
      setTimelineViewportWidth(r.width - HEADER_W);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Keep the time under the cursor fixed while zooming.
  useLayoutEffect(() => {
    if (pendingScroll.current !== null && scrollRef.current) {
      scrollRef.current.scrollLeft = Math.max(0, pendingScroll.current);
      pendingScroll.current = null;
    }
  }, [pps]);

  useEffect(() => {
    const onScrollTo = (e: Event) => {
      const t = (e as CustomEvent<number>).detail;
      if (scrollRef.current) scrollRef.current.scrollLeft = Math.max(0, t * useEditor.getState().pps - 40);
    };
    window.addEventListener('qc:scroll-to', onScrollTo);
    return () => window.removeEventListener('qc:scroll-to', onScrollTo);
  }, []);

  // ---------------------------------------------------------------- drawing
  const ghost: Ghost | null = useMemo(() => {
    if (!drag || drag.kind !== 'move' || !drag.moved) return null;
    const pos = new Map<ID, { start: number; row: number }>();
    for (const id of drag.ids) {
      const r = drag.origRow.get(id)!;
      const target = drag.newTrack ? r : clampRowSameKind(rows, r, drag.rowOffset);
      pos.set(id, { start: Math.max(0, drag.origStart.get(id)! + drag.delta), row: target });
    }
    return { pos };
  }, [drag, rows]);

  const draw = useCallback(() => {
    const c = canvasRef.current;
    const rc = rulerRef.current;
    const v = viewRef.current;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, v.w - HEADER_W);
    const h = Math.max(1, v.h - RULER_H);
    const p = useEditor.getState().project;
    const pp = useEditor.getState().pps;
    if (c) {
      if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
        c.width = Math.round(w * dpr);
        c.height = Math.round(h * dpr);
        c.style.width = `${w}px`;
        c.style.height = `${h}px`;
      }
      const ctx = c.getContext('2d')!;
      drawLanes(ctx, { project: p, pps: pp, scrollLeft: v.scrollLeft, scrollTop: v.scrollTop, width: w, height: h, dpr, rows: computeRows(p.tracks).rows, ghost: ghostRef.current });
    }
    if (rc) {
      if (rc.width !== Math.round(w * dpr) || rc.height !== Math.round(RULER_H * dpr)) {
        rc.width = Math.round(w * dpr);
        rc.height = Math.round(RULER_H * dpr);
        rc.style.width = `${w}px`;
        rc.style.height = `${RULER_H}px`;
      }
      drawRuler(rc.getContext('2d')!, w, RULER_H, dpr, pp, v.scrollLeft, p.fps || 30);
    }
  }, []);
  const ghostRef = useRef<Ghost | null>(null);
  ghostRef.current = ghost;

  const rafRef = useRef(0);
  const scheduleDraw = useCallback(() => {
    if (rafRef.current) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0;
      draw();
    });
  }, [draw]);

  useEffect(() => {
    scheduleDraw();
  }, [project, pps, view, ghost, scheduleDraw]);
  useEffect(() => previews.subscribe(scheduleDraw), [scheduleDraw]);

  // ---------------------------------------------------------------- playhead
  const playheadRef = useRef<HTMLDivElement>(null);
  const playheadHeadRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const update = () => {
      const t = useEditor.getState().previewTime ?? usePlayhead.getState().time;
      const x = HEADER_W + t * useEditor.getState().pps;
      if (playheadRef.current) playheadRef.current.style.transform = `translateX(${x}px)`;
      if (playheadHeadRef.current) playheadHeadRef.current.style.transform = `translateX(${x}px)`;
      // Follow the playhead while playing.
      const st = usePlayhead.getState();
      const sc = scrollRef.current;
      if (st.playing && sc && !dragRef.current) {
        const px = t * useEditor.getState().pps;
        const vw = sc.clientWidth - HEADER_W;
        if (px > sc.scrollLeft + vw - 30 || px < sc.scrollLeft) sc.scrollLeft = Math.max(0, px - vw * 0.1);
      }
    };
    update();
    const u1 = usePlayhead.subscribe(update);
    const u2 = useEditor.subscribe((s, prev) => {
      if (s.pps !== prev.pps || s.previewTime !== prev.previewTime) update();
    });
    return () => {
      u1();
      u2();
    };
  }, []);

  // ---------------------------------------------------------------- helpers
  const pointToContent = useCallback((clientX: number, clientY: number) => {
    const sc = scrollRef.current!;
    const r = sc.getBoundingClientRect();
    return { x: clientX - r.left + sc.scrollLeft - HEADER_W, y: clientY - r.top + sc.scrollTop - RULER_H };
  }, []);

  const rowAtY = useCallback(
    (y: number): number | 'new' | null => {
      if (y < 0) return null;
      for (let i = 0; i < rows.length; i++) if (y >= rows[i].y && y < rows[i].y + rows[i].h) return i;
      return 'new';
    },
    [rows],
  );

  const snapPoints = useCallback(
    (exclude: Set<ID>) => {
      const p = useEditor.getState().project;
      const pts = editPoints(p, exclude);
      pts.push(usePlayhead.getState().time);
      for (const m of p.markers) pts.push(m.time);
      const r = useEditor.getState().range;
      if (r) pts.push(r.start, r.end);
      return pts;
    },
    [],
  );

  const snapTime = useCallback(
    (t: number, exclude: Set<ID>, enabled: boolean): { t: number; snapped: number | null } => {
      if (!enabled) return { t, snapped: null };
      const th = SNAP_PX / useEditor.getState().pps;
      let best: number | null = null;
      let bd = th;
      for (const pt of snapPoints(exclude)) {
        const d = Math.abs(pt - t);
        if (d < bd) {
          bd = d;
          best = pt;
        }
      }
      return best !== null ? { t: best, snapped: best } : { t, snapped: null };
    },
    [snapPoints],
  );

  // ---------------------------------------------------------------- wheel
  useEffect(() => {
    const sc = scrollRef.current;
    if (!sc) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const r = sc.getBoundingClientRect();
        const px = e.clientX - r.left - HEADER_W;
        const st = useEditor.getState();
        const t = (sc.scrollLeft + px) / st.pps;
        const factor = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0022));
        const next = Math.max(0.5, Math.min(1200, st.pps * factor));
        pendingScroll.current = t * next - px;
        st.setPps(next);
        return;
      }
      if (e.shiftKey) return; // native: horizontal on most platforms
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        // Plain wheel scrolls the timeline horizontally (like most NLEs).
        e.preventDefault();
        sc.scrollLeft += e.deltaY * (e.deltaMode === 1 ? 30 : 1);
      }
    };
    sc.addEventListener('wheel', onWheel, { passive: false });
    return () => sc.removeEventListener('wheel', onWheel);
  }, []);

  // ---------------------------------------------------------------- pointer handling
  const setDragBoth = (d: DragState | null) => {
    dragRef.current = d;
    setDrag(d ? { ...d } : null);
  };

  const onClipPointerDown = useStableCallback((e: React.PointerEvent, clip: Clip, target: ClipTarget, areaH?: number) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const track = getTrack(useEditor.getState().project, clip.trackId);
    const st = useEditor.getState();
    if (target === 'volume') {
      if (track?.locked) return;
      st.setSelection([clip.id]);
      st.beginTx();
      setDragBoth({ kind: 'volume', id: clip.id, startY: e.clientY, startVol: clip.volume, areaH: areaH ?? 30 });
    } else if (target === 'start' || target === 'end') {
      if (track?.locked) return;
      st.setSelection([clip.id]);
      st.beginTx();
      if (engine.isPlaying) engine.pause();
      setDragBoth({ kind: 'trim', id: clip.id, edge: target, startX: e.clientX, moved: false });
      st.set({ previewTime: target === 'start' ? clip.start : clipEnd(clip) - 1 / (st.project.fps || 30) });
    } else if (target === 'fade-in' || target === 'fade-out') {
      st.beginTx();
      setDragBoth({ kind: 'fade', id: clip.id, edge: target === 'fade-in' ? 'in' : 'out' });
    } else {
      const additive = e.shiftKey || e.ctrlKey || e.metaKey;
      let ids = st.selection;
      if (additive) {
        ids = ids.includes(clip.id) ? ids.filter((x) => x !== clip.id) : [...ids, clip.id];
        st.setSelection(ids);
      } else if (!ids.includes(clip.id)) {
        ids = [clip.id];
        st.setSelection(ids);
      }
      if (!ids.includes(clip.id)) return;
      if (track?.locked) return;
      const rowIdx = new Map(rows.map((r, i) => [r.track.id, i]));
      const origStart = new Map<ID, number>();
      const origRow = new Map<ID, number>();
      for (const id of ids) {
        const c = st.project.clips[id];
        if (!c) continue;
        origStart.set(id, c.start);
        origRow.set(id, rowIdx.get(c.trackId) ?? 0);
      }
      const pt = pointToContent(e.clientX, e.clientY);
      setDragBoth({
        kind: 'move',
        ids: [...origStart.keys()],
        anchorId: clip.id,
        startX: e.clientX,
        startY: e.clientY,
        grabOffset: pt.x / st.pps - clip.start,
        origStart,
        origRow,
        delta: 0,
        rowOffset: 0,
        newTrack: false,
        moved: false,
        additive,
      });
    }
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  });

  const onLanePointerDown = useStableCallback((e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const pt = pointToContent(e.clientX, e.clientY);
    if (pt.x < 0) return;
    const additive = e.shiftKey || e.ctrlKey || e.metaKey;
    setDragBoth({ kind: 'marquee', x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y, base: additive ? useEditor.getState().selection : [], moved: false });
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  });

  const onRulerPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const pt = pointToContent(e.clientX, e.clientY);
    const t = Math.max(0, pt.x / useEditor.getState().pps);
    if (e.shiftKey) {
      setDragBoth({ kind: 'range', anchor: t });
      useEditor.getState().set({ range: { start: t, end: t } });
    } else {
      const wasPlaying = engine.isPlaying;
      if (wasPlaying) engine.pause();
      engine.seek(snapTime(t, new Set(), snapping && !e.altKey).t);
      setDragBoth({ kind: 'scrub', wasPlaying });
    }
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  };

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const st = useEditor.getState();
      const pt = pointToContent(e.clientX, e.clientY);
      const t = Math.max(0, pt.x / st.pps);
      const snapOn = st.snapping && !e.altKey;
      if (d.kind !== 'volume') autoScroll(e.clientX);
      switch (d.kind) {
        case 'volume': {
          // Up = louder. The line spans 0–200%; Shift for fine control, snaps to 100% unless Alt is held.
          const fine = e.shiftKey ? 0.25 : 1;
          let v = d.startVol - ((e.clientY - d.startY) / Math.max(8, d.areaH)) * 2 * fine;
          v = Math.max(0, Math.min(2, v));
          if (!e.altKey && Math.abs(v - 1) < 0.04) v = 1;
          const rounded = Math.round(v * 100) / 100;
          st.updateTx((p) => {
            const c = p.clips[d.id];
            if (c) c.volume = rounded;
          });
          break;
        }
        case 'scrub': {
          engine.seek(snapTime(t, new Set(), snapOn).t);
          break;
        }
        case 'range': {
          const tt = snapTime(t, new Set(), snapOn).t;
          st.set({ range: { start: Math.min(d.anchor, tt), end: Math.max(d.anchor, tt) } });
          break;
        }
        case 'trim': {
          d.moved = true;
          const clip = st.project.clips[d.id];
          if (!clip) break;
          const { t: tt, snapped } = snapTime(t, new Set([d.id]), snapOn);
          st.updateTx((p) => trimClip(p, d.id, d.edge, tt));
          setSnapLine(snapped);
          const c2 = useEditor.getState().project.clips[d.id];
          if (c2) st.set({ previewTime: d.edge === 'start' ? c2.start : clipEnd(c2) - 1 / (st.project.fps || 30) });
          break;
        }
        case 'fade': {
          const clip = st.project.clips[d.id];
          if (!clip) break;
          st.updateTx((p) => {
            const c = p.clips[d.id];
            if (d.edge === 'in') c.fadeIn = Math.max(0, Math.min(c.duration - c.fadeOut, t - c.start));
            else c.fadeOut = Math.max(0, Math.min(c.duration - c.fadeIn, clipEnd(c) - t));
          });
          break;
        }
        case 'marquee': {
          d.x1 = pt.x;
          d.y1 = pt.y;
          if (Math.abs(d.x1 - d.x0) + Math.abs(d.y1 - d.y0) > 4) d.moved = true;
          if (d.moved) {
            const x0 = Math.min(d.x0, d.x1) / st.pps;
            const x1 = Math.max(d.x0, d.x1) / st.pps;
            const y0 = Math.min(d.y0, d.y1);
            const y1 = Math.max(d.y0, d.y1);
            const hit: ID[] = [];
            rows.forEach((row) => {
              if (row.y + row.h < y0 || row.y > y1) return;
              for (const c of trackClips(st.project, row.track.id)) if (c.start < x1 && clipEnd(c) > x0) hit.push(c.id);
            });
            st.setSelection([...new Set([...d.base, ...hit])]);
          }
          setDrag({ ...d });
          break;
        }
        case 'move': {
          const dx = e.clientX - d.startX;
          const dy = e.clientY - d.startY;
          if (!d.moved && Math.abs(dx) + Math.abs(dy) < 4) break;
          d.moved = true;
          let delta = dx / st.pps;
          const minStart = Math.min(...[...d.origStart.values()]);
          if (minStart + delta < 0) delta = -minStart;
          // Snap the group's leading or trailing edge.
          setSnapLine(null);
          if (snapOn) {
            const ex = new Set(d.ids);
            const pts = snapPoints(ex);
            const th = SNAP_PX / st.pps;
            let best: { off: number; at: number } | null = null;
            for (const id of d.ids) {
              const c = st.project.clips[id];
              if (!c) continue;
              const s0 = d.origStart.get(id)! + delta;
              for (const edge of [s0, s0 + c.duration]) {
                for (const pt2 of pts) {
                  const off = pt2 - edge;
                  if (Math.abs(off) < th && (!best || Math.abs(off) < Math.abs(best.off))) best = { off, at: pt2 };
                }
              }
            }
            if (best) {
              delta += best.off;
              setSnapLine(best.at);
            }
          }
          d.delta = delta;
          // Vertical: which row is under the pointer?
          const r = rowAtY(pt.y);
          const anchorRow = d.origRow.get(d.anchorId) ?? 0;
          if (r === 'new') {
            d.newTrack = true;
            d.rowOffset = 0;
          } else if (r !== null) {
            d.newTrack = false;
            const anchorKind = rows[anchorRow]?.track.kind;
            const same = rows.map((x, i) => ({ x, i })).filter(({ x }) => x.track.kind === anchorKind);
            const fromIdx = same.findIndex(({ i }) => i === anchorRow);
            let toIdx = same.findIndex(({ i }) => i === r);
            if (toIdx < 0) toIdx = rows[r].track.kind === 'video' ? same.length - 1 : 0;
            d.rowOffset = toIdx - fromIdx;
          }
          // Insertion indicator for magnetic tracks.
          const targetRow = d.newTrack ? null : clampRowSameKind(rows, anchorRow, d.rowOffset);
          if (targetRow !== null && rows[targetRow]?.track.magnetic) {
            const anchor = st.project.clips[d.anchorId];
            const center = d.origStart.get(d.anchorId)! + delta + (anchor?.duration ?? 0) / 2;
            const others = trackClips(st.project, rows[targetRow].track.id).filter((c) => !d.ids.includes(c.id));
            let at = 0;
            for (const c of others) {
              if (c.start + c.duration / 2 <= center) at = clipEnd(c);
            }
            // Positions are approximate (the moved clips are removed first).
            setInsertMark({ row: targetRow, t: at });
          } else setInsertMark(null);
          setDrag({ ...d });
          break;
        }
      }
    };

    const onUp = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const st = useEditor.getState();
      setSnapLine(null);
      setInsertMark(null);
      switch (d.kind) {
        case 'scrub':
          if (d.wasPlaying) void engine.play();
          break;
        case 'range': {
          const r = st.range;
          if (r && r.end - r.start < 0.05) st.set({ range: null });
          break;
        }
        case 'trim':
          st.commitTx();
          st.set({ previewTime: null });
          break;
        case 'fade':
        case 'volume':
          st.commitTx();
          break;
        case 'marquee':
          if (!d.moved) {
            // Simple click on empty space: deselect and move the playhead.
            st.setSelection(d.base);
            if (!d.base.length) {
              const pt = pointToContent(e.clientX, e.clientY);
              engine.seek(snapTime(Math.max(0, pt.x / st.pps), new Set(), st.snapping && !e.altKey).t);
            }
          }
          break;
        case 'move':
          if (d.moved) {
            const ids = d.ids;
            st.update((p) => moveClips(p, ids, d.delta, d.newTrack ? 0 : d.rowOffset, d.newTrack ? 'new' : undefined));
          } else if (!d.additive) {
            st.setSelection([d.anchorId]);
          }
          break;
      }
      setDragBoth(null);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [pointToContent, rowAtY, rows, snapPoints, snapTime]);

  const autoScroll = (clientX: number) => {
    const sc = scrollRef.current;
    if (!sc) return;
    const r = sc.getBoundingClientRect();
    if (clientX > r.right - 30) sc.scrollLeft += 18;
    else if (clientX < r.left + HEADER_W + 20 && sc.scrollLeft > 0) sc.scrollLeft -= 18;
  };

  // ---------------------------------------------------------------- media drag & drop
  const onDragOver = (e: React.DragEvent) => {
    const types = e.dataTransfer.types;
    const isAsset = types.includes('application/x-qc-asset');
    const isFiles = types.includes('Files');
    if (!isAsset && !isFiles) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
    const pt = pointToContent(e.clientX, e.clientY);
    const p = useEditor.getState().project;
    let dur = 5;
    const asset = mediaDrag.assetId ? p.assets[mediaDrag.assetId] : null;
    if (asset) dur = asset.kind === 'image' ? 5 : asset.duration;
    const r = rowAtY(pt.y);
    const { t } = snapTime(Math.max(0, pt.x / useEditor.getState().pps), new Set(), useEditor.getState().snapping);
    setDropGhost({ row: r ?? 0, t, dur });
  };

  const onDrop = (e: React.DragEvent) => {
    const ghostInfo = dropGhost;
    setDropGhost(null);
    const assetId = e.dataTransfer.getData('application/x-qc-asset');
    const files = e.dataTransfer.files;
    if (!assetId && !files?.length) return;
    e.preventDefault();
    e.stopPropagation();
    const row = ghostInfo && ghostInfo.row !== 'new' ? rows[ghostInfo.row] : null;
    const at = ghostInfo?.t ?? 0;
    if (assetId) {
      const p = useEditor.getState().project;
      const asset = p.assets[assetId];
      if (!asset) return;
      const kind = asset.kind === 'audio' ? 'audio' : 'video';
      if (ghostInfo?.row === 'new') {
        let trackId: ID | null = null;
        useEditor.getState().update((d) => {
          trackId = addTrack(d, kind).id;
        });
        if (trackId) addAssetToTimeline(assetId, { at, trackId });
      } else {
        addAssetToTimeline(assetId, { at, trackId: row && row.track.kind === kind ? row.track.id : undefined });
      }
    } else if (files?.length) {
      void importFiles(files, { addToTimeline: true, at, trackId: row?.track.id });
    }
    mediaDrag.assetId = null;
  };

  // ---------------------------------------------------------------- context menus
  const clipMenu = useStableCallback((e: React.MouseEvent, clip: Clip) => {
    e.preventDefault();
    e.stopPropagation();
    const st = useEditor.getState();
    if (!st.selection.includes(clip.id)) st.setSelection([clip.id]);
    const p = st.project;
    const prev = adjacentBefore(p, clip);
    const items: MenuItem[] = [
      { label: 'Split at playhead', icon: <Scissors size={14} />, shortcut: 'S', onClick: splitAtPlayhead },
      { label: 'Duplicate', icon: <Copy size={14} />, shortcut: 'Ctrl+D', onClick: duplicateSelection },
      { label: 'Copy', shortcut: 'Ctrl+C', onClick: copySelection },
      { label: 'Paste at playhead', shortcut: 'Ctrl+V', onClick: paste },
      { type: 'sep' },
    ];
    if (clip.type === 'video' || clip.type === 'audio') {
      items.push({ label: 'Speed 0.5×', onClick: () => st.update((d) => setClipSpeed(d, clip.id, 0.5)) });
      items.push({ label: 'Speed 1×', onClick: () => st.update((d) => setClipSpeed(d, clip.id, 1)) });
      items.push({ label: 'Speed 2×', icon: <Zap size={14} />, onClick: () => st.update((d) => setClipSpeed(d, clip.id, 2)) });
    }
    if (clip.type === 'video' && p.assets[clip.assetId ?? '']?.hasAudio) {
      items.push({ label: 'Detach audio', icon: <AudioLines size={14} />, onClick: detachAudioOfSelection });
    }
    if (clip.type !== 'audio') {
      items.push({
        label: clip.transitionIn ? 'Remove transition' : prev ? 'Add crossfade from previous' : 'Add fade-in transition',
        icon: <Sparkles size={14} />,
        onClick: () =>
          st.update((d) => {
            const c = d.clips[clip.id];
            c.transitionIn = c.transitionIn ? null : { type: prev ? 'crossfade' : 'fade-black', duration: 0.8 };
          }),
      });
    }
    items.push({ type: 'sep' });
    items.push({ label: 'Delete', icon: <Trash2 size={14} />, shortcut: 'Del', danger: true, onClick: () => deleteSelection(false) });
    items.push({ label: 'Delete & close gap', icon: <ArrowLeftRight size={14} />, shortcut: 'Shift+Del', danger: true, onClick: () => deleteSelection(true) });
    openContextMenu(e, items);
  });

  const laneMenu = useStableCallback((e: React.MouseEvent, track: Track) => {
    e.preventDefault();
    const pt = pointToContent(e.clientX, e.clientY);
    const t = Math.max(0, pt.x / useEditor.getState().pps);
    openContextMenu(e, [
      { label: 'Paste here', shortcut: 'Ctrl+V', onClick: () => { engine.seek(t); paste(); } },
      { label: 'Close gap', icon: <ArrowLeftRight size={14} />, onClick: () => closeGap(track.id, t) },
      ...(track.kind === 'video'
        ? ([
            {
              label: 'Add text here',
              icon: <Type size={14} />,
              onClick: () =>
                useEditor.getState().update((d) => {
                  const c = createClip('text', track.id, { name: 'Text', text: 'Your text', start: t, duration: 4, animIn: { type: 'fade', duration: 0.4 }, animOut: { type: 'fade', duration: 0.4 } });
                  d.clips[c.id] = c;
                }),
            },
          ] as MenuItem[])
        : []),
    ]);
  });

  // ---------------------------------------------------------------- render

  return (
    <div className="tl-body" ref={bodyRef} onContextMenu={(e) => e.preventDefault()}>
      <canvas ref={rulerRef} className="tl-ruler-canvas" style={{ left: HEADER_W, top: 0 }} />
      <canvas ref={canvasRef} className="tl-canvas" style={{ left: HEADER_W, top: RULER_H }} />
      <div className="tl-corner" style={{ width: HEADER_W, height: RULER_H }}>
        <TrackAddButtons />
      </div>
      <div
        className="tl-scroll"
        ref={scrollRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          setView((v) => ({ ...v, scrollLeft: el.scrollLeft, scrollTop: el.scrollTop }));
        }}
        onDragOver={onDragOver}
        onDragLeave={() => setDropGhost(null)}
        onDrop={onDrop}
      >
        <div className="tl-content" style={{ width: HEADER_W + contentW, height: contentH }}>
          <div className="tl-ruler-row" style={{ width: HEADER_W + contentW }} onPointerDown={onRulerPointerDown}>
            {project.markers.map((m) => (
              <div
                key={m.id}
                className="marker"
                style={{ left: HEADER_W + m.time * pps, ['--mc' as string]: m.color }}
                title={`${m.label} — click to jump, right-click for options`}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  engine.seek(m.time);
                }}
                onContextMenu={(e) =>
                  openContextMenu(e, [
                    {
                      label: 'Rename marker',
                      onClick: () => {
                        const name = window.prompt('Marker name', m.label);
                        if (name !== null) useEditor.getState().update((d) => {
                          const mm = d.markers.find((x) => x.id === m.id);
                          if (mm) mm.label = name;
                        });
                      },
                    },
                    { label: 'Delete marker', danger: true, onClick: () => useEditor.getState().update((d) => { d.markers = d.markers.filter((x) => x.id !== m.id); }) },
                  ])
                }
              />
            ))}
            {range && (
              <div
                className="range-overlay-head"
                style={{ left: HEADER_W + range.start * pps, width: Math.max(2, (range.end - range.start) * pps) }}
                title="In/out range — Shift+drag on the ruler to change, Alt+X to clear"
              />
            )}
            <div className="playhead-head" ref={playheadHeadRef} />
          </div>

          {rows.map((row, i) => (
            <TrackRow
              key={row.track.id}
              row={row}
              index={i}
              pps={pps}
              selection={selSet}
              drag={drag}
              rows={rows}
              onClipPointerDown={onClipPointerDown}
              onClipMenu={clipMenu}
              onLanePointerDown={onLanePointerDown}
              onLaneMenu={laneMenu}
              dropTarget={dropGhost?.row === i}
            />
          ))}
          <div
            className={cls('tl-newtrack', (dropGhost?.row === 'new' || (drag?.kind === 'move' && drag.newTrack)) && 'drop-target')}
            onPointerDown={onLanePointerDown}
          >
            <div className="tl-newtrack-label">
              <Plus size={13} /> Drop here to create a new track
            </div>
          </div>

          {project.markers.map((m) => (
            <div key={m.id} className="marker-line" style={{ left: HEADER_W + m.time * pps, ['--mc' as string]: m.color, top: RULER_H }} />
          ))}
          {range && <div className="range-overlay" style={{ left: HEADER_W + range.start * pps, width: Math.max(2, (range.end - range.start) * pps), top: RULER_H }} />}
          {snapLine !== null && <div className="snap-line" style={{ left: HEADER_W + snapLine * pps }} />}
          {insertMark && rows[insertMark.row] && (
            <div className="insert-mark" style={{ left: HEADER_W + insertMark.t * pps, top: RULER_H + rows[insertMark.row].y, height: rows[insertMark.row].h, bottom: 'auto' }} />
          )}
          {dropGhost && (
            <div
              className="drop-ghost"
              style={{
                left: HEADER_W + dropGhost.t * pps,
                width: Math.max(8, dropGhost.dur * pps),
                top: dropGhost.row === 'new' ? RULER_H + tracksH + 3 : RULER_H + (rows[dropGhost.row]?.y ?? 0) + 3,
                height: (dropGhost.row === 'new' ? NEW_TRACK_H : rows[dropGhost.row]?.h ?? 50) - 6,
                bottom: 'auto',
              }}
            />
          )}
          {drag?.kind === 'marquee' && drag.moved && (
            <div
              className="marquee"
              style={{
                left: HEADER_W + Math.min(drag.x0, drag.x1),
                top: RULER_H + Math.min(drag.y0, drag.y1),
                width: Math.abs(drag.x1 - drag.x0),
                height: Math.abs(drag.y1 - drag.y0),
              }}
            />
          )}
          <div className="playhead" ref={playheadRef} style={{ top: RULER_H }} />
        </div>
      </div>
    </div>
  );
}

function clampRowSameKind(rows: RowLayout[], from: number, offset: number): number {
  const kind = rows[from]?.track.kind;
  const same = rows.map((r, i) => ({ r, i })).filter(({ r }) => r.track.kind === kind);
  const idx = same.findIndex(({ i }) => i === from);
  const j = Math.max(0, Math.min(same.length - 1, idx + offset));
  return same[j]?.i ?? from;
}

function TrackAddButtons() {
  return (
    <div style={{ display: 'flex', gap: 2, alignItems: 'center', width: '100%' }}>
      <span style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--text-faint)', letterSpacing: '0.05em', flex: 1, paddingLeft: 2 }}>TRACKS</span>
      <button
        type="button"
        className="icon-btn tiny"
        title="Add video track"
        onClick={() => useEditor.getState().update((d) => void addTrack(d, 'video'))}
      >
        <Film size={13} />
      </button>
      <button
        type="button"
        className="icon-btn tiny"
        title="Add audio track"
        onClick={() => useEditor.getState().update((d) => void addTrack(d, 'audio'))}
      >
        <AudioLines size={13} />
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------

interface TrackRowProps {
  row: RowLayout;
  index: number;
  pps: number;
  selection: Set<ID>;
  drag: DragState | null;
  rows: RowLayout[];
  onClipPointerDown: (e: React.PointerEvent, clip: Clip, target: ClipTarget, areaH?: number) => void;
  onClipMenu: (e: React.MouseEvent, clip: Clip) => void;
  onLanePointerDown: (e: React.PointerEvent) => void;
  onLaneMenu: (e: React.MouseEvent, track: Track) => void;
  dropTarget: boolean;
}

const TrackRow = memo(function TrackRow(p: TrackRowProps) {
  const project = useEditor((s) => s.project);
  const clips = useMemo(() => trackClips(project, p.row.track.id), [project, p.row.track.id]);
  const track = p.row.track;
  return (
    <div className="tl-row" style={{ height: p.row.h }}>
      <TrackHeader track={track} height={p.row.h} />
      <div
        className={cls('tl-lane', p.dropTarget && 'drop-target')}
        onPointerDown={p.onLanePointerDown}
        onContextMenu={(e) => p.onLaneMenu(e, track)}
      >
        {clips.map((c) => {
          let dx = 0;
          let dy = 0;
          const d = p.drag;
          let dragging = false;
          if (d && d.kind === 'move' && d.moved && d.ids.includes(c.id)) {
            dragging = true;
            dx = Math.max(-c.start, d.delta) * p.pps;
            const from = d.origRow.get(c.id) ?? p.index;
            if (d.newTrack) {
              const last = p.rows[p.rows.length - 1];
              dy = last.y + last.h + 4 - p.rows[from].y;
            } else {
              const to = clampRowSameKind(p.rows, from, d.rowOffset);
              dy = p.rows[to].y - p.rows[from].y;
            }
          }
          // Where the waveform is drawn (must match draw.ts), for the volume line.
          let audioTop = -1;
          let audioH = 0;
          const asset = c.assetId ? project.assets[c.assetId] : undefined;
          if (asset?.hasAudio && !c.keyframes.volume?.length) {
            const clipH = p.row.h - 6;
            if (c.type === 'audio') {
              audioTop = 18;
              audioH = Math.max(8, clipH - 18);
            } else if (c.type === 'video' && !c.muted) {
              audioH = Math.max(12, Math.round(clipH * 0.32));
              audioTop = clipH - audioH;
            }
          }
          return (
            <ClipView
              key={c.id}
              clip={c}
              pps={p.pps}
              selected={p.selection.has(c.id)}
              dragging={dragging}
              dx={dx}
              dy={dy}
              locked={track.locked}
              audioTop={audioTop}
              audioH={audioH}
              volumeDragging={d?.kind === 'volume' && d.id === c.id}
              onPointerDown={p.onClipPointerDown}
              onMenu={p.onClipMenu}
            />
          );
        })}
      </div>
    </div>
  );
});

function TrackHeader({ track, height }: { track: Track; height: number }) {
  const [editing, setEditing] = useState(false);
  const update = useEditor((s) => s.update);
  const set = (patch: Partial<Track>) =>
    update((d) => {
      const t = d.tracks.find((x) => x.id === track.id);
      if (t) Object.assign(t, patch);
    });
  const Icon = track.kind === 'video' ? Film : AudioLines;
  return (
    <div
      className="tl-header"
      style={{ width: HEADER_W, height }}
      onContextMenu={(e) =>
        openContextMenu(e, [
          { label: 'Rename track', onClick: () => setEditing(true) },
          ...(track.kind === 'video'
            ? ([{ label: track.magnetic ? 'Disable magnetic mode' : 'Enable magnetic mode', icon: <Magnet size={14} />, onClick: () => set({ magnetic: !track.magnetic }) }] as MenuItem[])
            : []),
          { label: `Add ${track.kind} track`, icon: <Plus size={14} />, onClick: () => update((d) => void addTrack(d, track.kind, track.id)) },
          { type: 'sep' },
          {
            label: 'Delete track',
            icon: <Trash2 size={14} />,
            danger: true,
            disabled: useEditor.getState().project.tracks.filter((t) => t.kind === track.kind).length <= 1,
            onClick: () => update((d) => removeTrack(d, track.id)),
          },
        ])
      }
    >
      <div className="tname" onDoubleClick={() => setEditing(true)} title={track.magnetic ? 'Magnetic main track: clips stay packed together' : track.name}>
        <Icon size={13} style={{ flexShrink: 0, color: track.kind === 'video' ? '#8ea2ff' : '#6ee7b7' }} />
        {editing ? (
          <input
            autoFocus
            defaultValue={track.name}
            onBlur={(e) => {
              set({ name: e.target.value || track.name });
              setEditing(false);
            }}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
              if (e.key === 'Escape') setEditing(false);
            }}
          />
        ) : (
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{track.name}</span>
        )}
      </div>
      {track.kind === 'video' && (
        <button
          type="button"
          className={cls('icon-btn tiny hide-narrow', track.magnetic && 'active')}
          title={track.magnetic ? 'Magnetic: on (clips stay packed)' : 'Magnetic: off'}
          onClick={() => set({ magnetic: !track.magnetic })}
        >
          <Magnet size={12} />
        </button>
      )}
      {track.kind === 'video' && (
        <button type="button" className="icon-btn tiny" title={track.hidden ? 'Show track' : 'Hide track'} onClick={() => set({ hidden: !track.hidden })}>
          {track.hidden ? <EyeOff size={12} /> : <Eye size={12} />}
        </button>
      )}
      <button type="button" className="icon-btn tiny" title={track.muted ? 'Unmute track' : 'Mute track'} onClick={() => set({ muted: !track.muted })}>
        {track.muted ? <VolumeX size={12} color="#f87171" /> : <Volume2 size={12} />}
      </button>
      <button type="button" className="icon-btn tiny" title={track.locked ? 'Unlock track' : 'Lock track'} onClick={() => set({ locked: !track.locked })}>
        {track.locked ? <Lock size={12} color="#fbbf24" /> : <Unlock size={12} />}
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------

const TYPE_ICON = {
  video: Film,
  audio: AudioLines,
  image: ImageIcon,
  text: Type,
  color: Sparkles,
};

const ClipView = memo(function ClipView(p: {
  clip: Clip;
  pps: number;
  selected: boolean;
  dragging: boolean;
  dx: number;
  dy: number;
  locked: boolean;
  /** Top of the waveform area inside the clip, or -1 when there's no volume line. */
  audioTop: number;
  audioH: number;
  volumeDragging: boolean;
  onPointerDown: TrackRowProps['onClipPointerDown'];
  onMenu: TrackRowProps['onClipMenu'];
}) {
  const c = p.clip;
  const left = c.start * p.pps;
  const width = Math.max(2, c.duration * p.pps);
  const Icon = TYPE_ICON[c.type];
  const hasAudio = c.type === 'audio' || c.type === 'video';
  const kfTimes = useMemo(() => {
    if (!hasKeyframes(c)) return [];
    const ts = new Set<number>();
    for (const list of Object.values(c.keyframes)) for (const k of list ?? []) ts.add(k.t);
    return [...ts];
  }, [c]);
  const fx =
    c.filter || c.chroma?.enabled || Object.values(c.adjust).some((v) => v !== 0) || c.blend !== 'normal' || c.bgBlur;
  return (
    <div
      className={cls('clip', c.type, p.selected && 'selected', p.dragging && 'dragging', p.locked && 'locked')}
      style={{ left, width, transform: p.dragging ? `translate(${p.dx}px, ${p.dy}px)` : undefined }}
      data-clip-id={c.id}
      onPointerDown={(e) => p.onPointerDown(e, c, 'body')}
      onContextMenu={(e) => p.onMenu(e, c)}
      title={`${c.name || c.type} — ${c.duration.toFixed(2)}s`}
    >
      <div className="clip-label">
        {width > 40 && <Icon size={11} style={{ flexShrink: 0 }} />}
        {width > 60 && <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{c.name || c.type}</span>}
        {width > 90 && c.speed !== 1 && <span className="badge">{c.speed}×</span>}
        {width > 90 && c.muted && hasAudio && (
          <span className="badge">
            <VolumeX size={9} />
          </span>
        )}
        {width > 110 && fx && <span className="badge">fx</span>}
      </div>
      {!p.locked && (
        <>
          <div className="clip-handle start" onPointerDown={(e) => p.onPointerDown(e, c, 'start')} />
          <div className="clip-handle end" onPointerDown={(e) => p.onPointerDown(e, c, 'end')} />
        </>
      )}
      {hasAudio && !p.locked && width > 50 && (
        <>
          <div
            className="fade-handle"
            style={{ left: Math.max(6, c.fadeIn * p.pps) }}
            title="Drag to fade in"
            onPointerDown={(e) => p.onPointerDown(e, c, 'fade-in')}
          />
          <div
            className="fade-handle"
            style={{ left: Math.min(width - 6, width - c.fadeOut * p.pps) }}
            title="Drag to fade out"
            onPointerDown={(e) => p.onPointerDown(e, c, 'fade-out')}
          />
        </>
      )}
      {p.audioTop >= 0 && !p.locked && (
        <div
          className={cls('vol-line', c.type === 'audio' && 'audio', p.volumeDragging && 'active')}
          // Inset by VOL_INSET so the whole grab area stays inside the clip even at 0% / 200%.
          style={{ top: p.audioTop + VOL_INSET + (1 - Math.min(c.volume, 2) / 2) * (p.audioH - VOL_INSET * 2) - 6 }}
          title={`Volume ${Math.round(c.volume * 100)}% — drag up or down (Shift: fine), double-click for 100%`}
          onPointerDown={(e) => p.onPointerDown(e, c, 'volume', p.audioH - VOL_INSET * 2)}
          onDoubleClick={(e) => {
            e.stopPropagation();
            editClip(c.id, (cl) => void (cl.volume = 1));
          }}
        >
          {p.volumeDragging && <span className="vol-badge">{Math.round(c.volume * 100)}%</span>}
        </div>
      )}
      {c.transitionIn && (
        <div className="transition-mark" style={{ left: 0 }} title={`Transition: ${c.transitionIn.type} (${c.transitionIn.duration}s)`}>
          <Sparkles size={11} />
        </div>
      )}
      {kfTimes.map((t) => (
        <div key={t} className="kf-mark" style={{ left: t * p.pps }} />
      ))}
    </div>
  );
});

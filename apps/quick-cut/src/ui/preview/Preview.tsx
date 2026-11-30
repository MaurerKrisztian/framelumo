import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { engine } from '../../playback/engine';
import type { LayerRect } from '../../render/compositor';
import { useEditor, usePlayhead } from '../../state/store';
import { writeAnimated } from '../../state/props';
import { EmptyState } from './EmptyState';
import { Transport } from './Transport';
import { buildScene } from '../../core/scene';

export function Preview() {
  const width = useEditor((s) => s.project.width);
  const height = useEditor((s) => s.project.height);
  const quality = useEditor((s) => s.previewQuality);
  const hasClips = useEditor((s) => Object.keys(s.project.clips).length > 0);
  const hasAssets = useEditor((s) => Object.keys(s.project.assets).length > 0);
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [stage, setStage] = useState({ w: 640, h: 360 });
  const [error, setError] = useState<string | null>(null);
  const [backend, setBackend] = useState<string | null>(null);

  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      setStage({ w: r.width, h: r.height });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (canvasRef.current) engine.attach(canvasRef.current);
    setError(engine.error);
    setBackend(engine.backend);
    return () => engine.detach();
  }, []);

  const pad = 20;
  const scale = Math.min((stage.w - pad * 2) / width, (stage.h - pad * 2) / height);
  const dispW = Math.max(16, Math.floor(width * scale));
  const dispH = Math.max(16, Math.floor(height * scale));

  useEffect(() => {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    let outW: number;
    if (quality === 'full') outW = width;
    else if (quality === 'half') outW = width / 2;
    else if (quality === 'quarter') outW = width / 4;
    else outW = Math.min(width, dispW * dpr);
    outW = Math.max(64, Math.round(outW));
    const outH = Math.max(36, Math.round((outW * height) / width));
    engine.setOutputSize(outW, outH);
  }, [dispW, width, height, quality]);

  return (
    <>
      <div className="preview-stage" ref={stageRef}>
        <div className="preview-frame" style={{ width: dispW, height: dispH }}>
          <canvas ref={canvasRef} aria-label="Video preview" />
          {hasClips && <TransformOverlay dispW={dispW} dispH={dispH} />}
        </div>
        {backend === 'canvas2d' && (
          <div className="preview-badge" title="WebGL2 is unavailable in this browser, so a slower Canvas 2D renderer is used. Chroma key, sharpen, grain and highlights/shadows are disabled.">
            Compatibility renderer
          </div>
        )}
        {error && (
          <div className="empty-state">
            <div className="empty-card">
              <h2>Your browser can't run the preview</h2>
              <p>{error} Please use a recent version of Chrome, Edge, Firefox or Safari.</p>
            </div>
          </div>
        )}
        {!hasClips && !error && <EmptyState compact={hasAssets} />}
      </div>
      <Transport stageRef={stageRef} />
    </>
  );
}

// ---------------------------------------------------------------------------

type XDrag =
  | { kind: 'move'; startX: number; startY: number; x0: number; y0: number; clipId: string }
  | { kind: 'scale'; cx: number; cy: number; d0: number; s0: number; clipId: string }
  | { kind: 'rotate'; cx: number; cy: number; a0: number; r0: number; clipId: string };

function TransformOverlay({ dispW, dispH }: { dispW: number; dispH: number }) {
  const selection = useEditor((s) => s.selection);
  const project = useEditor((s) => s.project);
  const [rects, setRects] = useState<LayerRect[]>(() => engine.rects);
  const [guides, setGuides] = useState<{ v: boolean; h: boolean }>({ v: false, h: false });
  const layerRef = useRef<HTMLDivElement>(null);
  const drag = useRef<XDrag | null>(null);

  useEffect(
    () =>
      engine.onRects((r) => {
        setRects((prev) => (sameRects(prev, r) ? prev : r));
      }),
    [],
  );

  const scale = dispW / project.width;
  const selId = selection.length === 1 ? selection[0] : null;
  const selClip = selId ? project.clips[selId] : null;
  const selRect = useMemo(() => (selId ? rects.find((r) => r.clipId === selId) : undefined), [rects, selId]);
  const editable = selClip && selClip.type !== 'audio';

  const toLocal = (e: { clientX: number; clientY: number }) => {
    const r = layerRef.current!.getBoundingClientRect();
    return { x: (e.clientX - r.left) / scale, y: (e.clientY - r.top) / scale };
  };

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const d = drag.current;
      if (!d) return;
      const st = useEditor.getState();
      const p = toLocal(e);
      const clip = st.project.clips[d.clipId];
      if (!clip) return;
      if (d.kind === 'move') {
        let nx = d.x0 + (e.clientX - d.startX) / dispW;
        let ny = d.y0 + (e.clientY - d.startY) / dispH;
        const snapX = Math.abs(nx - 0.5) < 0.012 && !e.altKey;
        const snapY = Math.abs(ny - 0.5) < 0.012 && !e.altKey;
        if (snapX) nx = 0.5;
        if (snapY) ny = 0.5;
        setGuides({ v: snapX, h: snapY });
        st.updateTx((draft) => {
          writeAnimated(draft, d.clipId, 'x', round4(nx));
          writeAnimated(draft, d.clipId, 'y', round4(ny));
        });
      } else if (d.kind === 'scale') {
        const dist = Math.hypot(p.x - d.cx, p.y - d.cy);
        const s = Math.max(0.02, Math.min(20, (d.s0 * dist) / Math.max(1, d.d0)));
        st.updateTx((draft) => writeAnimated(draft, d.clipId, 'scale', round4(s)));
      } else {
        const a = (Math.atan2(p.y - d.cy, p.x - d.cx) * 180) / Math.PI;
        let r = d.r0 + (a - d.a0);
        if (e.shiftKey) r = Math.round(r / 15) * 15;
        else if (Math.abs(((r % 90) + 90) % 90) < 2.5 || Math.abs(((r % 90) + 90) % 90) > 87.5) r = Math.round(r / 90) * 90;
        st.updateTx((draft) => writeAnimated(draft, d.clipId, 'rotation', Math.round(r * 10) / 10));
      }
    };
    const onUp = () => {
      if (!drag.current) return;
      drag.current = null;
      setGuides({ v: false, h: false });
      useEditor.getState().commitTx();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [dispW, dispH, scale]);

  const start = (e: React.PointerEvent, kind: XDrag['kind']) => {
    if (!selClip || !selRect) return;
    e.stopPropagation();
    e.preventDefault();
    if (engine.isPlaying) engine.pause();
    const st = useEditor.getState();
    st.beginTx();
    const p = toLocal(e);
    // Use the current (possibly keyframed) values as the starting point.
    const layer = buildScene(st.project, usePlayhead.getState().time).find((l) => l.clip.id === selClip.id);
    const curScale = layer ? layer.scale : selClip.transform.scale;
    if (kind === 'move') {
      drag.current = { kind, startX: e.clientX, startY: e.clientY, x0: selRect.cx / project.width, y0: selRect.cy / project.height, clipId: selClip.id };
    } else if (kind === 'scale') {
      drag.current = { kind, cx: selRect.cx, cy: selRect.cy, d0: Math.hypot(p.x - selRect.cx, p.y - selRect.cy), s0: curScale, clipId: selClip.id };
    } else {
      drag.current = {
        kind,
        cx: selRect.cx,
        cy: selRect.cy,
        a0: (Math.atan2(p.y - selRect.cy, p.x - selRect.cx) * 180) / Math.PI,
        r0: selRect.rotation,
        clipId: selClip.id,
      };
    }
  };

  /** Click on the canvas selects the top-most visible clip under the pointer. */
  const onLayerPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const p = toLocal(e);
    for (let i = rects.length - 1; i >= 0; i--) {
      const r = rects[i];
      if (hit(r, p.x, p.y)) {
        useEditor.getState().setSelection([r.clipId]);
        // Start dragging immediately for a fluid feel.
        const clip = useEditor.getState().project.clips[r.clipId];
        if (clip) {
          useEditor.getState().beginTx();
          drag.current = { kind: 'move', startX: e.clientX, startY: e.clientY, x0: r.cx / project.width, y0: r.cy / project.height, clipId: r.clipId };
        }
        return;
      }
    }
    useEditor.getState().setSelection([]);
  };

  const box = editable && selRect ? selRect : null;
  return (
    <div className="xform-layer" ref={layerRef} onPointerDown={onLayerPointerDown}>
      {guides.v && <div className="snap-guide" style={{ left: dispW / 2, top: 0, width: 1, height: dispH }} />}
      {guides.h && <div className="snap-guide" style={{ top: dispH / 2, left: 0, height: 1, width: dispW }} />}
      {box && (
        <div
          className="xform-box"
          style={{
            left: (box.cx - Math.abs(box.w) / 2) * scale,
            top: (box.cy - Math.abs(box.h) / 2) * scale,
            width: Math.abs(box.w) * scale,
            height: Math.abs(box.h) * scale,
            transform: `rotate(${box.rotation}deg)`,
          }}
          onPointerDown={(e) => start(e, 'move')}
          onDoubleClick={() => window.dispatchEvent(new CustomEvent('qc:focus-text'))}
        >
          {(['nw', 'ne', 'sw', 'se'] as const).map((corner) => (
            <div
              key={corner}
              className="xform-handle"
              style={{
                left: corner.includes('w') ? 0 : '100%',
                top: corner.includes('n') ? 0 : '100%',
                cursor: corner === 'nw' || corner === 'se' ? 'nwse-resize' : 'nesw-resize',
              }}
              onPointerDown={(e) => start(e, 'scale')}
            />
          ))}
          <div className="xform-rotate" onPointerDown={(e) => start(e, 'rotate')} title="Rotate (Shift: 15° steps)" />
        </div>
      )}
    </div>
  );
}

function hit(r: LayerRect, x: number, y: number): boolean {
  const a = (-r.rotation * Math.PI) / 180;
  const dx = x - r.cx;
  const dy = y - r.cy;
  const lx = dx * Math.cos(a) - dy * Math.sin(a);
  const ly = dx * Math.sin(a) + dy * Math.cos(a);
  return Math.abs(lx) <= Math.abs(r.w) / 2 && Math.abs(ly) <= Math.abs(r.h) / 2;
}

function sameRects(a: LayerRect[], b: LayerRect[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (x.clipId !== y.clipId || Math.abs(x.cx - y.cx) > 0.01 || Math.abs(x.cy - y.cy) > 0.01 || Math.abs(x.w - y.w) > 0.01 || Math.abs(x.h - y.h) > 0.01 || x.rotation !== y.rotation)
      return false;
  }
  return true;
}

function round4(v: number) {
  return Math.round(v * 10000) / 10000;
}

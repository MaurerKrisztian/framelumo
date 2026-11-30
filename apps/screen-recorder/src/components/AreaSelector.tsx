import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { Circle, Maximize, X } from 'lucide-react';
import { Button, Segmented } from '@framelumo/ui';
import { areaFromPoints, areaPixels, ASPECTS, clampArea, DEFAULT_AREA, dragArea, fitAspect, nudgeArea, type AspectPreset, type Handle, type Rect, type Size } from '../recorder/area';
import type { RecorderSettings } from '../recorder/settings';
import { cancelArea, confirmArea } from '../session';

const HANDLES: Exclude<Handle, 'move'>[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

const ASPECT_OPTIONS: { value: AspectPreset; label: string; title: string }[] = [
  { value: 'free', label: 'Free', title: 'Any shape' },
  { value: '16:9', label: '16:9', title: 'Widescreen, like YouTube' },
  { value: '9:16', label: '9:16', title: 'Vertical, for Shorts, Reels and TikTok' },
  { value: '1:1', label: '1:1', title: 'Square' },
  { value: '4:3', label: '4:3', title: 'Classic' },
];

interface Drag {
  handle: Handle | 'draw';
  start: Rect;
  x: number;
  y: number;
}

/**
 * Shows the shared screen live; the user draws a box on it (or picks a shape) to record only that
 * part. The box is kept as fractions of the frame, so it stays on the same part of a resized window.
 */
export function AreaSelector({ stream, settings, onSettings }: { stream: MediaStream; settings: RecorderSettings; onSettings: (s: RecorderSettings) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const [size, setSize] = useState<Size | null>(null);
  const [aspect, setAspect] = useState<AspectPreset>(settings.areaAspect);
  const [rect, setRect] = useState<Rect>(settings.areaRect ?? DEFAULT_AREA);

  // Track the shared frame's size in pixels (it changes when a shared window is resized).
  useEffect(() => {
    const v = video.current;
    if (!v) return;
    v.srcObject = stream;
    const update = () => {
      if (v.videoWidth && v.videoHeight) setSize({ width: v.videoWidth, height: v.videoHeight });
    };
    v.addEventListener('loadedmetadata', update);
    v.addEventListener('resize', update);
    void v.play().catch(() => {});
    return () => {
      v.removeEventListener('loadedmetadata', update);
      v.removeEventListener('resize', update);
    };
  }, [stream]);

  // Once the size is known, make the remembered area fit the frame and the chosen shape.
  const fitted = useRef(false);
  useEffect(() => {
    if (!size || fitted.current) return;
    fitted.current = true;
    setRect((r) => clampArea(fitAspect(r, ASPECTS[aspect], size), size));
  }, [size, aspect]);

  const ratio = ASPECTS[aspect];
  const px = size ? areaPixels(rect, size) : null;

  const point = (e: ReactPointerEvent) => {
    const r = stage.current!.getBoundingClientRect();
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
  };

  const begin = (handle: Drag['handle'], e: ReactPointerEvent) => {
    if (!size || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    stage.current!.setPointerCapture(e.pointerId);
    const p = point(e);
    drag.current = { handle, start: rect, x: p.x, y: p.y };
  };

  const move = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d || !size) return;
    const p = point(e);
    if (d.handle === 'draw') {
      const drawn = areaFromPoints({ x: d.x, y: d.y }, p, size, ratio);
      if (drawn) setRect(drawn);
    } else setRect(dragArea(d.start, d.handle, p.x - d.x, p.y - d.y, size, ratio));
  };

  const end = () => {
    drag.current = null;
  };

  const keys = (e: KeyboardEvent) => {
    const step = e.shiftKey ? 0.05 : 0.01;
    const moves: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    const m = moves[e.key];
    if (!m) return;
    e.preventDefault();
    setRect((r) => nudgeArea(r, m[0], m[1]));
  };

  const chooseAspect = (a: AspectPreset) => {
    setAspect(a);
    if (size) setRect((r) => fitAspect(r, ASPECTS[a], size));
  };

  const record = (area: Rect | null) => {
    onSettings({ ...settings, areaRect: area ?? settings.areaRect, areaAspect: aspect });
    void confirmArea(area);
  };

  return (
    <div className="sr-area">
      <div className="sr-area-head">
        <div>
          <h2>Select the area to record</h2>
          <p className="fl-dim">Drag on the picture to draw a box. Drag inside it to move it, or its edges to resize it.</p>
        </div>
        <Segmented label="Area shape" options={ASPECT_OPTIONS} value={aspect} onChange={chooseAspect} />
      </div>

      <div
        className="sr-area-stage"
        ref={stage}
        style={{ '--ar': size ? size.width / size.height : 16 / 9 } as CSSProperties}
        onPointerDown={(e) => begin('draw', e)}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
      >
        <video ref={video} autoPlay muted playsInline />
        {size && (
          <div
            className="sr-area-sel"
            style={{ left: `${rect.x * 100}%`, top: `${rect.y * 100}%`, width: `${rect.w * 100}%`, height: `${rect.h * 100}%` }}
            onPointerDown={(e) => begin('move', e)}
            onKeyDown={keys}
            tabIndex={0}
            role="group"
            aria-label={`Selected area, ${px?.width} by ${px?.height} pixels. Arrow keys move it.`}
          >
            <span className="sr-area-grid" aria-hidden="true" />
            {HANDLES.map((h) => (
              <span key={h} className={`sr-area-h sr-area-h-${h}`} onPointerDown={(e) => begin(h, e)} aria-hidden="true" />
            ))}
            <span className="sr-area-size fl-mono">
              {px?.width} × {px?.height}
            </span>
          </div>
        )}
      </div>

      <div className="sr-area-foot">
        <Button variant="ghost" icon={<X />} onClick={cancelArea}>
          Cancel
        </Button>
        <span style={{ flex: 1 }} />
        <Button variant="secondary" icon={<Maximize />} onClick={() => record(null)}>
          Record everything
        </Button>
        <Button variant="primary" size="lg" icon={<Circle className="sr-rec-icon" />} onClick={() => record(rect)} disabled={!size}>
          Record this area
        </Button>
      </div>
      <p className="fl-hint">
        The area is cropped while recording, so the video contains only that part. If the shared window changes size, the area scales with it.
      </p>
    </div>
  );
}

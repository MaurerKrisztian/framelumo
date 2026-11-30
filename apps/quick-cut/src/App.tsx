import { AlertTriangle, Upload, X } from 'lucide-react';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { importFiles } from './state/actions';
import { useEditor } from './state/store';
import { ContextMenu, Toasts } from './ui/common/menu';
import { ProjectsDialog, ShortcutsDialog } from './ui/dialogs/OtherDialogs';
import { Inspector } from './ui/inspector/Inspector';
import { LeftPanel } from './ui/panels/LeftPanel';
import { Preview } from './ui/preview/Preview';
import { Timeline } from './ui/timeline/Timeline';
import { TimelineToolbar } from './ui/timeline/TimelineToolbar';
import { TopBar } from './ui/TopBar';
import { missingFeatures } from './support';

// Export code (muxers, GIF encoder, mixer) is only downloaded when needed.
const ExportDialog = lazy(() => import('./ui/dialogs/ExportDialog').then((m) => ({ default: m.ExportDialog })));

const TL_KEY = 'quickcut.timelineHeight';

export function App() {
  const exportOpen = useEditor((s) => s.exportOpen);
  const shortcutsOpen = useEditor((s) => s.shortcutsOpen);
  const projectsOpen = useEditor((s) => s.projectsOpen);
  const mobilePanel = useEditor((s) => s.mobilePanel);
  const selection = useEditor((s) => s.selection);
  const [tlHeight, setTlHeight] = useState<number | null>(() => {
    const v = Number(localStorage.getItem(TL_KEY));
    return v > 120 ? v : null;
  });
  const [fileDrag, setFileDrag] = useState(false);
  const [missing, setMissing] = useState<string[]>([]);
  const [hideBanner, setHideBanner] = useState(false);
  const dragDepth = useRef(0);

  useEffect(() => setMissing(missingFeatures()), []);

  // On small screens, picking a clip opens the inspector drawer.
  useEffect(() => {
    if (window.innerWidth <= 1020 && selection.length === 1 && mobilePanel === 'left') useEditor.getState().set({ mobilePanel: 'none' });
  }, [selection]);

  // Window-wide file drop.
  useEffect(() => {
    const hasFiles = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      dragDepth.current++;
      setFileDrag(true);
    };
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (!dragDepth.current) setFileDrag(false);
    };
    const over = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault();
    };
    // Capture phase: always hide the overlay, even when a component (timeline, library) handles
    // the drop and stops it from bubbling.
    const reset = () => {
      dragDepth.current = 0;
      setFileDrag(false);
    };
    // Bubble phase: import only drops that no component handled.
    const drop = (e: DragEvent) => {
      if (!hasFiles(e) || e.defaultPrevented) return;
      e.preventDefault();
      const files = e.dataTransfer?.files;
      if (files?.length) void importFiles(files);
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragleave', leave);
    window.addEventListener('dragover', over);
    window.addEventListener('drop', reset, true);
    window.addEventListener('dragend', reset, true);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('dragover', over);
      window.removeEventListener('drop', reset, true);
      window.removeEventListener('dragend', reset, true);
      window.removeEventListener('drop', drop);
    };
  }, []);

  const startResize = (e: React.PointerEvent) => {
    const startY = e.clientY;
    const startH = tlHeight ?? (document.querySelector('.timeline-area') as HTMLElement | null)?.getBoundingClientRect().height ?? 320;
    const move = (ev: PointerEvent) => {
      const h = Math.max(150, Math.min(window.innerHeight - 220, startH - (ev.clientY - startY)));
      setTlHeight(h);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      const h = (document.querySelector('.timeline-area') as HTMLElement | null)?.getBoundingClientRect().height;
      if (h) localStorage.setItem(TL_KEY, String(Math.round(h)));
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  return (
    <div
      className="app"
      data-mobile-panel={mobilePanel}
      style={tlHeight ? ({ ['--tl-h' as string]: `${tlHeight}px` } as React.CSSProperties) : undefined}
      onPointerDown={(e) => {
        // Tapping outside an open drawer closes it on small screens.
        if (mobilePanel !== 'none' && !(e.target as HTMLElement).closest('.left-panel, .right-panel, .topbar')) useEditor.getState().set({ mobilePanel: 'none' });
      }}
    >
      <TopBar />
      <LeftPanel />
      <main className="center">
        {missing.length > 0 && !hideBanner && (
          <div className="banner">
            <AlertTriangle size={15} />
            <span style={{ flex: 1 }}>
              Your browser is missing {missing.join(', ')}. Some features may not work — the latest Chrome, Edge or Safari is recommended.
            </span>
            <button type="button" className="icon-btn tiny" title="Dismiss" onClick={() => setHideBanner(true)}>
              <X size={13} />
            </button>
          </div>
        )}
        <Preview />
      </main>
      <Inspector />
      <div className="splitter" onPointerDown={startResize} title="Drag to resize the timeline" role="separator" aria-orientation="horizontal" />
      <section className="timeline-area" aria-label="Timeline">
        <TimelineToolbar />
        <Timeline />
      </section>

      <ContextMenu />
      <Toasts />
      {exportOpen && (
        <Suspense fallback={null}>
          <ExportDialog />
        </Suspense>
      )}
      {shortcutsOpen && <ShortcutsDialog />}
      {projectsOpen && <ProjectsDialog />}
      {fileDrag && (
        <div className="drop-overlay">
          <div>
            <Upload size={22} /> Drop to import
          </div>
        </div>
      )}
    </div>
  );
}

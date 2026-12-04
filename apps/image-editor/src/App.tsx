import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  Check,
  CircleAlert,
  CircleDashed,
  Crop,
  Download,
  Eye,
  FilePlus2,
  Image as ImageIcon,
  ImagePlus,
  Layers,
  Lock,
  Maximize,
  MousePointer2,
  Palette,
  PenLine,
  Redo2,
  ScanFace,
  Shapes,
  SlidersHorizontal,
  Smile,
  Sparkles,
  Type,
  Undo2,
  Wand2,
  X,
  ZoomIn,
  ZoomOut,
  Zap,
} from 'lucide-react';
import {
  AppShell,
  BrowserSupport,
  Button,
  DropOverlay,
  DropZone,
  Toaster,
  pickFiles,
  toast,
  useBeforeUnload,
  useFileDrop,
  useIncomingFiles,
  useObjectUrl,
  usePersistentState,
  useWebMcpTools,
  type LibraryImport,
} from '@framelumo/ui';
import { filterMedia } from '@framelumo/media/tools';
import { pageTitle } from '@framelumo/media/site';
import { addImageLayer, addSticker, addText, autoEnhance, newCanvas, openImage } from './editor/actions';
import { deleteEdit, getEditsVersion, getSaveStatus, isSaved, listEdits, onEditsChange, onSaveStatus, resumeEdit, saveNow, startAutosave, worthSaving, type EditSummary } from './editor/autosave';
import { closeDoc, duplicateLayer, getState, isLocalNeutral, redo, removeLayer, removeMask, select, selectMask, setTool, subscribe, undo, updateLayer, type EditorState, type Layer, type ToolId } from './editor/doc';
import { editedName } from './editor/export';
import { DEFAULT_OPTIONS, type ToolOptions } from './editor/options';
import { DEFAULT_TEXT_STYLE, type TextStyle } from './editor/text-styles';
import { Stage, type StageController } from './components/Stage';
import { AdjustPanel, CropPanel, DrawPanel, FilterPanel, LayerProps, LayersPanel, RedactPanel, ShapePanel, StickerPanel, TextPanel } from './components/Panels';
import { CANVAS_PRESETS, ExportDialog, NewCanvasDialog } from './components/Dialogs';
import type { PaintMode } from './components/MaskPanel';

/** Loaded when the Masks tool is first opened, to keep the first load small. */
const MaskPanel = lazy(() => import('./components/MaskPanel').then((m) => ({ default: m.MaskPanel })));

/** The tools for AI agents (WebMCP), loaded only in browsers that support it. */
const loadAgentTools = () => import('./webmcp');

const ACCENT: [string, string] = ['#f59e0b', '#ec4899'];
const ACCEPT = 'image/*,.heic,.heif,.avif,.webp,.svg';

const TOOLS: { id: ToolId; label: string; key: string; icon: typeof Crop }[] = [
  { id: 'select', label: 'Move', key: 'v', icon: MousePointer2 },
  { id: 'crop', label: 'Crop', key: 'c', icon: Crop },
  { id: 'adjust', label: 'Adjust', key: 'a', icon: SlidersHorizontal },
  { id: 'filter', label: 'Filters', key: 'f', icon: Palette },
  { id: 'mask', label: 'Masks', key: 'm', icon: CircleDashed },
  { id: 'text', label: 'Text', key: 't', icon: Type },
  { id: 'draw', label: 'Draw', key: 'b', icon: PenLine },
  { id: 'shape', label: 'Shapes', key: 's', icon: Shapes },
  { id: 'sticker', label: 'Stickers', key: 'e', icon: Smile },
  { id: 'redact', label: 'Blur', key: 'r', icon: ScanFace },
  { id: 'layers', label: 'Layers', key: 'l', icon: Layers },
];

const TOOL_TITLE: Record<ToolId, string> = {
  select: 'Move & arrange',
  crop: 'Crop & rotate',
  adjust: 'Adjust',
  filter: 'Filters',
  mask: 'Masks · edit part of the photo',
  text: 'Text',
  draw: 'Draw',
  shape: 'Shapes',
  sticker: 'Stickers',
  redact: 'Blur & pixelate',
  layers: 'Layers',
};

/** Which tool edits a kind of layer. */
const LAYER_TOOL: Partial<Record<Layer['type'], ToolId>> = { text: 'text', shape: 'shape', redact: 'redact', draw: 'draw' };

const useEditor = (): EditorState => useSyncExternalStore(subscribe, getState);

const isOptions = (v: unknown): v is ToolOptions => !!v && typeof v === 'object' && 'brush' in v && 'shape' in v && 'redact' in v;

export function App() {
  const state = useEditor();
  const saveStatus = useSyncExternalStore(onSaveStatus, getSaveStatus);
  const [opening, setOpening] = useState(false);
  const [newOpen, setNewOpen] = useState(false);

  useEffect(() => startAutosave(), []);

  const open = useCallback(async (file: File) => {
    setOpening(true);
    try {
      // The picture being replaced stays in "Continue editing".
      await saveNow();
      const { scaled } = await openImage(file);
      if (scaled) toast('This picture is larger than your graphics card can edit at once, so it was scaled down.', { tone: 'info' });
    } catch (e) {
      toast((e as Error).message, { tone: 'error' });
    } finally {
      setOpening(false);
    }
  }, []);

  const onFiles = useCallback(
    (files: File[]) => {
      const images = filterMedia(files, ['image']);
      if (!images.length) {
        if (files.length) toast(`${files[0].name} isn’t an image.`, { tone: 'error' });
        return;
      }
      const doc = getState().doc;
      if (!doc) {
        void open(images[0]);
        return;
      }
      // While editing, dropped or pasted pictures become layers.
      void (async () => {
        for (const f of images) {
          try {
            await addImageLayer(f);
          } catch (e) {
            toast((e as Error).message, { tone: 'error' });
          }
        }
        toast(images.length === 1 ? 'Added as a layer.' : `Added ${images.length} pictures as layers.`, { action: images.length === 1 ? { label: 'Open instead', onClick: () => void open(images[0]) } : undefined });
      })();
    },
    [open],
  );

  const library: LibraryImport = { accept: ['image'], onFiles: (files) => files[0] && void open(files[0]) };
  const dragging = useFileDrop(onFiles, { accept: ACCEPT }, (bad) => toast(`${bad[0].name} isn’t an image.`, { tone: 'error' }));
  useIncomingFiles((r) => {
    const images = filterMedia(r.files, ['image']);
    if (images.length) void open(images[0]);
  });

  const resume = useCallback(async (id: string) => {
    setOpening(true);
    try {
      await resumeEdit(id);
    } catch (e) {
      toast((e as Error).message, { tone: 'error', action: { label: 'Remove it', onClick: () => void deleteEdit(id) } });
    } finally {
      setOpening(false);
    }
  }, []);

  const [exportedDoc, setExportedDoc] = useState<unknown>(null);
  // Edits are saved in the browser as you work: warn only when that is not done (or not possible).
  const dirty = !!state.doc && state.past.length > 0 && exportedDoc !== state.doc && (saveStatus === 'error' || saveStatus === 'off' || !isSaved(state));
  useBeforeUnload(dirty, saveStatus === 'error' || saveStatus === 'off' ? 'Your edits are not exported yet.' : 'Your last edit is still being saved.');

  useEffect(() => {
    document.title = state.doc ? `${state.name} · Image Editor · Framelumo` : pageTitle;
  }, [state.doc, state.name]);

  const createCanvas = async (w: number, h: number, bg: string | null, name: string) => {
    await saveNow();
    newCanvas(w, h, bg, name);
    setNewOpen(false);
    setTool('text');
  };

  useWebMcpTools(loadAgentTools, (m) => m.editorTools({ openFile: open }));

  return (
    <AppShell title="Image Editor" icon="./favicon.svg" accent={ACCENT} tool="image-editor" library={library}>
      <DropOverlay visible={dragging} label={state.doc ? 'Drop to add as a layer' : 'Drop to edit'} />
      <BrowserSupport required={['webgl2']} />
      {state.doc ? (
        <Editor state={state as EditorState & { doc: NonNullable<EditorState['doc']> }} onOpen={async () => {
          const [f] = await pickFiles(ACCEPT, false);
          if (f) void open(f);
        }} onNew={() => setNewOpen(true)} onExported={() => setExportedDoc(getState().doc)} />
      ) : (
        <Landing onFiles={onFiles} dragging={dragging} library={library} opening={opening} onBlank={(w, h) => void createCanvas(w, h, '#ffffff', 'design')} onCustom={() => setNewOpen(true)} onResume={resume} />
      )}
      <NewCanvasDialog open={newOpen} onClose={() => setNewOpen(false)} onCreate={createCanvas} />
      <Toaster />
    </AppShell>
  );
}

function Editor({ state, onOpen, onNew, onExported }: { state: EditorState & { doc: NonNullable<EditorState['doc']> }; onOpen: () => void; onNew: () => void; onExported: () => void }) {
  const { doc, tool, selected } = state;
  const [stored, setStored] = usePersistentState<ToolOptions>('framelumo.editor.options', DEFAULT_OPTIONS, isOptions);
  const options = useMemo(
    () => ({ ...DEFAULT_OPTIONS, ...stored, brush: { ...DEFAULT_OPTIONS.brush, ...stored.brush }, maskBrush: { ...DEFAULT_OPTIONS.maskBrush, ...stored.maskBrush }, shape: { ...DEFAULT_OPTIONS.shape, ...stored.shape }, redact: { ...DEFAULT_OPTIONS.redact, ...stored.redact } }),
    [stored],
  );
  const setOptions = useCallback((fn: (o: ToolOptions) => ToolOptions) => setStored((o) => fn({ ...DEFAULT_OPTIONS, ...o })), [setStored]);
  const [textStyle, setTextStyle] = usePersistentState<TextStyle>('framelumo.editor.text', DEFAULT_TEXT_STYLE);
  const [compare, setCompare] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [exportOpen, setExportOpen] = useState(false);
  const [focusText, setFocusText] = useState(0);
  const [autoBusy, setAutoBusy] = useState(false);
  const controller = useRef<StageController | null>(null);
  const drawLayerRef = useRef<string | null>(null);
  const [paint, setPaint] = useState<PaintMode>('off');
  const [hoverMask, setHoverMask] = useState<string | null>(null);

  const layer = doc.layers.find((l) => l.id === selected) ?? null;
  const mask = doc.masks.find((m) => m.id === state.mask) ?? null;

  // A brush mask paints right away; other masks are moved with their handles until "Add" or "Erase".
  useEffect(() => {
    setPaint(mask?.kind === 'brush' ? 'add' : 'off');
  }, [state.mask]); // only when another mask is picked

  // Tint the mask being edited while it has no adjustments yet (so you see what it selects), when
  // asked to, or while hovering it in the list.
  const overlay = tool !== 'mask' ? null : hoverMask && hoverMask !== state.mask ? hoverMask : mask && (options.maskOverlay || isLocalNeutral(mask.adjust)) ? mask.id : hoverMask;

  // The draw tool continues a selected drawing; otherwise strokes start a new layer.
  useEffect(() => {
    if (tool === 'draw') drawLayerRef.current = layer?.type === 'draw' ? layer.id : null;
    else drawLayerRef.current = null;
  }, [tool]); // only when the tool changes

  const panelTool: ToolId = tool === 'select' && layer && LAYER_TOOL[layer.type] ? LAYER_TOOL[layer.type]! : tool;

  const addTextAt = (preset?: Partial<TextStyle>, text?: string, at?: [number, number]) => {
    const l = addText({ ...textStyle, ...preset }, text ?? 'Your text', at);
    if (l) {
      setTool('text');
      setFocusText((n) => n + 1);
    }
  };

  const runAuto = () => {
    setAutoBusy(true);
    requestAnimationFrame(() => {
      try {
        autoEnhance();
        toast('Enhanced. Fine-tune with the sliders, or undo with Ctrl+Z.', { tone: 'success' });
      } catch (e) {
        toast((e as Error).message, { tone: 'error' });
      } finally {
        setAutoBusy(false);
      }
    });
  };

  const addPicture = async () => {
    const [f] = await pickFiles('image/*', false);
    if (!f) return;
    try {
      await addImageLayer(f);
      setTool('select');
    } catch (e) {
      toast((e as Error).message, { tone: 'error' });
    }
  };

  // Keyboard shortcuts.
  const keyState = useRef({ tool, selected, layer, zoom, mask: state.mask });
  keyState.current = { tool, selected, layer, zoom, mask: state.mask };
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement | null)?.closest('input, textarea, select, [contenteditable="true"]');
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (mod && k === 'z' && !typing) {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      if (mod && k === 'y' && !typing) {
        e.preventDefault();
        redo();
        return;
      }
      if (mod && (k === 's' || k === 'e')) {
        e.preventDefault();
        setExportOpen(true);
        return;
      }
      if (mod && k === '0') {
        e.preventDefault();
        controller.current?.fit();
        return;
      }
      if (mod && k === '1') {
        e.preventDefault();
        controller.current?.zoomTo(1);
        return;
      }
      if (mod && (k === '=' || k === '+')) {
        e.preventDefault();
        controller.current?.zoomBy(1.25);
        return;
      }
      if (mod && k === '-') {
        e.preventDefault();
        controller.current?.zoomBy(0.8);
        return;
      }
      if (typing) return;
      const { selected: sel, layer: l, zoom: z } = keyState.current;
      if (mod && k === 'd' && sel) {
        e.preventDefault();
        duplicateLayer(sel);
        return;
      }
      if (mod || e.altKey) return;
      const inMasks = keyState.current.tool === 'mask';
      if ((e.key === 'Delete' || e.key === 'Backspace') && inMasks && keyState.current.mask) {
        e.preventDefault();
        removeMask(keyState.current.mask);
        return;
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && sel) {
        e.preventDefault();
        removeLayer(sel);
        return;
      }
      if (e.key === 'Escape') {
        if (keyState.current.tool === 'crop') setTool('adjust');
        else if (inMasks) selectMask(null);
        else select(null);
        return;
      }
      if (inMasks && k === 'o') {
        setOptions((o) => ({ ...o, maskOverlay: !o.maskOverlay }));
        return;
      }
      if ((inMasks || keyState.current.tool === 'draw') && (e.key === '[' || e.key === ']')) {
        const up = e.key === ']';
        setOptions((o) =>
          inMasks
            ? { ...o, maskBrush: { ...DEFAULT_OPTIONS.maskBrush, ...o.maskBrush, size: Math.round(Math.min(400, Math.max(2, (o.maskBrush?.size ?? 90) * (up ? 1.15 : 1 / 1.15)))) } }
            : { ...o, brush: { ...o.brush, size: Math.round(Math.min(100, Math.max(1, o.brush.size * (up ? 1.15 : 1 / 1.15) + (up ? 0.5 : -0.5)))) } },
        );
        return;
      }
      if (e.key === '\\') {
        setCompare(true);
        return;
      }
      if (l && !l.locked && e.key.startsWith('Arrow')) {
        e.preventDefault();
        const step = (e.shiftKey ? 10 : 1) / z;
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
        const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
        updateLayer(l.id, { x: l.x + dx, y: l.y + dy }, `nudge:${l.id}`);
        return;
      }
      const t = TOOLS.find((x) => x.key === k);
      if (t && !e.repeat) setTool(t.id);
    };
    const up = (e: KeyboardEvent) => {
      if (e.key === '\\') setCompare(false);
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  }, []);

  useEffect(() => {
    document.body.classList.add('ie-editing');
    return () => document.body.classList.remove('ie-editing');
  }, []);

  let panel: React.ReactNode;
  switch (panelTool) {
    case 'crop':
      panel = <CropPanel doc={doc} options={options} setOptions={setOptions} />;
      break;
    case 'adjust':
      panel = <AdjustPanel doc={doc} onAuto={runAuto} autoBusy={autoBusy} />;
      break;
    case 'filter':
      panel = <FilterPanel doc={doc} />;
      break;
    case 'mask':
      panel = (
        <Suspense fallback={null}>
          <MaskPanel doc={doc} maskId={state.mask} options={options} setOptions={setOptions} paint={paint} setPaint={setPaint} onHover={setHoverMask} />
        </Suspense>
      );
      break;
    case 'text':
      panel = <TextPanel doc={doc} layer={layer?.type === 'text' ? layer : null} focusSignal={focusText} onAdd={(preset, text) => addTextAt(preset, text)} textStyle={textStyle} setTextStyle={setTextStyle} />;
      break;
    case 'draw':
      panel = <DrawPanel options={options} setOptions={setOptions} drawing={!!drawLayerRef.current} onDone={() => ((drawLayerRef.current = null), select(null))} />;
      break;
    case 'shape':
      panel = <ShapePanel doc={doc} layer={layer?.type === 'shape' ? layer : null} options={options} setOptions={setOptions} />;
      break;
    case 'sticker':
      panel = <StickerPanel onAdd={(emoji) => ((addSticker(emoji), setTool('select')))} />;
      break;
    case 'redact':
      panel = <RedactPanel layer={layer?.type === 'redact' ? layer : null} options={options} setOptions={setOptions} />;
      break;
    case 'layers':
      panel = <LayersPanel doc={doc} selected={selected} onAddImage={() => void addPicture()} />;
      break;
    default:
      panel = (
        <>
          <p className="ie-note">Click a text, shape, sticker or picture to select it, then drag to move. Handles resize and rotate. Arrow keys nudge.</p>
          <LayersPanel doc={doc} selected={selected} onAddImage={() => void addPicture()} />
        </>
      );
  }

  const showLayerProps = !!layer && panelTool !== 'crop' && panelTool !== 'adjust' && panelTool !== 'filter' && panelTool !== 'mask';
  const editTool = layer ? LAYER_TOOL[layer.type] : undefined;

  return (
    <div className="ie-editor">
      <nav className="ie-rail" aria-label="Tools">
        {TOOLS.map((t) => (
          <button key={t.id} type="button" className={`ie-rail-btn${panelTool === t.id || tool === t.id ? ' is-on' : ''}`} aria-pressed={tool === t.id} title={`${t.label} (${t.key.toUpperCase()})`} onClick={() => setTool(t.id)}>
            <t.icon aria-hidden="true" />
            <span>{t.label}</span>
          </button>
        ))}
      </nav>

      <div className="ie-center">
        <div className="ie-bar">
          <div className="ie-bar-group">
            <Button size="sm" variant="ghost" iconOnly icon={<Undo2 />} title="Undo (Ctrl+Z)" disabled={!state.past.length} onClick={undo} />
            <Button size="sm" variant="ghost" iconOnly icon={<Redo2 />} title="Redo (Ctrl+Shift+Z)" disabled={!state.future.length} onClick={redo} />
          </div>
          <div className="ie-bar-group">
            <Button size="sm" variant="ghost" iconOnly icon={<ZoomOut />} className="ie-hide-xs" title="Zoom out (Ctrl+−)" onClick={() => controller.current?.zoomBy(0.8)} />
            <button type="button" className="ie-zoom fl-num" title="Fit to screen (Ctrl+0) · Shift+click for 100%" onClick={(e) => (e.shiftKey ? controller.current?.zoomTo(1) : controller.current?.fit())}>
              {Math.round(zoom * 100)}%
            </button>
            <Button size="sm" variant="ghost" iconOnly icon={<ZoomIn />} className="ie-hide-xs" title="Zoom in (Ctrl+=)" onClick={() => controller.current?.zoomBy(1.25)} />
            <Button size="sm" variant="ghost" iconOnly icon={<Maximize />} className="ie-hide-xs" title="Fit to screen (Ctrl+0)" onClick={() => controller.current?.fit()} />
          </div>
          <Button
            size="sm"
            variant={compare ? 'secondary' : 'ghost'}
            icon={<Eye />}
            className="ie-compare"
            title="Hold to see the original (or hold \)"
            onPointerDown={() => setCompare(true)}
            onPointerUp={() => setCompare(false)}
            onPointerLeave={() => setCompare(false)}
            onKeyDown={(e) => e.key === ' ' && setCompare(true)}
            onKeyUp={() => setCompare(false)}
          >
            <span className="ie-hide-sm">Before</span>
          </Button>
          <div className="ie-bar-spacer" />
          <SaveBadge state={state} />
          <span className="ie-dims fl-num ie-hide-sm" title="Export size">
            {Math.round(doc.output?.w ?? doc.geometry.crop.w)} × {Math.round(doc.output?.h ?? doc.geometry.crop.h)}
          </span>
          <Button size="sm" variant="ghost" icon={<ImagePlus />} onClick={onOpen} title="Open another picture">
            <span className="ie-hide-sm">Open</span>
          </Button>
          <Button size="sm" variant="ghost" iconOnly icon={<FilePlus2 />} className="ie-hide-xs" onClick={onNew} title="New blank canvas" />
          <Button
            size="sm"
            variant="ghost"
            iconOnly
            icon={<X />}
            className="ie-hide-xs"
            title={state.past.length ? 'Close (the edit stays saved in this browser)' : 'Close'}
            onClick={async () => {
              if (state.past.length && !(await saveNow()) && !confirm('Close this picture? Your edits could not be saved in this browser, and edits that are not exported are lost.')) return;
              closeDoc();
            }}
          />
          <Button size="sm" variant="primary" icon={<Download />} onClick={() => setExportOpen(true)}>
            Export
          </Button>
        </div>
        <Stage
          state={state}
          options={options}
          compare={compare}
          controller={controller}
          onZoom={setZoom}
          drawLayerRef={drawLayerRef}
          paint={paint}
          overlay={overlay}
          onCanvasText={(x, y) => addTextAt(undefined, undefined, [x, y])}
          onEditText={(id) => {
            select(id);
            setTool('text');
            setFocusText((n) => n + 1);
          }}
        />
      </div>

      <aside className="ie-side" aria-label={TOOL_TITLE[panelTool]}>
        <div className="ie-side-head">
          <h2>{TOOL_TITLE[panelTool]}</h2>
          {layer?.locked && (
            <span className="ie-locked" title="This layer is locked">
              <Lock aria-hidden="true" /> Locked
            </span>
          )}
        </div>
        <div className="ie-side-body">
          {panel}
          {showLayerProps && layer && (
            <>
              {editTool && editTool !== panelTool && (
                <Button size="sm" variant="secondary" block onClick={() => setTool(editTool)}>
                  Edit this {layer.type === 'redact' ? 'blur' : layer.type}
                </Button>
              )}
              <LayerProps layer={layer} />
            </>
          )}
        </div>
      </aside>

      <ExportDialog open={exportOpen} onClose={() => setExportOpen(false)} doc={doc} name={editedName(state.name)} onExported={onExported} />
    </div>
  );
}

/** Whether the edit is saved in this browser. */
function SaveBadge({ state }: { state: EditorState }) {
  const status = useSyncExternalStore(onSaveStatus, getSaveStatus);
  if (!worthSaving(state)) return null;
  if (status === 'off' || status === 'error')
    return (
      <span className="ie-save is-error ie-hide-sm" title="This browser did not let the editor save your edit (private window or full storage). Export it to keep it.">
        <CircleAlert aria-hidden="true" /> Not saved
      </span>
    );
  const done = isSaved(state);
  return (
    <span className="ie-save ie-hide-sm" title="Your edit is saved in this browser as you work: reopen it from the start page any time." aria-live="polite">
      {done && <Check aria-hidden="true" />}
      {done ? 'Saved' : 'Saving…'}
    </span>
  );
}

function ago(ms: number): string {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  const d = Math.round(s / 86400);
  return d === 1 ? 'yesterday' : `${d} days ago`;
}

function RecentCard({ edit, onResume }: { edit: EditSummary; onResume: (id: string) => void }) {
  const url = useObjectUrl(edit.thumb);
  return (
    <li className="ie-recent-item">
      <button type="button" className="ie-recent-open" onClick={() => onResume(edit.id)} aria-label={`Continue editing ${edit.name}, edited ${ago(edit.updatedAt)}`}>
        <span className="ie-recent-thumb">{url ? <img src={url} alt="" /> : <ImageIcon aria-hidden="true" />}</span>
        <strong>{edit.name}</strong>
        <span className="fl-num">
          {ago(edit.updatedAt)} · {edit.width}×{edit.height}
        </span>
      </button>
      <button
        type="button"
        className="ie-recent-remove"
        aria-label={`Remove ${edit.name} from this browser`}
        title="Remove from this browser"
        onClick={() => confirm(`Remove “${edit.name}” from this browser? This edit can’t be opened again.`) && void deleteEdit(edit.id)}
      >
        <X aria-hidden="true" />
      </button>
    </li>
  );
}

/** Edits saved in this browser, newest first. */
function RecentEdits({ onResume }: { onResume: (id: string) => void }) {
  const version = useSyncExternalStore(onEditsChange, getEditsVersion);
  const [edits, setEdits] = useState<EditSummary[]>([]);
  const [all, setAll] = useState(false);
  useEffect(() => {
    let alive = true;
    listEdits().then(
      (e) => alive && setEdits(e),
      () => alive && setEdits([]),
    );
    return () => {
      alive = false;
    };
  }, [version]);
  if (!edits.length) return null;
  const shown = all ? edits : edits.slice(0, 5);
  return (
    <section className="ie-recent" aria-labelledby="recent-heading">
      <div className="ie-recent-head">
        <h3 id="recent-heading">Continue editing</h3>
        <span>Saved in this browser</span>
        {edits.length > 5 && (
          <button type="button" className="ie-link" onClick={() => setAll(!all)}>
            {all ? 'Show fewer' : `Show all ${edits.length}`}
          </button>
        )}
      </div>
      <ul className="ie-recent-grid">
        {shown.map((e) => (
          <RecentCard key={e.id} edit={e} onResume={onResume} />
        ))}
      </ul>
    </section>
  );
}

function Landing({ onFiles, dragging, library, opening, onBlank, onCustom, onResume }: { onFiles: (f: File[]) => void; dragging: boolean; library: LibraryImport; opening: boolean; onBlank: (w: number, h: number) => void; onCustom: () => void; onResume: (id: string) => void }) {
  return (
    <div className="ie-landing">
      <div className="fl-hero">
        <h2>
          Edit photos and make graphics, <span className="fl-grad">right in your browser</span>
        </h2>
        <p>Crop and straighten, fix light and colour, add filters, text, stickers and drawings, blur faces or plates. Fast on your graphics card, and your pictures never leave your device.</p>
      </div>
      <RecentEdits onResume={onResume} />
      <DropZone onFiles={onFiles} accept={ACCEPT} multiple={false} active={dragging} disabled={opening} title={opening ? 'Opening…' : 'Drop a picture here'} hint="or click to choose. You can also paste a screenshot" formats="JPG, PNG, WebP, AVIF, GIF, SVG (HEIC in Safari)" buttonLabel="Choose a picture" icon={<Wand2 />} library={library} tool="image-editor" />
      <section className="ie-blank" aria-labelledby="blank-heading">
        <h3 id="blank-heading">Or start from a blank canvas</h3>
        <div className="ie-blank-grid">
          {CANVAS_PRESETS.slice(0, 5).map((p) => (
            <button key={p.id} type="button" className="ie-size-tile" onClick={() => onBlank(p.w, p.h)}>
              <span className="ie-size-shape" style={{ aspectRatio: `${p.w} / ${p.h}` }} />
              <strong>{p.label}</strong>
              <span>
                {p.w}×{p.h}
              </span>
            </button>
          ))}
          <button type="button" className="ie-size-tile ie-size-custom" onClick={onCustom}>
            <span className="ie-size-shape" />
            <strong>Custom size</strong>
            <span>Any size, any colour</span>
          </button>
        </div>
      </section>
      <ul className="fl-features">
        <li className="fl-feature">
          <SlidersHorizontal aria-hidden="true" />
          <div>
            <h3>Pro adjustments</h3>
            <p>Exposure, contrast, highlights, shadows, white balance, vibrance, clarity, sharpening, vignette and grain, live on your GPU.</p>
          </div>
        </li>
        <li className="fl-feature">
          <Sparkles aria-hidden="true" />
          <div>
            <h3>One-click enhance</h3>
            <p>Auto fixes the light and colour, then 24 filters give it a look. Hold “Before” to compare.</p>
          </div>
        </li>
        <li className="fl-feature">
          <Type aria-hidden="true" />
          <div>
            <h3>Text, stickers, drawing</h3>
            <p>Fonts and styles for captions, memes and posters, shapes and arrows, a pressure-sensitive pen and 100+ stickers.</p>
          </div>
        </li>
        <li className="fl-feature">
          <ScanFace aria-hidden="true" />
          <div>
            <h3>Hide what's private</h3>
            <p>Pixelate, blur or cover faces, plates and screens before you share. Nothing is uploaded, ever.</p>
          </div>
        </li>
        <li className="fl-feature">
          <Layers aria-hidden="true" />
          <div>
            <h3>Layers and undo</h3>
            <p>Every edit stays editable: move, resize, restyle or hide layers, and undo anything.</p>
          </div>
        </li>
        <li className="fl-feature">
          <Zap aria-hidden="true" />
          <div>
            <h3>Free, full resolution</h3>
            <p>Export PNG, JPG, WebP or AVIF at any size. No sign-up, no watermark, works offline.</p>
          </div>
        </li>
      </ul>
    </div>
  );
}

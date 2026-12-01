import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  Crop,
  Download,
  Eye,
  FilePlus2,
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
  usePersistentState,
  useWebMcpTools,
  type LibraryImport,
} from '@framelumo/ui';
import { filterMedia } from '@framelumo/media/tools';
import { addImageLayer, addSticker, addText, autoEnhance, newCanvas, openImage } from './editor/actions';
import { closeDoc, duplicateLayer, getState, redo, removeLayer, select, setTool, subscribe, undo, updateLayer, type EditorState, type Layer, type ToolId } from './editor/doc';
import { editedName } from './editor/export';
import { DEFAULT_OPTIONS, type ToolOptions } from './editor/options';
import { DEFAULT_TEXT_STYLE, type TextStyle } from './editor/text-styles';
import { Stage, type StageController } from './components/Stage';
import { AdjustPanel, CropPanel, DrawPanel, FilterPanel, LayerProps, LayersPanel, RedactPanel, ShapePanel, StickerPanel, TextPanel } from './components/Panels';
import { CANVAS_PRESETS, ExportDialog, NewCanvasDialog } from './components/Dialogs';

/** The tools for AI agents (WebMCP), loaded only in browsers that support it. */
const loadAgentTools = () => import('./webmcp');

const ACCENT: [string, string] = ['#f59e0b', '#ec4899'];
const ACCEPT = 'image/*,.heic,.heif,.avif,.webp,.svg';

const TOOLS: { id: ToolId; label: string; key: string; icon: typeof Crop }[] = [
  { id: 'select', label: 'Move', key: 'v', icon: MousePointer2 },
  { id: 'crop', label: 'Crop', key: 'c', icon: Crop },
  { id: 'adjust', label: 'Adjust', key: 'a', icon: SlidersHorizontal },
  { id: 'filter', label: 'Filters', key: 'f', icon: Palette },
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
  const [opening, setOpening] = useState(false);
  const [newOpen, setNewOpen] = useState(false);

  const open = useCallback(async (file: File) => {
    setOpening(true);
    try {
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

  const [exportedDoc, setExportedDoc] = useState<unknown>(null);
  const dirty = !!state.doc && state.past.length > 0 && exportedDoc !== state.doc;
  useBeforeUnload(dirty, 'Your edits are not exported yet.');

  useEffect(() => {
    document.title = state.doc ? `${state.name} · Image Editor · Framelumo` : 'Image Editor — Free photo editor in your browser, no upload · Framelumo';
  }, [state.doc, state.name]);

  const createCanvas = (w: number, h: number, bg: string | null, name: string) => {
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
        <Landing onFiles={onFiles} dragging={dragging} library={library} opening={opening} onBlank={(w, h) => createCanvas(w, h, '#ffffff', 'design')} onCustom={() => setNewOpen(true)} />
      )}
      <NewCanvasDialog open={newOpen} onClose={() => setNewOpen(false)} onCreate={createCanvas} />
      <Toaster />
    </AppShell>
  );
}

function Editor({ state, onOpen, onNew, onExported }: { state: EditorState & { doc: NonNullable<EditorState['doc']> }; onOpen: () => void; onNew: () => void; onExported: () => void }) {
  const { doc, tool, selected } = state;
  const [stored, setStored] = usePersistentState<ToolOptions>('framelumo.editor.options', DEFAULT_OPTIONS, isOptions);
  const options = useMemo(() => ({ ...DEFAULT_OPTIONS, ...stored, brush: { ...DEFAULT_OPTIONS.brush, ...stored.brush }, shape: { ...DEFAULT_OPTIONS.shape, ...stored.shape }, redact: { ...DEFAULT_OPTIONS.redact, ...stored.redact } }), [stored]);
  const setOptions = useCallback((fn: (o: ToolOptions) => ToolOptions) => setStored((o) => fn({ ...DEFAULT_OPTIONS, ...o })), [setStored]);
  const [textStyle, setTextStyle] = usePersistentState<TextStyle>('framelumo.editor.text', DEFAULT_TEXT_STYLE);
  const [compare, setCompare] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [exportOpen, setExportOpen] = useState(false);
  const [focusText, setFocusText] = useState(0);
  const [autoBusy, setAutoBusy] = useState(false);
  const controller = useRef<StageController | null>(null);
  const drawLayerRef = useRef<string | null>(null);

  const layer = doc.layers.find((l) => l.id === selected) ?? null;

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
  const keyState = useRef({ tool, selected, layer, zoom });
  keyState.current = { tool, selected, layer, zoom };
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
      if ((e.key === 'Delete' || e.key === 'Backspace') && sel) {
        e.preventDefault();
        removeLayer(sel);
        return;
      }
      if (e.key === 'Escape') {
        if (keyState.current.tool === 'crop') setTool('adjust');
        else select(null);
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

  const showLayerProps = !!layer && panelTool !== 'crop' && panelTool !== 'adjust' && panelTool !== 'filter';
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
          <span className="ie-dims fl-num ie-hide-sm" title="Export size">
            {Math.round(doc.output?.w ?? doc.geometry.crop.w)} × {Math.round(doc.output?.h ?? doc.geometry.crop.h)}
          </span>
          <Button size="sm" variant="ghost" icon={<ImagePlus />} onClick={onOpen} title="Open another picture">
            <span className="ie-hide-sm">Open</span>
          </Button>
          <Button size="sm" variant="ghost" iconOnly icon={<FilePlus2 />} className="ie-hide-xs" onClick={onNew} title="New blank canvas" />
          <Button size="sm" variant="ghost" iconOnly icon={<X />} className="ie-hide-xs" title="Close" onClick={() => (state.past.length && !confirm('Close this picture? Edits that are not exported are lost.') ? undefined : closeDoc())} />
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

function Landing({ onFiles, dragging, library, opening, onBlank, onCustom }: { onFiles: (f: File[]) => void; dragging: boolean; library: LibraryImport; opening: boolean; onBlank: (w: number, h: number) => void; onCustom: () => void }) {
  return (
    <div className="ie-landing">
      <div className="fl-hero">
        <h2>
          Edit photos and make graphics, <span className="fl-grad">right in your browser</span>
        </h2>
        <p>Crop and straighten, fix light and colour, add filters, text, stickers and drawings, blur faces or plates. Fast on your graphics card, and your pictures never leave your device.</p>
      </div>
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

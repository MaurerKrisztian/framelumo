import { useEffect, useMemo, useState } from 'react';
import { ClipboardCopy, Download, Link2, Link2Off } from 'lucide-react';
import { Button, Dialog, Field, OpenInMenu, Segmented, SaveToLibraryButton, toast, usePersistentState, type LazyFile } from '@framelumo/ui';
import { downloadFile } from '@framelumo/media/download';
import { formatBytes } from '@framelumo/media/format';
import { outputSize, setOutputSize, type Doc } from '../editor/doc';
import { encode, exportImage, FORMAT_INFO, isExportFormat, type ExportFormat } from '../editor/export';
import { maxTextureSize, renderOutput } from '../editor/render';
import { ColorPicker, Slider } from './controls';

export interface ExportPrefs {
  format: ExportFormat;
  quality: number;
}

const isPrefs = (v: unknown): v is ExportPrefs => !!v && typeof v === 'object' && isExportFormat((v as ExportPrefs).format) && typeof (v as ExportPrefs).quality === 'number';

export function useExportPrefs() {
  return usePersistentState<ExportPrefs>('framelumo.editor.export', { format: 'jpeg', quality: 88 }, isPrefs);
}

/** Size, format and quality of the export, with a live file-size estimate. */
export function ExportDialog({ open, onClose, doc, name, onExported }: { open: boolean; onClose: () => void; doc: Doc; name: string; onExported: () => void }) {
  const [prefs, setPrefs] = useExportPrefs();
  const [fileName, setFileName] = useState(name);
  const [background, setBackground] = useState<string | null>(null);
  const [lock, setLock] = useState(true);
  const [estimate, setEstimate] = useState<{ size: number; key: string } | 'busy' | null>(null);
  const [busy, setBusy] = useState(false);
  const size = outputSize(doc);
  const crop = doc.geometry.crop;
  const info = FORMAT_INFO[prefs.format];
  const max = maxTextureSize();
  const [w, setW] = useState(String(size.w));
  const [h, setH] = useState(String(size.h));

  useEffect(() => {
    if (!open) return;
    setFileName(name);
  }, [open, name]);
  useEffect(() => {
    setW(String(size.w));
    setH(String(size.h));
  }, [size.w, size.h]);

  const opts = useMemo(() => ({ format: prefs.format, quality: prefs.quality, background: info.alpha ? background : (background ?? '#ffffff') }), [prefs.format, prefs.quality, background, info.alpha]);
  const key = JSON.stringify([doc, opts]);

  // Estimate the file size (not for AVIF, which takes a while to encode).
  useEffect(() => {
    if (!open || prefs.format === 'avif') {
      setEstimate(null);
      return;
    }
    let alive = true;
    setEstimate('busy');
    const t = setTimeout(async () => {
      try {
        const canvas = await renderOutput(doc, { background: opts.background });
        const blob = await encode(canvas, opts.format, opts.quality);
        if (alive) setEstimate({ size: blob.size, key });
      } catch {
        if (alive) setEstimate(null);
      }
    }, 450);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [open, key]); // `key` covers the doc and the options

  const applySize = (nw: number, nh: number) => {
    const W = Math.max(1, Math.min(max, Math.round(nw)));
    const H = Math.max(1, Math.min(max, Math.round(nh)));
    setOutputSize({ w: W, h: H });
  };
  const onW = (v: string) => {
    setW(v);
    const n = Number(v);
    if (n > 0) {
      const nh = lock ? (n * crop.h) / crop.w : size.h;
      if (lock) setH(String(Math.round(nh)));
      applySize(n, nh);
    }
  };
  const onH = (v: string) => {
    setH(v);
    const n = Number(v);
    if (n > 0) {
      const nw = lock ? (n * crop.w) / crop.h : size.w;
      if (lock) setW(String(Math.round(nw)));
      applySize(nw, n);
    }
  };

  const make = () => exportImage(doc, fileName, opts);
  const lazy: LazyFile = { name: `${fileName}.${info.ext}`, type: info.type, load: make };

  const download = async () => {
    setBusy(true);
    try {
      const file = await make();
      downloadFile(file, file.name);
      onExported();
      toast(`Saved ${file.name} (${formatBytes(file.size)})`, { tone: 'success' });
    } catch (e) {
      toast((e as Error).message, { tone: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const canCopy = typeof ClipboardItem !== 'undefined' && !!navigator.clipboard?.write;
  const copy = async () => {
    try {
      const canvas = await renderOutput(doc, { background: opts.background });
      const blob = await encode(canvas, 'png', 100);
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      toast('Copied to the clipboard. Paste it anywhere.', { tone: 'success' });
    } catch (e) {
      toast(`Couldn't copy: ${(e as Error).message}`, { tone: 'error' });
    }
  };

  const scalePct = Math.round((size.w / crop.w) * 100);

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Export"
      footer={
        <>
          {canCopy && (
            <Button variant="ghost" icon={<ClipboardCopy />} onClick={() => void copy()}>
              Copy
            </Button>
          )}
          <OpenInMenu file={lazy} from="image-editor" save={false} />
          <SaveToLibraryButton file={lazy} from="image-editor" size="md" />
          <Button variant="primary" icon={<Download />} loading={busy} onClick={() => void download()}>
            Download
          </Button>
        </>
      }
    >
      <div className="ie-export">
        <Field label="File name">
          <div className="fl-input-group">
            <input className="fl-input" value={fileName} onChange={(e) => setFileName(e.target.value)} aria-label="File name" />
            <span className="fl-input-suffix">.{info.ext}</span>
          </div>
        </Field>
        <Field label="Format" hint={info.hint}>
          <Segmented<ExportFormat>
            label="Format"
            value={prefs.format}
            onChange={(format) => setPrefs({ ...prefs, format })}
            options={(Object.keys(FORMAT_INFO) as ExportFormat[]).map((f) => ({ value: f, label: FORMAT_INFO[f].label }))}
          />
        </Field>
        {info.lossy && <Slider label="Quality" value={prefs.quality} min={30} max={100} format={(v) => `${v}%`} onChange={(quality) => setPrefs({ ...prefs, quality })} />}
        <Field label="Size" aside={`${scalePct}% · ${size.w}×${size.h}`}>
          <div className="ie-size-row">
            <input className="fl-input" inputMode="numeric" value={w} onChange={(e) => onW(e.target.value)} aria-label="Width in pixels" />
            <button type="button" className={`ie-icon-toggle${lock ? ' is-on' : ''}`} aria-pressed={lock} title={lock ? 'Keep the proportions' : 'Free proportions'} onClick={() => setLock(!lock)}>
              {lock ? <Link2 aria-hidden="true" /> : <Link2Off aria-hidden="true" />}
            </button>
            <input className="fl-input" inputMode="numeric" value={h} onChange={(e) => onH(e.target.value)} aria-label="Height in pixels" />
          </div>
          <div className="ie-chips">
            {[25, 50, 75, 100].map((p) => (
              <button key={p} type="button" className={`ie-chip${scalePct === p ? ' is-on' : ''}`} onClick={() => (p === 100 ? setOutputSize(null) : applySize((crop.w * p) / 100, (crop.h * p) / 100))}>
                {p}%
              </button>
            ))}
            {Math.max(crop.w, crop.h) > 2048 && (
              <button type="button" className="ie-chip" onClick={() => applySize((crop.w * 2048) / Math.max(crop.w, crop.h), (crop.h * 2048) / Math.max(crop.w, crop.h))}>
                2048 px
              </button>
            )}
          </div>
        </Field>
        {(!info.alpha || doc.blank || !!doc.cutout) && (
          <Field label={info.alpha ? 'Background' : 'Background (JPG has no transparency)'}>
            <ColorPicker label="Background" value={info.alpha ? background : (background ?? '#ffffff')} allowNone={info.alpha} onChange={setBackground} />
          </Field>
        )}
        {doc.cutout && !info.alpha && <p className="ie-note">The background is removed: pick PNG or WebP to keep it transparent.</p>}
        <div className="ie-estimate fl-num">
          {prefs.format === 'avif' ? 'AVIF takes a few seconds to save; the size shows when it is done.' : estimate === 'busy' ? 'Estimating size…' : estimate ? <>About {formatBytes(estimate.size)}</> : null}
        </div>
      </div>
    </Dialog>
  );
}

export const CANVAS_PRESETS = [
  { id: 'square', label: 'Square post', w: 1080, h: 1080, hint: 'Instagram, Facebook' },
  { id: 'portrait', label: 'Portrait post', w: 1080, h: 1350, hint: '4:5' },
  { id: 'story', label: 'Story or Reel', w: 1080, h: 1920, hint: '9:16' },
  { id: 'thumbnail', label: 'YouTube thumbnail', w: 1280, h: 720, hint: '16:9' },
  { id: 'landscape', label: 'Landscape post', w: 1600, h: 900, hint: 'X, LinkedIn' },
  { id: 'banner', label: 'Header banner', w: 1500, h: 500, hint: '3:1' },
  { id: 'slide', label: 'Presentation', w: 1920, h: 1080, hint: 'Full HD' },
  { id: 'a4', label: 'A4 print', w: 2480, h: 3508, hint: '300 dpi' },
];

/** A blank canvas: a size preset or custom, and a background. */
export function NewCanvasDialog({ open, onClose, onCreate }: { open: boolean; onClose: () => void; onCreate: (w: number, h: number, bg: string | null, name: string) => void }) {
  const [w, setW] = useState('1080');
  const [h, setH] = useState('1080');
  const [bg, setBg] = useState<string | null>('#ffffff');
  const [preset, setPreset] = useState('square');
  const W = Number(w);
  const H = Number(h);
  const valid = W >= 16 && H >= 16 && W <= 8192 && H <= 8192;
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="New blank canvas"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!valid} onClick={() => onCreate(W, H, bg, CANVAS_PRESETS.find((p) => p.id === preset)?.label.toLowerCase().replace(/\s+/g, '-') ?? 'design')}>
            Create
          </Button>
        </>
      }
    >
      <div className="ie-presets-grid">
        {CANVAS_PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            className={`ie-size-tile${preset === p.id ? ' is-on' : ''}`}
            onClick={() => {
              setPreset(p.id);
              setW(String(p.w));
              setH(String(p.h));
            }}
          >
            <span className="ie-size-shape" style={{ aspectRatio: `${p.w} / ${p.h}` }} />
            <strong>{p.label}</strong>
            <span>
              {p.w}×{p.h} · {p.hint}
            </span>
          </button>
        ))}
      </div>
      <Field label="Custom size (pixels)">
        <div className="ie-size-row">
          <input
            className="fl-input"
            inputMode="numeric"
            value={w}
            onChange={(e) => {
              setW(e.target.value);
              setPreset('custom');
            }}
            aria-label="Width"
          />
          <span className="fl-dim">×</span>
          <input
            className="fl-input"
            inputMode="numeric"
            value={h}
            onChange={(e) => {
              setH(e.target.value);
              setPreset('custom');
            }}
            aria-label="Height"
          />
        </div>
      </Field>
      <Field label="Background">
        <ColorPicker label="Background" value={bg} allowNone onChange={setBg} />
      </Field>
      {!valid && <p className="ie-note ie-warn">Width and height must be between 16 and 8192 pixels.</p>}
    </Dialog>
  );
}

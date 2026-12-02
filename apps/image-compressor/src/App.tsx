import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Archive, Check, Download, FilePlus2, FolderPlus, ImageDown, Layers, Lock, Maximize2, RotateCcw, Scale, Trash2, X, Zap } from 'lucide-react';
import {
  AppShell,
  Badge,
  BrowserSupport,
  Button,
  DropOverlay,
  DropZone,
  OpenInMenu,
  Spinner,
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
import { downloadFile } from '@framelumo/media/download';
import { formatBytes, percentChange } from '@framelumo/media/format';
import { filterMedia } from '@framelumo/media/tools';
import { saveToLibrary } from '@framelumo/media/library';
import { pageTitle } from '@framelumo/media/site';
import { createZip } from '@framelumo/media/zip';
import { SettingsPanel } from './components/SettingsPanel';
import { CompareDialog } from './components/CompareDialog';
import { addFiles, apply, clearImages, isBusy, removeImage, retry, useImages, type ImageJob } from './images';
import { DEFAULT_SETTINGS, FORMAT_LABEL, sanitizeSettings, type Settings } from './settings';

/** The tools for AI agents (WebMCP), loaded only in browsers that support it. */
const loadAgentTools = () => import('./webmcp');

const ACCENT: [string, string] = ['#38bdf8', '#a3e635'];
const ACCEPT = 'image/*,.heic,.heif,.avif,.webp,.svg';
const canWasm = typeof WebAssembly !== 'undefined';

export function App() {
  const [stored, setStored] = usePersistentState<Settings>('framelumo.images.settings', DEFAULT_SETTINGS);
  const settings = useMemo(() => sanitizeSettings(stored), [stored]);
  const { jobs } = useImages();
  const [compare, setCompare] = useState<string | null>(null);
  const [zipping, setZipping] = useState(false);

  const onFiles = useCallback((files: File[]) => addFiles(files, settings), [settings]);
  const library: LibraryImport = { accept: ['image'], onFiles, multiple: true };
  const [savingAll, setSavingAll] = useState(false);
  const dragging = useFileDrop(onFiles, { accept: ACCEPT }, (bad) => toast(`${bad.length === 1 ? `"${bad[0].name}" isn't` : `${bad.length} files aren't`} an image.`, { tone: 'error' }));

  useIncomingFiles((r) => {
    const images = filterMedia(r.files, ['image']);
    if (images.length) onFiles(images);
  });
  useWebMcpTools(loadAgentTools, (m) => m.compressorTools({ settings, setSettings: setStored }));

  // Re-encode what changed, shortly after the settings settle.
  useEffect(() => {
    const t = setTimeout(() => apply(settings), 250);
    return () => clearTimeout(t);
  }, [settings]);

  const busy = jobs.some((j) => j.status === 'running' || j.status === 'queued');
  useBeforeUnload(busy, 'Images are still being compressed.');

  const done = jobs.filter((j) => j.status === 'done' && j.result);
  const before = done.reduce((n, j) => n + j.file.size, 0);
  const after = done.reduce((n, j) => n + j.result!.file.size, 0);
  const running = jobs.filter((j) => j.status === 'running' || j.status === 'queued').length;

  useEffect(() => {
    const base = 'Image Compressor · Framelumo';
    document.title = running ? `${running} left · ${base}` : done.length ? `✓ ${formatBytes(before - after)} saved · ${base}` : pageTitle;
  }, [running, done.length, before, after]);

  const downloadAll = async () => {
    if (done.length === 1) return downloadFile(done[0].result!.file, done[0].result!.file.name);
    setZipping(true);
    try {
      const zip = await createZip(done.map((j) => ({ name: j.result!.file.name, blob: j.result!.file, lastModified: j.file.lastModified })));
      downloadFile(zip, `compressed-images-${done.length}.zip`);
    } catch (e) {
      toast((e as Error).message, { tone: 'error' });
    } finally {
      setZipping(false);
    }
  };

  const comparing = jobs.find((j) => j.id === compare && j.result);

  return (
    <AppShell title="Image Compressor" icon="./favicon.svg" accent={ACCENT} tool="image-compressor" library={library}>
      <DropOverlay visible={dragging} label="Drop to add images" />
      <BrowserSupport required={['wasm-simd', 'offscreen-canvas']} />

      {jobs.length === 0 ? (
        <Landing onFiles={onFiles} dragging={dragging} library={library} />
      ) : (
        <div className="ic-layout">
          <section className="ic-list" aria-label="Images">
            <div className="ic-list-head">
              <div>
                <strong>
                  {jobs.length} image{jobs.length === 1 ? '' : 's'}
                </strong>
                {done.length > 0 && (
                  <span className="fl-dim">
                    {' '}
                    · {formatBytes(before)} → {formatBytes(after)}{' '}
                    <span className={after <= before ? 'ic-saved' : 'ic-grew'}>({Math.round(percentChange(before, after))}%)</span>
                  </span>
                )}
              </div>
              <div className="fl-btn-row">
                <Button size="sm" variant="secondary" icon={<FilePlus2 />} onClick={async () => onFiles(await pickFiles(ACCEPT))}>
                  Add images
                </Button>
                <Button size="sm" variant="ghost" icon={<Trash2 />} onClick={clearImages}>
                  Clear
                </Button>
              </div>
            </div>
            <ul className="ic-cards">
              {jobs.map((job) => (
                <ImageCard key={job.id} job={job} onCompare={setCompare} />
              ))}
            </ul>
          </section>

          <aside className="ic-side">
            <div className="fl-panel fl-panel-pad">
              <SettingsPanel settings={settings} onChange={setStored} canAvif={canWasm} />
              <div className="ic-actions">
                {running > 0 ? (
                  <div className="ic-status fl-dim">
                    <Spinner /> Compressing {running} image{running === 1 ? '' : 's'}…
                  </div>
                ) : (
                  done.length > 0 && (
                    <p className="fl-hint ic-center">
                      Saved {formatBytes(Math.max(0, before - after))} on {done.length} image{done.length === 1 ? '' : 's'}.
                    </p>
                  )
                )}
                <Button variant="primary" size="lg" block icon={done.length > 1 ? <Archive /> : <Download />} disabled={!done.length || zipping || isBusy()} loading={zipping} onClick={() => void downloadAll()}>
                  {done.length > 1 ? `Download all (${done.length}) as ZIP` : 'Download'}
                </Button>
                {done.length > 1 && (
                  <Button
                    variant="secondary"
                    block
                    icon={<FolderPlus />}
                    disabled={isBusy()}
                    loading={savingAll}
                    onClick={async () => {
                      setSavingAll(true);
                      try {
                        for (const j of done) await saveToLibrary(j.result!.file, { from: 'image-compressor' });
                        toast(`Saved ${done.length} images to My files.`, { tone: 'success' });
                      } catch (e) {
                        toast((e as Error).message, { tone: 'error' });
                      } finally {
                        setSavingAll(false);
                      }
                    }}
                  >
                    Save all to My files
                  </Button>
                )}
              </div>
            </div>
          </aside>
        </div>
      )}

      {comparing && <CompareDialog job={comparing} onClose={() => setCompare(null)} />}
      <Toaster />
    </AppShell>
  );
}

const ImageCard = memo(function ImageCard({ job, onCompare }: { job: ImageJob; onCompare: (id: string) => void }) {
  const r = job.result;
  const change = r ? percentChange(job.file.size, r.file.size) : 0;
  return (
    <li className={`ic-card is-${job.status}`}>
      <button type="button" className="ic-thumb" onClick={() => r && onCompare(job.id)} disabled={!r} title={r ? 'Compare before and after' : undefined}>
        <img src={r?.url ?? job.url} alt="" loading="lazy" decoding="async" />
        {r && (
          <span className="ic-thumb-zoom">
            <Maximize2 aria-hidden="true" />
          </span>
        )}
      </button>
      <div className="ic-card-body">
        <div className="ic-card-head">
          <div className="ic-name" title={job.file.name}>
            {job.file.name}
          </div>
          <Button size="sm" variant="ghost" iconOnly icon={<X />} title={`Remove ${job.file.name}`} onClick={() => removeImage(job.id)} />
        </div>
        <div className="ic-meta fl-dim">
          {formatBytes(job.file.size)}
          {job.width > 0 && ` · ${job.width}×${job.height}`}
          {r && (
            <>
              {' → '}
              <strong className="ic-after">{formatBytes(r.file.size)}</strong>
              {!r.keptOriginal && (r.width !== job.width || r.height !== job.height) && ` · ${r.width}×${r.height}`}
              {' '}
              <span className={change <= 0 ? 'ic-saved' : 'ic-grew'}>
                {change > 0 ? '+' : ''}
                {Math.round(change)}%
              </span>
            </>
          )}
        </div>
        {job.status === 'running' || job.status === 'queued' ? (
          <div className="ic-progress fl-dim">
            <Spinner /> {job.status === 'queued' ? 'Waiting…' : job.stage || 'Compressing…'}
          </div>
        ) : job.status === 'error' ? (
          <div className="ic-error" role="alert">
            <AlertTriangle aria-hidden="true" />
            <span>{job.error}</span>
            {!job.unreadable && (
              <Button size="sm" variant="ghost" icon={<RotateCcw />} onClick={() => retry(job.id)}>
                Retry
              </Button>
            )}
          </div>
        ) : (
          r && (
            <div className="ic-card-foot">
              <div className="ic-badges">
                <Badge tone="accent">{FORMAT_LABEL[r.format]}</Badge>
                {r.quality !== null && <Badge>Quality {r.quality}</Badge>}
                {r.keptOriginal && (
                  <Badge tone="success" title="The original was already smaller than any re-encoded version">
                    <Check aria-hidden="true" /> Original kept
                  </Badge>
                )}
                {!r.fits && (
                  <Badge tone="warn" title="Even the smallest version is over the limit">
                    Over the limit
                  </Badge>
                )}
              </div>
              <div className="fl-btn-row">
                <OpenInMenu file={r.file} from="image-compressor" size="sm" variant="ghost" label="Open in" />
                <Button size="sm" variant="secondary" icon={<Download />} onClick={() => downloadFile(r.file, r.file.name)}>
                  Download
                </Button>
              </div>
            </div>
          )
        )}
      </div>
    </li>
  );
});

function Landing({ onFiles, dragging, library }: { onFiles: (f: File[]) => void; dragging: boolean; library: LibraryImport }) {
  return (
    <div className="ic-landing">
      <div className="fl-hero">
        <h2>
          Smaller images, <span className="fl-grad">same good looks</span>
        </h2>
        <p>Compress photos and screenshots or convert them to WebP, AVIF, JPG or PNG. Set a quality or a size limit, resize, and process a whole folder at once.</p>
      </div>
      <DropZone onFiles={onFiles} accept={ACCEPT} active={dragging} title="Drop images here" hint="or click to choose. Add as many as you like, or paste a screenshot" formats="JPG, PNG, WebP, AVIF, GIF, BMP, SVG (HEIC in Safari)" buttonLabel="Choose images" icon={<ImageDown />} library={library} tool="image-compressor" />
      <ul className="fl-features">
        <li className="fl-feature">
          <Zap aria-hidden="true" />
          <div>
            <h3>Best-in-class codecs</h3>
            <p>MozJPEG, OxiPNG, libwebp and libavif — the encoders behind Squoosh — running on your device.</p>
          </div>
        </li>
        <li className="fl-feature">
          <Scale aria-hidden="true" />
          <div>
            <h3>Hit a size limit</h3>
            <p>Need every image under 500 kB for a form or a website? The best quality that fits is found for each one.</p>
          </div>
        </li>
        <li className="fl-feature">
          <Layers aria-hidden="true" />
          <div>
            <h3>Batch and ZIP</h3>
            <p>Drop a hundred photos, change a setting and everything updates. Download them all as one ZIP.</p>
          </div>
        </li>
        <li className="fl-feature">
          <Lock aria-hidden="true" />
          <div>
            <h3>Private</h3>
            <p>Your images never leave your device. Location and camera data (EXIF) are removed from the results.</p>
          </div>
        </li>
      </ul>
    </div>
  );
}

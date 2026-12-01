import { AlertTriangle, AudioLines, Film, FolderOpen, Image as ImageIcon, Loader2, Plus, Trash2, Upload } from 'lucide-react';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { formatBytes, formatDuration } from '../../core/time';
import type { AssetMeta } from '../../core/types';
import { media } from '../../media/media-manager';
import { peakRange, previews } from '../../media/previews';
import { addAssetToTimeline, importFiles, relinkAsset, removeAsset, type ImportOptions } from '../../state/actions';
import { useEditor, usePlayhead } from '../../state/store';
import { cls } from '../common/controls';
import { openContextMenu } from '../common/menu';
import { mediaDrag } from '../timeline/Timeline';
import { MyFilesDialog } from '../dialogs/MyFilesDialog';

const ACCEPT = 'video/*,audio/*,image/*,.mkv,.mov,.m4a,.flac,.opus,.ts,.mts';

let picker: HTMLInputElement | null = null;
let pickerOpts: ImportOptions = {};
let relinkTarget: string | null = null;

/** Opens the native file picker and imports the chosen files. */
export function openFilePicker(opts: ImportOptions = {}) {
  pickerOpts = opts;
  relinkTarget = null;
  getPicker().click();
}

function getPicker(): HTMLInputElement {
  if (!picker) {
    picker = document.createElement('input');
    picker.type = 'file';
    picker.multiple = true;
    picker.accept = ACCEPT;
    picker.style.display = 'none';
    picker.addEventListener('change', () => {
      const files = picker!.files ? [...picker!.files] : [];
      picker!.value = '';
      if (!files.length) return;
      if (relinkTarget) {
        void relinkAsset(relinkTarget, files[0]);
        relinkTarget = null;
      } else void importFiles(files, pickerOpts);
    });
    document.body.appendChild(picker);
  }
  return picker;
}

function relink(assetId: string) {
  relinkTarget = assetId;
  getPicker().click();
}

function useMediaVersion() {
  return useSyncExternalStore(
    (cb) => media.subscribe(cb),
    () => mediaVersion,
  );
}
let mediaVersion = 0;
media.subscribe(() => mediaVersion++);

export function MediaPanel() {
  const assets = useEditor((s) => s.project.assets);
  const importing = useEditor((s) => s.importing);
  const [over, setOver] = useState(false);
  const [myFiles, setMyFiles] = useState(false);
  useMediaVersion();
  const list = Object.values(assets).sort((a, b) => a.addedAt - b.addedAt);
  return (
    <div className="panel-body">
      <div
        className={cls('dropzone', over && 'over')}
        role="button"
        tabIndex={0}
        onClick={() => openFilePicker()}
        onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && openFilePicker()}
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes('Files')) return;
          e.preventDefault();
          e.stopPropagation();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOver(false);
          if (e.dataTransfer.files.length) void importFiles(e.dataTransfer.files);
        }}
      >
        {importing > 0 ? <Loader2 size={20} className="spin" /> : <Upload size={20} />}
        <b style={{ fontSize: 12.5 }}>{importing > 0 ? `Importing ${importing} file${importing > 1 ? 's' : ''}…` : 'Import media'}</b>
        <span className="hint">Drop files here or click to browse. Video, audio & images.</span>
      </div>
      <button type="button" className="btn small block myfiles-open" onClick={() => setMyFiles(true)} title="Recordings and results kept by any Framelumo tool">
        <FolderOpen size={14} /> Import from My files
      </button>
      {myFiles && <MyFilesDialog onClose={() => setMyFiles(false)} />}
      {list.length > 0 && (
        <div className="panel-title" style={{ marginTop: 14 }}>
          Library <span style={{ fontWeight: 500 }}>{list.length}</span>
        </div>
      )}
      <div className="media-grid">
        {list.map((a) => (
          <MediaItem key={a.id} asset={a} />
        ))}
      </div>
      {list.length === 0 && (
        <p className="hint" style={{ marginTop: 14 }}>
          Tip: you can also paste files with Ctrl+V or drop them anywhere in the window.
        </p>
      )}
    </div>
  );
}

function MediaItem({ asset }: { asset: AssetMeta }) {
  const ra = media.get(asset.id);
  const missing = !ra || ra.status === 'missing';
  const Icon = asset.kind === 'video' ? Film : asset.kind === 'audio' ? AudioLines : ImageIcon;
  const usedCount = useEditor((s) => Object.values(s.project.clips).filter((c) => c.assetId === asset.id).length);
  const add = () => {
    if (missing) return relink(asset.id);
    addAssetToTimeline(asset.id, { append: asset.kind !== 'audio', at: asset.kind === 'audio' ? usePlayhead.getState().time : undefined });
  };
  return (
    <div
      className={cls('media-item', missing && 'missing')}
      draggable={!missing}
      onDragStart={(e) => {
        e.dataTransfer.setData('application/x-qc-asset', asset.id);
        e.dataTransfer.effectAllowed = 'copy';
        mediaDrag.assetId = asset.id;
      }}
      onDragEnd={() => (mediaDrag.assetId = null)}
      onDoubleClick={add}
      onContextMenu={(e) =>
        openContextMenu(e, [
          { label: 'Add to timeline', icon: <Plus size={14} />, onClick: add, disabled: missing },
          {
            label: 'Insert at playhead',
            onClick: () => addAssetToTimeline(asset.id, { at: usePlayhead.getState().time }),
            disabled: missing,
          },
          ...(missing ? [{ label: 'Relink file…', onClick: () => relink(asset.id) }] : []),
          { type: 'sep' as const },
          {
            label: usedCount ? `Remove (and ${usedCount} clip${usedCount > 1 ? 's' : ''})` : 'Remove from project',
            icon: <Trash2 size={14} />,
            danger: true,
            onClick: () => {
              if (!usedCount || window.confirm(`Remove "${asset.name}" and its ${usedCount} clip(s) from the timeline?`)) removeAsset(asset.id);
            },
          },
        ])
      }
      title={`${asset.name}\n${describe(asset)}`}
    >
      <div className="media-thumb">
        {ra?.thumbUrl ? <img src={ra.thumbUrl} alt="" /> : asset.kind === 'audio' ? <AudioThumb assetId={asset.id} /> : <Icon size={22} />}
      </div>
      <span className="media-badge">
        <Icon size={10} />
        {asset.kind === 'image' ? 'IMG' : formatDuration(asset.duration)}
      </span>
      <div className="media-add">
        <button type="button" className="icon-btn" title={missing ? 'Relink file' : 'Add to timeline'} onClick={add}>
          {missing ? <AlertTriangle size={14} /> : <Plus size={15} />}
        </button>
      </div>
      <div className="media-meta">
        <span className="media-name">{asset.name}</span>
        <span className="media-sub">
          <span>{missing ? 'File missing — click to relink' : describe(asset)}</span>
          {usedCount > 0 && <span title="Used on the timeline">●{usedCount}</span>}
        </span>
      </div>
    </div>
  );
}

function describe(a: AssetMeta): string {
  const parts: string[] = [];
  if (a.kind !== 'audio' && a.width) parts.push(`${a.width}×${a.height}`);
  if (a.kind === 'video' && a.fps) parts.push(`${Math.round(a.fps * 100) / 100}fps`);
  if (a.kind === 'audio' && a.sampleRate) parts.push(`${Math.round(a.sampleRate / 100) / 10}kHz`);
  parts.push(formatBytes(a.size));
  return parts.join(' · ');
}

/** Small static waveform for audio assets. */
function AudioThumb({ assetId }: { assetId: string }) {
  const [bars, setBars] = useState<number[] | null>(null);
  useEffect(() => {
    let raf = 0;
    let cancelled = false;
    const tryLoad = () => {
      const check = () => {
        if (cancelled) return;
        const p = previews.getPeaks(assetId);
        const a = media.get(assetId);
        if (p && a) {
          const dur = a.meta.duration;
          const n = 40;
          const out: number[] = [];
          for (let i = 0; i < n; i++) {
            const [mn, mx] = peakRange(p, (i / n) * dur, ((i + 1) / n) * dur);
            out.push(Math.max(-mn, mx));
          }
          setBars(out);
          if (p.done) return;
        }
        raf = window.setTimeout(check, 500);
      };
      check();
    };
    tryLoad();
    return () => {
      cancelled = true;
      clearTimeout(raf);
    };
  }, [assetId]);
  return (
    <svg viewBox="0 0 40 20" preserveAspectRatio="none" style={{ width: '86%', height: '60%' }}>
      {(bars ?? new Array(40).fill(0.05)).map((b, i) => {
        const h = Math.max(0.6, Math.min(1, b) * 18);
        return <rect key={i} x={i + 0.15} y={10 - h / 2} width={0.7} height={h} rx={0.3} fill="#6ee7b7" opacity={0.85} />;
      })}
    </svg>
  );
}

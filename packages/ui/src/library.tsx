import { useEffect, useMemo, useState } from 'react';
import { Check, Download, FileAudio, FileText, Film, FolderOpen, FolderPlus, Image as ImageIcon, Pencil, Search, Trash2, X } from 'lucide-react';
import { downloadFile } from '@framelumo/media/download';
import { formatBytes, formatDuration } from '@framelumo/media/format';
import { handoffSupported } from '@framelumo/media/handoff';
import {
  keepInLibrary,
  libraryFile,
  libraryThumbnail,
  listLibrary,
  onLibraryChange,
  removeLibraryItem,
  renameLibraryItem,
  saveToLibrary,
  type LibraryItem,
} from '@framelumo/media/library';
import { toolTitle, type MediaKind, type ToolSlug } from '@framelumo/media/tools';
import { Badge, Button, Segmented } from './controls';
import { Dialog, toast } from './overlays';
import { OpenInMenu, type LazyFile } from './handoff';

/** How a tool takes files from My files. */
export interface LibraryImport {
  /** Kinds of files the tool opens. */
  accept: MediaKind[];
  onFiles: (files: File[]) => void;
  multiple?: boolean;
}

/** The items in My files, kept current when any tool (in any tab) changes them. */
export function useLibraryItems(active = true): { items: LibraryItem[] | null; refresh: () => void } {
  const [items, setItems] = useState<LibraryItem[] | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!active) return;
    return onLibraryChange(() => setTick((t) => t + 1));
  }, [active]);
  useEffect(() => {
    if (!active) return;
    let alive = true;
    void listLibrary()
      .then((list) => alive && setItems(list))
      .catch(() => alive && setItems([]));
    return () => {
      alive = false;
    };
  }, [active, tick]);
  return { items, refresh: () => setTick((t) => t + 1) };
}

function ago(ms: number): string {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  const d = Math.round(s / 86400);
  return d === 1 ? 'yesterday' : `${d} days ago`;
}

const KIND_ICON = { video: Film, audio: FileAudio, image: ImageIcon, pdf: FileText };

export function LibraryThumb({ item }: { item: LibraryItem }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    let made: string | null = null;
    void (async () => {
      let blob = await libraryThumbnail(item).catch(() => null);
      // Small images are their own thumbnail.
      if (!blob && item.kind === 'image' && item.size < 4_000_000) blob = await libraryFile(item).catch(() => null);
      if (blob && alive) setUrl((made = URL.createObjectURL(blob)));
    })();
    return () => {
      alive = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [item.key]); // a refreshed list has new objects for the same items
  const Icon = item.kind ? KIND_ICON[item.kind] : FolderOpen;
  return (
    <span className="fl-lib-thumb">
      {url ? <img src={url} alt="" loading="lazy" /> : <Icon aria-hidden="true" />}
      {item.duration ? <span className="fl-lib-dur">{formatDuration(item.duration)}</span> : null}
    </span>
  );
}

type Filter = 'all' | MediaKind;

function ItemRow({ item, from, importTo, selected, onToggle, onUse }: { item: LibraryItem; from?: ToolSlug; importTo?: LibraryImport; selected: boolean; onToggle: () => void; onUse: () => void }) {
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(item.name);
  const [confirm, setConfirm] = useState(false);
  const usable = !!importTo && !!item.kind && importTo.accept.includes(item.kind);
  const lazy: LazyFile = { name: item.name, type: item.type, load: () => libraryFile(item) };
  const meta = [formatBytes(item.size), item.width && item.height ? `${item.width}×${item.height}` : null, item.pages ? `${item.pages} page${item.pages === 1 ? '' : 's'}` : null, toolTitle(item.from) ? `from ${toolTitle(item.from)}` : null, ago(item.createdAt)].filter(Boolean).join(' · ');

  const commitRename = async () => {
    setRenaming(false);
    if (name.trim() && name.trim() !== item.name) await renameLibraryItem(item, name).catch((e: Error) => toast(e.message, { tone: 'error' }));
  };

  return (
    <li className={`fl-lib-item${selected ? ' is-selected' : ''}${importTo && !usable ? ' is-other' : ''}`}>
      {importTo?.multiple && usable ? (
        <label className="fl-lib-check">
          <input type="checkbox" checked={selected} onChange={onToggle} aria-label={`Select ${item.name}`} />
          <LibraryThumb item={item} />
        </label>
      ) : (
        <LibraryThumb item={item} />
      )}
      <div className="fl-lib-body">
        {renaming ? (
          <input
            className="fl-input fl-lib-rename"
            value={name}
            autoFocus
            aria-label="New name"
            onChange={(e) => setName(e.target.value)}
            onBlur={() => void commitRename()}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void commitRename();
              if (e.key === 'Escape') {
                e.stopPropagation();
                setName(item.name);
                setRenaming(false);
              }
            }}
          />
        ) : (
          <div className="fl-lib-name" title={item.name}>
            {item.name}
          </div>
        )}
        <div className="fl-lib-meta">
          {meta}
          {item.temporary && (
            <Badge tone="warn" title="Passed between tools; removed after a day unless you keep it">
              Temporary
            </Badge>
          )}
        </div>
        <div className="fl-lib-actions">
          {usable && !importTo?.multiple && (
            <Button size="sm" variant="primary" onClick={onUse}>
              Use here
            </Button>
          )}
          {item.temporary && (
            <Button size="sm" variant="secondary" icon={<FolderPlus />} onClick={() => void keepInLibrary(item).then(() => toast('Kept in My files', { tone: 'success' }), (e: Error) => toast(e.message, { tone: 'error' }))}>
              Keep
            </Button>
          )}
          <OpenInMenu file={lazy} from={from} path={item.path} size="sm" variant="ghost" label="Open in" save={false} />
          <Button size="sm" variant="ghost" iconOnly icon={<Download />} title="Download" onClick={() => void libraryFile(item).then((f) => downloadFile(f, f.name), (e: Error) => toast(e.message, { tone: 'error' }))} />
          {!item.temporary && <Button size="sm" variant="ghost" iconOnly icon={<Pencil />} title="Rename" onClick={() => setRenaming(true)} />}
          {confirm ? (
            <Button size="sm" variant="danger" icon={<Trash2 />} onClick={() => void removeLibraryItem(item)} onBlur={() => setConfirm(false)} autoFocus>
              Delete
            </Button>
          ) : (
            <Button size="sm" variant="ghost" iconOnly icon={<Trash2 />} title="Delete" onClick={() => setConfirm(true)} />
          )}
        </div>
      </div>
    </li>
  );
}

/**
 * My files: everything kept in this browser by any tool. With `importTo`, files the tool can open
 * get a "Use here" button (or checkboxes when it takes several); every file can be downloaded,
 * renamed, sent to another tool or deleted.
 */
export function LibraryDialog({ open, onClose, from, importTo }: { open: boolean; onClose: () => void; from?: ToolSlug; importTo?: LibraryImport }) {
  const { items } = useLibraryItems(open);
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (!open) return;
    setSelected(new Set());
    setQuery('');
    setFilter(importTo && importTo.accept.length === 1 ? importTo.accept[0] : 'all');
  }, [open]); // reset each time the dialog opens

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (items ?? []).filter((i) => (filter === 'all' || i.kind === filter) && (!q || i.name.toLowerCase().includes(q)));
  }, [items, filter, query]);
  const kept = (items ?? []).filter((i) => !i.temporary).reduce((n, i) => n + i.size, 0);

  const use = async (list: LibraryItem[]) => {
    try {
      const files = await Promise.all(list.map(libraryFile));
      onClose();
      importTo?.onFiles(files);
    } catch (e) {
      toast((e as Error).message, { tone: 'error' });
    }
  };
  const chosen = (items ?? []).filter((i) => selected.has(i.key));

  return (
    <Dialog
      open={open}
      onClose={onClose}
      wide
      title="My files"
      footer={
        <>
          <span className="fl-dim fl-lib-usage">
            {items ? `${items.filter((i) => !i.temporary).length} kept · ${formatBytes(kept)} · stored in this browser only` : ''}
          </span>
          {importTo?.multiple && (
            <Button variant="primary" disabled={!chosen.length} onClick={() => void use(chosen)}>
              {chosen.length ? `Add ${chosen.length} file${chosen.length === 1 ? '' : 's'}` : 'Select files'}
            </Button>
          )}
          {!importTo?.multiple && (
            <Button variant="ghost" onClick={onClose}>
              Close
            </Button>
          )}
        </>
      }
    >
      <div className="fl-lib-bar">
        <Segmented<Filter>
          label="Show"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: 'All' },
            { value: 'video', label: 'Videos' },
            { value: 'audio', label: 'Audio' },
            { value: 'image', label: 'Images' },
            { value: 'pdf', label: 'PDFs' },
          ]}
        />
        <div className="fl-input-group fl-lib-search">
          <Search aria-hidden="true" />
          <input className="fl-input" placeholder="Search" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search My files" />
          {query && <Button size="sm" variant="ghost" iconOnly icon={<X />} title="Clear search" onClick={() => setQuery('')} />}
        </div>
      </div>
      {items === null ? (
        <div className="fl-empty">Loading…</div>
      ) : !shown.length ? (
        <div className="fl-empty fl-lib-empty">
          <FolderOpen aria-hidden="true" />
          <strong>{items.length ? 'Nothing matches' : 'Nothing saved yet'}</strong>
          <span>{items.length ? 'Try another filter.' : 'Use “Save to My files” on any result, or record your screen. Files kept here can be opened in every tool.'}</span>
        </div>
      ) : (
        <ul className="fl-lib-list">
          {shown.map((item) => (
            <ItemRow
              key={item.key}
              item={item}
              from={from}
              importTo={importTo}
              selected={selected.has(item.key)}
              onToggle={() =>
                setSelected((s) => {
                  const next = new Set(s);
                  if (next.has(item.key)) next.delete(item.key);
                  else next.add(item.key);
                  return next;
                })
              }
              onUse={() => void use([item])}
            />
          ))}
        </ul>
      )}
    </Dialog>
  );
}

/** "My files" button for a header or toolbar, with its dialog. */
export function MyFilesButton({ from, importTo, size = 'sm', variant = 'ghost' }: { from?: ToolSlug; importTo?: LibraryImport; size?: 'sm' | 'md'; variant?: 'ghost' | 'secondary' }) {
  const [open, setOpen] = useState(false);
  const [supported, setSupported] = useState(false);
  useEffect(() => void handoffSupported().then(setSupported), []);
  if (!supported) return null;
  return (
    <>
      <Button size={size} variant={variant} icon={<FolderOpen />} className="fl-myfiles-btn" onClick={() => setOpen(true)} title="Files kept in this browser, shared by all tools">
        <span>My files</span>
      </Button>
      <LibraryDialog open={open} onClose={() => setOpen(false)} from={from} importTo={importTo} />
    </>
  );
}

/** Inside a drop zone: "or open one of your saved files", shown only when there is something to open. */
export function LibraryImportLink({ importTo, onOpen }: { importTo: LibraryImport; onOpen: () => void }) {
  const { items } = useLibraryItems(true);
  const count = (items ?? []).filter((i) => i.kind && importTo.accept.includes(i.kind)).length;
  if (!count) return null;
  return (
    <button
      type="button"
      className="fl-lib-link"
      onClick={(e) => {
        e.stopPropagation();
        onOpen();
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <FolderOpen aria-hidden="true" />
      or open from My files ({count})
    </button>
  );
}

/**
 * Keeps a copy of a result in My files, where every tool can open it. `details` adds what the tool
 * knows about the file (e.g. a PDF's first page as the thumbnail, and its page count).
 */
export function SaveToLibraryButton({
  file,
  from,
  size = 'sm',
  variant = 'secondary',
  block,
  details,
}: {
  file: File | LazyFile;
  from: ToolSlug;
  size?: 'sm' | 'md' | 'lg';
  variant?: 'secondary' | 'ghost' | 'default';
  block?: boolean;
  details?: () => Promise<{ thumb?: Blob; pages?: number }>;
}) {
  const [state, setState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [supported, setSupported] = useState(false);
  useEffect(() => void handoffSupported().then(setSupported), []);
  useEffect(() => setState('idle'), [file]);
  if (!supported) return null;
  const save = async () => {
    setState('saving');
    try {
      const extra = details ? await details().catch(() => ({})) : {};
      await saveToLibrary(file instanceof File ? file : await file.load(), { from, ...extra });
      setState('saved');
      toast('Saved to My files. Every tool can open it now.', { tone: 'success' });
    } catch (e) {
      setState('idle');
      toast((e as Error).message, { tone: 'error' });
    }
  };
  return (
    <Button size={size} variant={variant} block={block} icon={state === 'saved' ? <Check /> : <FolderPlus />} loading={state === 'saving'} disabled={state === 'saved'} onClick={() => void save()}>
      {state === 'saved' ? 'Saved to My files' : 'Save to My files'}
    </Button>
  );
}

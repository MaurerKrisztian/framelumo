import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Archive,
  ChevronRight,
  Download,
  File as FileIcon,
  FileArchive,
  FileAudio,
  FileCode,
  FileImage,
  FileText,
  FileVideo,
  Folder,
  FolderDown,
  FolderOpen,
  KeyRound,
  Lock,
  Search,
  Square,
  X,
} from 'lucide-react';
import { Badge, Button, Notice, OpenInMenu, ProgressBar, SaveToLibraryButton, Select, Spinner, toast, type LazyFile } from '@framelumo/ui';
import { downloadFile } from '@framelumo/media/download';
import { formatBytes } from '@framelumo/media/format';
import { fileKind } from '@framelumo/media/tools';
import { archives, ArchiveError, extractOne, type Progress } from './client';
import { canWriteFolders, pickTargetFolder } from './folders';
import { archiveBaseName, CREATE_FORMATS, extOf, previewKind, type CreateFormat } from './formats';
import type { ArchiveInfo, CreateResult, Entry } from './protocol';
import { buildTree, filesUnder, filterTree, type TreeNode } from './tree';

export type OpenPhase =
  | { kind: 'opening'; id: number; progress: Progress }
  | { kind: 'password'; wrong: boolean; retry: 'open' | 'action' }
  | { kind: 'error'; message: string }
  | { kind: 'ready' };

export interface ArchiveState {
  file: File;
  info: ArchiveInfo | null;
  password: string | null;
  phase: OpenPhase;
}

/** Opens `file` in the worker; resolves with the new state (asking for a password when needed). */
export async function openArchive(file: File, password: string | null, onPhase: (p: OpenPhase) => void): Promise<ArchiveState> {
  let id = 0;
  const job = archives.open(file, password, (progress) => onPhase({ kind: 'opening', id, progress }));
  id = job.id;
  onPhase({ kind: 'opening', id, progress: { fraction: null, label: 'Opening…' } });
  try {
    const info = await job.promise;
    return { file, info, password: info.password ?? password, phase: { kind: 'ready' } };
  } catch (e) {
    const err = e as ArchiveError;
    if (err.code === 'password') return { file, info: null, password: null, phase: { kind: 'password', wrong: !!password, retry: 'open' } };
    if (err.code === 'canceled') return { file, info: null, password: null, phase: { kind: 'error', message: 'Opening was canceled.' } };
    return { file, info: null, password: null, phase: { kind: 'error', message: err.message } };
  }
}

const ICONS: Record<string, typeof FileIcon> = {
  image: FileImage,
  video: FileVideo,
  audio: FileAudio,
  text: FileText,
  pdf: FileText,
};

function iconFor(name: string) {
  const e = extOf(name);
  if (/^(zip|rar|7z|tar|gz|tgz|xz|bz2|zst|cab|iso)$/.test(e)) return FileArchive;
  if (/^(js|ts|tsx|jsx|py|rb|go|rs|java|c|cpp|h|cs|php|sh|json|xml|html|css|yml|yaml|toml)$/.test(e)) return FileCode;
  return ICONS[previewKind(name) ?? ''] ?? FileIcon;
}

const dateFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const formatDate = (ms: number | null) => (ms ? dateFmt.format(new Date(ms)) : '');

export interface ArchivePanelProps {
  state: ArchiveState;
  setState: (s: ArchiveState) => void;
  onClose: () => void;
  /** Busy with an extraction or conversion (shared with the AI tools). */
  work: { id: number; progress: Progress } | null;
  setWork: (w: { id: number; progress: Progress } | null) => void;
}

/** Extracted files of the open archive, so previews and repeated downloads don't extract again. */
const cache = new Map<string, File>();
export const clearExtractCache = () => cache.clear();

export function ArchivePanel({ state, setState, onClose, work, setWork }: ArchivePanelProps) {
  const { info, file } = state;
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [focus, setFocus] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [convertTo, setConvertTo] = useState<CreateFormat>('zip');
  const [converted, setConverted] = useState<CreateResult | null>(null);
  /** An action that stopped for a password, to run again once it is given. */
  const pendingAction = useRef<(() => Promise<void>) | null>(null);
  /** The password to extract with (a ref, so an action re-run right after unlocking sees it). */
  const passwordRef = useRef(state.password);
  passwordRef.current = state.password ?? passwordRef.current;

  const tree = useMemo(() => (info ? buildTree(info.entries) : null), [info]);
  // Open a lone top folder, so there's something to see.
  useEffect(() => {
    if (!tree) return;
    setChecked(new Set());
    setFocus(null);
    setConverted(null);
    cache.clear();
    const open = new Set<string>();
    let node = tree;
    while (node.children.length === 1 && node.children[0].dir) {
      node = node.children[0];
      open.add(node.path);
    }
    setExpanded(open);
  }, [tree]);

  const shown = useMemo(() => (tree ? filterTree(tree, query) : null), [tree, query]);
  const fileCount = info ? info.entries.filter((e) => !e.dir).length : 0;
  const unpacked = info ? info.entries.reduce((n, e) => n + Math.max(0, e.size), 0) : 0;
  const unknownSizes = !!info?.entries.some((e) => !e.dir && e.size < 0);

  /** Runs an extraction; asks for the password and runs it again when the archive needs one. */
  const withPassword = async (action: () => Promise<void>) => {
    try {
      await action();
    } catch (e) {
      const err = e as ArchiveError;
      if (err.code === 'password') {
        pendingAction.current = action;
        setState({ ...state, phase: { kind: 'password', wrong: !!passwordRef.current, retry: 'action' } });
      } else if (err.code !== 'canceled') toast(err.message, { tone: 'error' });
    }
  };

  const getFile = async (path: string): Promise<File> => {
    const hit = cache.get(path);
    if (hit) return hit;
    let id = 0;
    const job = extractOne(path, passwordRef.current, (p) => setWork({ id, progress: p }));
    id = job.id;
    setWork({ id, progress: { fraction: null, label: 'Extracting…' } });
    try {
      const f = await job.promise;
      cache.set(path, f);
      return f;
    } finally {
      setWork(null);
    }
  };

  const downloadOne = (path: string) => withPassword(async () => {
    const f = await getFile(path);
    downloadFile(f, f.name);
  });

  /** Several files: as one ZIP (keeping their folders). */
  const downloadMany = (paths: string[]) => withPassword(async () => {
    if (paths.length === 1) return downloadOne(paths[0]);
    const items: { path: string; file: File }[] = [];
    let id = 0;
    const ex = archives.extract(paths, { password: passwordRef.current, onProgress: (p) => setWork({ id, progress: { ...p, fraction: p.fraction === null ? null : p.fraction * 0.6 } }), onFile: (p, f) => void items.push({ path: p, file: f }) });
    id = ex.id;
    setWork({ id, progress: { fraction: 0, label: 'Extracting…' } });
    try {
      await ex.promise;
      const job = archives.create(items, { format: 'zip', level: 'normal', password: null, zipEncryption: 'aes', encryptNames: false, name: `${archiveBaseName(file.name)}-selection` }, (p) => setWork({ id: job.id, progress: { ...p, fraction: p.fraction === null ? null : 0.6 + p.fraction * 0.4 } }));
      const r = await job.promise;
      downloadFile(r.file, r.file.name);
    } finally {
      setWork(null);
    }
  });

  const extractToFolder = (paths: string[] | null) => withPassword(async () => {
    const dir = await pickTargetFolder().catch((e: Error) => {
      toast(e.message, { tone: 'error' });
      return null;
    });
    if (!dir) return;
    let id = 0;
    const job = archives.extract(paths, { password: passwordRef.current, to: dir, onProgress: (p) => setWork({ id, progress: p }) });
    id = job.id;
    setWork({ id, progress: { fraction: 0, label: 'Extracting…' } });
    try {
      const n = await job.promise;
      toast(`Extracted ${n} file${n === 1 ? '' : 's'} into “${dir.name}”.`, { tone: 'success' });
    } finally {
      setWork(null);
    }
  });

  const convert = () => withPassword(async () => {
    setConverted(null);
    let id = 0;
    const job = archives.repack({ format: convertTo, level: 'normal', password: null, zipEncryption: 'aes', encryptNames: false, name: archiveBaseName(file.name) }, passwordRef.current, (p) => setWork({ id, progress: p }));
    id = job.id;
    setWork({ id, progress: { fraction: 0, label: 'Extracting…' } });
    try {
      setConverted(await job.promise);
    } finally {
      setWork(null);
    }
  });

  const submitPassword = async () => {
    const pw = password;
    if (!pw) return;
    if (state.phase.kind === 'password' && state.phase.retry === 'open') {
      setPassword('');
      setState(await openArchive(file, pw, (phase) => setState({ ...state, phase })));
      return;
    }
    passwordRef.current = pw;
    setState({ ...state, password: pw, phase: { kind: 'ready' } });
    setPassword('');
    const action = pendingAction.current;
    pendingAction.current = null;
    if (action) await withPassword(action);
  };

  const toggleChecked = (node: TreeNode) => {
    const paths = filesUnder(node);
    const all = paths.every((p) => checked.has(p));
    const next = new Set(checked);
    for (const p of paths) all ? next.delete(p) : next.add(p);
    setChecked(next);
  };

  const phase = state.phase;
  const checkedList = [...checked];

  return (
    <div className="zp-archive">
      <div className="fl-panel zp-archive-head">
        <span className="zp-icon is-archive zp-icon-lg" aria-hidden="true">
          <FileArchive />
        </span>
        <div className="zp-archive-title">
          <h2 title={file.name}>{file.name}</h2>
          <div className="fl-dim fl-num">
            {info ? (
              <>
                {info.label} · {fileCount.toLocaleString()} file{fileCount === 1 ? '' : 's'} · {formatBytes(file.size)}
                {unpacked > 0 && <> → {formatBytes(unpacked)}{unknownSizes ? '+' : ''} unpacked</>}
              </>
            ) : (
              formatBytes(file.size)
            )}
          </div>
        </div>
        {info?.encrypted && (
          <Badge tone="warn" title="Some or all files need a password">
            <Lock aria-hidden="true" className="zp-badge-icon" /> Password
          </Badge>
        )}
        <Button variant="ghost" icon={<X />} onClick={onClose} disabled={!!work}>
          Close
        </Button>
      </div>

      {phase.kind === 'opening' && (
        <div className="fl-panel fl-panel-pad zp-busy">
          <Spinner /> <span>{phase.progress.label}</span>
          {phase.progress.fraction !== null && <ProgressBar value={phase.progress.fraction} label="Progress" />}
          <Button size="sm" variant="ghost" icon={<Square />} onClick={() => archives.cancel(phase.id)}>
            Stop
          </Button>
        </div>
      )}

      {phase.kind === 'error' && (
        <Notice tone="error" title="This archive couldn’t be opened">
          {phase.message}
        </Notice>
      )}

      {phase.kind === 'password' && (
        <form
          className="fl-panel fl-panel-pad zp-unlock"
          onSubmit={(e) => {
            e.preventDefault();
            void submitPassword();
          }}
        >
          <KeyRound aria-hidden="true" className="zp-unlock-icon" />
          <div className="zp-unlock-body">
            <strong>{phase.wrong ? 'That password isn’t right. Try again.' : phase.retry === 'open' ? 'This archive is locked with a password.' : 'These files are protected with a password.'}</strong>
            <div className="zp-password">
              <input className="fl-input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Password" aria-label="Password for the archive" autoFocus autoComplete="off" />
              <Button type="submit" variant="primary" disabled={!password}>
                Unlock
              </Button>
              {phase.retry === 'action' && (
                <Button
                  variant="ghost"
                  onClick={() => {
                    pendingAction.current = null;
                    setState({ ...state, phase: { kind: 'ready' } });
                  }}
                >
                  Cancel
                </Button>
              )}
            </div>
          </div>
        </form>
      )}

      {info && shown && (
        <div className="zp-browse">
          <section className="fl-panel zp-tree-panel" aria-label="Files in the archive">
            <div className="zp-toolbar">
              <label className="zp-search">
                <Search aria-hidden="true" />
                <input className="fl-input" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a file" aria-label="Find a file in the archive" />
              </label>
              <div className="fl-btn-row">
                {checkedList.length > 0 ? (
                  <>
                    <span className="fl-dim fl-num">{checkedList.length} selected</span>
                    <Button size="sm" variant="primary" icon={<Download />} disabled={!!work} onClick={() => void downloadMany(checkedList)}>
                      {checkedList.length === 1 ? 'Download' : 'Download as ZIP'}
                    </Button>
                    {canWriteFolders() && (
                      <Button size="sm" variant="secondary" icon={<FolderDown />} disabled={!!work} onClick={() => void extractToFolder(checkedList)}>
                        Extract to a folder
                      </Button>
                    )}
                    <Button size="sm" variant="ghost" onClick={() => setChecked(new Set())}>
                      Clear selection
                    </Button>
                  </>
                ) : (
                  <>
                    {canWriteFolders() ? (
                      <Button size="sm" variant="primary" icon={<FolderDown />} disabled={!!work || !fileCount} onClick={() => void extractToFolder(null)}>
                        Extract all to a folder
                      </Button>
                    ) : (
                      fileCount === 1 && (
                        <Button size="sm" variant="primary" icon={<Download />} disabled={!!work} onClick={() => void downloadOne(info.entries.find((e) => !e.dir)!.path)}>
                          Download the file
                        </Button>
                      )
                    )}
                    {fileCount > 1 && info.reader !== 'zip' && (
                      <Button size="sm" variant={canWriteFolders() ? 'secondary' : 'primary'} icon={<Archive />} disabled={!!work} onClick={() => void downloadMany(info.entries.filter((e) => !e.dir).map((e) => e.path))}>
                        Download all as ZIP
                      </Button>
                    )}
                  </>
                )}
              </div>
            </div>

            {work && (
              <div className="zp-work">
                <ProgressBar value={work.progress.fraction} label="Progress" />
                <div className="zp-status">
                  <span className="fl-dim fl-num zp-status-label">
                    {work.progress.label}
                    {work.progress.fraction !== null && ` ${Math.round(work.progress.fraction * 100)}%`}
                  </span>
                  <Button size="sm" variant="ghost" icon={<Square />} onClick={() => archives.cancel(work.id)}>
                    Stop
                  </Button>
                </div>
              </div>
            )}

            <div className="zp-tree" role="tree" aria-label={`Contents of ${file.name}`}>
              {shown.children.length === 0 ? (
                <p className="fl-empty zp-tree-empty">{query ? 'No file matches.' : 'This archive is empty.'}</p>
              ) : (
                shown.children.map((n) => (
                  <TreeRow
                    key={n.path}
                    node={n}
                    depth={0}
                    expanded={expanded}
                    forceOpen={!!query}
                    checked={checked}
                    focus={focus}
                    onToggle={(p) => {
                      const next = new Set(expanded);
                      next.has(p) ? next.delete(p) : next.add(p);
                      setExpanded(next);
                    }}
                    onCheck={toggleChecked}
                    onFocus={setFocus}
                    onDownload={(p) => void downloadOne(p)}
                  />
                ))
              )}
            </div>
          </section>

          <aside className="zp-side">
            {focus ? (
              <FilePreview key={focus} entry={info.entries.find((e) => e.path === focus) ?? null} getFile={getFile} onDownload={() => void downloadOne(focus)} withPassword={withPassword} busy={!!work} />
            ) : (
              <div className="fl-panel fl-panel-pad zp-preview-empty">
                <FolderOpen aria-hidden="true" />
                <p>Click a file to see it here. Tick files to download or extract just those.</p>
              </div>
            )}
            {fileCount > 0 && (
              <div className="fl-panel fl-panel-pad zp-convert">
                <div className="fl-section-title">Convert the archive</div>
                <div className="zp-convert-row">
                  <Select<CreateFormat> label="Convert to" value={convertTo} onChange={setConvertTo} options={(['zip', '7z', 'tar.gz', 'tar.xz'] as CreateFormat[]).filter((f) => CREATE_FORMATS[f].label !== info.label).map((f) => ({ value: f, label: CREATE_FORMATS[f].label }))} />
                  <Button variant="secondary" disabled={!!work} onClick={() => void convert()}>
                    Convert
                  </Button>
                </div>
                {converted && (
                  <div className="zp-converted">
                    <span className="fl-dim fl-num">
                      {converted.file.name} · {formatBytes(converted.file.size)}
                    </span>
                    <Button size="sm" variant="primary" icon={<Download />} onClick={() => downloadFile(converted.file, converted.file.name)}>
                      Download
                    </Button>
                  </div>
                )}
              </div>
            )}
          </aside>
        </div>
      )}
    </div>
  );
}

interface TreeRowProps {
  node: TreeNode;
  depth: number;
  expanded: Set<string>;
  forceOpen: boolean;
  checked: Set<string>;
  focus: string | null;
  onToggle: (path: string) => void;
  onCheck: (node: TreeNode) => void;
  onFocus: (path: string) => void;
  onDownload: (path: string) => void;
}

function TreeRow(p: TreeRowProps): ReactNode {
  const { node, depth } = p;
  const open = node.dir && (p.forceOpen || p.expanded.has(node.path));
  const files = node.dir ? filesUnder(node) : [node.path];
  const all = files.length > 0 && files.every((f) => p.checked.has(f));
  const some = !all && files.some((f) => p.checked.has(f));
  const Icon = node.dir ? (open ? FolderOpen : Folder) : iconFor(node.name);
  const e = node.entry;
  return (
    <>
      <div
        className={`zp-row${node.dir ? ' is-dir' : ''}${p.focus === node.path ? ' is-focus' : ''}`}
        role="treeitem"
        aria-expanded={node.dir ? open : undefined}
        aria-selected={p.focus === node.path}
        style={{ paddingLeft: 8 + depth * 18 }}
      >
        <input
          type="checkbox"
          className="zp-check"
          checked={all}
          ref={(el) => {
            if (el) el.indeterminate = some;
          }}
          onChange={() => p.onCheck(node)}
          aria-label={`Select ${node.name}`}
          disabled={!files.length}
        />
        <button
          type="button"
          className="zp-row-main"
          onClick={() => (node.dir ? p.onToggle(node.path) : p.onFocus(node.path))}
          onDoubleClick={() => !node.dir && p.onDownload(node.path)}
          title={node.dir ? node.path : `${node.path} (double-click to download)`}
        >
          {node.dir ? <ChevronRight className={`zp-chev${open ? ' is-open' : ''}`} aria-hidden="true" /> : <span className="zp-chev-space" />}
          <Icon className={`zp-row-icon${node.dir ? ' is-dir' : ''}`} aria-hidden="true" />
          <span className="zp-row-name">{node.name}</span>
          {e?.encrypted && <Lock className="zp-row-lock" aria-label="Needs the password" />}
        </button>
        <span className="zp-row-size fl-num">{node.dir ? `${node.files} file${node.files === 1 ? '' : 's'}` : e && e.size >= 0 ? formatBytes(e.size) : ''}</span>
        <span className="zp-row-date fl-num">{formatDate(e?.mtime ?? null)}</span>
        {!node.dir && <Button size="sm" variant="ghost" iconOnly icon={<Download />} title={`Download ${node.name}`} aria-label={`Download ${node.name}`} onClick={() => p.onDownload(node.path)} />}
      </div>
      {open && node.children.map((c) => <TreeRow key={c.path} {...p} node={c} depth={depth + 1} />)}
    </>
  );
}

const TEXT_LIMIT = 256 * 1024;
const PREVIEW_LIMIT = 300 * 1024 * 1024;

function FilePreview({ entry, getFile, onDownload, withPassword, busy }: { entry: Entry | null; getFile: (path: string) => Promise<File>; onDownload: () => void; withPassword: (a: () => Promise<void>) => Promise<void>; busy: boolean }) {
  const [file, setFile] = useState<File | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const kind = entry ? previewKind(entry.path) : null;
  const canPreview = !!entry && !!kind && (entry.size < 0 || entry.size <= (kind === 'text' ? 20 * TEXT_LIMIT : PREVIEW_LIMIT)) && !(entry.encrypted && busy);

  useEffect(() => {
    if (!entry || !canPreview) return;
    let alive = true;
    let made: string | null = null;
    void withPassword(async () => {
      const f = await getFile(entry.path);
      if (!alive) return;
      setFile(f);
      if (kind === 'text') {
        const t = await f.slice(0, TEXT_LIMIT).text();
        if (alive) setText(f.size > TEXT_LIMIT ? `${t}\n…` : t);
      } else if (alive) setUrl((made = URL.createObjectURL(f)));
    }).catch(() => alive && setFailed(true));
    return () => {
      alive = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [entry?.path]); // one preview per file

  if (!entry) return null;
  const name = entry.path.split('/').pop() ?? entry.path;
  const media = fileKind({ name, type: '' });
  const lazy: LazyFile = { name, type: file?.type || '', load: () => getFile(entry.path) };

  return (
    <div className="fl-panel zp-preview">
      <div className="zp-preview-box">
        {canPreview && !url && text === null && !failed && <Spinner label="Loading the preview" />}
        {url && kind === 'image' && <img src={url} alt={name} />}
        {url && kind === 'video' && <video src={url} controls preload="metadata" />}
        {url && kind === 'audio' && <audio src={url} controls preload="metadata" />}
        {url && kind === 'pdf' && <iframe src={url} title={name} />}
        {text !== null && <pre className="zp-text">{text}</pre>}
        {(!canPreview || failed) && (
          <div className="zp-preview-none">
            {(() => {
              const Icon = iconFor(name);
              return <Icon aria-hidden="true" />;
            })()}
            <span>{failed ? 'No preview' : entry.size > PREVIEW_LIMIT ? 'Too large to preview' : 'No preview for this kind of file'}</span>
          </div>
        )}
      </div>
      <div className="zp-preview-info">
        <div className="zp-preview-name" title={entry.path}>
          {name}
        </div>
        <div className="fl-dim fl-num">
          {entry.size >= 0 ? formatBytes(entry.size) : 'Size unknown'}
          {entry.mtime ? ` · ${formatDate(entry.mtime)}` : ''}
        </div>
        {entry.path.includes('/') && <div className="fl-faint zp-preview-path">in {entry.path.slice(0, entry.path.lastIndexOf('/'))}</div>}
      </div>
      <div className="zp-preview-actions">
        <Button variant="primary" icon={<Download />} onClick={onDownload} disabled={busy}>
          Download
        </Button>
        {media && (
          <>
            <SaveToLibraryButton file={lazy} from="zip" size="md" />
            <OpenInMenu file={lazy} from="zip" save={false} />
          </>
        )}
      </div>
    </div>
  );
}


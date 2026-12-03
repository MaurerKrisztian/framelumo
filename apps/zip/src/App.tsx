import { useCallback, useRef, useState } from 'react';
import { Archive, FileArchive, FolderOpen, FolderPlus, HardDrive, KeyRound, Lock, Zap } from 'lucide-react';
import { AppShell, Button, DropOverlay, DropZone, Segmented, Toaster, pickFiles, toast, useBeforeUnload, useIncomingFiles, usePersistentState, useWebMcpTools, type LibraryImport } from '@framelumo/ui';
import { fileKind } from '@framelumo/media/tools';
import { ArchivePanel, clearExtractCache, openArchive, type ArchiveState } from './ArchivePanel';
import { archives, type Progress } from './client';
import { CreatePanel } from './CreatePanel';
import { pickFolder, useItemDrop, type PickedItem } from './folders';
import { ARCHIVE_ACCEPT, looksLikeArchive } from './formats';
import type { CreateResult } from './protocol';
import { uniquePaths } from './tree';

/** The tools for AI agents (WebMCP), loaded only in browsers that support it. */
const loadAgentTools = () => import('./webmcp');

const ACCENT: [string, string] = ['#fbbf24', '#34d399'];

export type Mode = 'create' | 'open';
const isMode = (v: unknown): v is Mode => v === 'create' || v === 'open';

export function App() {
  const [mode, setMode] = usePersistentState<Mode>('framelumo.zip.mode', 'create', isMode);
  const [items, setItems] = useState<PickedItem[]>([]);
  const [archive, setArchive] = useState<ArchiveState | null>(null);
  const [archiveKey, setArchiveKey] = useState(0);
  const [result, setResult] = useState<CreateResult | null>(null);
  const [creating, setCreating] = useState<{ id: number; progress: Progress } | null>(null);
  const [work, setWork] = useState<{ id: number; progress: Progress } | null>(null);
  // The latest values, for the AI tools.
  const latest = useRef({ items, archive, result });
  latest.current = { items, archive, result };

  const busy = !!creating || !!work || archive?.phase.kind === 'opening';
  useBeforeUnload(busy, 'An archive is still being made or extracted.');

  const addItems = useCallback((added: PickedItem[]) => {
    if (!added.length) return;
    setItems((cur) => [...cur, ...uniquePaths(cur, added)]);
    setResult(null);
  }, []);

  const open = useCallback(async (file: File, password: string | null = null): Promise<ArchiveState> => {
    clearExtractCache();
    setMode('open');
    setArchiveKey((k) => k + 1);
    const first: ArchiveState = { file, info: null, password, phase: { kind: 'opening', id: 0, progress: { fraction: null, label: 'Opening…' } } };
    setArchive(first);
    const s = await openArchive(file, password, (phase) => setArchive((cur) => (cur && cur.file === file ? { ...cur, phase } : cur)));
    setArchive((cur) => (cur && cur.file === file ? s : cur));
    return s;
  }, [setMode]);

  const closeArchive = () => {
    archives.close();
    clearExtractCache();
    setArchive(null);
  };

  /** Where dropped or shared files go: one archive opens it; anything else is added to a new archive. */
  const route = useCallback(
    (picked: PickedItem[]) => {
      const files = picked.filter((p) => p.file);
      const single = picked.length === 1 && files.length === 1 ? files[0].file! : null;
      // In Extract, anything that isn't plainly a photo, video or song is tried as an archive.
      if (single && ((looksLikeArchive(single) && (mode === 'open' || !latest.current.items.length)) || (mode === 'open' && !fileKind(single)))) {
        void open(single);
        return;
      }
      if (mode === 'open' && picked.length) toast('Switched to Compress: these files will go into a new archive.', { tone: 'info' });
      setMode('create');
      addItems(picked);
    },
    [mode, open, addItems, setMode],
  );

  const dragging = useItemDrop(route);
  useIncomingFiles((r) => route(r.files.map((file) => ({ path: file.name, file }))));
  const library: LibraryImport = { accept: ['video', 'audio', 'image', 'pdf'], multiple: true, onFiles: (files) => route(files.map((file) => ({ path: file.name, file }))) };

  useWebMcpTools(loadAgentTools, (m) =>
    m.zipTools({
      state: () => ({ mode, ...latest.current }),
      addItems: (list) => {
        setMode('create');
        addItems(list);
      },
      clearItems: () => setItems([]),
      setResult,
      setCreating,
      open,
      setWork,
    }),
  );

  const removeGroup = (top: string) => setItems((cur) => cur.filter((i) => i.path !== top && !i.path.startsWith(`${top}/`)));

  return (
    <AppShell title="Zip & Unzip" icon="./favicon.svg" accent={ACCENT} tool="zip" library={library}>
      <DropOverlay visible={dragging} label={mode === 'open' && !archive ? 'Drop an archive to open it' : 'Drop files or folders'} />
      {!items.length && !archive && (
        <div className="fl-hero zp-hero">
          <h2>
            Zip and unzip, <span className="fl-grad">right on your device</span>
          </h2>
          <p>Bundle files and folders into a ZIP, 7Z or TAR.GZ, with a password if you like. Open ZIP, RAR, 7Z and more. Big files work, and nothing is uploaded.</p>
        </div>
      )}

      <div className="zp-modes">
        <Segmented<Mode>
          label="What to do"
          value={mode}
          onChange={setMode}
          options={[
            { value: 'create', label: <span className="zp-mode"><Archive aria-hidden="true" /> Compress</span> },
            { value: 'open', label: <span className="zp-mode"><FolderOpen aria-hidden="true" /> Extract</span> },
          ]}
        />
      </div>

      {mode === 'create' &&
        (items.length ? (
          <CreatePanel
            items={items}
            onAdd={addItems}
            onRemove={removeGroup}
            onClear={() => {
              setItems([]);
              setResult(null);
            }}
            onInspect={(f) => void open(f)}
            result={result}
            setResult={setResult}
            running={creating}
            setRunning={setCreating}
          />
        ) : (
          <div className="zp-landing">
            <DropZone
              onFiles={(files) => route(files.map((file) => ({ path: file.name, file })))}
              active={dragging}
              title="Drop files or folders to compress"
              hint="or click to choose files. Folders keep their structure"
              formats="Makes ZIP, 7Z, TAR.GZ, TAR.XZ, TAR.BZ2, TAR and GZ"
              buttonLabel="Choose files"
              icon={<Archive />}
              library={library}
              tool="zip"
            />
            <div className="zp-landing-more">
              <Button variant="secondary" icon={<FolderPlus />} onClick={async () => addItems(await pickFolder())}>
                Choose a folder
              </Button>
            </div>
            <Features />
          </div>
        ))}

      {mode === 'open' &&
        (archive ? (
          <ArchivePanel key={archiveKey} state={archive} setState={setArchive} onClose={closeArchive} work={work} setWork={setWork} />
        ) : (
          <div className="zp-landing">
            <DropZone
              onFiles={(files) => files[0] && void open(files[0])}
              multiple={false}
              accept={ARCHIVE_ACCEPT}
              active={dragging}
              title="Drop an archive to open it"
              hint="or click to choose one. Look inside, preview, and extract all or some of the files"
              formats="ZIP, RAR, 7Z, TAR, GZ, TGZ, XZ, BZ2, ZST, ISO, CAB and more"
              buttonLabel="Choose an archive"
              icon={<FileArchive />}
            />
            <div className="zp-landing-more">
              <Button variant="ghost" onClick={async () => {
                const [f] = await pickFiles(undefined, false);
                if (f) void open(f);
              }}>
                Open any file as an archive
              </Button>
            </div>
            <Features />
          </div>
        ))}
      <Toaster />
    </AppShell>
  );
}

function Features() {
  return (
    <ul className="fl-features">
      <li className="fl-feature">
        <FolderOpen aria-hidden="true" />
        <div>
          <h3>Opens almost anything</h3>
          <p>ZIP, RAR, 7Z, TAR.GZ, XZ, ZST, ISO and more, with 7-Zip built in. Preview photos, videos and text inside.</p>
        </div>
      </li>
      <li className="fl-feature">
        <KeyRound aria-hidden="true" />
        <div>
          <h3>Passwords</h3>
          <p>Lock ZIP and 7Z archives with AES-256, and open protected ZIP, 7Z and RAR files.</p>
        </div>
      </li>
      <li className="fl-feature">
        <HardDrive aria-hidden="true" />
        <div>
          <h3>Big files, whole folders</h3>
          <p>ZIP and TAR.GZ are streamed to disk, so many gigabytes work. Extract straight into a folder in Chrome and Edge.</p>
        </div>
      </li>
      <li className="fl-feature">
        <Zap aria-hidden="true" />
        <div>
          <h3>Smart and fast</h3>
          <p>Photos and videos are already compressed, so they’re stored as they are instead of wasting time.</p>
        </div>
      </li>
      <li className="fl-feature">
        <Lock aria-hidden="true" />
        <div>
          <h3>Private</h3>
          <p>Your files never leave your device. No upload, no account, no size limit to pay for.</p>
        </div>
      </li>
    </ul>
  );
}

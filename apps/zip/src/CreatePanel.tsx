import { useMemo, useState } from 'react';
import { Archive, Download, Eye, EyeOff, File as FileIcon, FilePlus2, Folder, FolderPlus, FolderSearch, KeyRound, Square, Trash2, X } from 'lucide-react';
import { Badge, Button, Field, Notice, ProgressBar, Segmented, Select, Switch, pickFiles, toast, usePersistentState } from '@framelumo/ui';
import { canShareFile, downloadFile, shareFile } from '@framelumo/media/download';
import { formatBytes, safeFilename, stripExtension } from '@framelumo/media/format';
import { archives, ArchiveError, type Progress } from './client';
import { pickFolder, type PickedItem } from './folders';
import { CREATE_FORMATS, IN_MEMORY_LIMIT, isCompressedAlready, isCreateFormat, isLevel, LEVELS, type CreateFormat, type Level, type ZipEncryption } from './formats';
import type { CreateOptions, CreateResult } from './protocol';
import { groupItems } from './tree';

export interface CreatePrefs {
  format: CreateFormat;
  level: Level;
  zipEncryption: ZipEncryption;
  encryptNames: boolean;
}

export const DEFAULT_CREATE_PREFS: CreatePrefs = { format: 'zip', level: 'normal', zipEncryption: 'aes', encryptNames: true };

export const isCreatePrefs = (v: unknown): v is CreatePrefs => {
  const p = v as CreatePrefs;
  return !!p && typeof p === 'object' && isCreateFormat(p.format) && isLevel(p.level) && (p.zipEncryption === 'aes' || p.zipEncryption === 'zipcrypto');
};

const MAIN_FORMATS: CreateFormat[] = ['zip', '7z', 'tar.gz'];
const MORE_FORMATS: CreateFormat[] = ['tar.xz', 'tar.bz2', 'tar', 'gz'];

/** The name a new archive gets unless the user types one. */
export function defaultArchiveName(items: PickedItem[]): string {
  const groups = groupItems(items);
  if (groups.length === 1) return groups[0].dir ? groups[0].name : stripExtension(groups[0].name);
  return 'archive';
}

/** The level actually used: formats without levels ignore it, the rest fall back to their nearest. */
export function levelFor(format: CreateFormat, level: Level): Level {
  const levels = CREATE_FORMATS[format].levels;
  if (!levels.length || levels.includes(level)) return level;
  return level === 'store' ? levels[0] : 'normal';
}

/** "38% smaller", or what happened when it barely changed. */
export function savingText(r: CreateResult): string {
  if (!r.inputBytes) return '';
  const saved = 1 - r.file.size / r.inputBytes;
  if (saved > 0.02) return `${Math.round(saved * 100)}% smaller than the files`;
  if (saved > -0.02) return 'About the same size as the files: they were already compressed';
  return 'Slightly larger than the files: they were already compressed';
}

export interface CreatePanelProps {
  items: PickedItem[];
  onAdd: (items: PickedItem[]) => void;
  onRemove: (topName: string) => void;
  onClear: () => void;
  /** Opens a finished archive in the Extract view, to check it. */
  onInspect: (file: File) => void;
  /** Latest result, kept by the page so AI tools can read it too. */
  result: CreateResult | null;
  setResult: (r: CreateResult | null) => void;
  running: { id: number; progress: Progress } | null;
  setRunning: (r: { id: number; progress: Progress } | null) => void;
}

/** Makes an archive from the files and folders on the page. Shared by the button and the AI tools. */
export async function makeArchive(items: PickedItem[], options: CreateOptions, onStart: (id: number) => void, onProgress: (p: Progress) => void): Promise<CreateResult> {
  const job = archives.create(items, options, onProgress);
  onStart(job.id);
  return job.promise;
}

export function CreatePanel({ items, onAdd, onRemove, onClear, onInspect, result, setResult, running, setRunning }: CreatePanelProps) {
  const [prefs, setPrefs] = usePersistentState<CreatePrefs>('framelumo.zip.prefs', DEFAULT_CREATE_PREFS, isCreatePrefs);
  const [usePassword, setUsePassword] = useState(false);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);

  const groups = useMemo(() => groupItems(items), [items]);
  const files = items.filter((i) => i.file);
  const total = files.reduce((n, i) => n + i.file!.size, 0);
  const media = files.reduce((n, i) => n + (isCompressedAlready(i.file!.name) ? i.file!.size : 0), 0);
  const info = CREATE_FORMATS[prefs.format];
  const level = levelFor(prefs.format, prefs.level);
  const baseName = safeFilename(name.trim() || defaultArchiveName(items), 'archive').replace(/\.(zip|7z|tar|gz|tgz|xz|bz2)$/i, '');

  const problem =
    !files.length
      ? 'Add some files first.'
      : info.single && files.length !== 1
        ? 'GZ holds a single file. Choose TAR.GZ to put several files or folders in one archive.'
        : info.inMemory && total > IN_MEMORY_LIMIT
          ? `${info.label} archives are made in your browser’s memory, which holds about ${formatBytes(IN_MEMORY_LIMIT)}. Choose ZIP or TAR.GZ for ${formatBytes(total)}.`
          : info.password && usePassword && !password
            ? 'Type a password, or turn the password off.'
            : null;

  const create = async () => {
    if (problem) return;
    setError(null);
    setResult(null);
    const options: CreateOptions = {
      format: prefs.format,
      level,
      password: info.password && usePassword && password ? password : null,
      zipEncryption: prefs.zipEncryption,
      encryptNames: prefs.encryptNames,
      name: baseName,
    };
    let id = 0;
    try {
      const r = await makeArchive(
        items,
        options,
        (jobId) => {
          id = jobId;
          setRunning({ id, progress: { fraction: 0, label: 'Starting…' } });
        },
        (progress) => setRunning({ id, progress }),
      );
      setResult(r);
    } catch (e) {
      if ((e as ArchiveError).code !== 'canceled') setError((e as Error).message);
    } finally {
      setRunning(null);
    }
  };

  const setFormat = (format: CreateFormat) => {
    setPrefs({ ...prefs, format });
    setResult(null);
  };

  return (
    <div className="zp-layout">
      <section className="zp-main" aria-label="Files to put in the archive">
        <div className="fl-panel zp-list-panel">
          <div className="zp-list-head">
            <div>
              <div className="zp-list-title">
                {files.length} file{files.length === 1 ? '' : 's'}
                {groups.some((g) => g.dir) && ` in ${groups.filter((g) => g.dir).length} folder${groups.filter((g) => g.dir).length === 1 ? '' : 's'}`}
              </div>
              <div className="fl-dim fl-num">{formatBytes(total)} in total</div>
            </div>
            <div className="fl-btn-row">
              <Button size="sm" variant="secondary" icon={<FilePlus2 />} onClick={async () => onAdd((await pickFiles()).map((file) => ({ path: file.name, file })))}>
                Add files
              </Button>
              <Button size="sm" variant="secondary" icon={<FolderPlus />} onClick={async () => onAdd(await pickFolder())}>
                Add a folder
              </Button>
              <Button size="sm" variant="ghost" icon={<Trash2 />} onClick={onClear} disabled={!!running}>
                Clear
              </Button>
            </div>
          </div>
          <ul className="zp-groups">
            {groups.map((g) => (
              <li key={g.name} className="zp-group">
                <span className={`zp-icon${g.dir ? ' is-dir' : ''}`} aria-hidden="true">
                  {g.dir ? <Folder /> : <FileIcon />}
                </span>
                <span className="zp-group-name" title={g.name}>
                  {g.name}
                </span>
                <span className="zp-group-meta fl-dim fl-num">
                  {g.dir ? `${g.files} file${g.files === 1 ? '' : 's'} · ` : ''}
                  {formatBytes(g.size)}
                </span>
                <Button size="sm" variant="ghost" iconOnly icon={<X />} title={`Remove ${g.name}`} aria-label={`Remove ${g.name}`} disabled={!!running} onClick={() => onRemove(g.name)} />
              </li>
            ))}
          </ul>
          {total > 0 && media / total > 0.7 && (
            <p className="zp-note fl-dim">Most of this is photos, video, music or archives, which are compressed already: the archive will be about the same size. It still bundles everything into one file, and can protect it with a password.</p>
          )}
        </div>
      </section>

      <aside className="zp-side">
        <div className="fl-panel fl-panel-pad">
          <Field label="Format" hint={info.hint}>
            <Segmented<CreateFormat | 'more'>
              label="Archive format"
              value={MAIN_FORMATS.includes(prefs.format) ? prefs.format : 'more'}
              onChange={(v) => setFormat(v === 'more' ? 'tar.xz' : v)}
              options={[...MAIN_FORMATS.map((f) => ({ value: f as CreateFormat | 'more', label: CREATE_FORMATS[f].label })), { value: 'more', label: 'More' }]}
            />
          </Field>
          {!MAIN_FORMATS.includes(prefs.format) && (
            <div className="fl-field">
              <Select<CreateFormat> label="Other format" value={prefs.format} onChange={setFormat} options={MORE_FORMATS.map((f) => ({ value: f, label: `${CREATE_FORMATS[f].label} · ${CREATE_FORMATS[f].hint.split('.')[0]}` }))} />
            </div>
          )}

          {info.levels.length > 0 ? (
            <Field label="Compression" hint={LEVELS[level].hint}>
              <Segmented<Level> label="Compression" value={level} onChange={(l) => setPrefs({ ...prefs, level: l })} options={info.levels.map((l) => ({ value: l, label: LEVELS[l].label }))} />
            </Field>
          ) : (
            <p className="zp-note fl-dim">{prefs.format === 'tar' ? 'TAR bundles files without compressing them.' : 'Compressed with your browser’s built-in gzip.'}</p>
          )}

          {info.password && (
            <>
              <div className="fl-field">
                <Switch checked={usePassword} onChange={setUsePassword} label="Protect with a password" hint={prefs.format === '7z' ? 'AES-256 encryption.' : prefs.zipEncryption === 'aes' ? 'AES-256: strong. Opens with 7-Zip, WinRAR, macOS Archive Utility or this tool.' : 'ZipCrypto: opens everywhere, even in Windows Explorer, but is easy to crack.'} />
              </div>
              {usePassword && (
                <>
                  <div className="fl-field">
                    <div className="zp-password">
                      <KeyRound aria-hidden="true" />
                      <input
                        className="fl-input"
                        type={showPassword ? 'text' : 'password'}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="Password"
                        aria-label="Archive password"
                        autoComplete="new-password"
                        spellCheck={false}
                      />
                      <Button size="sm" variant="ghost" iconOnly icon={showPassword ? <EyeOff /> : <Eye />} title={showPassword ? 'Hide the password' : 'Show the password'} onClick={() => setShowPassword(!showPassword)} />
                    </div>
                  </div>
                  {prefs.format === 'zip' && (
                    <Field label="Encryption">
                      <Segmented<ZipEncryption>
                        label="Encryption"
                        value={prefs.zipEncryption}
                        onChange={(zipEncryption) => setPrefs({ ...prefs, zipEncryption })}
                        options={[
                          { value: 'aes', label: 'AES-256' },
                          { value: 'zipcrypto', label: 'Compatible' },
                        ]}
                      />
                    </Field>
                  )}
                  {prefs.format === '7z' && (
                    <div className="fl-field">
                      <Switch checked={prefs.encryptNames} onChange={(encryptNames) => setPrefs({ ...prefs, encryptNames })} label="Hide the file names too" hint="Without the password, nobody can even see what’s inside." />
                    </div>
                  )}
                  <p className="zp-note fl-dim">The password isn’t stored anywhere. If it’s lost, the files can’t be recovered.</p>
                </>
              )}
            </>
          )}

          <Field label="File name" htmlFor="zp-name">
            <div className="zp-name">
              <input id="zp-name" className="fl-input" value={name} placeholder={defaultArchiveName(items)} onChange={(e) => setName(e.target.value)} spellCheck={false} />
              <span className="fl-dim">.{info.ext}</span>
            </div>
          </Field>

          <div className="zp-actions">
            {running ? (
              <>
                <ProgressBar value={running.progress.fraction} label="Progress" />
                <div className="zp-status">
                  <span className="fl-dim fl-num zp-status-label">
                    {running.progress.label}
                    {running.progress.fraction !== null && ` ${Math.round(running.progress.fraction * 100)}%`}
                  </span>
                  <Button size="sm" variant="ghost" icon={<Square />} onClick={() => archives.cancel(running.id)}>
                    Stop
                  </Button>
                </div>
              </>
            ) : (
              <Button variant="primary" size="lg" block icon={<Archive />} disabled={!!problem} onClick={() => void create()}>
                Create {info.label}
              </Button>
            )}
            {problem && files.length > 0 && !running && <p className="zp-note zp-warn">{problem}</p>}
            {error && (
              <Notice tone="error" title="The archive couldn’t be made">
                {error}
              </Notice>
            )}
          </div>

          {result && !running && <ResultCard result={result} onInspect={onInspect} />}
        </div>
      </aside>
    </div>
  );
}

function ResultCard({ result, onInspect }: { result: CreateResult; onInspect: (f: File) => void }) {
  const f = result.file;
  return (
    <div className="zp-result" aria-live="polite">
      <div className="zp-result-head">
        <span className="zp-icon is-archive" aria-hidden="true">
          <Archive />
        </span>
        <div className="zp-result-body">
          <div className="zp-result-name" title={f.name}>
            {f.name}
          </div>
          <div className="fl-dim fl-num">
            {formatBytes(f.size)} · {result.files} file{result.files === 1 ? '' : 's'} · {(result.ms / 1000).toFixed(1)} s
          </div>
        </div>
        <Badge tone="success">Ready</Badge>
      </div>
      <p className="zp-result-saving fl-dim">{savingText(result)}</p>
      <div className="zp-result-actions">
        <Button variant="primary" icon={<Download />} onClick={() => downloadFile(f, f.name)}>
          Download
        </Button>
        <Button variant="secondary" icon={<FolderSearch />} title="Open the new archive and look inside" onClick={() => onInspect(f)}>
          Look inside
        </Button>
        {canShareFile(f) && (
          <Button variant="ghost" onClick={() => void shareFile(f).then((ok) => !ok && toast('Sharing was canceled.', { tone: 'info' }))}>
            Share
          </Button>
        )}
      </div>
    </div>
  );
}

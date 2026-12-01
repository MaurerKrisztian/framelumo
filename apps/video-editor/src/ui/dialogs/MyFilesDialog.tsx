import { AudioLines, Film, FolderOpen, Image as ImageIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { libraryFile, libraryThumbnail, listLibrary, onLibraryChange, toolTitle, type LibraryItem } from '@framelumo/media';
import { formatBytes, formatDuration } from '../../core/time';
import { importFiles } from '../../state/actions';
import { useEditor } from '../../state/store';
import { cls, Modal } from '../common/controls';

/** Thumbnail of a My files item (or an icon). */
function Thumb({ item }: { item: LibraryItem }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let made: string | null = null;
    let alive = true;
    void libraryThumbnail(item).then((b) => {
      if (b && alive) setUrl((made = URL.createObjectURL(b)));
    });
    return () => {
      alive = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [item]);
  const Icon = item.kind === 'audio' ? AudioLines : item.kind === 'image' ? ImageIcon : Film;
  return <span className="myfiles-thumb">{url ? <img src={url} alt="" /> : <Icon size={18} />}</span>;
}

/**
 * Files kept in this browser by any Framelumo tool (recordings, saved results). Pick some to
 * import them into the project; they are read from disk, not copied.
 */
export function MyFilesDialog({ onClose }: { onClose: () => void }) {
  const [items, setItems] = useState<LibraryItem[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const load = () => void listLibrary().then((list) => setItems(list.filter((i) => i.kind !== null)));
    load();
    return onLibraryChange(load);
  }, []);

  const toggle = (key: string) =>
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const importSelected = async () => {
    if (!items) return;
    setBusy(true);
    try {
      const files = await Promise.all(items.filter((i) => selected.has(i.key)).map(libraryFile));
      onClose();
      await importFiles(files);
    } catch (e) {
      useEditor.getState().toast('error', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="Import from My files"
      icon={<FolderOpen size={17} />}
      onClose={onClose}
      width={640}
      footer={
        <>
          <span className="hint" style={{ marginRight: 'auto' }}>
            Files saved or recorded with any Framelumo tool.
          </span>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn primary" disabled={!selected.size || busy} onClick={() => void importSelected()}>
            Import {selected.size || ''}
          </button>
        </>
      }
    >
      {items === null ? (
        <p className="hint">Loading…</p>
      ) : items.length === 0 ? (
        <p className="hint">
          Nothing here yet. Use “Save to My files” in any Framelumo tool, or make a screen recording, and it shows up here.
        </p>
      ) : (
        <ul className="myfiles-list">
          {items.map((item) => (
            <li key={item.key}>
              <label className={cls('myfiles-item', selected.has(item.key) && 'on')}>
                <input type="checkbox" checked={selected.has(item.key)} onChange={() => toggle(item.key)} />
                <Thumb item={item} />
                <span className="myfiles-text">
                  <b title={item.name}>{item.name}</b>
                  <span className="hint">
                    {[formatBytes(item.size), item.duration ? formatDuration(item.duration) : null, toolTitle(item.from) ? `from ${toolTitle(item.from)}` : null, item.temporary ? 'temporary' : null].filter(Boolean).join(' · ')}
                  </span>
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

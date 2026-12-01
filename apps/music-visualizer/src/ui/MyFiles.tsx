import { useEffect, useState } from 'react';
import { libraryFile, listLibrary, onLibraryChange, type LibraryItem } from '@framelumo/media/library';
import { toolTitle } from '@framelumo/media/tools';
import { loadAudio, toast } from '../app/session';
import { formatBytes, formatTime } from './format';

/**
 * Audio (and the sound of videos) kept in My files by any Framelumo tool, e.g. a track cleaned up
 * in the Audio Cleaner or a screen recording. Picking one loads it here.
 */
export function MyFilesPicker({ onClose }: { onClose: () => void }) {
    const [items, setItems] = useState<LibraryItem[] | null>(null);

    useEffect(() => {
        const load = () => void listLibrary().then((list) => setItems(list.filter((i) => i.kind === 'audio' || i.kind === 'video')));
        load();
        return onLibraryChange(load);
    }, []);

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [onClose]);

    const pick = async (item: LibraryItem) => {
        try {
            const file = await libraryFile(item);
            onClose();
            await loadAudio(file, file.name, { persist: true, autoMeta: true });
        } catch (e) {
            toast(e instanceof Error ? e.message : String(e), 'error');
        }
    };

    return (
        <div className="modal-backdrop" onClick={onClose}>
            <div className="modal myfiles" role="dialog" aria-modal="true" aria-label="Open from My files" onClick={(e) => e.stopPropagation()}>
                <h3>Open from My files</h3>
                <p className="muted">Sound saved or recorded with any Framelumo tool. Videos use their sound track.</p>
                {items === null ? (
                    <p className="muted">Loading…</p>
                ) : items.length === 0 ? (
                    <p className="muted">Nothing here yet. Use “Save to My files” in the Audio Cleaner or any other tool, and it shows up here.</p>
                ) : (
                    <ul className="myfiles-list">
                        {items.map((item) => (
                            <li key={item.key}>
                                <button className="myfiles-item" onClick={() => void pick(item)}>
                                    <span className="myfiles-name">{item.name}</span>
                                    <span className="muted">
                                        {[item.kind === 'video' ? 'video' : null, formatBytes(item.size), item.duration ? formatTime(item.duration) : null, toolTitle(item.from) ? `from ${toolTitle(item.from)}` : null]
                                            .filter(Boolean)
                                            .join(' · ')}
                                    </span>
                                </button>
                            </li>
                        ))}
                    </ul>
                )}
                <div className="row">
                    <button className="btn ghost" onClick={onClose}>
                        Close
                    </button>
                </div>
            </div>
        </div>
    );
}

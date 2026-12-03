import { useEffect, useState } from 'react';
import { Download, FilePlus2, FolderSearch, KeyRound, Plus, Redo2, Undo2 } from 'lucide-react';
import { Button, Notice, ProgressBar } from '@framelumo/ui';
import { pickFolder, pickSongs, type Picked } from '../files';
import { mixer, useMixer } from '../store';
import { ExportDialog } from './ExportDialog';
import { Inspector } from './Inspector';
import { SongList } from './SongList';
import { Timeline } from './Timeline';
import { Transport } from './Transport';

const typing = (e: KeyboardEvent) => {
  const t = e.target as HTMLElement | null;
  return !!t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName));
};

export function MixerView({ onAdd }: { onAdd: (songs: Picked[]) => void }) {
  const [exportOpen, setExportOpen] = useState(false);
  const undo = useMixer((s) => s.undoLabel);
  const redo = useMixer((s) => s.redoLabel);
  const exporting = useMixer((s) => s.exporting);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (typing(e) || exportOpen) return;
      const mod = e.ctrlKey || e.metaKey;
      const sel = mixer.state.selection;
      const k = e.key;
      if (mod && k.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) mixer.redo();
        else mixer.undo();
      } else if (mod && k.toLowerCase() === 'y') {
        e.preventDefault();
        mixer.redo();
      } else if (mod && k.toLowerCase() === 'e') {
        e.preventDefault();
        setExportOpen(true);
      } else if (mod || (e.altKey && !['ArrowUp', 'ArrowDown'].includes(k))) {
        return;
      } else if (k === ' ' || k === 'k') {
        // Buttons handle their own space bar.
        if ((e.target as HTMLElement)?.tagName === 'BUTTON' && k === ' ') return;
        e.preventDefault();
        mixer.toggle();
      } else if (k === 'ArrowRight' || k === 'ArrowLeft') {
        e.preventDefault();
        mixer.seek(mixer.position + (k === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 30 : 5));
      } else if (k === ']' || k === 'PageDown') {
        e.preventDefault();
        mixer.jump(1);
      } else if (k === '[' || k === 'PageUp') {
        e.preventDefault();
        mixer.jump(-1);
      } else if (k === 'Home') {
        e.preventDefault();
        mixer.seek(0);
      } else if (k === 'Escape') {
        mixer.select(null);
      } else if (sel?.kind === 'song' && (k === 'Delete' || k === 'Backspace')) {
        e.preventDefault();
        mixer.remove([sel.id]);
      } else if (sel?.kind === 'song' && e.altKey && (k === 'ArrowUp' || k === 'ArrowDown')) {
        e.preventDefault();
        const i = mixer.state.project?.tracks.findIndex((t) => t.id === sel.id) ?? -1;
        if (i >= 0) mixer.move(sel.id, i + (k === 'ArrowUp' ? -1 : 1));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [exportOpen]);

  return (
    <div className="mx-mixer">
      <div className="mx-top fl-panel">
        <Transport />
        <div className="mx-top-actions">
          <Button variant="ghost" size="sm" iconOnly icon={<Undo2 />} title={undo ? `Undo ${undo.toLowerCase()} (Ctrl+Z)` : 'Undo'} disabled={!undo || exporting} onClick={() => mixer.undo()} />
          <Button variant="ghost" size="sm" iconOnly icon={<Redo2 />} title={redo ? `Redo ${redo.toLowerCase()} (Ctrl+Shift+Z)` : 'Redo'} disabled={!redo || exporting} onClick={() => mixer.redo()} />
          <Button variant="primary" icon={<Download />} onClick={() => setExportOpen(true)}>
            Export mix
          </Button>
        </div>
      </div>
      <Banners onAdd={onAdd} />
      <Timeline />
      <div className="mx-body">
        <SongList onAdd={onAdd} />
        <Inspector />
      </div>
      <p className="mx-tips fl-faint">
        Space play/pause · ←/→ skip 5 s · [ ] previous/next transition · Alt+↑/↓ move song · Ctrl+Z undo · Ctrl+E export
      </p>
      <ExportDialog open={exportOpen} onClose={() => setExportOpen(false)} />
    </div>
  );
}

/** What needs the person: songs to allow or find again, and how the analysis is going. */
function Banners({ onAdd }: { onAdd: (songs: Picked[]) => void }) {
  const status = useMixer((s) => s.status);
  const tracks = useMixer((s) => s.project?.tracks ?? []);
  const counts = { permission: 0, missing: 0, error: 0, working: 0, progress: 0 };
  for (const t of tracks) {
    const st = status[t.id];
    if (!st) continue;
    if (st.kind === 'permission') counts.permission++;
    else if (st.kind === 'missing') counts.missing++;
    else if (st.kind === 'error') counts.error++;
    else if (st.kind === 'loading' || st.kind === 'analysing') {
      counts.working++;
      counts.progress += st.kind === 'analysing' ? st.progress : 0;
    }
  }
  const find = async (folder: boolean) => {
    const picked = folder ? await pickFolder() : await pickSongs();
    if (picked.length) await mixer.relink(picked);
  };
  return (
    <>
      {counts.permission > 0 && (
        <Notice
          tone="info"
          title={`${counts.permission} ${counts.permission === 1 ? 'song is' : 'songs are'} on your device, waiting for your OK`}
          action={
            <Button variant="primary" size="sm" icon={<KeyRound />} onClick={() => void mixer.allowAccess()}>
              Allow access
            </Button>
          }
        >
          The browser asks once per visit before the mixer reads your files again (choose “Allow on every visit” to skip this next time).
        </Notice>
      )}
      {counts.missing > 0 && (
        <Notice
          tone="warn"
          title={`${counts.missing} ${counts.missing === 1 ? 'song’s file was' : 'songs’ files were'} not found`}
          action={
            <div className="fl-btn-row">
              <Button size="sm" variant="secondary" icon={<FolderSearch />} onClick={() => void find(true)}>
                Find in a folder
              </Button>
              <Button size="sm" variant="ghost" icon={<FilePlus2 />} onClick={() => void find(false)}>
                Choose files
              </Button>
            </div>
          }
        >
          Point at them again and they are matched by name and size. Until then they are left out of the mix.
        </Notice>
      )}
      {counts.working > 0 && (
        <div className="mx-analysing fl-panel" role="status">
          <span>
            Analysing {counts.working} {counts.working === 1 ? 'song' : 'songs'} (tempo, beats, key, loudness)… they join the mix as they finish.
          </span>
          <ProgressBar value={tracks.length ? (tracks.length - counts.working + counts.progress) / tracks.length : null} label="Analysis progress" />
        </div>
      )}
      {tracks.length === 1 && counts.working === 0 && (
        <Notice
          tone="info"
          title="Add more songs to mix"
          action={
            <Button size="sm" variant="primary" icon={<Plus />} onClick={() => void pickSongs().then((s) => s.length && onAdd(s))}>
              Add songs
            </Button>
          }
        >
          Drop more songs anywhere on the page. Transitions are made between every pair.
        </Notice>
      )}
    </>
  );
}

import { Check, CircleHelp, CloudOff, Download, FolderKanban, Loader2, PanelLeft, PanelRight, Redo2, Undo2 } from 'lucide-react';
import { BrandLink } from '@framelumo/ui';
import { useSaveState } from '../state/session';
import { useEditor } from '../state/store';
import { IconButton } from './common/controls';
import { MOD } from './shortcuts';

export function TopBar() {
  const name = useEditor((s) => s.project.name);
  const canUndo = useEditor((s) => s.past.length > 0);
  const canRedo = useEditor((s) => s.future.length > 0);
  const hasClips = useEditor((s) => Object.keys(s.project.clips).length > 0);
  const mobilePanel = useEditor((s) => s.mobilePanel);
  const update = useEditor((s) => s.update);
  const set = useEditor((s) => s.set);
  const save = useSaveState((s) => s.state);
  return (
    <header className="topbar">
      <IconButton
        className="mobile-only"
        icon={<PanelLeft size={17} />}
        title="Library"
        active={mobilePanel === 'left'}
        onClick={() => set({ mobilePanel: mobilePanel === 'left' ? 'none' : 'left' })}
      />
      <BrandLink current="video-editor" />
      <span className="brand-sep" aria-hidden="true" />
      <div className="brand">
        <img className="brand-logo" src="./favicon.svg" alt="" width={24} height={24} />
        <h1 className="brand-title">Video Editor</h1>
      </div>
      <input
        className="project-name"
        value={name}
        onChange={(e) => update((d) => void (d.name = e.target.value), { coalesce: 'project-name' })}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        }}
        aria-label="Project name"
        spellCheck={false}
      />
      <span className="save-state" title="Projects are saved automatically in this browser">
        {save === 'saving' && (
          <>
            <Loader2 size={12} className="spin" /> Saving…
          </>
        )}
        {save === 'saved' && (
          <>
            <Check size={12} /> Saved
          </>
        )}
        {save === 'error' && (
          <>
            <CloudOff size={12} /> Not saved
          </>
        )}
      </span>
      <div className="spacer" />
      <IconButton icon={<Undo2 size={17} />} title={`Undo (${MOD}+Z)`} disabled={!canUndo} onClick={() => useEditor.getState().undo()} />
      <IconButton className="hide-mobile" icon={<Redo2 size={17} />} title={`Redo (${MOD}+Shift+Z)`} disabled={!canRedo} onClick={() => useEditor.getState().redo()} />
      <IconButton icon={<FolderKanban size={17} />} title="Projects" onClick={() => set({ projectsOpen: true })} />
      <IconButton className="hide-mobile" icon={<CircleHelp size={17} />} title="Keyboard shortcuts (?)" onClick={() => set({ shortcutsOpen: true })} />
      <button type="button" className="btn primary" disabled={!hasClips} onClick={() => set({ exportOpen: true })} title={`Export (${MOD}+E)`}>
        <Download size={15} /> <span>Export</span>
      </button>
      <IconButton
        className="mobile-only"
        icon={<PanelRight size={17} />}
        title="Inspector"
        active={mobilePanel === 'inspector'}
        onClick={() => set({ mobilePanel: mobilePanel === 'inspector' ? 'none' : 'inspector' })}
      />
    </header>
  );
}

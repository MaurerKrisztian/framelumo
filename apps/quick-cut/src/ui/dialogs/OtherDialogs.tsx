import { FolderKanban, Keyboard, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { formatDuration } from '../../core/time';
import { deleteProject, listProjects, loadProject, type ProjectSummary } from '../../state/persistence';
import { newProject, openProject } from '../../state/session';
import { useEditor } from '../../state/store';
import { Modal } from '../common/controls';
import { SHORTCUTS } from '../shortcuts';

export function ShortcutsDialog() {
  const set = useEditor((s) => s.set);
  const groups = ['Playback', 'Editing', 'Timeline', 'General'] as const;
  return (
    <Modal title="Keyboard shortcuts" icon={<Keyboard size={18} />} onClose={() => set({ shortcutsOpen: false })} width={820}>
      {groups.map((g) => (
        <div key={g}>
          <div className="panel-title">{g}</div>
          <div className="shortcut-grid">
            {SHORTCUTS.filter((s) => s.group === g).map((s) => (
              <div key={s.label} className="shortcut-row">
                <span>{s.label}</span>
                <span className="keys">
                  {s.keys.map((k) => (
                    <span key={k} className="kbd">
                      {k}
                    </span>
                  ))}
                </span>
              </div>
            ))}
          </div>
        </div>
      ))}
    </Modal>
  );
}

export function ProjectsDialog() {
  const set = useEditor((s) => s.set);
  const currentId = useEditor((s) => s.project.id);
  const [list, setList] = useState<ProjectSummary[] | null>(null);
  const refresh = () => void listProjects().then(setList).catch(() => setList([]));
  useEffect(refresh, []);
  const close = () => set({ projectsOpen: false });
  return (
    <Modal
      title="Projects"
      icon={<FolderKanban size={18} />}
      onClose={close}
      width={620}
      footer={
        <>
          <span className="hint" style={{ flex: 1 }}>
            Projects are stored only in this browser.
          </span>
          <button
            type="button"
            className="btn primary"
            onClick={async () => {
              close();
              await newProject();
            }}
          >
            <Plus size={15} /> New project
          </button>
        </>
      }
    >
      {list === null && <div className="hint">Loading…</div>}
      {list?.length === 0 && <div className="hint">No saved projects yet.</div>}
      <div className="project-list">
        {list?.map((p) => (
          <div key={p.id} className={`project-row ${p.id === currentId ? 'current' : ''}`}>
            <div className="info">
              <b>{p.name || 'Untitled project'}</b>
              <span>
                {p.width}×{p.height} · {p.clipCount} clip{p.clipCount === 1 ? '' : 's'} · {formatDuration(p.duration)} · edited {new Date(p.updatedAt).toLocaleString()}
              </span>
            </div>
            {p.id === currentId ? (
              <span className="hint">Open</span>
            ) : (
              <button
                type="button"
                className="btn small"
                onClick={async () => {
                  const proj = await loadProject(p.id);
                  if (!proj) return;
                  close();
                  await openProject(proj);
                }}
              >
                Open
              </button>
            )}
            <button
              type="button"
              className="icon-btn small"
              title="Delete project"
              disabled={p.id === currentId}
              onClick={async () => {
                if (!window.confirm(`Delete "${p.name}" and its stored media? This can't be undone.`)) return;
                await deleteProject(p.id);
                refresh();
              }}
            >
              <Trash2 size={14} />
            </button>
          </div>
        ))}
      </div>
    </Modal>
  );
}

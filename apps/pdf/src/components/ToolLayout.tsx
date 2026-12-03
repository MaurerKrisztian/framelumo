import { useMemo, useState, type ReactNode } from 'react';
import { LayoutGrid, Search } from 'lucide-react';
import { AppShell, Button, Dialog, DropOverlay, Toaster, toast, useFileDrop, useHotkey, type LibraryImport } from '@framelumo/ui';
import { ACCENT, CATEGORIES, PAGES, slugOf, type PageId, type PageInfo } from '../pages';
import { preloadTool } from '../registry';
import { linkTo, navigate } from '../router';
import { toolIcon } from '../lib/paths';
import { workspace } from '../state/workspace';

export const ACCEPT_ALL = 'application/pdf,.pdf,image/*,.heic,.heif';

/** Opens dropped, pasted or library files into the workspace. */
export function openFiles(files: File[]) {
  const added = workspace.add(files);
  if (!added.length) toast('Choose PDF files or pictures.', { tone: 'error' });
  else {
    const pdf = added.find((x) => x.kind === 'pdf');
    if (pdf) workspace.setActive(pdf.id);
  }
  return added;
}

export const LIBRARY: LibraryImport = { accept: ['pdf', 'image'], multiple: true, onFiles: (f) => void openFiles(f) };

/** Layout of every PDF tool: header with the tool switcher, the tool, links to the other tools. */
export function ToolLayout({ page, children }: { page: PageInfo; children: ReactNode }) {
  const dragging = useFileDrop((files) => void openFiles(files), { accept: ACCEPT_ALL, multiple: true }, () => toast('Only PDFs and pictures can be opened here.', { tone: 'error' }));
  const [picker, setPicker] = useState(false);
  useHotkey('k', () => setPicker(true), { mod: true });
  return (
    <AppShell
      title={page.title}
      icon={toolIcon(page.path)}
      accent={ACCENT}
      tool={slugOf(page.path)}
      library={LIBRARY}
      actions={
        <Button size="sm" variant="ghost" icon={<LayoutGrid />} onClick={() => setPicker(true)} title="All PDF tools (Ctrl+K)" className="pd-all-btn">
          <span>All PDF tools</span>
        </Button>
      }
    >
      <DropOverlay visible={dragging} label="Drop to open" />
      {children}
      <MoreTools current={page.path} />
      <ToolPicker open={picker} onClose={() => setPicker(false)} current={page.path} />
      <Toaster />
    </AppShell>
  );
}

/** Every tool, by category, with a search box. */
export function ToolPicker({ open, onClose, current }: { open: boolean; onClose: () => void; current?: PageId }) {
  const [q, setQ] = useState('');
  const matches = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return PAGES.filter((p) => words.every((w) => `${p.title} ${p.short} ${p.description} ${p.keywords}`.toLowerCase().includes(w)));
  }, [q]);
  return (
    <Dialog open={open} onClose={onClose} title="All PDF tools" wide>
      <label className="pd-search">
        <Search aria-hidden="true" />
        <input
          className="fl-input"
          type="search"
          placeholder="Search tools: merge, sign, jpg…"
          aria-label="Find a PDF tool"
          value={q}
          autoFocus
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && matches[0]) {
              onClose();
              navigate(matches[0].path);
            }
          }}
        />
      </label>
      <div className="pd-picker">
        {CATEGORIES.map((c) => {
          const list = matches.filter((p) => p.category === c.id);
          if (!list.length) return null;
          return (
            <section key={c.id}>
              <h3 className="fl-section-title">{c.title}</h3>
              <ul>
                {list.map((p) => (
                  <li key={p.path}>
                    <a {...linkTo(p.path)} onClickCapture={onClose} aria-current={p.path === current ? 'page' : undefined} onPointerEnter={() => preloadTool(p.path)}>
                      <img src={toolIcon(p.path)} alt="" width={28} height={28} />
                      <span>{p.title}</span>
                    </a>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
        {!matches.length && <p className="fl-dim">No tool matches “{q}”.</p>}
      </div>
    </Dialog>
  );
}

function MoreTools({ current }: { current: PageId }) {
  const cat = PAGES.find((p) => p.path === current)?.category;
  // Same category first, then the rest.
  const list = [...PAGES.filter((p) => p.category === cat && p.path !== current), ...PAGES.filter((p) => p.category !== cat)];
  return (
    <nav className="pd-more" aria-label="More PDF tools">
      <div className="fl-section-title">More PDF tools</div>
      <ul>
        {list.map((p) => (
          <li key={p.path}>
            <a {...linkTo(p.path)} onPointerEnter={() => preloadTool(p.path)}>
              <img src={toolIcon(p.path)} alt="" width={28} height={28} loading="lazy" />
              <span>
                <strong>{p.title}</strong>
                <span className="fl-dim">{p.description}</span>
              </span>
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** The intro above a tool. */
export function ToolHero({ page, children }: { page: PageInfo; children?: ReactNode }) {
  return (
    <div className="fl-hero pd-hero">
      <h2>{page.title}</h2>
      <p>{page.description}</p>
      {children}
    </div>
  );
}

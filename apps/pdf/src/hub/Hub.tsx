import { useMemo, useState } from 'react';
import { ArrowRight, FileText, Image as ImageIcon, Lock, Search, WifiOff, X, Zap } from 'lucide-react';
import { AppShell, Button, DropOverlay, DropZone, Toaster, toast, useFileDrop } from '@framelumo/ui';
import { ACCENT, CATEGORIES, PAGES, POPULAR, PAGE, type PageId } from '../pages';
import { preloadTool } from '../registry';
import { linkTo, navigate } from '../router';
import { toolIcon } from '../lib/paths';
import { useWorkspace, workspace } from '../state/workspace';
import { ACCEPT_ALL, LIBRARY, openFiles } from '../components/ToolLayout';

/** Tools that fit the open files, best first. */
function suggestions(pdfs: number, images: number): PageId[] {
  if (images && !pdfs) return ['image-to-pdf', 'merge-pdf'];
  if (pdfs > 1) return ['merge-pdf', 'compress-pdf', 'organize-pdf', 'pdf-to-image'];
  if (pdfs === 1 && images) return ['merge-pdf', 'organize-pdf'];
  return ['edit-pdf', 'sign-pdf', 'compress-pdf', 'split-pdf', 'organize-pdf', 'pdf-to-image', 'fill-pdf-form', 'protect-pdf'];
}

/** /pdf/: every PDF tool in one place. Drop files first and pick a tool, or pick a tool. */
export function Hub() {
  const items = useWorkspace();
  const [q, setQ] = useState('');
  const dragging = useFileDrop((f) => void openFiles(f), { accept: ACCEPT_ALL, multiple: true }, () => toast('Only PDFs and pictures can be opened here.', { tone: 'error' }));
  const pdfs = items.filter((x) => x.kind === 'pdf').length;
  const images = items.length - pdfs;
  const matches = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return words.length ? PAGES.filter((p) => words.every((w) => `${p.title} ${p.short} ${p.description} ${p.keywords}`.toLowerCase().includes(w))) : null;
  }, [q]);

  return (
    <AppShell title="PDF Tools" icon={toolIcon('hub')} accent={ACCENT} tool="pdf" library={LIBRARY}>
      <DropOverlay visible={dragging} label="Drop to open" />
      <div className="fl-hero pd-hub-hero">
        <h2>
          Every PDF tool, <span className="fl-grad">in one place</span>
        </h2>
        <p>Merge, split, compress, edit, sign and convert PDFs right in your browser. Your files never leave your device: no upload, no sign-up, no watermark.</p>
      </div>

      {items.length ? (
        <section className="pd-hub-open fl-panel fl-panel-pad" aria-label="Open files">
          <div className="pd-hub-open-head">
            <div>
              <strong>
                {items.length === 1 ? `“${items[0].name}” is open` : `${items.length} files are open`}
              </strong>
              <p className="fl-dim">What would you like to do?</p>
            </div>
            <Button size="sm" variant="ghost" icon={<X />} onClick={() => workspace.clear()}>
              Close {items.length === 1 ? 'it' : 'them'}
            </Button>
          </div>
          <ul className="pd-hub-files">
            {items.slice(0, 6).map((x) => (
              <li key={x.id}>
                {x.kind === 'pdf' ? <FileText aria-hidden="true" /> : <ImageIcon aria-hidden="true" />}
                <span title={x.name}>{x.name}</span>
              </li>
            ))}
            {items.length > 6 && <li className="fl-dim">and {items.length - 6} more</li>}
          </ul>
          <div className="pd-hub-suggest">
            {suggestions(pdfs, images).map((id) => (
              <a key={id} className="pd-suggest" {...linkTo(id)} onPointerEnter={() => preloadTool(id)}>
                <img src={toolIcon(id)} alt="" width={32} height={32} />
                <span>{PAGE[id].title}</span>
                <ArrowRight aria-hidden="true" />
              </a>
            ))}
          </div>
        </section>
      ) : (
        <div className="pd-hub-drop">
          <DropZone
            onFiles={(f) => void openFiles(f)}
            accept={ACCEPT_ALL}
            multiple
            title="Drop PDFs or pictures here"
            hint="then pick what to do with them. Nothing is uploaded"
            formats="PDF, JPG, PNG, WebP, HEIC and more"
            buttonLabel="Choose files"
            library={LIBRARY}
            tool="pdf"
          />
        </div>
      )}

      <div className="pd-hub-search">
        <label className="pd-search">
          <Search aria-hidden="true" />
          <input
            className="fl-input"
            type="search"
            placeholder="Find a tool: merge, compress, sign, jpg…"
            aria-label="Find a PDF tool"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && matches?.[0]) navigate(matches[0].path);
            }}
          />
        </label>
      </div>

      {matches ? (
        <ToolList ids={matches.map((m) => m.path)} empty={`No tool matches “${q}”.`} />
      ) : (
        <>
          <section className="pd-hub-section">
            <h3 className="fl-section-title">Most used</h3>
            <ToolList ids={POPULAR} big />
          </section>
          {CATEGORIES.map((c) => (
            <section key={c.id} className="pd-hub-section">
              <h3 className="fl-section-title">
                {c.title} <span className="fl-faint">· {c.text}</span>
              </h3>
              <ToolList ids={PAGES.filter((p) => p.category === c.id).map((p) => p.path)} />
            </section>
          ))}
        </>
      )}

      <ul className="fl-features pd-hub-features">
        <li className="fl-feature">
          <Lock aria-hidden="true" />
          <div>
            <h3>Private by design</h3>
            <p>Every tool runs in your browser. Your PDFs are never uploaded, so confidential documents stay confidential.</p>
          </div>
        </li>
        <li className="fl-feature">
          <Zap aria-hidden="true" />
          <div>
            <h3>Fast, no waiting in line</h3>
            <p>No upload or download round trips: big files are merged, split and compressed in seconds.</p>
          </div>
        </li>
        <li className="fl-feature">
          <WifiOff aria-hidden="true" />
          <div>
            <h3>Works offline</h3>
            <p>Once loaded, the tools keep working without a connection. Install the app to open PDFs with it.</p>
          </div>
        </li>
      </ul>
      <Toaster />
    </AppShell>
  );
}

function ToolList({ ids, big, empty }: { ids: PageId[]; big?: boolean; empty?: string }) {
  if (!ids.length) return <p className="fl-dim">{empty}</p>;
  return (
    <ul className={`pd-tools${big ? ' pd-tools-big' : ''}`}>
      {ids.map((id) => {
        const p = PAGE[id];
        return (
          <li key={id}>
            <a {...linkTo(id)} onPointerEnter={() => preloadTool(id)}>
              <img src={toolIcon(id)} alt="" width={big ? 44 : 36} height={big ? 44 : 36} />
              <span>
                <strong>{p.title}</strong>
                <span className="fl-dim">{p.description}</span>
              </span>
            </a>
          </li>
        );
      })}
    </ul>
  );
}

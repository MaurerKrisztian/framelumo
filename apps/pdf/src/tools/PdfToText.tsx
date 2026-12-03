import { useEffect, useState } from 'react';
import { Copy, Download, FileText } from 'lucide-react';
import { Button, Notice, ProgressBar, Switch, toast } from '@framelumo/ui';
import { downloadFile } from '@framelumo/media/download';
import { stripExtension } from '@framelumo/media/format';
import { mapAtOnce } from '../engine/parallel';
import { pagePlainText } from '../lib/pdfjs';
import { isAbortError } from '../lib/errors';
import { DocBar, SinglePdf } from '../components/files';
import { ToolHero } from '../components/ToolLayout';
import { linkTo } from '../router';
import type { PdfItem } from '../state/workspace';
import type { PageInfo } from '../pages';
import { plural } from './common';

export default function PdfToText({ page }: { page: PageInfo }) {
  return (
    <SinglePdf page={page} hero={<ToolHero page={page} />}>
      {(item) => <TextView key={item.id} item={item} />}
    </SinglePdf>
  );
}

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Copied', { tone: 'success', duration: 1500 });
  } catch {
    toast("Couldn't copy. Select the text and copy it instead.", { tone: 'error' });
  }
}

function TextView({ item }: { item: PdfItem }) {
  const [pages, setPages] = useState<string[]>([]);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [breaks, setBreaks] = useState(true);

  useEffect(() => {
    let alive = true;
    setPages([]);
    setDone(false);
    void (async () => {
      const out: string[] = [];
      let shown = 0;
      try {
        // Several pages at a time; the text is shown in page order as it comes, a few pages at a time.
        await mapAtOnce(
          Array.from({ length: item.pages }, (_, i) => i),
          8,
          async (i) => {
            const text = await pagePlainText(item.pdf!, i);
            if (!alive) throw new DOMException('Canceled', 'AbortError');
            out[i] = text;
            let n = shown;
            while (n < item.pages && out[n] !== undefined) n++;
            if (n - shown >= 5 || n === item.pages) {
              shown = n;
              setPages(out.slice(0, n));
            }
          },
        );
        if (alive) setDone(true);
      } catch (e) {
        if (alive && !isAbortError(e)) setError((e as Error).message);
      }
    })();
    return () => {
      alive = false;
    };
  }, [item.pdf, item.pages]);

  const all = pages.map((t, i) => (breaks ? `--- Page ${i + 1} ---\n\n${t}` : t)).join('\n\n');
  const words = done ? (all.match(/\S+/g)?.length ?? 0) : 0;
  const empty = done && pages.every((t) => !t.trim());

  return (
    <div className="pd-work">
      <DocBar item={item} />
      {!done && !error && <ProgressBar value={pages.length / Math.max(1, item.pages)} label="Reading the text" />}
      {error && <Notice tone="error" title="The text couldn't be read">{error}</Notice>}
      {empty ? (
        <Notice title="No text found" action={<a {...linkTo('pdf-to-image')}>Save the pages as pictures instead</a>}>
          This PDF has no text to copy. It is probably a scan or a photo of pages, where the words are part of a picture.
        </Notice>
      ) : (
        <>
          <div className="pd-toolbar">
            <span className="fl-dim fl-num">{done ? `${plural(item.pages, 'page')} · ${words.toLocaleString()} words` : `Page ${pages.length} of ${item.pages}…`}</span>
            <span className="pd-push" />
            <Switch checked={breaks} onChange={setBreaks} label="Page markers" />
            <Button size="sm" icon={<Copy />} disabled={!done} onClick={() => void copy(all)}>
              Copy all
            </Button>
            <Button
              size="sm"
              variant="primary"
              icon={<Download />}
              disabled={!done}
              onClick={() => downloadFile(new Blob([all], { type: 'text/plain;charset=utf-8' }), `${stripExtension(item.name)}.txt`)}
            >
              Download .txt
            </Button>
          </div>
          <ol className="pd-text-pages">
            {pages.map((t, i) => (
              <li key={i} className="fl-panel">
                <div className="pd-text-head">
                  <FileText aria-hidden="true" />
                  <strong>Page {i + 1}</strong>
                  <span className="pd-push" />
                  <Button size="sm" variant="ghost" iconOnly icon={<Copy />} title={`Copy the text of page ${i + 1}`} disabled={!t} onClick={() => void copy(t)} />
                </div>
                {t ? <pre className="pd-text">{t}</pre> : <p className="fl-dim pd-text-empty">No text on this page.</p>}
              </li>
            ))}
          </ol>
        </>
      )}
    </div>
  );
}

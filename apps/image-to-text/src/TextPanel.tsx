/**
 * The text of the page shown, editable. Selecting text marks its lines on the page; picking lines
 * on the page selects their text here.
 */
import { useEffect, useMemo, useRef } from 'react';
import { RotateCcw } from 'lucide-react';
import { Button, Switch } from '@framelumo/ui';
import { pageText } from './engine/layout';
import { editPage, type Job, type PageState } from './store';

export interface TextPanelProps {
  job: Job;
  page: PageState;
  keepLines: boolean;
  onKeepLines: (v: boolean) => void;
  /** Lines to select in the text (picked on the page); a new array each time. */
  focus: number[] | null;
  /** Lines whose text is selected here. */
  onSelectLines: (lines: number[]) => void;
}

export function TextPanel({ job, page, keepLines, onKeepLines, focus, onSelectLines }: TextPanelProps) {
  const area = useRef<HTMLTextAreaElement>(null);
  const read = useMemo(() => (page.result ? pageText(page.result, keepLines) : null), [page.result, keepLines]);
  const edited = page.edited !== null;
  const value = page.edited ?? read?.text ?? '';
  const done = page.status === 'done';

  // Lines picked on the page: select their text.
  useEffect(() => {
    const ta = area.current;
    if (!ta || !focus || !read || edited) return;
    const spans = focus.map((i) => read.spans[i]).filter((s): s is [number, number] => !!s);
    if (!spans.length) return;
    const start = Math.min(...spans.map((s) => s[0]));
    const end = Math.max(...spans.map((s) => s[1]));
    ta.focus({ preventScroll: true });
    ta.setSelectionRange(start, end);
    // Scroll the selection into view: the share of the text before it, of the box's height.
    const before = ta.value.slice(0, start).split('\n').length - 1;
    const lines = ta.value.split('\n').length;
    ta.scrollTop = Math.max(0, (before / Math.max(1, lines)) * ta.scrollHeight - ta.clientHeight / 3);
  }, [focus, read, edited]);

  const onSelect = () => {
    const ta = area.current;
    if (!ta || !read || edited) return;
    const a = ta.selectionStart;
    const b = ta.selectionEnd;
    const lines: number[] = [];
    read.spans.forEach((s, i) => {
      if (!s) return;
      // The caret in a line, or a selection overlapping it.
      if (a === b ? a >= s[0] && a <= s[1] : s[0] < b && s[1] > a) lines.push(i);
    });
    onSelectLines(lines);
  };

  const r = page.result;
  const words = useMemo(() => (value.match(/\S+/g) ?? []).length, [value]);
  const unsure = r && page.source === 'ocr' ? r.lines.filter((l) => l.confidence < 0.8).length : 0;

  return (
    <div className="ocr-text">
      <div className="ocr-text-head">
        <div className="ocr-text-stats fl-dim">
          {done && r ? (
            <>
              {r.lines.length} line{r.lines.length === 1 ? '' : 's'} · {words} word{words === 1 ? '' : 's'}
              {page.source === 'pdf' ? ' · the PDF’s own text' : page.ms !== null ? ` · ${(page.ms / 1000).toFixed(1)} s` : ''}
              {unsure > 0 && <span className="ocr-unsure-note"> · {unsure} to check</span>}
            </>
          ) : (
            ' '
          )}
        </div>
        <Switch checked={keepLines} onChange={onKeepLines} label="Keep line breaks" disabled={edited} />
      </div>
      <textarea
        ref={area}
        className="ocr-textarea"
        value={value}
        placeholder={done ? 'No text was found.' : page.status === 'error' ? '' : 'The text will appear here…'}
        readOnly={!done}
        spellCheck={false}
        aria-label={job.kind === 'pdf' ? `Text of page ${page.index + 1}` : 'Text found in the picture'}
        onChange={(e) => editPage(job.id, page.index, e.target.value)}
        onSelect={onSelect}
        onBlur={() => onSelectLines([])}
        dir="auto"
      />
      {edited && (
        <div className="ocr-edited">
          <span className="fl-dim">Edited. Downloads use your text; the searchable PDF keeps the text as read.</span>
          <Button size="sm" variant="ghost" icon={<RotateCcw />} onClick={() => editPage(job.id, page.index, null)}>
            Undo edits
          </Button>
        </div>
      )}
    </div>
  );
}

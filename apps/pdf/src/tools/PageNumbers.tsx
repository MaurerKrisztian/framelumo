import { useMemo, useState } from 'react';
import { Bold, Hash } from 'lucide-react';
import { Button, Field, Range, Select, Switch } from '@framelumo/ui';
import type { FontFamily, FontSpec } from '../engine/fonts';
import { numberLabel, type NumberStyle } from '../engine/labels';
import type { PageNumberOptions, Spot } from '../engine/stamp';
import { FAMILIES } from '../lib/fonts';
import { runJob } from '../lib/jobs';
import { DocBar, SinglePdf } from '../components/files';
import { JobError, JobProgress, useJob } from '../components/job';
import { hexToRgb, PageView } from '../components/PageView';
import { outName, pdfFile, ResultPanel } from '../components/Result';
import { SpotPicker, SvgLines, spotCenter, textWidth, useFontFace } from '../components/stampPreview';
import { ToolHero } from '../components/ToolLayout';
import type { PdfItem } from '../state/workspace';
import type { PageInfo } from '../pages';
import { Section, sourceOf } from './common';

const STYLES: { value: NumberStyle; label: string }[] = [
  { value: 'n', label: '1, 2, 3' },
  { value: 'page-n', label: 'Page 1' },
  { value: 'page-n-of', label: 'Page 1 of 9' },
  { value: 'n-of', label: '1 of 9' },
  { value: 'n-slash', label: '1 / 9' },
  { value: 'dash', label: '- 1 -' },
  { value: 'roman', label: 'i, ii, iii' },
  { value: 'ROMAN', label: 'I, II, III' },
];

const SPOTS: Spot[] = ['top-left', 'top-center', 'top-right', 'bottom-left', 'bottom-center', 'bottom-right'];
const MIRROR: Partial<Record<Spot, Spot>> = { 'top-left': 'top-right', 'top-right': 'top-left', 'bottom-left': 'bottom-right', 'bottom-right': 'bottom-left' };

export default function PageNumbers({ page }: { page: PageInfo }) {
  return (
    <SinglePdf page={page} hero={<ToolHero page={page} />}>
      {(item) => <Numberer key={item.id} page={page} item={item} />}
    </SinglePdf>
  );
}

function Numberer({ page, item }: { page: PageInfo; item: PdfItem }) {
  const [spot, setSpot] = useState<Spot>('bottom-center');
  const [mirror, setMirror] = useState(false);
  const [style, setStyle] = useState<NumberStyle>('n');
  const [first, setFirst] = useState(1);
  const [last, setLast] = useState(item.pages);
  const [start, setStart] = useState(1);
  const [size, setSize] = useState(11);
  const [margin, setMargin] = useState(28);
  const [color, setColor] = useState('#222222');
  const [family, setFamily] = useState<FontFamily>('sans');
  const [bold, setBold] = useState(false);
  const [word, setWord] = useState('Page');
  const [of, setOf] = useState('of');
  const job = useJob<File>();
  const font: FontSpec = useMemo(() => ({ family, bold }), [family, bold]);
  useFontFace(font);

  const from = Math.max(1, Math.min(first, item.pages));
  const to = Math.max(from, Math.min(last, item.pages));
  const targets = Array.from({ length: to - from + 1 }, (_, k) => from - 1 + k);
  const total = start + targets.length - 1;
  const usesWords = style === 'page-n' || style === 'page-n-of' || style === 'n-of';

  const run = () =>
    job.start('Numbering the pages', async ({ progress, signal }) => {
      const options: PageNumberOptions = { spot, mirror, style, start, pages: targets, size, margin, color: hexToRgb(color), font, word, of };
      const { pdfs } = await runJob({ op: 'numbers', source: await sourceOf(item), options }, { onProgress: progress, signal });
      return pdfFile(pdfs![0], outName(item.name, 'numbered'));
    });

  if (job.result) return <ResultPanel files={[job.result]} from={page.path} summary={`Pages ${from}–${to} numbered ${numberLabel(style, start, total, word, of)} to ${numberLabel(style, total, total, word, of)}.`} onBack={job.clear} />;

  // Preview the first two numbered pages (facing pages show the mirroring).
  const shown = targets.slice(0, 2);

  return (
    <div className="pd-work pd-split">
      <div className="pd-split-main">
        <DocBar item={item} disabled={job.running} />
        <div className="pd-preview pd-preview-pair">
          {shown.map((i, k) => {
            const sz = item.sizes[i] ?? { width: 612, height: 792 };
            const n = start + k;
            const where = mirror && n % 2 === 0 ? (MIRROR[spot] ?? spot) : spot;
            const label = numberLabel(style, n, total, word, of);
            const w = textWidth(label, font, size);
            const [cx, cy] = spotCenter(where, sz.width, sz.height, w, size, 0, margin);
            return (
              <figure key={i}>
                <PageView pdf={item.pdf!} index={i} size={sz} width={320}>
                  <SvgLines lines={[label]} cx={cx} cy={cy} size={size} spec={font} color={color} opacity={1} angle={0} w={w} />
                </PageView>
                <figcaption className="fl-dim fl-num">Page {i + 1}</figcaption>
              </figure>
            );
          })}
        </div>
      </div>
      <aside className="pd-split-side fl-panel fl-panel-pad">
        <Section title="Position">
          <SpotPicker value={spot} onChange={setSpot} spots={SPOTS} label="Position" />
          <Switch checked={mirror} onChange={setMirror} label="Facing pages" hint="Alternate left and right, like a printed book." disabled={spot.endsWith('center')} />
        </Section>
        <Section title="Style">
          <Select<NumberStyle> label="Number style" value={style} onChange={setStyle} options={STYLES} />
          {usesWords && (
            <div className="pd-options-grid pd-tight">
              {style !== 'n-of' && (
                <Field label="Word for “Page”">
                  <input className="fl-input" aria-label="Word for “Page”" value={word} onChange={(e) => setWord(e.target.value)} />
                </Field>
              )}
              {style !== 'page-n' && (
                <Field label="Word for “of”">
                  <input className="fl-input" aria-label="Word for “of”" value={of} onChange={(e) => setOf(e.target.value)} />
                </Field>
              )}
            </div>
          )}
          <div className="pd-font-row">
            <Select<FontFamily> label="Font" value={family} onChange={setFamily} options={FAMILIES} />
            <Button size="sm" variant={bold ? 'primary' : 'ghost'} iconOnly icon={<Bold />} title="Bold" aria-pressed={bold} onClick={() => setBold(!bold)} />
            <input type="color" className="pd-color" value={color} onChange={(e) => setColor(e.target.value)} aria-label="Colour" title="Colour" />
          </div>
          <Field label="Size" aside={<span className="fl-num fl-dim">{size} pt</span>}>
            <Range value={size} min={6} max={36} onChange={setSize} label="Size" />
          </Field>
          <Field label="Distance from the edge" aside={<span className="fl-num fl-dim">{Math.round(margin / 2.835)} mm</span>}>
            <Range value={margin} min={8} max={90} onChange={setMargin} label="Distance from the edge" />
          </Field>
        </Section>
        <Section title="Pages">
          <div className="pd-options-grid pd-tight">
            <Field label="From page">
              <input className="fl-input pd-num-input" aria-label="From page" type="number" min={1} max={item.pages} value={first} onChange={(e) => setFirst(Number(e.target.value) || 1)} />
            </Field>
            <Field label="To page">
              <input className="fl-input pd-num-input" aria-label="To page" type="number" min={1} max={item.pages} value={last} onChange={(e) => setLast(Number(e.target.value) || item.pages)} />
            </Field>
            <Field label="First number">
              <input className="fl-input pd-num-input" aria-label="First number" type="number" min={0} value={start} onChange={(e) => setStart(Math.max(0, Number(e.target.value) || 0))} />
            </Field>
          </div>
          {item.pages > 1 && from === 1 && (
            <Button size="sm" variant="ghost" className="pd-self-start" onClick={() => setFirst(2)}>
              Skip the cover page
            </Button>
          )}
        </Section>
        {job.error && <JobError message={job.error} />}
        {job.running ? (
          <JobProgress value={job.progress} label={job.label} onCancel={job.cancel} />
        ) : (
          <Button variant="primary" size="lg" block icon={<Hash />} onClick={() => void run()}>
            Add page numbers
          </Button>
        )}
      </aside>
    </div>
  );
}

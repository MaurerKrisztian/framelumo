import { useEffect, useState } from 'react';
import { Crop as CropIcon, Maximize, ScanLine } from 'lucide-react';
import { Button, Field, Segmented, Switch } from '@framelumo/ui';
import type { CropSpec } from '../engine/crop';
import { mapAtOnce } from '../engine/parallel';
import { parseRanges } from '../engine/ranges';
import type { Rect } from '../engine/space';
import { runJob } from '../lib/jobs';
import { contentBox } from '../lib/trim';
import { DocBar, SinglePdf } from '../components/files';
import { JobError, JobProgress, useJob } from '../components/job';
import { dragPointer, PagePager, PageView } from '../components/PageView';
import { outName, pdfFile, ResultPanel } from '../components/Result';
import { ToolHero } from '../components/ToolLayout';
import type { PdfItem } from '../state/workspace';
import type { PageInfo } from '../pages';
import { Section, sourceOf } from './common';

type Apply = 'all' | 'this' | 'range';
/** The crop as shares of the page (0–1), so it fits pages of other sizes too. */
type Frac = { x: number; y: number; w: number; h: number };

const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const;
const mm = (pt: number) => Math.round(pt / 2.8346);

export default function Crop({ page }: { page: PageInfo }) {
  return (
    <SinglePdf page={page} hero={<ToolHero page={page} />}>
      {(item) => <Cropper key={item.id} page={page} item={item} />}
    </SinglePdf>
  );
}

function Cropper({ page, item }: { page: PageInfo; item: PdfItem }) {
  const [index, setIndex] = useState(0);
  const [frac, setFrac] = useState<Frac>({ x: 0.06, y: 0.06, w: 0.88, h: 0.88 });
  const [apply, setApply] = useState<Apply>('all');
  const [range, setRange] = useState('');
  const [auto, setAuto] = useState(false);
  const [finding, setFinding] = useState(false);
  const job = useJob<File>();
  const size = item.sizes[index] ?? { width: 612, height: 792 };
  const rect: Rect = { x: frac.x * size.width, y: frac.y * size.height, width: frac.w * size.width, height: frac.h * size.height };
  const targets = apply === 'all' ? Array.from({ length: item.pages }, (_, i) => i) : apply === 'this' ? [index] : parseRanges(range, item.pages);

  useEffect(() => {
    if (index >= item.pages) setIndex(0);
  }, [index, item.pages]);

  const setRect = (r: Rect) => setFrac({ x: r.x / size.width, y: r.y / size.height, w: r.width / size.width, h: r.height / size.height });

  const findContent = async () => {
    setFinding(true);
    try {
      const box = await contentBox(item.pdf!, index, size);
      if (box) setRect(box);
    } finally {
      setFinding(false);
    }
  };

  const onDown = (e: React.PointerEvent<SVGSVGElement>, at: (e: { clientX: number; clientY: number }) => [number, number]) => {
    if (auto) return;
    e.preventDefault();
    const what = (e.target as Element).closest('[data-h]')?.getAttribute('data-h') ?? 'new';
    const [sx, sy] = at(e);
    const r0 = rect;
    const min = 12;
    dragPointer(e, (ev) => {
      const [x, y] = at(ev);
      let l = r0.x;
      let t = r0.y;
      let r = r0.x + r0.width;
      let b = r0.y + r0.height;
      if (what === 'move') {
        const dx = Math.max(-l, Math.min(size.width - r, x - sx));
        const dy = Math.max(-t, Math.min(size.height - b, y - sy));
        l += dx;
        r += dx;
        t += dy;
        b += dy;
      } else if (what === 'new') {
        [l, r] = [Math.min(sx, x), Math.max(sx, x)];
        [t, b] = [Math.min(sy, y), Math.max(sy, y)];
        if (r - l < min || b - t < min) return;
      } else {
        if (what.includes('w')) l = Math.min(x, r - min);
        if (what.includes('e')) r = Math.max(x, l + min);
        if (what.includes('n')) t = Math.min(y, b - min);
        if (what.includes('s')) b = Math.max(y, t + min);
      }
      setRect({ x: l, y: t, width: r - l, height: b - t });
    });
  };

  const run = () =>
    job.start('Cropping', async ({ progress, signal, label }) => {
      const list = targets!;
      let crops: CropSpec[];
      if (auto) {
        label('Finding the content');
        let done = 0;
        const boxes = await mapAtOnce(
          list,
          3,
          async (i) => {
            const box = await contentBox(item.pdf!, i, item.sizes[i] ?? size);
            progress((++done / list.length) * 0.5);
            return box;
          },
          signal,
        );
        crops = list.flatMap((i, k) => (boxes[k] ? [{ page: i, rect: boxes[k]! }] : []));
        label('Cropping');
      } else {
        crops = list.map((i) => {
          const sz = item.sizes[i] ?? size;
          return { page: i, rect: { x: frac.x * sz.width, y: frac.y * sz.height, width: frac.w * sz.width, height: frac.h * sz.height } };
        });
      }
      const { pdfs } = await runJob({ op: 'crop', source: await sourceOf(item), crops }, { onProgress: (p) => progress(auto ? 0.5 + p / 2 : p), signal });
      return pdfFile(pdfs![0], outName(item.name, 'cropped'));
    });

  if (job.result) return <ResultPanel files={[job.result]} from={page.path} summary={auto ? 'White margins removed.' : `Cropped to ${mm(rect.width)} × ${mm(rect.height)} mm.`} onBack={job.clear} />;

  const hs = Math.max(size.width, size.height) * 0.018;
  const handles: Record<(typeof HANDLES)[number], [number, number]> = {
    nw: [rect.x, rect.y],
    n: [rect.x + rect.width / 2, rect.y],
    ne: [rect.x + rect.width, rect.y],
    e: [rect.x + rect.width, rect.y + rect.height / 2],
    se: [rect.x + rect.width, rect.y + rect.height],
    s: [rect.x + rect.width / 2, rect.y + rect.height],
    sw: [rect.x, rect.y + rect.height],
    w: [rect.x, rect.y + rect.height / 2],
  };

  return (
    <div className="pd-work pd-split">
      <div className="pd-split-main">
        <DocBar item={item} disabled={job.running} />
        <div className="pd-preview">
          <PageView pdf={item.pdf!} index={index} size={size} width={560} onPointerDown={onDown} className={auto ? undefined : 'is-editing'}>
            {!auto && (
              <g className="pd-crop">
                <path className="pd-crop-shade" fillRule="evenodd" d={`M0 0H${size.width}V${size.height}H0Z M${rect.x} ${rect.y}h${rect.width}v${rect.height}h${-rect.width}Z`} />
                <rect className="pd-crop-box" data-h="move" x={rect.x} y={rect.y} width={rect.width} height={rect.height} />
                {HANDLES.map((h) => (
                  <rect key={h} className={`pd-crop-handle pd-h-${h}`} data-h={h} x={handles[h][0] - hs / 2} y={handles[h][1] - hs / 2} width={hs} height={hs} />
                ))}
              </g>
            )}
          </PageView>
          <PagePager index={index} count={item.pages} onChange={setIndex} />
        </div>
      </div>
      <aside className="pd-split-side fl-panel fl-panel-pad">
        <Switch checked={auto} onChange={setAuto} label="Remove white margins automatically" hint="Each page is cropped to its own content." />
        {!auto && (
          <Section title="Crop area">
            <p className="fl-hint">Drag the corners or edges, drag inside to move it, or draw a new box on the page.</p>
            <p className="fl-num">
              {mm(rect.width)} × {mm(rect.height)} mm
            </p>
            <div className="fl-btn-row">
              <Button size="sm" icon={<ScanLine />} loading={finding} onClick={() => void findContent()}>
                Fit to content
              </Button>
              <Button size="sm" variant="ghost" icon={<Maximize />} onClick={() => setFrac({ x: 0, y: 0, w: 1, h: 1 })}>
                Whole page
              </Button>
            </div>
          </Section>
        )}
        <Section title="Pages">
          <Segmented<Apply>
            label="Pages to crop"
            value={apply}
            onChange={setApply}
            options={[
              { value: 'all', label: 'All' },
              { value: 'this', label: `Page ${index + 1}` },
              { value: 'range', label: 'Some' },
            ]}
          />
          {apply === 'range' && (
            <Field label="Pages" hint="Like “1-3, 5” or “odd”.">
              <input className="fl-input" aria-label="Pages" value={range} placeholder={`1-${item.pages}`} aria-invalid={!!range.trim() && !targets} onChange={(e) => setRange(e.target.value)} />
            </Field>
          )}
        </Section>
        {job.error && <JobError message={job.error} />}
        {job.running ? (
          <JobProgress value={job.progress} label={job.label} onCancel={job.cancel} />
        ) : (
          <Button variant="primary" size="lg" block icon={<CropIcon />} disabled={!targets || !targets.length} onClick={() => void run()}>
            Crop PDF
          </Button>
        )}
      </aside>
    </div>
  );
}

import { useMemo, useState } from 'react';
import { Bold, Grid3x3, ImagePlus, Italic, Stamp as StampIcon } from 'lucide-react';
import { Button, Field, Range, Segmented, Select, Switch, pickFiles, toast } from '@framelumo/ui';
import type { FontFamily, FontSpec } from '../engine/fonts';
import { parseRanges } from '../engine/ranges';
import type { Spot, WatermarkOptions } from '../engine/stamp';
import { FAMILIES } from '../lib/fonts';
import { runJob } from '../lib/jobs';
import { DocBar, SinglePdf } from '../components/files';
import { JobError, JobProgress, useJob } from '../components/job';
import { hexToRgb, PagePager, PageView } from '../components/PageView';
import { outName, pdfFile, ResultPanel } from '../components/Result';
import { SpotPicker, SvgLines, spotCenter, textWidth, useFontFace } from '../components/stampPreview';
import { ToolHero } from '../components/ToolLayout';
import { imageInput, type PdfItem } from '../state/workspace';
import type { ImageInput } from '../engine/images';
import type { PageInfo } from '../pages';
import { Section, sourceOf } from './common';

type Kind = 'text' | 'image';

export default function Watermark({ page }: { page: PageInfo }) {
  return (
    <SinglePdf page={page} hero={<ToolHero page={page} />}>
      {(item) => <Watermarker key={item.id} page={page} item={item} />}
    </SinglePdf>
  );
}

function Watermarker({ page, item }: { page: PageInfo; item: PdfItem }) {
  const [kind, setKind] = useState<Kind>('text');
  const [text, setText] = useState('CONFIDENTIAL');
  const [family, setFamily] = useState<FontFamily>('sans');
  const [bold, setBold] = useState(true);
  const [italic, setItalic] = useState(false);
  const [size, setSize] = useState(60);
  const [color, setColor] = useState('#d32f2f');
  const [image, setImage] = useState<{ input: ImageInput; url: string; ratio: number; name: string } | null>(null);
  const [scale, setScale] = useState(40);
  const [opacity, setOpacity] = useState(30);
  const [angle, setAngle] = useState(45);
  const [spot, setSpot] = useState<Spot | 'tile'>('center');
  const [behind, setBehind] = useState(false);
  const [range, setRange] = useState('');
  const [preview, setPreview] = useState(0);
  const job = useJob<File>();
  const font: FontSpec = useMemo(() => ({ family, bold, italic }), [family, bold, italic]);
  useFontFace(font);

  const pages = range.trim() ? parseRanges(range, item.pages) : null;
  const badRange = !!range.trim() && !pages;
  const ready = kind === 'text' ? !!text.trim() : !!image;

  const chooseImage = async () => {
    const [f] = await pickFiles('image/*', false);
    if (!f) return;
    try {
      const input = await imageInput(f, { upright: true });
      const bmp = await createImageBitmap(f, { imageOrientation: 'from-image' });
      const ratio = bmp.height / bmp.width;
      bmp.close();
      if (image) URL.revokeObjectURL(image.url);
      setImage({ input, url: URL.createObjectURL(f), ratio, name: f.name });
      setKind('image');
    } catch (e) {
      toast((e as Error).message, { tone: 'error' });
    }
  };

  const run = () =>
    job.start('Adding the watermark', async ({ progress, signal }) => {
      const options: WatermarkOptions = {
        opacity: opacity / 100,
        angle,
        spot,
        behind,
        pages: pages ?? undefined,
        ...(kind === 'text' ? { text, font, size, color: hexToRgb(color) } : { image: { bytes: image!.input.bytes.slice(), type: image!.input.type }, imageScale: scale / 100 }),
      };
      const { pdfs } = await runJob({ op: 'watermark', source: await sourceOf(item), options }, { onProgress: progress, signal });
      return pdfFile(pdfs![0], outName(item.name, 'watermarked'));
    });

  if (job.result) return <ResultPanel files={[job.result]} from={page.path} summary={pages ? `Watermark added to ${pages.length} of ${item.pages} pages.` : 'Watermark added to every page.'} onBack={job.clear} />;

  const pv = Math.min(preview, item.pages - 1);
  const sz = item.sizes[pv] ?? { width: 612, height: 792 };
  const onPage = !pages || pages.includes(pv);

  return (
    <div className="pd-work pd-split">
      <div className="pd-split-main">
        <DocBar item={item} disabled={job.running} />
        <div className="pd-preview">
          <PageView pdf={item.pdf!} index={pv} size={sz} width={560}>
            {onPage && <Stamp kind={kind} text={text} font={font} size={size} color={color} image={image} scale={scale} opacity={opacity / 100} angle={angle} spot={spot} behind={behind} page={sz} />}
          </PageView>
          <PagePager index={pv} count={item.pages} onChange={setPreview} />
          {!onPage && <p className="fl-dim">No watermark on this page.</p>}
        </div>
      </div>
      <aside className="pd-split-side fl-panel fl-panel-pad">
        <Segmented<Kind>
          label="Watermark"
          value={kind}
          onChange={(k) => (k === 'image' && !image ? void chooseImage() : setKind(k))}
          options={[
            { value: 'text', label: 'Text' },
            { value: 'image', label: 'Picture or logo' },
          ]}
        />
        {kind === 'text' ? (
          <Section title="Text">
            <textarea className="fl-input pd-wm-text" rows={2} value={text} onChange={(e) => setText(e.target.value)} aria-label="Watermark text" />
            <div className="pd-font-row">
              <Select<FontFamily> label="Font" value={family} onChange={setFamily} options={FAMILIES} />
              <Button size="sm" variant={bold ? 'primary' : 'ghost'} iconOnly icon={<Bold />} title="Bold" aria-pressed={bold} onClick={() => setBold(!bold)} />
              <Button size="sm" variant={italic ? 'primary' : 'ghost'} iconOnly icon={<Italic />} title="Italic" aria-pressed={italic} onClick={() => setItalic(!italic)} />
              <input type="color" className="pd-color" value={color} onChange={(e) => setColor(e.target.value)} aria-label="Colour" title="Colour" />
            </div>
            <Field label="Size" aside={<span className="fl-num fl-dim">{size} pt</span>}>
              <Range value={size} min={8} max={200} onChange={setSize} label="Size" />
            </Field>
          </Section>
        ) : (
          <Section title="Picture">
            <div className="pd-wm-image">
              {image && <img src={image.url} alt="" />}
              <Button size="sm" icon={<ImagePlus />} onClick={() => void chooseImage()}>
                {image ? 'Choose another' : 'Choose a picture'}
              </Button>
            </div>
            <Field label="Size" aside={<span className="fl-num fl-dim">{scale}% of the page width</span>}>
              <Range value={scale} min={5} max={100} onChange={setScale} label="Size" />
            </Field>
          </Section>
        )}
        <Section title="Look">
          <Field label="Transparency" aside={<span className="fl-num fl-dim">{100 - opacity}%</span>}>
            <Range value={opacity} min={5} max={100} onChange={setOpacity} label="Opacity" />
          </Field>
          <Field label="Angle" aside={<span className="fl-num fl-dim">{angle}°</span>}>
            <Segmented<number>
              label="Angle"
              value={[0, 45, 90, -45].includes(angle) ? angle : NaN}
              onChange={setAngle}
              options={[
                { value: 0, label: '0°' },
                { value: 45, label: '45°' },
                { value: 90, label: '90°' },
                { value: -45, label: '−45°' },
              ]}
            />
            <Range value={angle} min={-90} max={90} onChange={setAngle} label="Angle" />
          </Field>
        </Section>
        <Section title="Where">
          <SpotPicker
            value={spot}
            onChange={setSpot}
            label="Position"
            extra={
              <Button size="sm" variant={spot === 'tile' ? 'primary' : 'ghost'} icon={<Grid3x3 />} aria-pressed={spot === 'tile'} onClick={() => setSpot('tile')}>
                Repeat over the page
              </Button>
            }
          />
          <Switch checked={behind} onChange={setBehind} label="Behind the content" hint="Under text and pictures instead of over them (not visible on scanned pages)." />
          <Field label="Pages" hint="All pages when left empty. Like “1-3, 5” or “odd”.">
            <input className="fl-input" aria-label="Pages" value={range} placeholder={`1-${item.pages}`} aria-invalid={badRange} onChange={(e) => setRange(e.target.value)} />
          </Field>
        </Section>
        {job.error && <JobError message={job.error} />}
        {job.running ? (
          <JobProgress value={job.progress} label={job.label} onCancel={job.cancel} />
        ) : (
          <Button variant="primary" size="lg" block icon={<StampIcon />} disabled={!ready || badRange} onClick={() => void run()}>
            Add watermark
          </Button>
        )}
      </aside>
    </div>
  );
}

function Stamp(p: {
  kind: Kind;
  text: string;
  font: FontSpec;
  size: number;
  color: string;
  image: { url: string; ratio: number } | null;
  scale: number;
  opacity: number;
  angle: number;
  spot: Spot | 'tile';
  behind: boolean;
  page: { width: number; height: number };
}) {
  const { width: pw, height: ph } = p.page;
  let w: number;
  let h: number;
  const lines = p.text.replace(/\r/g, '').split('\n');
  if (p.kind === 'image') {
    if (!p.image) return null;
    w = pw * Math.min(1, Math.max(0.02, p.scale / 100));
    h = w * p.image.ratio;
  } else {
    w = Math.max(...lines.map((l) => textWidth(l, p.font, p.size)));
    h = lines.length * p.size * 1.15;
  }
  const one = (cx: number, cy: number, key: string | number) =>
    p.kind === 'image' ? (
      <image key={key} href={p.image!.url} x={-w / 2} y={-h / 2} width={w} height={h} opacity={p.opacity} transform={`translate(${cx} ${cy}) rotate(${-p.angle})`} preserveAspectRatio="none" />
    ) : (
      <SvgLines key={key} lines={lines} cx={cx} cy={cy} size={p.size} spec={p.font} color={p.color} opacity={p.opacity} angle={p.angle} w={w} />
    );
  const blend = p.behind ? { mixBlendMode: 'multiply' as const } : undefined;
  if (p.spot === 'tile') {
    // Same grid as the engine (which counts rows from the bottom of the page).
    const stepX = w + Math.max(60, w * 0.6);
    const stepY = h + Math.max(80, h * 2.5);
    const r = (p.angle * Math.PI) / 180;
    const out = [];
    for (let row = 0, y = -h; y < ph + h; row++, y += stepY) {
      for (let x = -w + (row % 2) * (stepX / 2); x < pw + w; x += stepX) {
        // (x, y) is the lower-left corner before turning, from the bottom: find the centre on screen.
        const cx = x + (w / 2) * Math.cos(r) - (h / 2) * Math.sin(r);
        const cyUp = y + (w / 2) * Math.sin(r) + (h / 2) * Math.cos(r);
        out.push(one(cx, ph - cyUp, `${row}-${x}`));
      }
    }
    return <g style={blend}>{out}</g>;
  }
  const [cx, cy] = spotCenter(p.spot, pw, ph, w, h, p.angle, 36);
  return <g style={blend}>{one(cx, cy, 0)}</g>;
}

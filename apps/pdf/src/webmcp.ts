/**
 * The PDF tools for AI agents (WebMCP). They run the same engine as the pages (the PDF worker and
 * pdf.js), take files from My files or URLs, and save what they make to My files.
 */
import { defineTool, jsonResult, ToolError, type AnyTool, type JsonSchema } from '@framelumo/webmcp';
import type { ToolSlug } from '@framelumo/media/tools';
import type { CompressOptions } from './engine/compress';
import type { PageSpec } from './engine/assemble';
import type { FieldValue } from './engine/forms';
import type { ImagePageOptions } from './engine/images';
import { numberLabel, type NumberStyle } from './engine/labels';
import { formatRanges, parseRangeGroups, parseRanges } from './engine/ranges';
import type { Spot } from './engine/stamp';
import { readFields } from './lib/fields';
import { JobError, runJob } from './lib/jobs';
import { mapAtOnce } from './engine/parallel';
import { encodeCanvas } from './lib/encode';
import { NeedsPassword, openPdf, pagePlainText, renderPage } from './lib/pdfjs';
import { isPageId, PAGE, PAGES, slugOf, type PageId } from './pages';
import { workspace, imageInput } from './state/workspace';
import { outName, pdfFile } from './components/Result';

const site = () => import('@framelumo/webmcp/site');

const FILE: Record<string, JsonSchema> = {
  file: { type: 'string', description: 'Key of a PDF in My files (from list_my_files).' },
  url: { type: 'string', description: 'Or the URL of a PDF (https: or data:).' },
  password: { type: 'string', description: 'The password, if the PDF is protected.' },
};
const OUT: Record<string, JsonSchema> = {
  download: { type: 'boolean', description: "Also download the result to the user's device (it is always saved to My files)." },
};
const PAGES_PROP: JsonSchema = { type: 'string', description: 'Pages, 1-based, like "1-3, 5", "8-", "odd", "even" or "last". All pages when left out.' };
const SPOTS: Spot[] = ['top-left', 'top-center', 'top-right', 'middle-left', 'center', 'middle-right', 'bottom-left', 'bottom-center', 'bottom-right'];

type FileArgs = { file?: string; url?: string; password?: string; download?: boolean };

async function pdfInput(a: FileArgs, signal: AbortSignal) {
  const { resolveFileInput } = await site();
  const file = await resolveFileInput(a, ['pdf'], signal);
  return { file, bytes: async () => new Uint8Array(await file.arrayBuffer()), password: a.password };
}

/** Opens a PDF with pdf.js (for page counts, text and pictures), with a clear error for passwords. */
async function view(bytes: Uint8Array, password?: string) {
  try {
    return await openPdf(bytes, password);
  } catch (e) {
    if (e instanceof NeedsPassword) throw new ToolError(e.wrong ? 'That password is wrong.' : 'This PDF is protected: give its "password".');
    throw new ToolError((e as Error).message);
  }
}

/** Runs a worker job, turning engine errors into messages for the agent. */
async function job(j: Parameters<typeof runJob>[0], signal: AbortSignal) {
  try {
    return await runJob(j, { signal });
  } catch (e) {
    if (e instanceof JobError && e.name === 'PasswordError') throw new ToolError(e.wrong ? 'That password is wrong.' : 'This PDF is protected: give its "password".');
    throw new ToolError((e as Error).message);
  }
}

async function save(files: File[], from: PageId, download?: boolean) {
  const { saveOutput } = await site();
  const out = [];
  for (const f of files) out.push((await saveOutput(f, { from: slugOf(from) as ToolSlug, download })).saved_to_my_files);
  return out;
}

async function pageCount(bytes: Uint8Array, password?: string) {
  const doc = await view(bytes, password);
  const n = doc.numPages;
  void doc.loadingTask.destroy();
  return n;
}

function pages(text: string | undefined, count: number): number[] | undefined {
  if (!text?.trim()) return undefined;
  const list = parseRanges(text, count);
  if (!list) throw new ToolError(`"${text}" is not a valid page list for a PDF with ${count} pages.`);
  return list;
}

export function pdfTools({ navigate }: { navigate: (to: PageId | 'hub') => void }): AnyTool[] {
  return [
    defineTool({
      name: 'pdf_get_state',
      title: 'PDF tools status',
      description: 'The PDF tool open on this page and the files open in it (every PDF tool shares them). Lists the PDF tools.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
      execute: () =>
        jsonResult({
          tool: (window.location.pathname.match(/\/pdf\/([^/]+)\/?$/)?.[1] ?? 'hub'),
          open_files: workspace.items.map((x) => ({ name: x.name, kind: x.kind, status: x.status, ...(x.kind === 'pdf' && x.status === 'ready' ? { pages: x.pages } : {}) })),
          tools: PAGES.map((p) => ({ tool: p.path, title: p.title, does: p.description })),
        }),
    }),
    defineTool<{ tool: string; files?: string[] }>({
      name: 'pdf_open_tool',
      title: 'Open a PDF tool',
      description: 'Shows a PDF tool on this page (no reload), optionally with files from My files opened in it, for the user to continue by hand.',
      inputSchema: {
        type: 'object',
        properties: {
          tool: { type: 'string', enum: ['hub', ...PAGES.map((p) => p.path)] },
          files: { type: 'array', items: { type: 'string' }, description: 'Keys of PDFs or pictures in My files to open.' },
        },
        required: ['tool'],
      },
      execute: async ({ tool, files }, { signal }) => {
        if (files?.length) {
          const { resolveFileInput } = await site();
          const list: File[] = [];
          for (const key of files) list.push(await resolveFileInput({ file: key }, ['pdf', 'image'], signal));
          workspace.add(list, { replace: true });
        }
        navigate(tool === 'hub' || !isPageId(tool) ? 'hub' : tool);
        return `${tool === 'hub' ? 'PDF Tools' : PAGE[tool as PageId].title} is open${files?.length ? ` with ${files.length} file(s)` : ''}.`;
      },
    }),
    defineTool<{ files?: string[]; urls?: string[]; ranges?: string[]; download?: boolean }>({
      name: 'pdf_merge',
      title: 'Merge PDFs',
      description: 'Merges PDFs (and pictures, as pages) into one PDF, in the order given. "ranges" picks pages from each file, in the same order as the files.',
      inputSchema: {
        type: 'object',
        properties: {
          files: { type: 'array', items: { type: 'string' }, description: 'Keys of PDFs or pictures in My files.' },
          urls: { type: 'array', items: { type: 'string' } },
          ranges: { type: 'array', items: { type: 'string' }, description: 'Optional pages per file, like "1-3"; empty string for all.' },
          ...OUT,
        },
      },
      execute: async (a, { signal }) => {
        const { resolveFileInput } = await site();
        const inputs = [...(a.files ?? []).map((file) => ({ file })), ...(a.urls ?? []).map((url) => ({ url }))];
        if (inputs.length < 1) throw new ToolError('Give the PDFs: "files" (My files keys) or "urls".');
        const sources = [];
        const plan: PageSpec[] = [];
        for (let i = 0; i < inputs.length; i++) {
          const f = await resolveFileInput(inputs[i], ['pdf', 'image'], signal);
          if (f.type.startsWith('image/')) {
            sources.push({ image: await imageInput(f), layout: { size: 'a4', orientation: 'auto', margin: 24 } as ImagePageOptions });
            plan.push({ src: i, page: 0 });
          } else {
            const bytes = new Uint8Array(await f.arrayBuffer());
            const n = await pageCount(bytes.slice());
            sources.push({ pdf: bytes });
            for (const p of pages(a.ranges?.[i], n) ?? Array.from({ length: n }, (_, k) => k)) plan.push({ src: i, page: p });
          }
        }
        const r = await job({ op: 'assemble', sources, outputs: [plan] }, signal);
        const out = pdfFile(r.pdfs![0], 'merged.pdf');
        return jsonResult({ pages: plan.length, saved: await save([out], 'merge-pdf', a.download) }, `Merged ${inputs.length} file(s) into ${plan.length} pages.`);
      },
    }),
    defineTool<FileArgs & { mode: 'each' | 'every' | 'ranges'; every?: number; ranges?: string }>({
      name: 'pdf_split',
      title: 'Split a PDF',
      description: 'Splits a PDF into several: one per page ("each"), every N pages ("every"), or by ranges ("ranges", like "1-3, 4-10": one file per part).',
      inputSchema: {
        type: 'object',
        properties: { ...FILE, mode: { type: 'string', enum: ['each', 'every', 'ranges'] }, every: { type: 'integer', minimum: 1 }, ranges: { type: 'string' }, ...OUT },
        required: ['mode'],
      },
      execute: async (a, { signal }) => {
        const src = await pdfInput(a, signal);
        const n = await pageCount(await src.bytes(), a.password);
        const all = Array.from({ length: n }, (_, i) => i);
        let parts: number[][];
        if (a.mode === 'each') parts = all.map((i) => [i]);
        else if (a.mode === 'every') {
          const k = Math.max(1, a.every ?? 1);
          parts = [];
          for (let i = 0; i < n; i += k) parts.push(all.slice(i, i + k));
        } else {
          const g = a.ranges ? parseRangeGroups(a.ranges, n) : null;
          if (!g) throw new ToolError(`Give "ranges" like "1-3, 4-${n}".`);
          parts = g;
        }
        const r = await job({ op: 'assemble', sources: [{ pdf: await src.bytes(), password: a.password }], outputs: parts.map((g) => g.map((page) => ({ src: 0, page }))) }, signal);
        const files = r.pdfs!.map((b, k) => pdfFile(b, outName(src.file.name, `pages-${formatRanges(parts[k]).replace(/, /g, '_')}`)));
        return jsonResult({ files: files.length, saved: await save(files, 'split-pdf', a.download) });
      },
    }),
    defineTool<FileArgs & { order?: string; delete?: string; rotate?: number; rotate_pages?: string }>({
      name: 'pdf_organize',
      title: 'Rearrange, delete or rotate pages',
      description: 'Changes the pages of a PDF: "order" keeps the listed pages in that order (e.g. "3, 1-2"; also extracts pages), "delete" removes pages, "rotate" turns pages (90, 180, 270; all or "rotate_pages").',
      inputSchema: {
        type: 'object',
        properties: { ...FILE, order: PAGES_PROP, delete: PAGES_PROP, rotate: { type: 'integer', enum: [0, 90, 180, 270, -90] }, rotate_pages: PAGES_PROP, ...OUT },
      },
      execute: async (a, { signal }) => {
        const src = await pdfInput(a, signal);
        const n = await pageCount(await src.bytes(), a.password);
        let list = a.order?.trim() ? parseRangeGroups(a.order, n)?.flat() : Array.from({ length: n }, (_, i) => i);
        if (!list) throw new ToolError(`"${a.order}" is not a valid page list for ${n} pages.`);
        const del = new Set(pages(a.delete, n) ?? []);
        list = list.filter((i) => !del.has(i));
        if (!list.length) throw new ToolError('That leaves no pages.');
        const turn = new Set(pages(a.rotate_pages, n) ?? Array.from({ length: n }, (_, i) => i));
        const plan = list.map((page) => ({ src: 0, page, rotate: a.rotate && turn.has(page) ? a.rotate : 0 }));
        const r = await job({ op: 'assemble', sources: [{ pdf: await src.bytes(), password: a.password }], outputs: [plan] }, signal);
        const out = pdfFile(r.pdfs![0], outName(src.file.name, 'organized'));
        return jsonResult({ pages: plan.length, saved: await save([out], 'organize-pdf', a.download) });
      },
    }),
    defineTool<FileArgs & { level?: 'less' | 'recommended' | 'extreme' }>({
      name: 'pdf_compress',
      title: 'Compress a PDF',
      description: 'Makes a PDF smaller: pictures are scaled down and saved as JPEG again, leftovers removed. Text stays sharp. Levels: less (best quality), recommended, extreme (smallest).',
      inputSchema: { type: 'object', properties: { ...FILE, level: { type: 'string', enum: ['less', 'recommended', 'extreme'] }, ...OUT } },
      execute: async (a, { signal }) => {
        const src = await pdfInput(a, signal);
        const options: CompressOptions = { less: { dpi: 220, quality: 0.82 }, recommended: { dpi: 150, quality: 0.7 }, extreme: { dpi: 96, quality: 0.5 } }[a.level ?? 'recommended'];
        const r = await job({ op: 'compress', source: { pdf: await src.bytes(), password: a.password }, options }, signal);
        const bytes = r.pdfs![0];
        const smaller = bytes.byteLength < src.file.size;
        const out = smaller || a.password ? pdfFile(bytes, outName(src.file.name, 'compressed')) : new File([src.file], outName(src.file.name, 'compressed'), { type: 'application/pdf' });
        return jsonResult({ before_bytes: src.file.size, after_bytes: out.size, saved_percent: Math.max(0, Math.round((1 - out.size / src.file.size) * 100)), pictures_recompressed: r.report?.recompressed, saved: await save([out], 'compress-pdf', a.download) });
      },
    }),
    defineTool<{ files?: string[]; urls?: string[]; page_size?: 'fit' | 'a4' | 'letter' | 'legal' | 'a3' | 'a5'; margin?: number; download?: boolean }>({
      name: 'pdf_from_images',
      title: 'Pictures to PDF',
      description: 'Makes one PDF from pictures (JPG, PNG, WebP…), a page each, in the order given. JPG and PNG go in at full quality.',
      inputSchema: {
        type: 'object',
        properties: {
          files: { type: 'array', items: { type: 'string' } },
          urls: { type: 'array', items: { type: 'string' } },
          page_size: { type: 'string', enum: ['fit', 'a4', 'letter', 'legal', 'a3', 'a5'], description: '"fit": each page the size of its picture. Default a4.' },
          margin: { type: 'number', minimum: 0, maximum: 144, description: 'Points around each picture on paper sizes (default 24).' },
          ...OUT,
        },
      },
      execute: async (a, { signal }) => {
        const { resolveFileInput } = await site();
        const inputs = [...(a.files ?? []).map((file) => ({ file })), ...(a.urls ?? []).map((url) => ({ url }))];
        if (!inputs.length) throw new ToolError('Give the pictures: "files" or "urls".');
        const images = [];
        for (const i of inputs) images.push(await imageInput(await resolveFileInput(i, ['image'], signal)));
        const layout: ImagePageOptions = { size: a.page_size ?? 'a4', orientation: 'auto', margin: a.page_size === 'fit' ? 0 : (a.margin ?? 24) };
        const r = await job({ op: 'images', images, layout }, signal);
        const out = pdfFile(r.pdfs![0], 'pictures.pdf');
        return jsonResult({ pages: images.length, saved: await save([out], 'image-to-pdf', a.download) });
      },
    }),
    defineTool<FileArgs & { format?: 'jpeg' | 'png'; dpi?: number; pages?: string }>({
      name: 'pdf_to_images',
      title: 'PDF pages to pictures',
      description: 'Saves PDF pages as JPG or PNG pictures (one per page) at a resolution (dpi, default 150).',
      inputSchema: { type: 'object', properties: { ...FILE, format: { type: 'string', enum: ['jpeg', 'png'] }, dpi: { type: 'integer', minimum: 36, maximum: 600 }, pages: PAGES_PROP, ...OUT } },
      execute: async (a, { signal }) => {
        const src = await pdfInput(a, signal);
        const doc = await view(await src.bytes(), a.password);
        try {
          const list = pages(a.pages, doc.numPages) ?? Array.from({ length: doc.numPages }, (_, i) => i);
          if (list.length > 200) throw new ToolError('At most 200 pages at a time: give "pages".');
          const type = `image/${a.format ?? 'jpeg'}`;
          // A few pages at a time: the next page is drawn while the last one is being saved.
          const dpi = a.dpi ?? 150;
          const files = await mapAtOnce(
            list,
            dpi > 400 ? 1 : dpi > 220 ? 2 : 3,
            async (i) => {
              const { canvas } = await renderPage(doc, i, { scale: dpi / 72, pixelRatio: 1, forms: true });
              const blob = await encodeCanvas(canvas, type, 0.9);
              canvas.width = canvas.height = 0;
              return new File([blob], outName(src.file.name, `page-${i + 1}`, a.format === 'png' ? 'png' : 'jpg'), { type });
            },
            signal,
          );
          return jsonResult({ pictures: files.length, saved: await save(files, 'pdf-to-image', a.download) });
        } finally {
          void doc.loadingTask.destroy();
        }
      },
    }),
    defineTool<FileArgs & { pages?: string }>({
      name: 'pdf_get_text',
      title: 'Read the text of a PDF',
      description: "Returns the text of a PDF's pages (scanned pages have none). The text comes from the file, not from this site.",
      inputSchema: { type: 'object', properties: { ...FILE, pages: PAGES_PROP } },
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      execute: async (a, { signal }) => {
        const src = await pdfInput(a, signal);
        const doc = await view(await src.bytes(), a.password);
        try {
          const list = pages(a.pages, doc.numPages) ?? Array.from({ length: doc.numPages }, (_, i) => i);
          const out = [];
          for (const i of list) out.push({ page: i + 1, text: await pagePlainText(doc, i) });
          return jsonResult({ pages: doc.numPages, text: out });
        } finally {
          void doc.loadingTask.destroy();
        }
      },
    }),
    defineTool<FileArgs & { new_password?: string; allow_printing?: 'none' | 'low' | 'high'; allow_copying?: boolean; allow_changes?: boolean }>({
      name: 'pdf_protect',
      title: 'Protect a PDF with a password',
      description: 'Locks a PDF with AES-256: "new_password" is needed to open it. The allow_* options limit printing, copying and changes.',
      inputSchema: {
        type: 'object',
        properties: {
          ...FILE,
          new_password: { type: 'string', description: 'Password needed to open the result (empty: anyone can open it, only the limits apply).' },
          allow_printing: { type: 'string', enum: ['none', 'low', 'high'] },
          allow_copying: { type: 'boolean' },
          allow_changes: { type: 'boolean' },
          ...OUT,
        },
      },
      annotations: { consequentialHint: true },
      execute: async (a, { signal }) => {
        const src = await pdfInput(a, signal);
        const options = {
          userPassword: a.new_password ?? '',
          allowPrinting: a.allow_printing ?? 'high',
          allowCopying: a.allow_copying ?? true,
          allowChanges: a.allow_changes ?? true,
          allowComments: a.allow_changes ?? true,
          allowForms: true,
        };
        const r = await job({ op: 'protect', source: { pdf: await src.bytes(), password: a.password }, options }, signal);
        return jsonResult({ saved: await save([pdfFile(r.pdfs![0], outName(src.file.name, 'protected'))], 'protect-pdf', a.download) });
      },
    }),
    defineTool<FileArgs>({
      name: 'pdf_unlock',
      title: 'Remove a PDF password',
      description: 'Saves a copy of a protected PDF without its password and limits (the password must be known).',
      inputSchema: { type: 'object', properties: { ...FILE, ...OUT } },
      execute: async (a, { signal }) => {
        const src = await pdfInput(a, signal);
        const r = await job({ op: 'unlock', source: { pdf: await src.bytes(), password: a.password } }, signal);
        return jsonResult({ saved: await save([pdfFile(r.pdfs![0], outName(src.file.name, 'unlocked'))], 'unlock-pdf', a.download) });
      },
    }),
    defineTool<FileArgs & { text: string; size?: number; opacity?: number; angle?: number; position?: Spot | 'tile'; color?: string; pages?: string }>({
      name: 'pdf_watermark',
      title: 'Add a watermark',
      description: 'Stamps text across the pages of a PDF (e.g. "CONFIDENTIAL", "DRAFT").',
      inputSchema: {
        type: 'object',
        properties: {
          ...FILE,
          text: { type: 'string' },
          size: { type: 'number', minimum: 6, maximum: 300, description: 'Points (default 60).' },
          opacity: { type: 'number', minimum: 0.02, maximum: 1, description: 'Default 0.3.' },
          angle: { type: 'number', minimum: -90, maximum: 90, description: 'Degrees, counter-clockwise (default 45).' },
          position: { type: 'string', enum: [...SPOTS, 'tile'] },
          color: { type: 'string', description: 'Like "#d32f2f".' },
          pages: PAGES_PROP,
          ...OUT,
        },
        required: ['text'],
      },
      execute: async (a, { signal }) => {
        const src = await pdfInput(a, signal);
        const n = await pageCount(await src.bytes(), a.password);
        const hex = /^#?([0-9a-f]{6})$/i.exec(a.color ?? '')?.[1] ?? '808080';
        const color: [number, number, number] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
        const options = { text: a.text, size: a.size ?? 60, font: { family: 'sans' as const, bold: true }, color, opacity: a.opacity ?? 0.3, angle: a.angle ?? 45, spot: a.position ?? 'center', pages: pages(a.pages, n) };
        const r = await job({ op: 'watermark', source: { pdf: await src.bytes(), password: a.password }, options }, signal);
        return jsonResult({ saved: await save([pdfFile(r.pdfs![0], outName(src.file.name, 'watermarked'))], 'watermark-pdf', a.download) });
      },
    }),
    defineTool<FileArgs & { position?: Spot; style?: NumberStyle; start?: number; from_page?: number; size?: number }>({
      name: 'pdf_add_page_numbers',
      title: 'Add page numbers',
      description: 'Numbers the pages of a PDF. Styles: n (1), page-n (Page 1), page-n-of (Page 1 of 9), n-of, n-slash (1 / 9), roman, ROMAN, dash (- 1 -).',
      inputSchema: {
        type: 'object',
        properties: {
          ...FILE,
          position: { type: 'string', enum: ['top-left', 'top-center', 'top-right', 'bottom-left', 'bottom-center', 'bottom-right'] },
          style: { type: 'string', enum: ['n', 'page-n', 'page-n-of', 'n-of', 'n-slash', 'roman', 'ROMAN', 'dash'] },
          start: { type: 'integer', minimum: 0, description: 'The first number (default 1).' },
          from_page: { type: 'integer', minimum: 1, description: 'First page that gets a number (default 1; 2 skips a cover).' },
          size: { type: 'number', minimum: 5, maximum: 48 },
          ...OUT,
        },
      },
      execute: async (a, { signal }) => {
        const src = await pdfInput(a, signal);
        const n = await pageCount(await src.bytes(), a.password);
        const from = Math.min(n, Math.max(1, a.from_page ?? 1));
        const targets = Array.from({ length: n - from + 1 }, (_, k) => from - 1 + k);
        const options = { spot: a.position ?? 'bottom-center', style: a.style ?? 'n', start: a.start ?? 1, pages: targets, size: a.size ?? 11, margin: 28, color: [0.13, 0.13, 0.13] as [number, number, number], font: { family: 'sans' as const } };
        const r = await job({ op: 'numbers', source: { pdf: await src.bytes(), password: a.password }, options }, signal);
        const last = options.start + targets.length - 1;
        return jsonResult({ numbered: `${numberLabel(options.style, options.start, last)} … ${numberLabel(options.style, last, last)}`, saved: await save([pdfFile(r.pdfs![0], outName(src.file.name, 'numbered'))], 'add-page-numbers', a.download) });
      },
    }),
    defineTool<FileArgs & { title?: string; author?: string; subject?: string; keywords?: string; wipe?: boolean }>({
      name: 'pdf_metadata',
      title: 'Read or change PDF details',
      description: 'Returns the title, author, subject, keywords and dates of a PDF. Give new values to change them (empty string removes one); "wipe" also removes hidden metadata.',
      inputSchema: { type: 'object', properties: { ...FILE, title: { type: 'string' }, author: { type: 'string' }, subject: { type: 'string' }, keywords: { type: 'string' }, wipe: { type: 'boolean' }, ...OUT } },
      execute: async (a, { signal }) => {
        const src = await pdfInput(a, signal);
        const changes = Object.fromEntries((['title', 'author', 'subject', 'keywords'] as const).filter((k) => a[k] !== undefined).map((k) => [k, a[k]!]));
        if (!Object.keys(changes).length && !a.wipe) {
          const r = await job({ op: 'meta-read', source: { pdf: await src.bytes(), password: a.password } }, signal);
          return jsonResult({ details: r.meta });
        }
        const r = await job({ op: 'meta-write', source: { pdf: await src.bytes(), password: a.password }, meta: changes, wipe: a.wipe }, signal);
        return jsonResult({ saved: await save([pdfFile(r.pdfs![0], src.file.name)], 'pdf-metadata', a.download) });
      },
    }),
    defineTool<FileArgs>({
      name: 'pdf_list_form_fields',
      title: 'List the fields of a PDF form',
      description: 'The fillable fields of a PDF form: name, kind, current value, and the choices of radio buttons and lists. Use the names with pdf_fill_form.',
      inputSchema: { type: 'object', properties: FILE },
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      execute: async (a, { signal }) => {
        const src = await pdfInput(a, signal);
        const doc = await view(await src.bytes(), a.password);
        try {
          const fields = await readFields(doc);
          const byName = new Map<string, { name: string; kind: string; page: number; value: FieldValue; choices?: string[]; read_only?: boolean }>();
          for (const f of fields) {
            if (f.kind === 'signature') continue;
            const cur = byName.get(f.name);
            if (cur) {
              if (f.kind === 'radio' && f.onValue) cur.choices = [...(cur.choices ?? []), f.onValue];
              continue;
            }
            byName.set(f.name, { name: f.name, kind: f.kind, page: f.page + 1, value: f.value, ...(f.kind === 'radio' ? { choices: f.onValue ? [f.onValue] : [] } : f.options ? { choices: f.options } : {}), ...(f.readOnly ? { read_only: true } : {}) });
          }
          return jsonResult({ fields: [...byName.values()] }, byName.size ? undefined : 'This PDF has no fillable fields.');
        } finally {
          void doc.loadingTask.destroy();
        }
      },
    }),
    defineTool<FileArgs & { values: Record<string, FieldValue>; flatten?: boolean }>({
      name: 'pdf_fill_form',
      title: 'Fill in a PDF form',
      description: 'Fills a PDF form: "values" maps field names (from pdf_list_form_fields) to text, true/false for checkboxes, or the chosen option. "flatten" locks the answers into the page.',
      inputSchema: { type: 'object', properties: { ...FILE, values: { type: 'object', additionalProperties: true }, flatten: { type: 'boolean' }, ...OUT }, required: ['values'] },
      execute: async (a, { signal }) => {
        const src = await pdfInput(a, signal);
        const r = await job({ op: 'fill', source: { pdf: await src.bytes(), password: a.password }, form: { values: a.values, flatten: a.flatten } }, signal);
        return jsonResult({ ...(r.failedFields?.length ? { fields_not_filled: r.failedFields } : {}), saved: await save([pdfFile(r.pdfs![0], outName(src.file.name, 'filled'))], 'fill-pdf-form', a.download) });
      },
    }),
    defineTool<FileArgs & { page: number; text: string; x: number; y: number; size?: number; color?: string; bold?: boolean }>({
      name: 'pdf_add_text',
      title: 'Write text on a PDF page',
      description: 'Writes text on a page at (x, y): points from the top-left corner of the page as shown (72 points = 1 inch; an A4 page is 595 × 842, Letter 612 × 792). New lines with \\n.',
      inputSchema: {
        type: 'object',
        properties: {
          ...FILE,
          page: { type: 'integer', minimum: 1 },
          text: { type: 'string' },
          x: { type: 'number', minimum: 0 },
          y: { type: 'number', minimum: 0 },
          size: { type: 'number', minimum: 2, maximum: 300, description: 'Points (default 12).' },
          color: { type: 'string', description: 'Like "#000000".' },
          bold: { type: 'boolean' },
          ...OUT,
        },
        required: ['page', 'text', 'x', 'y'],
      },
      execute: async (a, { signal }) => {
        const src = await pdfInput(a, signal);
        const n = await pageCount(await src.bytes(), a.password);
        if (a.page > n) throw new ToolError(`The PDF has ${n} pages.`);
        const hex = /^#?([0-9a-f]{6})$/i.exec(a.color ?? '')?.[1] ?? '000000';
        const color = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
        const objects = [{ type: 'text' as const, page: a.page - 1, x: a.x, y: a.y, width: 0, text: a.text, size: a.size ?? 12, font: { family: 'sans' as const, bold: a.bold }, color, align: 'left' as const, lineHeight: 1.2 }];
        const r = await job({ op: 'edit', source: { pdf: await src.bytes(), password: a.password }, objects, images: [] }, signal);
        return jsonResult({ saved: await save([pdfFile(r.pdfs![0], outName(src.file.name, 'edited'))], 'edit-pdf', a.download) });
      },
    }),
  ];
}

/** The WebMCP tools of the PDF tools, as listed in packages/webmcp/src/directory.ts. */
export const PDF_TOOL_NAMES = [
  'pdf_get_state',
  'pdf_open_tool',
  'pdf_merge',
  'pdf_split',
  'pdf_organize',
  'pdf_compress',
  'pdf_from_images',
  'pdf_to_images',
  'pdf_get_text',
  'pdf_protect',
  'pdf_unlock',
  'pdf_watermark',
  'pdf_add_page_numbers',
  'pdf_metadata',
  'pdf_list_form_fields',
  'pdf_fill_form',
  'pdf_add_text',
];

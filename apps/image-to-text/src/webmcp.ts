/** Image to Text tools for AI agents (WebMCP): the same files, queue and models as the page. */
import { defineTool, jsonResult, ToolError, waitFor, type AnyTool } from '@framelumo/webmcp';
import type { Prefs } from './App';
import { LANG_IDS, LANGS, type LangId, type Quality } from './engine/models';
import { combinedPdf, isDone, jobWords, searchablePdf, textOfJob, textOfPage } from './output';
import { addFiles, getState, readOwnTextPages, unlock, type Job } from './store';

const site = () => import('@framelumo/webmcp/site');

export interface OcrDeps {
  prefs: Prefs;
  setPrefs: (p: Partial<Prefs>) => void;
}

interface ReadInput {
  files?: string[];
  urls?: string[];
  language?: LangId;
  quality?: Quality;
  password?: string;
  /** PDFs: read every page from its picture, also pages with text of their own. */
  read_all_pages?: boolean;
}

const INPUT_PROPERTIES = {
  files: { type: 'array', items: { type: 'string' }, description: 'Keys of pictures or PDFs in My files.' },
  urls: { type: 'array', items: { type: 'string' }, description: 'URLs of pictures or PDFs.' },
  language: {
    type: 'string',
    enum: LANG_IDS,
    description: `The script of the text (default: the page's setting). ${LANG_IDS.map((id) => `${id}: ${LANGS[id].covers}.`).join(' ')}`,
  },
  quality: { type: 'string', enum: ['standard', 'best'], description: '"standard" (fast) or "best" (finds small, faint and tightly packed text better, e.g. narrow table columns; a larger download and slower). Default: the page\'s setting.' },
  password: { type: 'string', description: 'Password of protected PDFs.' },
  read_all_pages: { type: 'boolean', description: 'PDFs: also read pages that have text of their own (by default their own text is used as it is).' },
} as const;

const unsure = (j: Job) => j.pages.reduce((n, p) => n + (p.status === 'done' && p.source === 'ocr' && p.result ? p.result.lines.filter((l) => l.confidence < 0.8).length : 0), 0);

const describe = (j: Job) => {
  const read = j.pages.filter((p) => p.status === 'done').length;
  return {
    id: j.id,
    name: j.file.name,
    kind: j.kind,
    pages: j.pages.length,
    pages_read: read,
    words: jobWords(j),
    ...(unsure(j) ? { lines_to_check: unsure(j) } : {}),
    ...(j.kind === 'pdf' && j.pages.some((p) => p.source === 'pdf') ? { pages_with_own_text: j.pages.filter((p) => p.source === 'pdf').map((p) => p.index + 1) } : {}),
    ...(j.password ? { needs_password: true } : {}),
    ...(j.error ? { error: j.error } : {}),
    ...(j.pages.some((p) => p.status === 'error') ? { page_errors: j.pages.filter((p) => p.status === 'error').map((p) => ({ page: p.index + 1, error: p.error })) } : {}),
  };
};

/** Adds the files with the settings asked for and waits until every page is read (or failed). */
async function readFiles(a: ReadInput, d: OcrDeps, signal: AbortSignal | undefined): Promise<Job[]> {
  const { resolveFileInput } = await site();
  const inputs = [...(a.files ?? []).map((file) => ({ file })), ...(a.urls ?? []).map((url) => ({ url }))];
  if (!inputs.length) throw new ToolError('Give pictures or PDFs: "files" (My files keys) or "urls".');
  if (a.language && !LANG_IDS.includes(a.language)) throw new ToolError(`Unknown language "${a.language}". Use one of: ${LANG_IDS.join(', ')}.`);
  const files: File[] = [];
  for (const i of inputs) files.push(await resolveFileInput(i, ['image', 'pdf'], signal));
  d.setPrefs({ ...(a.language ? { lang: a.language } : {}), ...(a.quality ? { quality: a.quality } : {}) });
  // Let the new settings reach the queue before adding the files.
  await new Promise((r) => setTimeout(r, 50));
  const ids = addFiles(files);
  const tried = new Set<string>();
  const forced = new Set<string>();
  return waitFor(
    () => {
      const s = getState();
      if (s.model.phase === 'error') throw new ToolError(`The text reader couldn't start: ${s.model.message}`);
      const jobs = s.jobs.filter((j) => ids.includes(j.id));
      if (jobs.length < ids.length) throw new ToolError('The files were removed from the page before they were read.');
      for (const j of jobs) {
        if (j.password && a.password && !tried.has(j.id)) {
          tried.add(j.id);
          unlock(j.id, a.password);
          return null;
        }
        if (j.password) throw new ToolError(a.password ? `The password for "${j.file.name}" is not right.` : `"${j.file.name}" is protected: give its "password".`);
        if (a.read_all_pages && !forced.has(j.id) && j.pages.some((p) => p.source === 'pdf')) {
          forced.add(j.id);
          readOwnTextPages(j.id);
          return null;
        }
      }
      const settled = jobs.every((j) => j.error || (j.pages.every((p) => p.status === 'done' || p.status === 'error') && (j.kind === 'image' || !countingPages(j))));
      return settled ? jobs : null;
    },
    { signal, timeout: 60 * 60_000, what: 'the text to be read', interval: 400 },
  );
}

/** A PDF whose page count isn't known yet still has only its first page listed. */
const countingPages = (j: Job) => j.kind === 'pdf' && j.pages.length === 1 && j.pages[0].status !== 'done' && j.pages[0].status !== 'error';

export function ocrTools(d: OcrDeps): AnyTool[] {
  return [
    defineTool<ReadInput & { keep_line_breaks?: boolean; save_text?: boolean; download?: boolean }>({
      name: 'ocr_read_text',
      title: 'Read the text in pictures and PDFs',
      description:
        'Reads the text in pictures, screenshots, photos of documents and scanned PDFs (My files keys or URLs) with OCR on the device (PaddleOCR), in reading order: columns and tables kept apart, sideways and upside-down pages turned. Returns the text of each file (PDF pages a blank line apart); PDF pages that have text of their own use it. The first run downloads the models (about 40 MB, or about 90 MB for "best"). Lines the reader is unsure of are counted in lines_to_check.',
      inputSchema: {
        type: 'object',
        properties: {
          ...INPUT_PROPERTIES,
          keep_line_breaks: { type: 'boolean', description: 'Keep every line as on the page (default: the lines of a paragraph are joined).' },
          save_text: { type: 'boolean', description: 'Also save each file\'s text to My files as a .txt file.' },
          download: { type: 'boolean', description: 'With save_text: also download the .txt files.' },
        },
      },
      execute: async (a, { signal }) => {
        const jobs = await readFiles(a, d, signal);
        const keep = a.keep_line_breaks ?? d.prefs.keepLines;
        const saved = [];
        if (a.save_text) {
          const { saveOutput } = await site();
          const { textFile } = await import('./output');
          for (const j of jobs) if (j.pages.some((p) => p.status === 'done')) saved.push((await saveOutput(textFile(j, keep), { from: 'image-to-text', download: a.download })).saved_to_my_files);
        }
        const files = jobs.map((j) => ({
          ...describe(j),
          text: textOfJob(j, keep),
          ...(j.kind === 'pdf' && j.pages.length > 1 ? { page_texts: j.pages.filter((p) => p.status === 'done').map((p) => ({ page: p.index + 1, text: textOfPage(p, keep) })) } : {}),
        }));
        const words = jobs.reduce((n, j) => n + jobWords(j), 0);
        return jsonResult({ files, ...(saved.length ? { saved_to_my_files: saved } : {}) }, `Read ${words} word(s) in ${jobs.length} file(s).`);
      },
    }),
    defineTool<ReadInput & { combine?: boolean; download?: boolean }>({
      name: 'ocr_make_searchable_pdf',
      title: 'Make searchable PDFs',
      description:
        'Turns pictures and scanned PDFs (My files keys or URLs) into searchable PDFs: the pages look the same, with the text read by OCR laid invisibly over them so it can be searched, selected and copied. Pictures become PDF pages; PDF pages that already have text keep it. Saves the PDFs to My files (one per file, or one for all with "combine").',
      inputSchema: {
        type: 'object',
        properties: {
          ...INPUT_PROPERTIES,
          combine: { type: 'boolean', description: 'One PDF with every file\'s pages, in order (default: one PDF per file).' },
          download: { type: 'boolean', description: 'Also download the PDFs to the user\'s device (they are always saved to My files).' },
        },
      },
      execute: async (a, { signal }) => {
        const jobs = await readFiles(a, d, signal);
        const done = jobs.filter(isDone);
        if (!done.length) throw new ToolError(`None of the files could be read: ${jobs.map((j) => j.error ?? j.pages.find((p) => p.error)?.error ?? 'unknown error').join('; ')}`);
        const { saveOutput } = await site();
        const pdfs = a.combine ? [await combinedPdf(done)] : await Promise.all(done.map((j) => searchablePdf(j)));
        const saved = [];
        for (const f of pdfs) saved.push((await saveOutput(f, { from: 'image-to-text', download: a.download })).saved_to_my_files);
        return jsonResult(
          { files: jobs.map(describe), saved_to_my_files: saved, ...(done.length < jobs.length ? { left_out: jobs.filter((j) => !isDone(j)).map((j) => j.file.name) } : {}) },
          `Made ${saved.length} searchable PDF(s) from ${done.length} of ${jobs.length} file(s).`,
        );
      },
    }),
    defineTool({
      name: 'ocr_get_state',
      title: 'Image to Text status',
      description: 'The settings (language, quality, line breaks) and the files on the page with how far they have been read.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
      execute: () => {
        const s = getState();
        return jsonResult({
          settings: { language: d.prefs.lang, language_covers: LANGS[d.prefs.lang].covers, quality: d.prefs.quality, keep_line_breaks: d.prefs.keepLines, use_graphics_card: d.prefs.gpu },
          reader: s.model.phase === 'ready' ? { phase: 'ready', device: s.model.device } : s.model.phase === 'error' ? { phase: 'error', message: s.model.message } : { phase: s.model.phase },
          files: s.jobs.map(describe),
        });
      },
    }),
  ];
}

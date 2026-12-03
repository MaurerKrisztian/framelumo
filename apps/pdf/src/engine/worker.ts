/// <reference lib="webworker" />
/**
 * The PDF worker: every change to a PDF (pdf-lib) runs here, so the page stays responsive with
 * large files. One job at a time; the page ends a job by ending the worker.
 */
import { PDFDocument } from '@cantoo/pdf-lib';
import { assemble } from './assemble';
import { compress } from './compress';
import { cropPages } from './crop';
import { applyEdits } from './edit';
import { extractImages, type PngEncoder } from './extract';
import type { FontKey, FontLoader } from './fonts';
import { fillForm } from './forms';
import { addImagePages } from './images';
import { encodePng } from './jpeg';
import { jpegPool } from './jpegPool';
import { loadPdf, savePdf } from './load';
import { readMeta, wipeMeta, writeMeta } from './meta';
import type { FromWorker, Job, JobResult, Source, ToWorker } from './protocol';
import { replaceWithImages } from './redact';
import { protect } from './security';
import { addPageNumbers, addWatermark } from './stamp';

declare const self: DedicatedWorkerGlobalScope;

const fontCache = new Map<string, Promise<Uint8Array>>();

function fontLoader(urls: Partial<Record<FontKey, string>>): FontLoader {
  return (key) => {
    const url = urls[key] ?? urls[key.replace(/-.*/, '') as FontKey];
    if (!url) return Promise.reject(new Error('This font is not available.'));
    let p = fontCache.get(url);
    if (!p) {
      p = fetch(url).then(async (r) => {
        if (!r.ok) throw new Error(`The font could not be loaded (${r.status}).`);
        return new Uint8Array(await r.arrayBuffer());
      });
      p.catch(() => fontCache.delete(url));
      fontCache.set(url, p);
    }
    return p;
  };
}

const pngEncoder: PngEncoder = { png: encodePng };

async function open(source: Source): Promise<PDFDocument> {
  if ('pdf' in source) return loadPdf(source.pdf, source.password);
  const doc = await PDFDocument.create({ updateMetadata: false });
  await addImagePages(doc, [source.image], source.layout);
  return doc;
}

async function run(job: Job, fonts: FontLoader, progress: (p: number) => void): Promise<JobResult> {
  switch (job.op) {
    case 'assemble': {
      const pdfs: Uint8Array[] = [];
      // One output may change its only source in place; several need the sources untouched.
      const single = job.outputs.length === 1;
      const docs = await Promise.all(job.sources.map(open));
      for (let i = 0; i < job.outputs.length; i++) {
        const out = await assemble(docs, job.outputs[i], single);
        pdfs.push(await savePdf(out));
        progress((i + 1) / job.outputs.length);
      }
      return { pdfs };
    }
    case 'images': {
      const doc = await PDFDocument.create({ updateMetadata: false });
      await addImagePages(doc, job.images, job.layout, progress);
      return { pdfs: [await savePdf(doc)] };
    }
    case 'compress': {
      const doc = await open(job.source);
      const pool = jpegPool();
      try {
        const report = await compress(doc, job.options, pool, progress);
        return { pdfs: [await savePdf(doc)], report };
      } finally {
        pool.close();
      }
    }
    case 'protect': {
      const doc = await open(job.source);
      protect(doc, job.options);
      return { pdfs: [await savePdf(doc)] };
    }
    case 'unlock':
      return { pdfs: [await savePdf(await open(job.source))] };
    case 'watermark': {
      const doc = await open(job.source);
      await addWatermark(doc, job.options, fonts, progress);
      return { pdfs: [await savePdf(doc)] };
    }
    case 'numbers': {
      const doc = await open(job.source);
      await addPageNumbers(doc, job.options, fonts, progress);
      return { pdfs: [await savePdf(doc)] };
    }
    case 'meta-read':
      return { meta: readMeta(await open(job.source)) };
    case 'meta-write': {
      const doc = await open(job.source);
      if (job.wipe) wipeMeta(doc);
      writeMeta(doc, job.meta);
      return { pdfs: [await savePdf(doc)] };
    }
    case 'crop': {
      const doc = await open(job.source);
      cropPages(doc, job.crops);
      return { pdfs: [await savePdf(doc)] };
    }
    case 'edit': {
      const doc = await open(job.source);
      let failedFields: string[] = [];
      if (job.form && Object.keys(job.form.values).length) failedFields = await fillForm(doc, job.form, fonts);
      await applyEdits(doc, job.objects, job.images, fonts, progress);
      return { pdfs: [await savePdf(doc)], failedFields };
    }
    case 'fill': {
      const doc = await open(job.source);
      const failedFields = await fillForm(doc, job.form, fonts);
      return { pdfs: [await savePdf(doc)], failedFields };
    }
    case 'redact': {
      const doc = await open(job.source);
      await replaceWithImages(doc, job.pages, progress);
      if (job.wipe) wipeMeta(doc);
      return { pdfs: [await savePdf(doc)] };
    }
    case 'extract-images': {
      const doc = await open(job.source);
      const { images, skipped } = await extractImages(doc, pngEncoder, { pages: job.pages, minSize: job.minSize }, progress);
      return { images, skipped };
    }
    case 'info': {
      const doc = await open(job.source);
      let fields = 0;
      try {
        fields = doc.getForm().getFields().length;
      } catch {
        fields = 0;
      }
      return { info: { pages: doc.getPageCount(), encrypted: 'pdf' in job.source && !!job.source.password, meta: readMeta(doc), fields } };
    }
  }
}

/** Buffers in a result, so they move to the page instead of being copied. */
function transfers(r: JobResult): Transferable[] {
  const list: Transferable[] = [];
  for (const b of r.pdfs ?? []) list.push(b.buffer as ArrayBuffer);
  for (const i of r.images ?? []) if (i.bytes.byteOffset === 0 && i.bytes.byteLength === i.bytes.buffer.byteLength) list.push(i.bytes.buffer as ArrayBuffer);
  return [...new Set(list)];
}

self.onmessage = async (e: MessageEvent<ToWorker>) => {
  const { id, job, fonts } = e.data;
  const post = (m: FromWorker, t: Transferable[] = []) => self.postMessage(m, t);
  let last = 0;
  try {
    const result = await run(job, fontLoader(fonts), (p) => {
      const now = performance.now();
      if (now - last > 80 || p >= 1) {
        last = now;
        post({ id, progress: p });
      }
    });
    try {
      post({ id, result }, transfers(result));
    } catch {
      post({ id, result });
    }
  } catch (err) {
    const x = err as Error & { wrong?: boolean };
    post({ id, error: { name: x.name ?? 'Error', message: x.message ?? String(err), wrong: x.wrong } });
  }
};

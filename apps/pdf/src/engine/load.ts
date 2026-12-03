/**
 * Opening and saving PDFs with pdf-lib, in the worker (and in tests, in Node).
 *
 * Password-protected PDFs are decrypted while they are read, so everything made from them is an
 * ordinary, unlocked PDF unless the user protects it again (Protect PDF).
 */
import { PDFDict, PDFDocument, PDFInvalidObject, PDFName, PDFRef, PDFStream } from '@cantoo/pdf-lib';

/** The PDF needs a password, or the one given is wrong. */
export class PasswordError extends Error {
  readonly wrong: boolean;
  constructor(wrong: boolean) {
    super(wrong ? 'That password is not right.' : 'This PDF is protected with a password.');
    this.name = 'PasswordError';
    this.wrong = wrong;
  }
}

/** The file isn't a PDF that can be read. */
export class BrokenPdfError extends Error {
  constructor(message = 'This file is not a PDF, or it is damaged.') {
    super(message);
    this.name = 'BrokenPdfError';
  }
}

/** A cross-reference stream left from the file as read (as a stream, a bare dictionary or unparsed). */
function isXRefStream(o: unknown): boolean {
  const dict = o instanceof PDFStream ? o.dict : o instanceof PDFDict ? o : null;
  if (dict) return dict.lookup(PDFName.of('Type')) === PDFName.of('XRef');
  if (!(o instanceof PDFInvalidObject)) return false;
  // An object pdf-lib couldn't parse (as old cross-reference streams of decrypted files often are).
  const bytes = new Uint8Array(o.sizeInBytes());
  o.copyBytesInto(bytes, 0);
  return /\/Type\s*\/XRef\b/.test(new TextDecoder('latin1').decode(bytes.subarray(0, 2048)));
}

/**
 * Reads a PDF. A protected PDF is opened with `password` (or with no password when only editing
 * and printing are restricted) and comes back decrypted: saving it gives an ordinary PDF.
 */
export async function loadPdf(bytes: Uint8Array, password?: string): Promise<PDFDocument> {
  let plain: PDFDocument;
  try {
    plain = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  } catch (e) {
    throw new BrokenPdfError(`This file can't be read as a PDF (${(e as Error).message}).`);
  }
  if (!plain.isEncrypted) return plain;

  let doc: PDFDocument | null = null;
  // Owner-only protection (no password to open) has an empty user password.
  for (const pw of password ? [password] : ['']) {
    try {
      doc = await PDFDocument.load(bytes, { password: pw, updateMetadata: false });
    } catch (e) {
      const m = (e as Error).message;
      if (/password/i.test(m)) throw new PasswordError(!!password);
      throw new BrokenPdfError(`This protected PDF can't be opened (${m}).`);
    }
  }
  if (!doc) throw new PasswordError(false);

  // pdf-lib keeps the encryption dictionary and the old cross-reference streams of a decrypted
  // file, which would mark the saved copy as encrypted (and unreadable). The document info
  // dictionary can also be lost when the trailer lives in a cross-reference stream.
  const ctx = doc.context;
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (isXRefStream(obj)) ctx.delete(ref);
  }
  // The encryption dictionary, as the trailer of the file as read names it.
  for (const enc of [ctx.trailerInfo.Encrypt, plain.context.trailerInfo.Encrypt]) if (enc instanceof PDFRef) ctx.delete(enc);
  delete ctx.trailerInfo.Encrypt;
  if (!ctx.trailerInfo.Info && plain.context.trailerInfo.Info instanceof PDFRef) ctx.trailerInfo.Info = plain.context.trailerInfo.Info;
  if (!ctx.trailerInfo.ID && plain.context.trailerInfo.ID) ctx.trailerInfo.ID = plain.context.trailerInfo.ID;
  return doc;
}

/** Whether a PDF is password-protected, without decrypting it. */
export async function isEncrypted(bytes: Uint8Array): Promise<boolean> {
  try {
    return (await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false })).isEncrypted;
  } catch {
    return false;
  }
}

/** Saves compactly (object streams), as every tool does. */
export function savePdf(doc: PDFDocument): Promise<Uint8Array> {
  return doc.save({ useObjectStreams: true, addDefaultPage: false, updateFieldAppearances: false });
}

/** Passwords: lock a PDF (AES-256) with what readers may do, or save an unlocked copy. */
import type { PDFDocument } from '@cantoo/pdf-lib';

export interface ProtectOptions {
  /** Needed to open the file ('' to open freely while still limiting printing, copying and changes). */
  userPassword: string;
  /** Gives full access. A random one when left out, so the limits hold. */
  ownerPassword?: string;
  allowPrinting: 'none' | 'low' | 'high';
  allowCopying: boolean;
  allowChanges: boolean;
  allowComments: boolean;
  allowForms: boolean;
}

function randomPassword(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function protect(doc: PDFDocument, o: ProtectOptions): void {
  if (!o.userPassword && !o.ownerPassword && o.allowPrinting === 'high' && o.allowCopying && o.allowChanges && o.allowComments && o.allowForms) {
    throw new Error('Set a password, or limit what readers may do.');
  }
  doc.encrypt({
    userPassword: o.userPassword,
    ownerPassword: o.ownerPassword || randomPassword(),
    algorithm: 'AES-256',
    permissions: {
      printing: o.allowPrinting === 'none' ? false : o.allowPrinting === 'low' ? 'lowResolution' : 'highResolution',
      copying: o.allowCopying,
      contentAccessibility: true,
      modifying: o.allowChanges,
      documentAssembly: o.allowChanges,
      annotating: o.allowComments,
      fillingForms: o.allowForms || o.allowComments,
    },
  });
}

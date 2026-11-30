/** Saving and sharing results. */

/** Starts a download of `blob` as `filename`. Works for multi-gigabyte files stored in OPFS. */
export function downloadFile(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoke later: the download may still be reading from the URL.
  setTimeout(() => URL.revokeObjectURL(url), 120_000);
}

/** Downloads several files one after another (browsers may ask once to allow multiple downloads). */
export async function downloadFiles(files: { blob: Blob; name: string }[]): Promise<void> {
  for (const f of files) {
    downloadFile(f.blob, f.name);
    await new Promise((r) => setTimeout(r, 350));
  }
}

/** True when the Web Share API can share this file (mostly phones and tablets). */
export function canShareFile(file: File): boolean {
  try {
    return typeof navigator !== 'undefined' && !!navigator.canShare?.({ files: [file] });
  } catch {
    return false;
  }
}

/** Opens the system share sheet. Resolves false when the user cancels or sharing isn't possible. */
export async function shareFile(file: File, title?: string): Promise<boolean> {
  if (!canShareFile(file)) return false;
  try {
    await navigator.share({ files: [file], title: title ?? file.name });
    return true;
  } catch {
    return false;
  }
}

/** Copies text to the clipboard, falling back to a hidden textarea on older browsers. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}

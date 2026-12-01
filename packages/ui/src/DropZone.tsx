import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Upload } from 'lucide-react';
import type { ToolSlug } from '@framelumo/media/tools';
import { LibraryDialog, LibraryImportLink, type LibraryImport } from './library';

/** Keeps only files whose type or extension matches an `accept` string like "video/*,.mkv". */
export function filterAccepted(files: File[], accept?: string): File[] {
  if (!accept) return files;
  const rules = accept
    .split(',')
    .map((r) => r.trim().toLowerCase())
    .filter(Boolean);
  return files.filter((f) => {
    const type = f.type.toLowerCase();
    const name = f.name.toLowerCase();
    return rules.some((r) => (r.startsWith('.') ? name.endsWith(r) : r.endsWith('/*') ? type.startsWith(r.slice(0, -1)) : type === r));
  });
}

function filesFromTransfer(dt: DataTransfer | null): File[] {
  if (!dt) return [];
  return [...dt.files].filter((f) => f.size > 0 || f.type !== '');
}

const hasFiles = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');

export interface FileDropOptions {
  accept?: string;
  multiple?: boolean;
  /** Also accept files pasted with Ctrl/Cmd+V. Default true. */
  paste?: boolean;
  disabled?: boolean;
}

/**
 * Lets the user drop files anywhere on the page (shows a full-page overlay while dragging) and paste
 * files from the clipboard. Rejected files are passed to `onRejected` so the app can explain why.
 */
export function useFileDrop(onFiles: (files: File[]) => void, opts: FileDropOptions = {}, onRejected?: (files: File[]) => void) {
  const [over, setOver] = useState(false);
  const cb = useRef({ onFiles, onRejected, opts });
  cb.current = { onFiles, onRejected, opts };

  useEffect(() => {
    let depth = 0;
    const deliver = (files: File[]) => {
      const { opts: o } = cb.current;
      if (!files.length || o.disabled) return;
      const ok = filterAccepted(files, o.accept);
      const bad = files.filter((f) => !ok.includes(f));
      if (bad.length) cb.current.onRejected?.(bad);
      if (ok.length) cb.current.onFiles(o.multiple === false ? ok.slice(0, 1) : ok);
    };
    const enter = (e: DragEvent) => {
      if (!hasFiles(e) || cb.current.opts.disabled) return;
      e.preventDefault();
      depth++;
      setOver(true);
    };
    const overFn = (e: DragEvent) => {
      if (!hasFiles(e) || cb.current.opts.disabled) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setOver(false);
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setOver(false);
      deliver(filesFromTransfer(e.dataTransfer));
    };
    const paste = (e: ClipboardEvent) => {
      if (cb.current.opts.paste === false) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, [contenteditable="true"]')) return;
      const files = filesFromTransfer(e.clipboardData);
      if (files.length) {
        e.preventDefault();
        deliver(files);
      }
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragover', overFn);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    document.addEventListener('paste', paste);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragover', overFn);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
      document.removeEventListener('paste', paste);
    };
  }, []);

  return over;
}

/** Full-page "drop to add" overlay; render it with the value returned by `useFileDrop`. */
export function DropOverlay({ visible, label = 'Drop to add' }: { visible: boolean; label?: string }) {
  if (!visible) return null;
  return createPortal(
    <div className="fl-drop-overlay" aria-hidden="true">
      <div>
        <Upload />
        {label}
      </div>
    </div>,
    document.body,
  );
}

export interface DropZoneProps {
  onFiles: (files: File[]) => void;
  accept?: string;
  multiple?: boolean;
  title?: ReactNode;
  hint?: ReactNode;
  formats?: ReactNode;
  buttonLabel?: string;
  icon?: ReactNode;
  compact?: boolean;
  disabled?: boolean;
  /** Highlights the zone (e.g. while a file is dragged over the page). */
  active?: boolean;
  /** Also offer files kept in My files (shown when there are some this tool can open). */
  library?: LibraryImport;
  /** Slug of this tool, for the My files dialog. */
  tool?: ToolSlug;
}

/**
 * A large click-or-drop target. Page-wide dropping is handled separately by `useFileDrop`, so this
 * component only needs to open the file picker.
 */
export function DropZone({
  onFiles,
  accept,
  multiple = true,
  title = 'Drop files here',
  hint = 'or click to choose from your device',
  formats,
  buttonLabel = 'Choose files',
  icon,
  compact,
  disabled,
  active,
  library,
  tool,
}: DropZoneProps) {
  const input = useRef<HTMLInputElement>(null);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const open = () => {
    if (!disabled) input.current?.click();
  };
  return (
    <>
      <div
        className={`fl-drop${compact ? ' fl-drop-compact' : ''}${active ? ' is-over' : ''}`}
        role="button"
        tabIndex={disabled ? -1 : 0}
        aria-disabled={disabled}
        onClick={open}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            open();
          }
        }}
      >
        <div className="fl-drop-icon">{icon ?? <Upload />}</div>
        <div>
          <div className="fl-drop-title">{title}</div>
          {!compact && hint && <div className="fl-drop-hint">{hint}</div>}
        </div>
        {!compact && (
          <span className="fl-btn fl-btn-primary fl-btn-lg" aria-hidden="true">
            {buttonLabel}
          </span>
        )}
        {!compact && formats && <div className="fl-drop-formats">{formats}</div>}
        {!compact && library && !disabled && <LibraryImportLink importTo={library} onOpen={() => setLibraryOpen(true)} />}
        <input
          ref={input}
          type="file"
          hidden
          accept={accept}
          multiple={multiple}
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            e.target.value = '';
            if (files.length) onFiles(files);
          }}
        />
      </div>
      {library && <LibraryDialog open={libraryOpen} onClose={() => setLibraryOpen(false)} from={tool} importTo={library} />}
    </>
  );
}

/** Opens the system file picker without a visible drop zone. */
export function pickFiles(accept?: string, multiple = true): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    if (accept) input.accept = accept;
    input.multiple = multiple;
    input.addEventListener('change', () => resolve([...(input.files ?? [])]), { once: true });
    input.addEventListener('cancel', () => resolve([]), { once: true });
    input.click();
  });
}

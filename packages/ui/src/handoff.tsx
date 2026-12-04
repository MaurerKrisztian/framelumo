import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import {
  ArrowUpRight,
  AudioLines,
  AudioWaveform,
  Captions,
  Check,
  ChevronDown,
  Combine,
  Crop,
  Disc3,
  Eraser,
  FileArchive,
  FileCog,
  FileDown,
  FileImage,
  FileMinus,
  FileOutput,
  FilePen,
  FilePlus2,
  FileText,
  FolderPlus,
  Gauge,
  Hash,
  ImageDown,
  Images,
  Info,
  LayoutGrid,
  Lock,
  LockOpen,
  Maximize2,
  MessageCircle,
  MicVocal,
  Minimize2,
  Music,
  Palette,
  RotateCw,
  ScanText,
  Scissors,
  Signature,
  Smartphone,
  SquareCheck,
  Stamp,
  Vibrate,
  VolumeX,
  WandSparkles,
  type LucideIcon,
} from 'lucide-react';
import { handoffSupported, sendToTool } from '@framelumo/media/handoff';
import { listenForIncomingFiles, type IncomingFiles } from '@framelumo/media/incoming';
import { saveToLibrary } from '@framelumo/media/library';
import { checkSupport, type Capability, type SupportIssue } from '@framelumo/media/support';
import { fileKind, handoffActions, type ToolAction, type ToolSlug } from '@framelumo/media/tools';
import { Button, Notice } from './controls';
import { toast } from './overlays';

const ICONS: Record<string, LucideIcon> = {
  'video-editor': Scissors,
  'audio-editor': AudioWaveform,
  'music-mixer': Disc3,
  'image-editor': Palette,
  'video-compressor': Minimize2,
  'video-compressor:discord': MessageCircle,
  'subtitle-generator': Captions,
  'audio-cleaner': AudioLines,
  'social-reframe': Smartphone,
  'music-visualizer': Music,
  'background-remover': Eraser,
  'image-compressor': ImageDown,
  'vocal-remover': MicVocal,
  'image-upscaler': Maximize2,
  'image-to-text': ScanText,
  'image-to-text:pdf': ScanText,
  'object-remover': WandSparkles,
  zip: FileArchive,
  'video-tools/stabilize-video': Vibrate,
  'video-tools/rotate-video': RotateCw,
  'video-tools/change-video-speed': Gauge,
  'video-tools/mute-video': VolumeX,
  'video-tools/merge-videos': Combine,
  'video-tools/extract-frames': Images,
  'video-tools/media-info': Info,
  'pdf/image-to-pdf': FilePlus2,
  'pdf/edit-pdf': FilePen,
  'pdf/sign-pdf': Signature,
  'pdf/fill-pdf-form': SquareCheck,
  'pdf/compress-pdf': FileDown,
  'pdf/merge-pdf': Combine,
  'pdf/split-pdf': Scissors,
  'pdf/organize-pdf': LayoutGrid,
  'pdf/pdf-to-image': FileImage,
  'pdf/protect-pdf': Lock,
  'pdf/rotate-pdf': RotateCw,
  'pdf/add-page-numbers': Hash,
  'pdf/watermark-pdf': Stamp,
  'pdf/extract-pdf-pages': FileOutput,
  'pdf/delete-pdf-pages': FileMinus,
  'pdf/crop-pdf': Crop,
  'pdf/redact-pdf': Eraser,
  'pdf/unlock-pdf': LockOpen,
  'pdf/pdf-to-text': FileText,
  'pdf/pdf-metadata': FileCog,
};

export function ToolIcon({ id, size }: { id: string; size?: number }) {
  const Icon = ICONS[id] ?? ArrowUpRight;
  return <Icon aria-hidden="true" size={size} />;
}

/** True once we know files can be passed between tools in this browser. */
export function useHandoffSupported(): boolean {
  const [ok, setOk] = useState(false);
  useEffect(() => {
    let alive = true;
    void handoffSupported().then((v) => alive && setOk(v));
    return () => {
      alive = false;
    };
  }, []);
  return ok;
}

/** A file that is only created when it is sent (e.g. a full-resolution render). */
export interface LazyFile {
  name: string;
  type: string;
  load: () => Promise<File>;
}

export interface OpenInProps {
  /** The file to send (a result, a recording…), or a description of one made on demand. */
  file: File | LazyFile;
  /** Slug of the current tool; it is left out of the list and recorded as the sender. */
  from?: ToolSlug;
  /** More tools to leave out. */
  exclude?: ToolSlug[];
  /** Hand over a file that already lives in on-device storage instead of copying it. */
  path?: string[];
  /** Only list main tools, or only quick tools. */
  group?: ToolAction['group'];
  /** Offer "Save to My files" too (default true; off for files that are already there). */
  save?: boolean;
  /** What the tool knows about the file for My files (e.g. a PDF's first page and page count). */
  details?: () => Promise<{ thumb?: Blob; pages?: number }>;
}

async function send(action: ToolAction, { file, from, path }: OpenInProps) {
  try {
    await sendToTool(action.slug, file instanceof File ? file : file.load, { from, intent: action.intent, newTab: true, path });
  } catch (e) {
    toast((e as Error).message, { tone: 'error' });
  }
}

function useActions(props: OpenInProps): ToolAction[] {
  const supported = useHandoffSupported();
  if (!supported) return [];
  const exclude = [props.from, ...(props.exclude ?? [])].filter((s): s is ToolSlug => !!s);
  return handoffActions(fileKind(props.file), { exclude, group: props.group });
}

/** Saves a (possibly lazily made) file to My files, with a message. */
async function saveCopy({ file, from, details }: OpenInProps): Promise<boolean> {
  try {
    const extra = details ? await details().catch(() => ({})) : {};
    await saveToLibrary(file instanceof File ? file : await file.load(), { from, ...extra });
    toast('Saved to My files. Every tool can open it now.', { tone: 'success' });
    return true;
  } catch (e) {
    toast((e as Error).message, { tone: 'error' });
    return false;
  }
}

/**
 * A button that opens a menu of the other tools that can take this file ("Open in…"). Each choice
 * opens the tool in a new tab with the file already loaded. Renders nothing when files can't be
 * passed between tools in this browser.
 */
export function OpenInMenu({ label = 'Open in…', size = 'md', variant = 'secondary', block, ...props }: OpenInProps & { label?: string; size?: 'sm' | 'md' | 'lg'; variant?: 'secondary' | 'ghost' | 'default'; block?: boolean }) {
  const supported = useHandoffSupported();
  const actions = useActions(props);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        root.current?.querySelector<HTMLElement>('.fl-openin-trigger')?.focus();
      }
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', key);
    requestAnimationFrame(() => root.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus());
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', key);
    };
  }, [open]);

  const [saved, setSaved] = useState(false);
  useEffect(() => setSaved(false), [props.file]);
  const offerSave = props.save !== false;
  if (!supported || (!actions.length && !offerSave)) return null;
  const main = actions.filter((a) => a.group === 'main');
  const quick = actions.filter((a) => a.group === 'quick');

  const onMenuKey = (e: ReactKeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    const items = [...(root.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    const i = items.indexOf(document.activeElement as HTMLElement);
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : e.key === 'ArrowDown' ? (i + 1) % items.length : (i - 1 + items.length) % items.length;
    items[next]?.focus();
  };

  const item = (a: ToolAction) => (
    <button
      key={a.id}
      type="button"
      role="menuitem"
      className="fl-openin-item"
      onClick={() => {
        setOpen(false);
        void send(a, props);
      }}
    >
      <ToolIcon id={a.id} />
      <span>
        <span className="fl-openin-label">{a.label}</span>
        <span className="fl-openin-hint">{a.hint}</span>
      </span>
    </button>
  );

  return (
    <div className={`fl-openin${block ? ' fl-openin-block' : ''}`} ref={root}>
      <Button
        className="fl-openin-trigger"
        variant={variant}
        size={size}
        block={block}
        icon={<ArrowUpRight />}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((o) => !o)}
      >
        {label}
        <ChevronDown className="fl-openin-caret" aria-hidden="true" />
      </Button>
      {open && (
        <div className="fl-openin-menu" role="menu" id={menuId} aria-label="Open in another tool" onKeyDown={onMenuKey}>
          {offerSave && (
            <>
              <button
                type="button"
                role="menuitem"
                className="fl-openin-item"
                disabled={saved}
                onClick={() => {
                  setOpen(false);
                  void saveCopy(props).then((ok) => ok && setSaved(true));
                }}
              >
                {saved ? <Check aria-hidden="true" /> : <FolderPlus aria-hidden="true" />}
                <span>
                  <span className="fl-openin-label">{saved ? 'Saved to My files' : 'Save to My files'}</span>
                  <span className="fl-openin-hint">Keep it in this browser to open in any tool later</span>
                </span>
              </button>
              {main.length > 0 && (
                <div className="fl-openin-sep" role="presentation">
                  Open in
                </div>
              )}
            </>
          )}
          {main.map(item)}
          {quick.length > 0 && (
            <>
              <div className="fl-openin-sep" role="presentation">
                Quick tools
              </div>
              {quick.map(item)}
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** The same choices as a list of buttons, e.g. a "Next" section beside a result. */
export function OpenInList({ title = 'Next', limit, ...props }: OpenInProps & { title?: ReactNode; limit?: number }) {
  const actions = useActions({ group: 'main', ...props });
  const [saved, setSaved] = useState(false);
  useEffect(() => setSaved(false), [props.file]);
  if (!actions.length) return null;
  const shown = limit ? actions.slice(0, limit) : actions;
  return (
    <div className="fl-openin-list">
      {title && <div className="fl-section-title">{title}</div>}
      {props.save !== false && (
        <Button variant="secondary" block icon={saved ? <Check /> : <FolderPlus />} disabled={saved} title="Keep it in this browser to open in any tool later" onClick={() => void saveCopy(props).then((ok) => ok && setSaved(true))}>
          {saved ? 'Saved to My files' : 'Save to My files'}
        </Button>
      )}
      {shown.map((a) => (
        <Button key={a.id} variant="secondary" block icon={<ToolIcon id={a.id} />} title={a.hint} onClick={() => void send(a, props)}>
          {a.label}
        </Button>
      ))}
    </div>
  );
}

/**
 * Receives files sent from another tool, shared from another app, or opened with the installed
 * app ("Open with…"). `onFiles` is called once per batch.
 */
export function useIncomingFiles(onFiles: (incoming: IncomingFiles) => void) {
  const ref = useRef(onFiles);
  ref.current = onFiles;
  useEffect(() => listenForIncomingFiles((incoming) => ref.current(incoming)), []);
}

/**
 * Explains up front which browser features are missing. Required ones are warnings; optional ones
 * (e.g. WebGPU) are a quiet note. Renders nothing when everything is available.
 */
export function BrowserSupport({ required = [], optional = [] }: { required?: Capability[]; optional?: Capability[] }) {
  const [issues, setIssues] = useState<SupportIssue[]>([]);
  const key = `${required.join(',')}|${optional.join(',')}`;
  useEffect(() => {
    let alive = true;
    void checkSupport(required, optional).then((list) => alive && setIssues(list));
    return () => {
      alive = false;
    };
  }, [key]); // `key` stands for both lists
  if (!issues.length) return null;
  return (
    <div className="fl-support">
      {issues.map((i) => (
        <Notice key={i.capability} tone={i.required ? 'warn' : 'info'} title={i.title}>
          {i.message}
        </Notice>
      ))}
    </div>
  );
}

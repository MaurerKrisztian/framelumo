import { useCallback, useEffect, useState } from 'react';
import {
  ClipboardPaste,
  Copy,
  Crop,
  Download,
  FilePlus,
  FolderOpen,
  Keyboard,
  Mic,
  Redo2,
  Scissors,
  Trash2,
  TrendingDown,
  TrendingUp,
  Undo2,
  VolumeX,
  X,
} from 'lucide-react';
import { Button, Dialog, Kbd, pickFiles, ProgressBar } from '@framelumo/ui';
import { formatBytes } from '@framelumo/media/format';
import { MEDIA_TYPES } from '../accept';
import { EFFECT_MAP, type Effect } from '../effects';
import { editor, useEditor } from '../store';
import { applyInstant, EffectsPanel } from './EffectsPanel';
import { ExportDialog } from './ExportDialog';
import { Overview } from './Overview';
import { RecordDialog } from './RecordDialog';
import { formatLength } from './time';
import { Transport } from './Transport';
import { ViewControls } from './ViewControls';
import { Waveform } from './Waveform';

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = isMac ? '⌘' : 'Ctrl';

const SHORTCUTS: [string, string][] = [
  ['Space', 'Play or pause (the selection, if there is one)'],
  ['Esc', 'Stop, or clear the selection'],
  ['Drag', 'Select; drag the edges of a selection to adjust it'],
  ['Shift + click', 'Extend the selection'],
  ['Double-click', 'Select everything'],
  [`${MOD} + A`, 'Select everything'],
  ['I / O', 'Start or end the selection at the playhead'],
  ['← / →', 'Move the cursor by a second (Shift: extend the selection)'],
  ['Home / End', 'Go to the start or end'],
  [`${MOD} + X / C / V`, 'Cut, copy, paste'],
  ['Delete', 'Delete the selection'],
  ['T', 'Trim: keep only the selection'],
  [`${MOD} + Z`, 'Undo'],
  [`${MOD} + Shift + Z`, 'Redo'],
  ['Scroll / pinch', 'Zoom in and out'],
  ['Shift + scroll', 'Move left and right'],
  ['+ / −', 'Zoom in or out'],
  ['Z', 'Zoom to the selection'],
  ['0', 'Show the whole file'],
  ['S', 'Waveform, both, or spectrogram'],
  ['L', 'Loop on or off'],
  ['R', 'Record'],
  [`${MOD} + S`, 'Save (export)'],
  ['?', 'This list'],
];

function FileBar({ onExport, onOpen, onClose }: { onExport: () => void; onOpen: () => void; onClose: () => void }) {
  const file = useEditor((s) => s.file);
  const doc = useEditor((s) => s.doc);
  const dirty = useEditor((s) => s.dirty);
  if (!file || !doc) return null;
  const a = file.info?.audio;
  const meta = [
    formatLength(doc.length / doc.sampleRate),
    `${(doc.sampleRate / 1000).toFixed(doc.sampleRate % 1000 ? 1 : 0)} kHz`,
    doc.channels === 1 ? 'mono' : 'stereo',
    a?.codec ? `${a.codec.startsWith('pcm') ? 'PCM' : a.codec.toUpperCase()}${a.bitrate ? ` ${Math.round(a.bitrate / 1000)} kbps` : ''}` : null,
    file.info ? formatBytes(file.info.size) : null,
  ].filter(Boolean);
  return (
    <div className="ae-filebar">
      <div className="ae-file-title">
        <input
          className="ae-file-name"
          value={file.base}
          aria-label="File name"
          title="File name (used when saving)"
          spellCheck={false}
          onChange={(e) => editor.setFileName(e.target.value)}
        />
        {dirty && <span className="ae-dirty" title="Changed since it was opened or saved" aria-label="Unsaved changes" />}
        <span className="ae-file-meta fl-dim fl-num">{meta.join(' · ')}</span>
      </div>
      <div className="ae-file-actions">
        <Button size="sm" variant="ghost" icon={<FolderOpen />} onClick={onOpen} title="Open another file">
          <span className="ae-label">Open</span>
        </Button>
        <Button size="sm" variant="ghost" iconOnly icon={<X />} title="Close this file" onClick={onClose} />
        <Button variant="primary" icon={<Download />} onClick={onExport} title={`Save as MP3, WAV, M4A… (${MOD}+S)`}>
          Save
        </Button>
      </div>
    </div>
  );
}

function Toolbar({ onRecord, onAdd, onHelp }: { onRecord: () => void; onAdd: () => void; onHelp: () => void }) {
  const undoLabel = useEditor((s) => s.undoLabel);
  const redoLabel = useEditor((s) => s.redoLabel);
  const hasSel = useEditor((s) => !!s.selection);
  const hasClip = useEditor((s) => s.hasClip);
  const busy = useEditor((s) => !!s.busy);
  const b = (icon: React.ReactNode, label: string, title: string, onClick: () => void, disabled = false) => (
    <Button size="sm" variant="ghost" icon={icon} onClick={onClick} disabled={disabled || busy} title={title} aria-label={label}>
      <span className="ae-label">{label}</span>
    </Button>
  );
  return (
    <div className="ae-toolbar" role="toolbar" aria-label="Edit">
      <div className="ae-tb-group">
        {b(<Undo2 />, 'Undo', undoLabel ? `Undo ${undoLabel} (${MOD}+Z)` : 'Nothing to undo', () => editor.undo(), !undoLabel)}
        {b(<Redo2 />, 'Redo', redoLabel ? `Redo ${redoLabel} (${MOD}+Shift+Z)` : 'Nothing to redo', () => editor.redo(), !redoLabel)}
      </div>
      <div className="ae-tb-group">
        {b(<Scissors />, 'Cut', `Cut the selection (${MOD}+X)`, () => editor.cut(), !hasSel)}
        {b(<Copy />, 'Copy', `Copy the selection (${MOD}+C)`, () => editor.copy(), !hasSel)}
        {b(<ClipboardPaste />, 'Paste', `Paste at the cursor, or over the selection (${MOD}+V)`, () => void editor.paste(), !hasClip)}
        {b(<Trash2 />, 'Delete', 'Delete the selection (Delete)', () => editor.deleteSelection(), !hasSel)}
        {b(<Crop />, 'Trim', 'Keep only the selection (T)', () => editor.trim(), !hasSel)}
        {b(<VolumeX />, 'Silence', 'Make the selection silent', () => editor.mute(), !hasSel)}
      </div>
      <div className="ae-tb-group">
        {b(<TrendingUp />, 'Fade in', 'Fade in over the selection', () => void applyInstant(EFFECT_MAP['fade-in']), !hasSel)}
        {b(<TrendingDown />, 'Fade out', 'Fade out over the selection', () => void applyInstant(EFFECT_MAP['fade-out']), !hasSel)}
      </div>
      <div className="ae-tb-group ae-tb-end">
        {b(<FilePlus />, 'Add audio', 'Insert another file at the cursor', onAdd)}
        {b(<Mic />, 'Record', 'Record from a microphone (R)', onRecord)}
        <Button size="sm" variant="ghost" iconOnly icon={<Keyboard />} title="Keyboard shortcuts (?)" onClick={onHelp} />
      </div>
    </div>
  );
}

function BusyOverlay() {
  const busy = useEditor((s) => s.busy);
  if (!busy) return null;
  return (
    <div className="ae-busy" role="status" aria-live="polite">
      <div className="ae-busy-box fl-panel">
        <div className="ae-busy-label">
          {busy.label}… {busy.progress !== null && <span className="fl-num fl-dim">{Math.round(busy.progress * 100)}%</span>}
        </div>
        <ProgressBar value={busy.progress} label={busy.label} />
        {busy.cancel && (
          <Button size="sm" variant="ghost" onClick={busy.cancel}>
            Cancel
          </Button>
        )}
      </div>
    </div>
  );
}

/** Asks what to do with files dropped on an open document. */
function DropDialog({ files, onClose }: { files: File[] | null; onClose: () => void }) {
  const n = files?.length ?? 0;
  const what = n === 1 ? `“${files![0].name}”` : `${n} files`;
  const go = (mode: 'cursor' | 'end' | 'open') => {
    const f = files!;
    onClose();
    if (mode === 'open') void editor.open(f);
    else void editor.insertFiles(f, mode);
  };
  return (
    <Dialog open={!!files} onClose={onClose} title={`Add ${what}?`}>
      <div className="ae-drop-choices">
        <Button block variant="primary" onClick={() => go('cursor')}>
          Insert at the cursor
        </Button>
        <Button block variant="secondary" onClick={() => go('end')}>
          Add to the end
        </Button>
        <Button block variant="ghost" onClick={() => go('open')}>
          Open instead (close this one)
        </Button>
      </div>
    </Dialog>
  );
}

/** Whether a key event should be left to a text field or an open dialog. */
function ignoreKey(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  if (t?.closest('input, textarea, select, [contenteditable="true"]')) return true;
  if (document.querySelector('dialog[open]')) return true;
  return false;
}

export function Editor({ dropped, setDropped }: { dropped: File[] | null; setDropped: (files: File[] | null) => void }) {
  const [active, setActive] = useState<Effect | null>(null);
  const [exporting, setExporting] = useState(false);
  const [recording, setRecording] = useState(false);
  const [help, setHelp] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const fileName = useEditor((s) => s.file?.base ?? '');
  const channels = useEditor((s) => s.doc?.channels ?? 2);
  const mode = useEditor((s) => s.viewMode);
  const [height, setHeight] = useState(() => Math.max(220, Math.min(520, Math.round(window.innerHeight * 0.44))));

  useEffect(() => {
    const onResize = () => setHeight(Math.max(220, Math.min(520, Math.round(window.innerHeight * 0.44))));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // With unsaved changes, ask first (insert, add, or open instead).
  const openFiles = useCallback(async () => {
    const files = await pickFiles(MEDIA_TYPES, true);
    if (!files.length) return;
    if (editor.state.dirty) setDropped(files);
    else void editor.open(files);
  }, [setDropped]);
  const addFiles = useCallback(async () => {
    const files = await pickFiles(MEDIA_TYPES, true);
    if (files.length) void editor.insertFiles(files, 'cursor');
  }, []);

  // Keyboard shortcuts.
  useEffect(() => {
    // Space always plays: it must not also click the button that has focus (on key up).
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === ' ' && !ignoreKey(e) && editor.state.doc) e.preventDefault();
    };
    const onKey = (e: KeyboardEvent) => {
      // Controls that use the key themselves (EQ handles, choices) come first.
      if (e.defaultPrevented || ignoreKey(e)) return;
      const s = editor.state;
      if (!s.doc) return;
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key;
      const lower = k.toLowerCase();
      const second = s.doc.sampleRate;
      let handled = true;
      if (k === ' ' && !mod) editor.togglePlay();
      else if (k === 'Escape') {
        if (s.playing) editor.stop();
        else if (s.selection) editor.select(null);
        else handled = false;
      } else if (mod && lower === 'z') e.shiftKey ? editor.redo() : editor.undo();
      else if (mod && lower === 'y') editor.redo();
      else if (mod && lower === 'a') editor.selectAll();
      else if (mod && lower === 'x') editor.cut();
      else if (mod && lower === 'c') editor.copy();
      else if (mod && lower === 'v') void editor.paste();
      else if (mod && lower === 's') setExporting(true);
      else if (mod) handled = false;
      else if (k === 'Delete' || k === 'Backspace') editor.deleteSelection();
      else if (k === 'Home') e.shiftKey ? editor.select({ start: 0, end: s.selection?.end ?? s.cursor }) : editor.setCursor(0);
      else if (k === 'End') e.shiftKey ? editor.select({ start: s.selection?.start ?? s.cursor, end: s.doc.length }) : editor.setCursor(s.doc.length);
      else if (k === 'ArrowLeft' || k === 'ArrowRight') {
        const step = (k === 'ArrowLeft' ? -1 : 1) * (e.altKey ? 0.1 : 1) * second;
        if (e.shiftKey) {
          const sel = s.selection ?? { start: s.cursor, end: s.cursor };
          // Move the edge on the side of the arrow.
          editor.select(k === 'ArrowLeft' ? { start: sel.start + step, end: sel.end } : { start: sel.start, end: sel.end + step });
        } else {
          const from = s.playing ? editor.position() : (s.selection?.start ?? s.cursor);
          editor.setCursor(from + step);
          editor.reveal(editor.state.cursor);
        }
      } else if (lower === 't') editor.trim();
      else if (lower === 'i') editor.markEdge('start');
      else if (lower === 'o') editor.markEdge('end');
      else if (lower === 'l') editor.toggleLoop();
      else if (lower === 'z') editor.zoomToSelection();
      else if (k === '0') editor.zoomFit();
      else if (k === '+' || k === '=') editor.zoom(1.6);
      else if (k === '-' || k === '_') editor.zoom(1 / 1.6);
      else if (lower === 'r') setRecording(true);
      else if (lower === 's') editor.cycleView();
      else if (k === '?') setHelp(true);
      else handled = false;
      if (handled) e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, []);

  // Stop a preview when its panel closes.
  useEffect(() => {
    if (!active) editor.stopPreview();
  }, [active]);

  return (
    <div className="ae-editor">
      <div className="ae-main">
        <div className="ae-stage fl-panel">
          <FileBar onExport={() => setExporting(true)} onOpen={() => void openFiles()} onClose={() => (editor.state.dirty ? setConfirmClose(true) : editor.close())} />
          <Toolbar onRecord={() => setRecording(true)} onAdd={() => void addFiles()} onHelp={() => setHelp(true)} />
          <div className="ae-view">
            <Overview />
            <div className={`ae-lanes${channels === 2 ? ' is-stereo' : ''}`}>
              <Waveform height={mode === 'both' ? Math.min(720, Math.round(height * 1.4)) : height} />
              <ViewControls />
            </div>
            <BusyOverlay />
          </div>
          <Transport />
        </div>
        <p className="ae-tips fl-hint">Drag to select · Space to play · Scroll to zoom, Shift+scroll to move · Press ? for all shortcuts</p>
      </div>
      <EffectsPanel active={active} setActive={setActive} />
      <ExportDialog open={exporting} onClose={() => setExporting(false)} />
      <RecordDialog open={recording} onClose={() => setRecording(false)} />
      <DropDialog files={dropped} onClose={() => setDropped(null)} />
      <Dialog
        open={confirmClose}
        onClose={() => setConfirmClose(false)}
        title="Close without saving?"
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmClose(false)}>
              Keep editing
            </Button>
            <Button
              variant="secondary"
              icon={<Download />}
              onClick={() => {
                setConfirmClose(false);
                setExporting(true);
              }}
            >
              Save first
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                setConfirmClose(false);
                editor.close();
              }}
            >
              Discard and close
            </Button>
          </>
        }
      >
        <p>Your changes to “{fileName}” haven’t been saved. Closing throws them away.</p>
      </Dialog>
      <Dialog open={help} onClose={() => setHelp(false)} title="Keyboard shortcuts">
        <table className="ae-keys">
          <tbody>
            {SHORTCUTS.map(([k, what]) => (
              <tr key={k}>
                <td>
                  <Kbd>{k}</Kbd>
                </td>
                <td>{what}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Dialog>
    </div>
  );
}

import { engine } from '../playback/engine';
import {
  addMarker,
  addTextClip,
  clearRange,
  copySelection,
  cutSelection,
  deleteSelection,
  duplicateSelection,
  importFiles,
  jumpEditPoint,
  nudgeSelection,
  paste,
  selectAll,
  setRangePoint,
  splitAtPlayhead,
  trimToPlayhead,
  zoomBy,
  zoomToFit,
} from '../state/actions';
import { useEditor, usePlayhead } from '../state/store';

export interface ShortcutInfo {
  keys: string[];
  label: string;
  group: 'Playback' | 'Editing' | 'Timeline' | 'General';
}

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
export const MOD = isMac ? '⌘' : 'Ctrl';

export const SHORTCUTS: ShortcutInfo[] = [
  { keys: ['Space'], label: 'Play / pause', group: 'Playback' },
  { keys: ['←', '→'], label: 'Previous / next frame', group: 'Playback' },
  { keys: ['Shift', '← →'], label: 'Jump 1 second', group: 'Playback' },
  { keys: ['J', 'L'], label: 'Back / forward 2 seconds', group: 'Playback' },
  { keys: ['↑', '↓'], label: 'Previous / next cut or marker', group: 'Playback' },
  { keys: ['Home', 'End'], label: 'Go to start / end', group: 'Playback' },
  { keys: ['F'], label: 'Fullscreen preview', group: 'Playback' },
  { keys: ['S'], label: 'Split at playhead', group: 'Editing' },
  { keys: ['Q'], label: 'Trim start to playhead (ripple)', group: 'Editing' },
  { keys: ['W'], label: 'Trim end to playhead (ripple)', group: 'Editing' },
  { keys: ['Del'], label: 'Delete selected', group: 'Editing' },
  { keys: ['Shift', 'Del'], label: 'Delete and close gap', group: 'Editing' },
  { keys: [MOD, 'D'], label: 'Duplicate', group: 'Editing' },
  { keys: [MOD, 'C / X / V'], label: 'Copy / cut / paste', group: 'Editing' },
  { keys: [',', '.'], label: 'Nudge selection by a frame', group: 'Editing' },
  { keys: ['T'], label: 'Add text', group: 'Editing' },
  { keys: [MOD, 'Z'], label: 'Undo', group: 'General' },
  { keys: [MOD, 'Shift', 'Z'], label: 'Redo', group: 'General' },
  { keys: [MOD, 'A'], label: 'Select all clips', group: 'General' },
  { keys: [MOD, 'E'], label: 'Export', group: 'General' },
  { keys: ['?'], label: 'Show shortcuts', group: 'General' },
  { keys: ['Esc'], label: 'Deselect', group: 'General' },
  { keys: ['I', 'O'], label: 'Set in / out point', group: 'Timeline' },
  { keys: ['Alt', 'X'], label: 'Clear in/out range', group: 'Timeline' },
  { keys: ['M'], label: 'Add marker', group: 'Timeline' },
  { keys: ['N'], label: 'Toggle snapping', group: 'Timeline' },
  { keys: ['+', '−'], label: 'Zoom in / out', group: 'Timeline' },
  { keys: ['Shift', 'Z'], label: 'Zoom to fit', group: 'Timeline' },
  { keys: [MOD, 'Scroll'], label: 'Zoom at cursor', group: 'Timeline' },
  { keys: ['Alt', 'drag'], label: 'Disable snapping while dragging', group: 'Timeline' },
];

function isTyping(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  if (!t) return false;
  const tag = t.tagName;
  if (tag === 'TEXTAREA' || t.isContentEditable) return true;
  if (tag === 'INPUT') {
    const type = (t as HTMLInputElement).type;
    return !['range', 'checkbox', 'radio', 'button', 'color'].includes(type);
  }
  return tag === 'SELECT';
}

export function installShortcuts(): () => void {
  const onKey = (e: KeyboardEvent) => {
    if (isTyping(e)) return;
    const st = useEditor.getState();
    if (st.exportOpen || st.projectsOpen) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key;
    const lower = k.length === 1 ? k.toLowerCase() : k;
    let handled = true;
    if (mod) {
      switch (lower) {
        case 'z':
          if (e.shiftKey) st.redo();
          else st.undo();
          break;
        case 'y':
          st.redo();
          break;
        case 'c':
          copySelection();
          break;
        case 'x':
          cutSelection();
          break;
        case 'v':
          handled = false; // handled by the paste event (supports files too)
          break;
        case 'd':
          duplicateSelection();
          break;
        case 'a':
          selectAll();
          break;
        case 'b':
          splitAtPlayhead();
          break;
        case 'e':
          st.set({ exportOpen: true });
          break;
        case 's':
          st.toast('success', 'Your project is saved automatically in this browser.', 2200);
          break;
        default:
          handled = false;
      }
    } else {
      const t = usePlayhead.getState().time;
      const fps = st.project.fps || 30;
      switch (lower) {
        case ' ':
        case 'k':
          engine.toggle();
          break;
        case 'ArrowLeft':
          if (e.shiftKey) engine.seek(t - 1);
          else engine.stepFrames(-1);
          break;
        case 'ArrowRight':
          if (e.shiftKey) engine.seek(t + 1);
          else engine.stepFrames(1);
          break;
        case 'j':
          engine.seek(t - 2);
          break;
        case 'l':
          engine.seek(t + 2);
          break;
        case 'ArrowUp':
          jumpEditPoint(-1);
          break;
        case 'ArrowDown':
          jumpEditPoint(1);
          break;
        case 'Home':
          engine.seek(0);
          break;
        case 'End':
          engine.seek(Infinity);
          break;
        case 's':
          splitAtPlayhead();
          break;
        case 'q':
          trimToPlayhead('start');
          break;
        case 'w':
          trimToPlayhead('end');
          break;
        case 'Delete':
        case 'Backspace':
          deleteSelection(e.shiftKey);
          break;
        case 'i':
          setRangePoint('in');
          break;
        case 'o':
          setRangePoint('out');
          break;
        case 'x':
          if (e.altKey) clearRange();
          else handled = false;
          break;
        case 'm':
          addMarker();
          break;
        case 't':
          addTextClip();
          break;
        case 'n':
          st.set({ snapping: !st.snapping });
          break;
        case '+':
        case '=':
          zoomBy(1.5);
          break;
        case '-':
        case '_':
          zoomBy(1 / 1.5);
          break;
        case 'z':
          if (e.shiftKey) zoomToFit();
          else handled = false;
          break;
        case ',':
        case '<':
          nudgeSelection(e.shiftKey ? -10 : -1);
          break;
        case '.':
        case '>':
          nudgeSelection(e.shiftKey ? 10 : 1);
          break;
        case 'f': {
          const stage = document.querySelector('.preview-stage') as HTMLElement | null;
          if (document.fullscreenElement) void document.exitFullscreen();
          else void stage?.requestFullscreen?.();
          break;
        }
        case '?':
          st.set({ shortcutsOpen: !st.shortcutsOpen });
          break;
        case 'Escape':
          if (st.shortcutsOpen) st.set({ shortcutsOpen: false });
          else st.setSelection([]);
          break;
        default:
          handled = false;
      }
      void fps;
    }
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  const onPaste = (e: ClipboardEvent) => {
    if (isTyping(e as unknown as KeyboardEvent)) return;
    const files = e.clipboardData?.files;
    if (files && files.length) {
      e.preventDefault();
      void importFiles(files);
      return;
    }
    paste();
  };

  window.addEventListener('keydown', onKey);
  window.addEventListener('paste', onPaste);
  return () => {
    window.removeEventListener('keydown', onKey);
    window.removeEventListener('paste', onPaste);
  };
}

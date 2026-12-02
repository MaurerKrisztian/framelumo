import { useCallback, useEffect, useState } from 'react';
import { AudioWaveform, Headphones, Lock, Mic, Scissors, Sparkles, Timer } from 'lucide-react';
import { AppShell, BrowserSupport, Button, DropOverlay, DropZone, ProgressBar, Toaster, toast, useBeforeUnload, useFileDrop, useIncomingFiles, useWebMcpTools, type LibraryImport } from '@framelumo/ui';
import { filterMedia } from '@framelumo/media/tools';
import { pageTitle } from '@framelumo/media/site';
import { MEDIA_TYPES, READABLE_TEXT } from './accept';
import { editor, useEditor } from './store';
import { Editor } from './ui/Editor';
import { RecordDialog } from './ui/RecordDialog';

const ACCENT: [string, string] = ['#60a5fa', '#f472b6'];

/** The tools for AI agents (WebMCP), loaded only in browsers that support it. */
const loadAgentTools = () => import('./webmcp');

export function App() {
  const hasDoc = useEditor((s) => !!s.doc);
  const busy = useEditor((s) => s.busy);
  const dirty = useEditor((s) => s.dirty);
  const name = useEditor((s) => s.file?.base ?? null);
  const [dropped, setDropped] = useState<File[] | null>(null);
  const [recording, setRecording] = useState(false);

  const onFiles = useCallback((files: File[]) => {
    const media = filterMedia(files, ['audio', 'video']);
    if (!media.length) {
      toast(`${files[0]?.name ?? 'That'} isn’t audio or video.`, { tone: 'error' });
      return;
    }
    if (editor.state.doc) setDropped(media);
    else void editor.open(media);
  }, []);

  const library: LibraryImport = { accept: ['audio', 'video'], onFiles, multiple: true };
  const dragging = useFileDrop(onFiles, { accept: MEDIA_TYPES, multiple: true, disabled: !!busy }, (bad) => toast(`${bad[0].name} isn’t audio or video.`, { tone: 'error' }));
  useIncomingFiles((r) => onFiles(r.files));
  useBeforeUnload(dirty, 'Your changes haven’t been saved.');
  useWebMcpTools(loadAgentTools, (m) => m.audioEditorTools(editor));

  useEffect(() => {
    document.documentElement.classList.toggle('ae-wide', hasDoc);
  }, [hasDoc]);

  useEffect(() => {
    const base = 'Audio Editor · Framelumo';
    document.title = name ? `${dirty ? '• ' : ''}${name} · ${base}` : pageTitle;
  }, [name, dirty]);

  return (
    <AppShell title="Audio Editor" icon="./favicon.svg" accent={ACCENT} tool="audio-editor" library={busy ? undefined : library}>
      <DropOverlay visible={dragging} label={hasDoc ? 'Drop to add' : 'Drop to open'} />
      <BrowserSupport required={['audio-decode']} optional={['storage']} />
      {hasDoc ? (
        <Editor dropped={dropped} setDropped={setDropped} />
      ) : (
        <Landing onFiles={onFiles} dragging={dragging} library={library} onRecord={() => setRecording(true)} />
      )}
      {!hasDoc && <RecordDialog open={recording} onClose={() => setRecording(false)} />}
      <Toaster />
    </AppShell>
  );
}

function Landing({ onFiles, dragging, library, onRecord }: { onFiles: (f: File[]) => void; dragging: boolean; library: LibraryImport; onRecord: () => void }) {
  const busy = useEditor((s) => s.busy);
  return (
    <div className="ae-landing">
      <div className="fl-hero">
        <h2>
          Edit audio in seconds, <span className="fl-grad">hear every change</span>
        </h2>
        <p>Cut, trim, fade and join, record your voice, and shape the sound with effects you hear live while you tweak them. Right in your browser, nothing uploaded.</p>
      </div>
      {busy ? (
        <div className="ae-opening fl-panel fl-panel-pad" role="status">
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
      ) : (
        <DropZone
          onFiles={onFiles}
          accept={MEDIA_TYPES}
          multiple
          active={dragging}
          title="Drop audio here"
          hint="or click to choose · drop several files to join them"
          formats={`Opens ${READABLE_TEXT}`}
          buttonLabel="Choose audio"
          icon={<AudioWaveform />}
          library={library}
          tool="audio-editor"
        />
      )}
      <div className="ae-landing-or">
        <span>or</span>
        <Button variant="secondary" icon={<Mic />} onClick={onRecord} disabled={!!busy}>
          Record from your microphone
        </Button>
      </div>
      <ul className="fl-features">
        <li className="fl-feature">
          <Scissors aria-hidden="true" />
          <div>
            <h3>Cut, trim and join</h3>
            <p>Select with the mouse, delete the rest, add more files. Edits are instant even on hour-long recordings, and every step can be undone.</p>
          </div>
        </li>
        <li className="fl-feature">
          <Headphones aria-hidden="true" />
          <div>
            <h3>Hear effects as you tweak them</h3>
            <p>EQ, compressor, reverb, echo, filters and volume play live while you move the sliders. Apply when it sounds right.</p>
          </div>
        </li>
        <li className="fl-feature">
          <Sparkles aria-hidden="true" />
          <div>
            <h3>Clean up voices</h3>
            <p>AI noise reduction, hum removal, loudness to −16 LUFS and shorter pauses, for podcasts, lectures and voice notes.</p>
          </div>
        </li>
        <li className="fl-feature">
          <Timer aria-hidden="true" />
          <div>
            <h3>Speed, pitch and fades</h3>
            <p>Faster or slower without the chipmunk voice, higher or lower without changing the speed, smooth fade-ins and fade-outs.</p>
          </div>
        </li>
        <li className="fl-feature">
          <Mic aria-hidden="true" />
          <div>
            <h3>Record anywhere</h3>
            <p>Record a voice-over straight into the file at full quality, and save as MP3, WAV, M4A, OGG or FLAC with its title and cover kept.</p>
          </div>
        </li>
        <li className="fl-feature">
          <Lock aria-hidden="true" />
          <div>
            <h3>Private</h3>
            <p>Everything runs on your device. Your audio is never uploaded, and the editor works offline once it has loaded.</p>
          </div>
        </li>
      </ul>
    </div>
  );
}

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Captions, FileVideo, Globe, Languages, Lock, PencilLine, X } from 'lucide-react';
import {
  AppShell,
  Button,
  Dialog,
  DropOverlay,
  DropZone,
  Field,
  Notice,
  ProgressBar,
  Segmented,
  Toaster,
  toast,
  useBeforeUnload,
  useFileDrop,
  useIncomingFiles,
  usePersistentState,
  useWebMcpTools,
  type LibraryImport,
} from '@framelumo/ui';
import { extensionOf, formatBytes, formatDuration, MEDIA_ACCEPT, READABLE_FORMATS_TEXT } from '@framelumo/media';
import { pageTitle } from '@framelumo/media/site';
import { captionAt, isModelSize } from '@framelumo/whisper';
import { Player, type PlayerApi } from './components/Player';
import { GeneratePanel } from './components/GeneratePanel';
import { CaptionList } from './components/CaptionList';
import { ExportPanel } from './components/ExportPanel';
import { DEFAULT_LOOK, STYLES, type CaptionLook, type CaptionPosition, type CaptionSize, type CaptionStyleId } from '@framelumo/whisper';
import { cancel, closeFile, generate, getState, importSubtitleFile, loadFile, redo, undo, useStore, type GenerateOptions } from './store';

/** The tools for AI agents (WebMCP), loaded only in browsers that support it. */
const loadAgentTools = () => import('./webmcp');

const ACCENT: [string, string] = ['#facc15', '#fb923c'];
const SUBTITLE_EXT = ['srt', 'vtt'];
const ACCEPT = `${MEDIA_ACCEPT},.srt,.vtt`;

const DEFAULT_OPTIONS: GenerateOptions = { language: null, task: 'transcribe', model: 'base', length: 'normal' };

export function App() {
  const state = useStore();
  const { file, info, cues, busy, progress, error, loading, origin } = state;
  const [opts, setOpts] = usePersistentState<GenerateOptions>('framelumo.subtitles.options', DEFAULT_OPTIONS);
  const [look, setLook] = usePersistentState<CaptionLook>('framelumo.subtitles.look', DEFAULT_LOOK);
  const options = useMemo(() => ({ ...DEFAULT_OPTIONS, ...opts, model: isModelSize(opts.model) ? opts.model : 'base' }), [opts]);
  const player = useRef<PlayerApi>(null);
  const [time, setTime] = useState(0);
  const [regenerate, setRegenerate] = useState(false);

  const openFiles = useCallback(async (files: File[]) => {
    const subs = files.find((f) => SUBTITLE_EXT.includes(extensionOf(f.name)));
    const media = files.find((f) => !SUBTITLE_EXT.includes(extensionOf(f.name)));
    if (media) {
      const restored = await loadFile(media);
      if (restored) toast('Your earlier edits of this file were restored.', { tone: 'success' });
    }
    if (subs) {
      if (!getState().file) {
        toast('Add the video or audio file first, then the subtitles.', { tone: 'error' });
        return;
      }
      try {
        const n = await importSubtitleFile(subs);
        toast(`Imported ${n} captions from ${subs.name}`, { tone: 'success' });
      } catch (e) {
        toast((e as Error).message, { tone: 'error' });
      }
    }
  }, []);

  const library: LibraryImport = { accept: ['video', 'audio'], onFiles: (f) => void openFiles(f) };
  const dragging = useFileDrop((f) => void openFiles(f), { accept: ACCEPT, disabled: !!busy }, (bad) =>
    toast(`${bad[0].name} isn't a video, audio or subtitle file.`, { tone: 'error' }),
  );

  // A file sent from another tool (e.g. the screen recorder's "Add subtitles"), shared from another
  // app or opened with the installed app.
  useIncomingFiles((r) => void openFiles(r.files));
  useWebMcpTools(loadAgentTools, (m) => m.subtitleTools({ openFiles, options, setOptions: setOpts, look }));

  // Keyboard: Space plays/pauses, Ctrl+Z / Ctrl+Shift+Z undo and redo (outside text fields).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement | null)?.closest('input, textarea, select, [contenteditable="true"]');
      if (typing) return;
      if (e.key === ' ' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        player.current?.togglePlay();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useBeforeUnload(!!busy, 'Subtitles are still being generated.');
  useEffect(() => {
    document.title = busy && progress?.value != null ? `${Math.round(progress.value * 100)}% · Subtitle Generator` : pageTitle;
  }, [busy, progress?.value]);

  const activeIndex = useMemo(() => captionAt(cues, time), [cues, time]);
  const seek = useCallback((t: number, play?: boolean) => player.current?.seek(t, play), []);
  const currentTime = useCallback(() => player.current?.time() ?? 0, []);
  const start = () => {
    setRegenerate(false);
    void generate(options);
  };

  if (!file) {
    return (
      <AppShell title="Subtitle Generator" icon="./favicon.svg" accent={ACCENT} tool="subtitle-generator" library={library}>
        <DropOverlay visible={dragging} label="Drop to make subtitles" />
        <Landing onFiles={(f) => void openFiles(f)} dragging={dragging} library={library} />
        <Toaster />
      </AppShell>
    );
  }

  return (
    <AppShell
      title="Subtitle Generator"
      icon="./favicon.svg"
      accent={ACCENT}
      tool="subtitle-generator"
      library={library}
      actions={
        <Button size="sm" variant="ghost" icon={<X />} onClick={closeFile} disabled={!!busy}>
          Close file
        </Button>
      }
    >
      <DropOverlay visible={dragging} label="Drop a video, audio or .srt file" />
      <div className="sg-file">
        <FileVideo aria-hidden="true" />
        <strong title={file.name}>{file.name}</strong>
        {info && (
          <span className="fl-dim">
            {formatDuration(info.duration)} · {formatBytes(info.size)}
          </span>
        )}
      </div>

      {loading && <ProgressBar value={null} label="Reading file" />}
      {error && (
        <div style={{ marginBottom: 14 }}>
          <Notice tone="error">{error}</Notice>
        </div>
      )}

      {info && (
        <div className="sg-layout">
          <section className="sg-left" aria-label="Preview">
            <Player ref={player} file={file} info={info} cues={cues} look={look} onTime={setTime} />
            <LookControls look={look} onChange={setLook} disabled={!info.video} />
            {cues.length > 0 && !busy && <ExportPanel file={file} info={info} cues={cues} look={look} />}
          </section>

          <section className="sg-right fl-panel" aria-label="Subtitles">
            {busy && progress && (
              <div className="sg-progress" role="status">
                <div className="sg-progress-head">
                  <span>{progress.label}</span>
                  <Button size="sm" variant="ghost" onClick={cancel}>
                    Cancel
                  </Button>
                </div>
                <ProgressBar value={progress.value} label={progress.label} />
                {progress.detail && <div className="fl-faint fl-num">{progress.detail}</div>}
              </div>
            )}
            {!busy && !cues.length && <GeneratePanel options={options} onChange={setOpts} onGenerate={start} onImport={(f) => void openFiles([f])} />}
            {(cues.length > 0 || busy) && (
              <>
                {!busy && (
                  <div className="sg-origin">
                    <span className="fl-dim">
                      {origin === 'import' ? 'Imported subtitles' : origin === 'restored' ? 'Restored from your last visit' : 'Click a caption to edit it'}
                    </span>
                    <Button size="sm" variant="ghost" icon={<PencilLine />} onClick={() => setRegenerate(true)}>
                      Transcribe again
                    </Button>
                  </div>
                )}
                <CaptionList activeIndex={activeIndex} onSeek={seek} currentTime={currentTime} />
              </>
            )}
          </section>
        </div>
      )}

      {regenerate && (
        <Dialog open title="Transcribe again" onClose={() => setRegenerate(false)}>
          <p className="fl-dim" style={{ marginBottom: 14 }}>
            New subtitles replace the current ones. You can undo this.
          </p>
          <GeneratePanel options={options} onChange={setOpts} onGenerate={start} onImport={(f) => void openFiles([f]).then(() => setRegenerate(false))} />
        </Dialog>
      )}
      <Toaster />
    </AppShell>
  );
}

function LookControls({ look, onChange, disabled }: { look: CaptionLook; onChange: (l: CaptionLook) => void; disabled: boolean }) {
  if (disabled) return null;
  const style = STYLES.find((s) => s.id === look.style) ?? STYLES[0];
  return (
    <div className="sg-look">
      <Field label="Caption style" hint={style.hint}>
        <Segmented<CaptionStyleId> label="Caption style" options={STYLES.map((s) => ({ value: s.id, label: s.name }))} value={look.style} onChange={(v) => onChange({ ...look, style: v })} />
      </Field>
      <div className="sg-look-row">
        <Field label="Size">
          <Segmented<CaptionSize>
            label="Caption size"
            options={[
              { value: 'small', label: 'S' },
              { value: 'medium', label: 'M' },
              { value: 'large', label: 'L' },
            ]}
            value={look.size}
            onChange={(v) => onChange({ ...look, size: v })}
          />
        </Field>
        <Field label="Position">
          <Segmented<CaptionPosition>
            label="Caption position"
            options={[
              { value: 'bottom', label: 'Bottom' },
              { value: 'middle', label: 'Middle' },
              { value: 'top', label: 'Top' },
            ]}
            value={look.position}
            onChange={(v) => onChange({ ...look, position: v })}
          />
        </Field>
      </div>
    </div>
  );
}

function Landing({ onFiles, dragging, library }: { onFiles: (f: File[]) => void; dragging: boolean; library: LibraryImport }) {
  return (
    <div className="sg-landing">
      <div className="fl-hero">
        <h2>
          Subtitles in minutes, <span className="fl-grad">made on your device</span>
        </h2>
        <p>AI speech recognition (Whisper) turns your video or podcast into accurate, editable captions. Download SRT or burn them right into the video.</p>
      </div>
      <DropZone
        onFiles={onFiles}
        accept={ACCEPT}
        multiple
        active={dragging}
        title="Drop a video or audio file"
        hint="or click to choose one. Add an .srt too to edit existing subtitles"
        formats={`Reads ${READABLE_FORMATS_TEXT}`}
        buttonLabel="Choose a file"
        library={library}
        tool="subtitle-generator"
        icon={<Captions />}
      />
      <ul className="fl-features">
        <li className="fl-feature">
          <Lock aria-hidden="true" />
          <div>
            <h3>Private by design</h3>
            <p>The AI model runs in your browser. Your recording never leaves your computer.</p>
          </div>
        </li>
        <li className="fl-feature">
          <Globe aria-hidden="true" />
          <div>
            <h3>30+ languages</h3>
            <p>Detects the language automatically. Word-level timing for well-paced captions.</p>
          </div>
        </li>
        <li className="fl-feature">
          <Languages aria-hidden="true" />
          <div>
            <h3>Translate to English</h3>
            <p>Make English subtitles for videos in other languages in the same step.</p>
          </div>
        </li>
        <li className="fl-feature">
          <PencilLine aria-hidden="true" />
          <div>
            <h3>Edit with a live preview</h3>
            <p>Fix words, timing and line breaks; find and replace; undo anything. Edits are saved automatically.</p>
          </div>
        </li>
      </ul>
    </div>
  );
}

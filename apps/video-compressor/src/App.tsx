import { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, FilePlus2, Gauge, Layers, Lock, Scissors, Trash2, Zap } from 'lucide-react';
import { AppShell, BrowserSupport, Button, Choices, DropOverlay, DropZone, ProgressBar, Toaster, pickFiles, toast, useBeforeUnload, useFileDrop, useIncomingFiles, usePersistentState, useWebMcpTools, type LibraryImport } from '@framelumo/ui';
import { downloadFiles, filterMedia, formatBytes, MEDIA_ACCEPT, READABLE_FORMATS_TEXT } from '@framelumo/media';
import { pageTitle } from '@framelumo/media/site';
import { GOALS, SettingsPanel } from './components/SettingsPanel';
import { JobCard } from './components/JobCard';
import { TrimDialog } from './components/TrimDialog';
import { PreviewDialog } from './components/PreviewDialog';
import { addFiles, cancelAll, clearJobs, pendingJobs, runQueue, setTrim, useJobsState, type Job } from './jobs';
import { DEFAULT_SETTINGS, sanitizeSettings, sizeLimitLabel, type Goal, type Settings } from './settings';

/** The tools for AI agents (WebMCP), loaded only in browsers that support it. */
const loadAgentTools = () => import('./webmcp');

const ACCENT: [string, string] = ['#22d3ee', '#34d399'];

const ACTION_LABEL: Record<Goal, string> = {
  size: 'Compress',
  shrink: 'Compress',
  convert: 'Convert',
  gif: 'Make GIF',
  audio: 'Extract audio',
};

export function App() {
  const [stored, setStored] = usePersistentState<Settings>('framelumo.compressor.settings', DEFAULT_SETTINGS);
  const settings = useMemo(() => sanitizeSettings(stored), [stored]);
  const { jobs, running } = useJobsState();
  const [trimJob, setTrimJob] = useState<string | null>(null);
  const [previewJob, setPreviewJob] = useState<string | null>(null);

  const onFiles = useCallback((files: File[]) => addFiles(files), []);
  const library: LibraryImport = { accept: ['video', 'audio'], onFiles, multiple: true };
  const dragging = useFileDrop(onFiles, { accept: MEDIA_ACCEPT }, (bad) =>
    toast(`${bad.length === 1 ? `"${bad[0].name}" isn't` : `${bad.length} files aren't`} video or audio. Supported: ${READABLE_FORMATS_TEXT}.`, { tone: 'error' }),
  );

  // Files sent from another tool ("Compress for Discord" in the screen recorder, …), shared from
  // another app or opened with the installed app.
  useIncomingFiles((r) => {
    const files = filterMedia(r.files, ['video', 'audio']);
    if (!files.length) return;
    if (r.intent === 'discord') setStored((s) => ({ ...sanitizeSettings(s), goal: 'size', sizePreset: 'discord' }));
    addFiles(files);
    toast(files.length === 1 ? `Added ${files[0].name}` : `Added ${files.length} files`, { tone: 'success' });
  });

  useBeforeUnload(running, 'Files are still being processed.');
  useWebMcpTools(loadAgentTools, (m) => m.compressorTools({ settings, setSettings: setStored }));

  const pending = pendingJobs(settings);
  const done = jobs.filter((j) => j.status === 'done' && j.result);
  const active = jobs.find((j) => j.status === 'running');
  const totalSize = jobs.reduce((n, j) => n + j.file.size, 0);
  const queuedCount = jobs.filter((j) => j.status === 'queued' || j.status === 'running').length;

  // Progress in the tab title, handy when the tab is in the background.
  useEffect(() => {
    const base = 'Video Compressor & Converter · Framelumo';
    if (active) document.title = `${Math.round(active.progress * 100)}% · ${active.file.name}`;
    else if (done.length && !running) document.title = `✓ Done · ${base}`;
    else document.title = pageTitle;
  }, [active, active?.progress, done.length, running]);

  const start = () => void runQueue(settings);
  const startLabel = `${ACTION_LABEL[settings.goal]}${pending.length > 1 ? ` ${pending.length} files` : ''}`;
  const trimming = jobs.find((j) => j.id === trimJob);
  const previewing = jobs.find((j) => j.id === previewJob && j.result);

  const chooseGoal = async (goal: Goal) => {
    setStored({ ...settings, goal });
    const files = await pickFiles(MEDIA_ACCEPT);
    if (files.length) addFiles(files);
  };

  return (
    <AppShell title="Video Compressor & Converter" icon="./favicon.svg" accent={ACCENT} tool="video-compressor" library={library}>
      <DropOverlay visible={dragging} label="Drop to add videos" />
      <BrowserSupport required={['video-encode']} optional={['storage']} />

      {jobs.length === 0 ? (
        <Landing onFiles={onFiles} dragging={dragging} onGoal={chooseGoal} settings={settings} library={library} />
      ) : (
        <div className="vc-layout">
          <section className="vc-queue" aria-label="Files">
            <div className="vc-queue-head">
              <div>
                <strong>
                  {jobs.length} file{jobs.length === 1 ? '' : 's'}
                </strong>
                <span className="fl-dim"> · {formatBytes(totalSize)}</span>
              </div>
              <div className="fl-btn-row">
                <Button size="sm" variant="secondary" icon={<FilePlus2 />} onClick={async () => onFiles(await pickFiles(MEDIA_ACCEPT))}>
                  Add files
                </Button>
                <Button size="sm" variant="ghost" icon={<Trash2 />} onClick={clearJobs} disabled={running}>
                  Clear
                </Button>
              </div>
            </div>
            <ul className="vc-jobs">
              {jobs.map((job) => (
                <JobCard key={job.id} job={job} settings={settings} onTrim={(j: Job) => setTrimJob(j.id)} onPreview={(j: Job) => setPreviewJob(j.id)} />
              ))}
            </ul>
          </section>

          <aside className="vc-side">
            <div className="fl-panel fl-panel-pad">
              <SettingsPanel settings={settings} onChange={setStored} disabled={running} />
              <div className="vc-start">
                {running ? (
                  <>
                    <ProgressBar value={active ? active.progress : null} label="Overall progress" />
                    <div className="vc-start-status">
                      <span className="fl-dim">
                        {queuedCount} left{active ? ` · ${active.file.name}` : ''}
                      </span>
                      <Button size="sm" variant="ghost" onClick={cancelAll}>
                        Cancel all
                      </Button>
                    </div>
                  </>
                ) : (
                  <Button variant="primary" size="lg" block icon={<Zap />} disabled={!pending.length} onClick={start}>
                    {startLabel}
                  </Button>
                )}
                {!running && settings.goal === 'size' && <p className="fl-hint vc-center">Each file will be {sizeLimitLabel(settings)} or smaller.</p>}
                {done.length > 1 && !running && (
                  <Button variant="secondary" block icon={<Download />} onClick={() => void downloadFiles(done.map((j) => ({ blob: j.result!.file, name: j.result!.file.name })))}>
                    Download all ({done.length})
                  </Button>
                )}
              </div>
            </div>
          </aside>
        </div>
      )}

      {trimming && trimming.info && (
        <TrimDialog
          job={trimming}
          settings={settings}
          onClose={() => setTrimJob(null)}
          onSave={(t) => {
            setTrim(trimming.id, t);
            setTrimJob(null);
          }}
        />
      )}
      {previewing && <PreviewDialog job={previewing} onClose={() => setPreviewJob(null)} />}
      <Toaster />
    </AppShell>
  );
}

function Landing({ onFiles, dragging, onGoal, settings, library }: { onFiles: (f: File[]) => void; dragging: boolean; onGoal: (g: Goal) => void; settings: Settings; library: LibraryImport }) {
  return (
    <div className="vc-landing">
      <div className="fl-hero">
        <h2>
          Compress & convert videos, <span className="fl-grad">right in your browser</span>
        </h2>
        <p>Shrink a clip under Discord’s 20 MB limit, convert MOV to MP4, make a GIF or grab the MP3. Fast, free, and nothing is uploaded.</p>
      </div>
      <DropZone onFiles={onFiles} accept={MEDIA_ACCEPT} active={dragging} title="Drop videos here" hint="or click to choose files. Add as many as you like" formats={`Reads ${READABLE_FORMATS_TEXT}`} buttonLabel="Choose videos" library={library} tool="video-compressor" />
      <div className="vc-landing-goals">
        <div className="fl-section-title vc-center">Or start with what you need</div>
        <Choices label="Start with a goal" options={GOALS} value={settings.goal} onChange={onGoal} columns={150} />
      </div>
      <ul className="fl-features">
        <li className="fl-feature">
          <Gauge aria-hidden="true" />
          <div>
            <h3>Hits the size, every time</h3>
            <p>Pick a limit and get a file that fits. If an encode overshoots, it is redone smaller automatically.</p>
          </div>
        </li>
        <li className="fl-feature">
          <Zap aria-hidden="true" />
          <div>
            <h3>Hardware fast</h3>
            <p>Uses your GPU’s video encoder. Format changes that don’t need re-encoding finish in seconds.</p>
          </div>
        </li>
        <li className="fl-feature">
          <Scissors aria-hidden="true" />
          <div>
            <h3>Trim before you shrink</h3>
            <p>Keep just the best part: shorter clips look much better at the same size.</p>
          </div>
        </li>
        <li className="fl-feature">
          <Layers aria-hidden="true" />
          <div>
            <h3>Batch and big files</h3>
            <p>Queue many files. Multi-gigabyte videos are streamed from and to disk, not loaded into memory.</p>
          </div>
        </li>
        <li className="fl-feature">
          <Lock aria-hidden="true" />
          <div>
            <h3>Private</h3>
            <p>Your videos never leave your device. No account, no watermark, works offline.</p>
          </div>
        </li>
      </ul>
    </div>
  );
}

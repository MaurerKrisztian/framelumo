import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { Activity, Crop, Footprints, Lock, ScanSearch, Sparkles } from 'lucide-react';
import { Button, Field, Notice, ProgressBar, Range, Segmented, usePersistentState, useWebMcpTools } from '@framelumo/ui';
import { isAbortError, probe, type MediaInfo } from '@framelumo/media';
import { analyzeMotion, lostShare } from '../stabilize/analyze';
import { DEFAULT_SETTINGS, MAX_ZOOM_LIMIT, planStabilization, smoothingSeconds, type Analysis, type Camera, type Edges, type Plan, type Settings } from '../stabilize/path';
import { renderStabilized } from '../stabilize/render';
import { Preview } from '../stabilize/Preview';
import { PathChart } from '../stabilize/PathChart';
import { FileHeader, FilePicker, HeroText, JobError, JobProgress, ResultPanel, ToolPage, useJob, useMediaFile } from '../shared/ToolPage';

/** The tool for AI agents (WebMCP), loaded only in browsers that support it. */
const loadAgent = () => import('../shared/agent');

const MIN_ZOOM = 0.02;

function sanitize(p: Partial<Settings>): Settings {
  const d = DEFAULT_SETTINGS;
  const num = (v: unknown, lo: number, hi: number, fallback: number) => (typeof v === 'number' && v >= lo && v <= hi ? v : fallback);
  return {
    camera: p.camera === 'locked' || p.camera === 'smooth' ? p.camera : d.camera,
    strength: num(p.strength, 0, 1, d.strength),
    edges: p.edges === 'fill' || p.edges === 'crop' ? p.edges : d.edges,
    maxZoom: num(p.maxZoom, MIN_ZOOM, MAX_ZOOM_LIMIT, d.maxZoom),
  };
}

const percent = (v: number) => `${Math.round(v * 100)}%`;

function strengthName(s: number): string {
  if (s < 0.25) return 'Light';
  if (s < 0.55) return 'Medium';
  if (s < 0.8) return 'Strong';
  return 'Very strong';
}

/** How much of the shake is gone, 0..1 (null when there was hardly any to begin with). */
function reduction(plan: Plan, width: number): number | null {
  // Under a twentieth of a pixel of jolt per frame is a steady shot already.
  if (plan.shake.before * width < 0.05) return null;
  return Math.max(0, 1 - plan.shake.after / plan.shake.before);
}

/** Stabilizes a video with a plan made from its analysis. */
function stabilizeJob(file: File, info: MediaInfo, plan: Plan, r: { onProgress: (p: number) => void; signal: AbortSignal }): Promise<File> {
  return renderStabilized(file, info, plan, r);
}

export default function Stabilize() {
  const media = useMediaFile();
  const job = useJob();
  const [stored, setStored] = usePersistentState<Settings>('framelumo.stabilize.prefs', DEFAULT_SETTINGS);
  const settings = useMemo(() => sanitize(stored), [stored]);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [took, setTook] = useState<number | null>(null);
  const controller = useRef<AbortController | null>(null);
  const pending = useRef<{ file: File; promise: Promise<Analysis | null> } | null>(null);
  const video = useRef<HTMLVideoElement>(null);
  const { file, info } = media;

  const set = (s: Partial<Settings>) => setStored(sanitize({ ...settings, ...s }));

  const analyze = (f: File, i: MediaInfo): Promise<Analysis | null> => {
    controller.current?.abort();
    const c = new AbortController();
    controller.current = c;
    setAnalysis(null);
    setAnalysisError(null);
    setTook(null);
    setProgress(0);
    const started = performance.now();
    const promise = (async () => {
      try {
        const an = await analyzeMotion(f, i, { signal: c.signal, onProgress: (p) => controller.current === c && setProgress(p) });
        if (controller.current !== c) return null;
        setAnalysis(an);
        setTook((performance.now() - started) / 1000);
        return an;
      } catch (e) {
        if (!isAbortError(e) && controller.current === c) setAnalysisError((e as Error).message);
        return null;
      } finally {
        if (controller.current === c) {
          controller.current = null;
          setProgress(null);
        }
      }
    })();
    pending.current = { file: f, promise };
    return promise;
  };

  // A new video is measured straight away; the settings then apply instantly.
  useEffect(() => {
    if (!file || !info?.video) return;
    if (!info.video.canDecode) {
      setAnalysisError('Your browser can’t decode this video. Try Chrome or Edge, or convert it to MP4 first.');
      return;
    }
    void analyze(file, info);
    return () => controller.current?.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file, info]);

  useEffect(() => job.clear(), [settings, file]);
  useEffect(() => media.setBusy(job.running), [job.running]);

  // Long videos take a moment to re-plan; the controls stay responsive meanwhile.
  const planned = useDeferredValue(settings);
  const plan = useMemo(() => (analysis ? planStabilization(analysis, planned) : null), [analysis, planned]);
  const lost = analysis ? lostShare(analysis) : 0;
  const reduced = plan && info?.video ? reduction(plan, info.video.width) : null;

  const close = () => {
    controller.current?.abort();
    job.clear();
    setAnalysis(null);
    setAnalysisError(null);
    media.reset();
  };

  const run = () => file && info && plan && job.start((r) => stabilizeJob(file, info, plan, r));

  useWebMcpTools(loadAgent, (w) => [
    w.quickTool<{ file?: string; url?: string; download?: boolean; camera?: Camera; strength?: number; edges?: Edges; max_zoom?: number }>({
      description:
        'Stabilizes a shaky video (handheld, walking, phone, drone or action-camera footage) and saves it to My files. camera: smooth (keeps intended pans and walking, removes the shake; strength 0..1) or locked (holds the camera still like a tripod). edges: crop (zooms in just enough to hide the moving edges, at most max_zoom, 0.02..0.3) or fill (keeps the full frame and fills the edges with a blurred copy). Reports how much of the shake was removed.',
      properties: {
        camera: { type: 'string', enum: ['smooth', 'locked'] },
        strength: { type: 'number', minimum: 0, maximum: 1, description: 'Smooth only: 0 = light, 0.5 = medium (default), 1 = very strong.' },
        edges: { type: 'string', enum: ['crop', 'fill'] },
        max_zoom: { type: 'number', minimum: MIN_ZOOM, maximum: MAX_ZOOM_LIMIT, description: 'Most zoom allowed with edges = crop (0.1 = 10 %).' },
      },
      execute: async (a, { signal }) => {
        const f = await w.agentFile(a, ['video'], signal);
        const i = await probe(f);
        if (!i.video) throw new w.ToolError(`"${f.name}" has no video in it.`);
        if (!i.video.canDecode) throw new w.ToolError('This browser can’t decode that video.');
        const s = sanitize({ ...settings, camera: a.camera, strength: a.strength, edges: a.edges, maxZoom: a.max_zoom });
        setStored(s);
        await media.open([f]);
        await w.settle();
        // The page starts measuring the video once it has opened it; wait for that.
        let p = pending.current;
        for (let k = 0; k < 50 && p?.file !== f; k++) {
          await new Promise((r) => setTimeout(r, 100));
          p = pending.current;
        }
        const an = p?.file === f ? await p.promise : await analyze(f, i);
        if (!an) throw new w.ToolError('The camera movement couldn’t be measured in this video.');
        const pl = planStabilization(an, s);
        const red = reduction(pl, i.video.width);
        return w.finish(await job.start((r) => stabilizeJob(f, i, pl, r)), 'video-tools/stabilize-video', a.download, {
          shake_removed: red === null ? 'the video was already steady' : percent(red),
          zoom: percent(pl.zoom - 1),
        });
      },
    }),
  ]);

  return (
    <ToolPage page="stabilize-video" required={['video-decode', 'video-encode']} library={media.library}>
      {!file ? (
        <>
          <HeroText
            title={<>Stabilize a shaky video</>}
            text="Smooth out handheld, walking, phone and action-camera footage. The camera movement is measured on your device and the shake is taken out, while the pans you meant to make stay."
          />
          <FilePicker onFiles={(f) => void media.open(f)} dragging={media.dragging} library={media.library} page="stabilize-video" />
          <ul className="fl-features vt-stab-features">
            <li className="fl-feature">
              <ScanSearch aria-hidden="true" />
              <div>
                <h3>Measures every frame</h3>
                <p>Hundreds of details are followed from frame to frame, and people or cars moving through the shot are ignored.</p>
              </div>
            </li>
            <li className="fl-feature">
              <Footprints aria-hidden="true" />
              <div>
                <h3>Keeps your pans</h3>
                <p>Only the jitter goes: walks, pans and tilts stay smooth. Or lock the camera in place like a tripod.</p>
              </div>
            </li>
            <li className="fl-feature">
              <Crop aria-hidden="true" />
              <div>
                <h3>Least possible zoom</h3>
                <p>The picture is enlarged only as much as the shake needs, never more than you allow, or the full frame is kept.</p>
              </div>
            </li>
            <li className="fl-feature">
              <Lock aria-hidden="true" />
              <div>
                <h3>Private</h3>
                <p>Your video is never uploaded. Everything happens in your browser, even offline.</p>
              </div>
            </li>
          </ul>
        </>
      ) : (
        <div className="vt-work vt-stab">
          <FileHeader file={file} info={info} onClose={close} disabled={job.running} />
          {media.error && <JobError message={media.error} />}
          {analysisError && <JobError message={analysisError} />}
          {progress !== null && (
            <div className="fl-panel fl-panel-pad vt-stab-measuring">
              <div className="vt-stab-measuring-row">
                <Activity aria-hidden="true" />
                <span>Measuring the camera shake… {Math.round(progress * 100)}%</span>
                <Button size="sm" variant="ghost" className="vt-push" onClick={close}>
                  Cancel
                </Button>
              </div>
              <ProgressBar value={progress} label="Measuring the camera shake" />
            </div>
          )}
          {info && plan && analysis && (
            <>
              <Preview file={file} info={info} plan={plan} video={video} />
              {lost > 0.3 && (
                <Notice tone="warn" title="Parts of this video are hard to follow">
                  Some frames had too little detail to measure (dark, very blurred or a plain wall). Those parts keep their original movement.
                </Notice>
              )}
              <div className="vt-split">
                <div className="fl-panel fl-panel-pad">
                  <div className="fl-section-title">Camera path</div>
                  <PathChart plan={plan} width={info.video!.width} video={video} />
                </div>
                <div className="vt-controls fl-panel fl-panel-pad">
                  <div className="vt-stab-stats" aria-live="polite">
                    <div>
                      <strong className="fl-num">{reduced === null ? 'Steady' : `−${percent(reduced)}`}</strong>
                      <span className="fl-dim">{reduced === null ? 'already, little to fix' : 'shake'}</span>
                    </div>
                    <div>
                      <strong className="fl-num">{settings.edges === 'fill' ? 'None' : percent(plan.zoom - 1)}</strong>
                      <span className="fl-dim">zoom</span>
                    </div>
                  </div>
                  <Field label="Camera" hint={settings.camera === 'smooth' ? 'Removes the shake and keeps the moves you meant: pans, tilts, walking.' : 'Holds the camera still, as on a tripod, as far as the zoom allows.'}>
                    <Segmented<Camera>
                      label="Camera"
                      value={settings.camera}
                      onChange={(camera) => set({ camera })}
                      disabled={job.running}
                      options={[
                        { value: 'smooth', label: 'Smooth' },
                        { value: 'locked', label: 'Locked' },
                      ]}
                    />
                  </Field>
                  {settings.camera === 'smooth' && (
                    <Field label="Smoothness" aside={`${strengthName(settings.strength)} · ${smoothingSeconds(settings.strength).toFixed(1)} s`}>
                      <Range label="Smoothness" min={0} max={1} step={0.01} value={settings.strength} onChange={(strength) => set({ strength })} disabled={job.running} />
                    </Field>
                  )}
                  <Field label="Edges" hint={settings.edges === 'crop' ? 'Zooms in just enough that the moving edges never show.' : 'Keeps the whole picture; the gaps at the edges are filled with a blurred copy.'}>
                    <Segmented<Edges>
                      label="Edges"
                      value={settings.edges}
                      onChange={(edges) => set({ edges })}
                      disabled={job.running}
                      options={[
                        { value: 'crop', label: 'Zoom in' },
                        { value: 'fill', label: 'Fill edges' },
                      ]}
                    />
                  </Field>
                  {settings.edges === 'crop' && (
                    <Field label="Most zoom" aside={`up to ${percent(settings.maxZoom)}`}>
                      <Range label="Most zoom" min={MIN_ZOOM} max={MAX_ZOOM_LIMIT} step={0.01} value={settings.maxZoom} onChange={(maxZoom) => set({ maxZoom })} disabled={job.running} />
                    </Field>
                  )}
                  <div className="vt-gap">
                    {job.running ? (
                      <JobProgress value={job.progress ?? 0} label="Stabilizing" onCancel={job.cancel} />
                    ) : (
                      <Button variant="primary" size="lg" block icon={<Sparkles />} onClick={() => void run()}>
                        Save stabilized video
                      </Button>
                    )}
                  </div>
                  {took !== null && (
                    <p className="fl-hint">
                      {analysis.times.length} frames measured in {took.toFixed(1)} s. Changes show in the preview right away.
                    </p>
                  )}
                </div>
              </div>
            </>
          )}
          {job.error && <JobError message={job.error} />}
          {job.result && (
            <ResultPanel
              file={job.result}
              from="video-tools/stabilize-video"
              note={plan && settings.edges === 'crop' && plan.zoom > 1.001 ? `Zoomed in ${percent(plan.zoom - 1)} so the moving edges stay out of sight.` : undefined}
            />
          )}
        </div>
      )}
    </ToolPage>
  );
}

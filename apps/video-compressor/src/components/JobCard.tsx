import { memo } from 'react';
import { AlertTriangle, Check, Download, FileAudio, Film, Info, MoreHorizontal, Play, Scissors, Share2, X } from 'lucide-react';
import { Badge, Button, ProgressBar } from '@framelumo/ui';
import {
  canShareFile,
  codecLabel,
  downloadFile,
  formatBytes,
  formatDuration,
  formatFps,
  formatTimePrecise,
  percentChange,
  resolutionLabel,
  sendToTool,
  shareFile,
} from '@framelumo/media';
import { toast } from '@framelumo/ui';
import { cancelJob, removeJob, resultKey, type Job } from '../jobs';
import { planJob } from '../plan';
import type { Settings } from '../settings';

interface Props {
  job: Job;
  settings: Settings;
  onTrim: (job: Job) => void;
  onPreview: (job: Job) => void;
  canHandoff: boolean;
}

function sourceLine(job: Job): string {
  const i = job.info;
  if (!i) return formatBytes(job.file.size);
  const parts: string[] = [];
  if (i.video) parts.push(resolutionLabel(i.video.width, i.video.height), `${formatFps(i.video.fps)} fps`, codecLabel(i.video.codec));
  else if (i.audio) parts.push(codecLabel(i.audio.codec), `${Math.round(i.audio.sampleRate / 100) / 10} kHz`);
  parts.push(formatDuration(i.duration), formatBytes(i.size));
  return parts.join(' · ');
}

function statusText(job: Job): string {
  const pct = `${Math.round(job.progress * 100)}%`;
  const speed = job.speed > 0.05 ? ` · ${job.speed >= 10 ? Math.round(job.speed) : job.speed.toFixed(1)}× speed` : '';
  const eta = job.eta !== null && job.progress > 0.03 ? ` · ${formatDuration(job.eta)} left` : '';
  const pass = job.attempt > 1 ? `Pass ${job.attempt}: a little smaller this time · ` : '';
  return `${pass}${pct}${speed}${eta}`;
}

export const JobCard = memo(function JobCard({ job, settings, onTrim, onPreview, canHandoff }: Props) {
  const plan = job.info ? planJob(job.info, settings, job.trim) : null;
  const result = job.result;
  const outdated = !!result && result.key !== resultKey(settings, job.trim);
  const busy = job.status === 'running' || job.status === 'queued';
  const isVideo = !!job.info?.video;
  const trimLabel = job.trim ? `${formatTimePrecise(job.trim.start)} – ${formatTimePrecise(job.trim.end)}` : null;

  const shown = result && !outdated ? result.file.size : plan?.estimate ?? 0;
  const change = job.info ? percentChange(job.info.size, shown) : 0;

  return (
    <li className={`vc-job is-${job.status}`}>
      <div className="vc-thumb">
        {job.thumb ? <img src={job.thumb} alt="" /> : isVideo || job.status === 'probing' ? <Film aria-hidden="true" /> : <FileAudio aria-hidden="true" />}
        {job.info && <span className="vc-thumb-dur">{formatDuration(job.trim ? job.trim.end - job.trim.start : job.info.duration)}</span>}
      </div>

      <div className="vc-job-body">
        <div className="vc-job-head">
          <div className="vc-job-name" title={job.file.name}>
            {job.file.name}
          </div>
          <Button size="sm" variant="ghost" iconOnly icon={<X />} title={`Remove ${job.file.name}`} onClick={() => removeJob(job.id)} />
        </div>
        <div className="vc-job-meta">{job.status === 'probing' ? 'Reading file…' : sourceLine(job)}</div>

        {job.status === 'error' && <div className="vc-job-error" role="alert"><AlertTriangle aria-hidden="true" />{job.error}</div>}

        {plan && job.status !== 'error' && (
          <>
            {plan.error ? (
              <div className="vc-job-error"><AlertTriangle aria-hidden="true" />{plan.error}</div>
            ) : (
              <div className="vc-job-plan">
                <span className="vc-arrow" aria-hidden="true">→</span>
                <span className="vc-job-out">
                  <strong>{plan.filename.split('.').pop()?.toUpperCase()}</strong> {plan.summary}
                </span>
              </div>
            )}
            {!plan.error &&
              (job.status === 'done' || job.status === 'ready' || job.status === 'queued') &&
              plan.notes.map((n) => (
                <div key={n.text} className={`vc-note is-${n.tone}`}>
                  {n.tone === 'warn' ? <AlertTriangle aria-hidden="true" /> : <Info aria-hidden="true" />}
                  <span>{n.text}</span>
                  {n.trim && isVideo && (
                    <Button size="sm" variant="secondary" icon={<Scissors />} onClick={() => onTrim(job)}>
                      Trim
                    </Button>
                  )}
                </div>
              ))}
          </>
        )}

        {busy && (
          <div className="vc-job-progress">
            <ProgressBar value={job.status === 'queued' ? 0 : job.progress} label={`Progress for ${job.file.name}`} />
            <div className="vc-job-status">
              <span>{job.status === 'queued' ? 'Waiting…' : statusText(job)}</span>
              <Button size="sm" variant="ghost" onClick={() => cancelJob(job.id)}>
                Cancel
              </Button>
            </div>
          </div>
        )}

        {result && job.status === 'done' && (
          <div className={`vc-result${outdated ? ' is-outdated' : ''}`}>
            <div className="vc-result-size">
              {result.fits === false ? <AlertTriangle className="is-warn" aria-hidden="true" /> : <Check aria-hidden="true" />}
              <span>
                <strong>{formatBytes(result.file.size)}</strong>
                {job.info && (
                  <span className={change < 0 ? 'vc-saved' : 'vc-grew'}>
                    {' '}
                    ({change > 0 ? '+' : ''}
                    {Math.round(change)}%)
                  </span>
                )}
                {result.attempts > 1 && <span className="fl-faint"> · {result.attempts} passes</span>}
                {outdated && <span className="fl-faint"> · made with other settings</span>}
              </span>
            </div>
            {result.fits === false && <div className="vc-note is-warn"><AlertTriangle aria-hidden="true" /><span>Still over the limit. Trim the clip or pick a lower resolution, then try again.</span></div>}
            {result.warnings.map((w) => (
              <div key={w} className="vc-note is-warn">
                <AlertTriangle aria-hidden="true" />
                <span>{w}</span>
              </div>
            ))}
            {job.info && result.file.size >= job.info.size && result.plan.video && !result.plan.video.copy && settings.goal !== 'convert' && (
              <div className="vc-note is-info">
                <Info aria-hidden="true" />
                <span>The original is already smaller. Keep the original file, or choose a lower resolution.</span>
              </div>
            )}
            <div className="fl-btn-row">
              <Button size="sm" variant="primary" icon={<Download />} onClick={() => downloadFile(result.file, result.file.name)}>
                Download
              </Button>
              <Button size="sm" variant="secondary" icon={<Play />} onClick={() => onPreview(job)}>
                Preview
              </Button>
              {canShareFile(result.file) && (
                <Button size="sm" variant="secondary" icon={<Share2 />} onClick={() => void shareFile(result.file)}>
                  Share
                </Button>
              )}
              {canHandoff && result.plan.video && (
                <details className="vc-menu">
                  <summary className="fl-btn fl-btn-ghost fl-btn-sm fl-btn-icon" title="More actions" aria-label="More actions">
                    <MoreHorizontal aria-hidden="true" />
                  </summary>
                  <div className="vc-menu-list">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.currentTarget.closest('details')?.removeAttribute('open');
                        void handoff('video-editor', result.file);
                      }}
                    >
                      Edit in Video Editor
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.currentTarget.closest('details')?.removeAttribute('open');
                        void handoff('subtitle-generator', result.file);
                      }}
                    >
                      Add subtitles
                    </button>
                  </div>
                </details>
              )}
            </div>
          </div>
        )}

        {plan && !plan.error && job.status !== 'running' && (
          <div className="vc-job-foot">
            {!(result && job.status === 'done' && !outdated) && (
              <span className="vc-estimate">
                {plan.estimateIsLimit ? '≤ ' : '≈ '}
                {formatBytes(plan.estimate)}
                {job.info && (
                  <span className={change < 0 ? 'vc-saved' : 'vc-grew'}>
                    {' '}
                    ({change > 0 ? '+' : ''}
                    {Math.round(change)}%)
                  </span>
                )}
              </span>
            )}
            {isVideo && (
              <Button size="sm" variant="ghost" icon={<Scissors />} onClick={() => onTrim(job)} disabled={busy}>
                {trimLabel ? `Trimmed ${trimLabel}` : 'Trim'}
              </Button>
            )}
            {trimLabel && <Badge tone="accent">Trimmed</Badge>}
          </div>
        )}
      </div>
    </li>
  );
});

async function handoff(slug: 'video-editor' | 'subtitle-generator', file: File) {
  try {
    toast(`Opening in ${slug === 'video-editor' ? 'Video Editor' : 'Subtitle Generator'}…`);
    await sendToTool(slug, file, { from: 'video-compressor', newTab: true });
  } catch (e) {
    toast((e as Error).message, { tone: 'error' });
  }
}

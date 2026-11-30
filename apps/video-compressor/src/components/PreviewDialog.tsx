import { useState } from 'react';
import { Download } from 'lucide-react';
import { Button, Dialog, Segmented, useObjectUrl } from '@framelumo/ui';
import { downloadFile, formatBytes, percentChange } from '@framelumo/media';
import type { Job } from '../jobs';

/** Plays the result (or the original, to compare). */
export function PreviewDialog({ job, onClose }: { job: Job; onClose: () => void }) {
  const result = job.result!;
  const [which, setWhich] = useState<'result' | 'original'>('result');
  const file = which === 'result' ? result.file : job.file;
  const url = useObjectUrl(file);
  const [failed, setFailed] = useState(false);
  const kind = result.file.type.startsWith('image/') && which === 'result' ? 'image' : (job.info?.video && (which === 'original' || result.plan.video)) ? 'video' : 'audio';
  const change = percentChange(job.file.size, result.file.size);

  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={result.file.name}
      footer={
        <>
          <span className="fl-dim" style={{ marginRight: 'auto' }}>
            {formatBytes(job.file.size)} → <strong>{formatBytes(result.file.size)}</strong> ({change > 0 ? '+' : ''}
            {Math.round(change)}%)
          </span>
          <Button variant="primary" icon={<Download />} onClick={() => downloadFile(result.file, result.file.name)}>
            Download
          </Button>
        </>
      }
    >
      <div className="vc-preview">
        <Segmented
          label="Show"
          options={[
            { value: 'result', label: 'Result' },
            { value: 'original', label: 'Original' },
          ]}
          value={which}
          onChange={(v) => {
            setFailed(false);
            setWhich(v);
          }}
        />
        <div className="vc-preview-media">
          {!url ? null : failed ? (
            <p className="fl-dim">Your browser can’t play this format here. Download it to watch in your video player.</p>
          ) : kind === 'image' ? (
            <img src={url} alt="GIF preview" />
          ) : kind === 'video' ? (
            <video key={url} src={url} controls autoPlay playsInline onError={() => setFailed(true)} />
          ) : (
            <audio key={url} src={url} controls autoPlay onError={() => setFailed(true)} />
          )}
        </div>
      </div>
    </Dialog>
  );
}

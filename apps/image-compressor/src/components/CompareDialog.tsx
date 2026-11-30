import { useState } from 'react';
import { Download } from 'lucide-react';
import { Button, Dialog, Range, Segmented } from '@framelumo/ui';
import { downloadFile } from '@framelumo/media/download';
import { formatBytes } from '@framelumo/media/format';
import type { ImageJob } from '../images';

/** Before/after view: drag the divider to compare, or zoom to 100 % to inspect detail. */
export function CompareDialog({ job, onClose }: { job: ImageJob; onClose: () => void }) {
  const [split, setSplit] = useState(50);
  const [zoom, setZoom] = useState<'fit' | 'actual'>('fit');
  const result = job.result!;
  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={`Compare · ${job.file.name}`}
      footer={
        <>
          <span className="fl-dim" style={{ marginRight: 'auto' }}>
            Before {formatBytes(job.file.size)} · After {formatBytes(result.file.size)}
          </span>
          <Button variant="primary" icon={<Download />} onClick={() => downloadFile(result.file, result.file.name)}>
            Download
          </Button>
        </>
      }
    >
      <div className="ic-compare-bar">
        <Segmented
          label="Zoom"
          options={[
            { value: 'fit', label: 'Fit' },
            { value: 'actual', label: '100 %' },
          ]}
          value={zoom}
          onChange={setZoom}
        />
        <span className="fl-hint">Drag across the image to move the divider.</span>
      </div>
      <div
        className={`ic-compare is-${zoom}`}
        onPointerMove={(e) => {
          if (e.buttons !== 1 && e.pointerType === 'mouse') return;
          const r = e.currentTarget.getBoundingClientRect();
          setSplit(Math.min(100, Math.max(0, ((e.clientX - r.left) / r.width) * 100)));
        }}
        onPointerDown={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setSplit(Math.min(100, Math.max(0, ((e.clientX - r.left) / r.width) * 100)));
        }}
      >
        <div className="ic-compare-stage" style={zoom === 'actual' ? { width: job.width || undefined } : undefined}>
          <img src={job.url} alt="Original" draggable={false} />
          <img className="ic-compare-after" src={result.url} alt="Compressed" draggable={false} style={{ clipPath: `inset(0 0 0 ${split}%)` }} />
          <div className="ic-compare-line" style={{ left: `${split}%` }} />
          <span className="ic-compare-tag is-before">Original</span>
          <span className="ic-compare-tag is-after">Compressed</span>
        </div>
      </div>
      <div className="ic-compare-range">
        <Range label="Divider position" min={0} max={100} value={split} onChange={setSplit} />
      </div>
    </Dialog>
  );
}

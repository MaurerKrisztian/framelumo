import { HardDrive, Keyboard, MonitorPlay } from 'lucide-react';
import { useEffect, useState } from 'react';
import { CANVAS_PRESETS } from '../../core/defaults';
import { formatBytes, formatTime } from '../../core/time';
import { projectDuration } from '../../core/timeline';
import { storageEstimate } from '../../state/persistence';
import { useEditor } from '../../state/store';
import { ColorField, NumberField, Section } from '../common/controls';

const FPS_OPTIONS = [23.976, 24, 25, 29.97, 30, 50, 59.94, 60];

function even(n: number) {
  return Math.max(16, Math.round(n / 2) * 2);
}

export function ProjectSettings() {
  const p = useEditor((s) => s.project);
  const update = useEditor((s) => s.update);
  const set = useEditor((s) => s.set);
  const [storage, setStorage] = useState<{ usage: number; quota: number } | null>(null);
  useEffect(() => {
    void storageEstimate().then(setStorage);
  }, [p.assets]);
  const duration = projectDuration(p);
  const firstVideo = Object.values(p.assets).find((a) => a.kind === 'video' || a.kind === 'image');
  const ratio = p.width / p.height;

  const setSize = (w: number, h: number) =>
    update((d) => {
      d.width = even(w);
      d.height = even(h);
    });

  return (
    <>
      <div className="inspector-head">
        <span className="type-pill project">Project</span>
        <span style={{ color: 'var(--text-dim)', fontSize: 12 }}>Nothing selected</span>
      </div>
      <div className="panel-body" style={{ padding: 0 }}>
        <Section id="canvas" title="Canvas">
          <div className="chips">
            {CANVAS_PRESETS.map((c) => {
              const r = c.w / c.h;
              const on = Math.abs(r - ratio) < 0.01;
              return (
                <button
                  key={c.id}
                  type="button"
                  className={`chip ${on ? 'on' : ''}`}
                  title={c.hint}
                  onClick={() => {
                    // Keep the current resolution class (e.g. 1080p) and change the shape.
                    const short = Math.min(p.width, p.height);
                    if (c.w >= c.h) setSize(Math.round(short * r), short);
                    else setSize(short, Math.round(short / r));
                  }}
                >
                  <span
                    style={{
                      display: 'inline-block',
                      width: r >= 1 ? 14 : 14 * r,
                      height: r >= 1 ? 14 / r : 14,
                      border: '1.5px solid currentColor',
                      borderRadius: 2,
                      marginRight: 5,
                      verticalAlign: -2,
                    }}
                  />
                  {c.label}
                </button>
              );
            })}
          </div>
          <div className="grid2">
            <NumberField label="W" value={p.width} step={2} min={16} max={7680} precision={0} onChange={(v) => setSize(v, p.height)} />
            <NumberField label="H" value={p.height} step={2} min={16} max={7680} precision={0} onChange={(v) => setSize(p.width, v)} />
          </div>
          <div className="chips">
            {[480, 720, 1080, 1440, 2160].map((h) => {
              const short = Math.min(p.width, p.height);
              return (
                <button
                  key={h}
                  type="button"
                  className={`chip ${short === h ? 'on' : ''}`}
                  onClick={() => (p.width >= p.height ? setSize(h * ratio, h) : setSize(h, h / ratio))}
                >
                  {h === 2160 ? '4K' : `${h}p`}
                </button>
              );
            })}
          </div>
          {firstVideo && (firstVideo.width !== p.width || firstVideo.height !== p.height) && (
            <button type="button" className="btn small" onClick={() => setSize(firstVideo.width, firstVideo.height)}>
              <MonitorPlay size={13} /> Match “{firstVideo.name.slice(0, 22)}” ({firstVideo.width}×{firstVideo.height})
            </button>
          )}
          <div className="field row2">
            <span className="field-label">Frame rate</span>
            <select
              className="select"
              value={FPS_OPTIONS.includes(p.fps) ? p.fps : ''}
              onChange={(e) => update((d) => void (d.fps = Number(e.target.value)))}
            >
              {!FPS_OPTIONS.includes(p.fps) && <option value="">{p.fps} fps</option>}
              {FPS_OPTIONS.map((f) => (
                <option key={f} value={f}>
                  {f} fps
                </option>
              ))}
            </select>
          </div>
          <div className="row">
            <span className="field-label" style={{ width: 92 }}>
              Background
            </span>
            <ColorField value={p.background} onChange={(v) => update((d) => void (d.background = v), { coalesce: 'bg' })} title="Canvas background color" />
          </div>
        </Section>
        <Section id="stats" title="Overview">
          <dl className="stat-list">
            <dt>Duration</dt>
            <dd>{formatTime(duration)}</dd>
            <dt>Clips</dt>
            <dd>{Object.keys(p.clips).length}</dd>
            <dt>Tracks</dt>
            <dd>{p.tracks.length}</dd>
            <dt>Media files</dt>
            <dd>{Object.keys(p.assets).length}</dd>
            <dt>Markers</dt>
            <dd>{p.markers.length}</dd>
          </dl>
        </Section>
        <Section id="storage" title="Privacy & storage" defaultOpen={false}>
          <div className="hint">
            <HardDrive size={12} style={{ verticalAlign: -2 }} /> Everything happens on this device. Projects and media are saved in your browser’s storage so you can close
            the tab and continue later. Nothing is uploaded.
          </div>
          {storage && storage.quota > 0 && (
            <div className="hint">
              Using {formatBytes(storage.usage)} of {formatBytes(storage.quota)} available.
            </div>
          )}
        </Section>
        <div style={{ padding: 12 }}>
          <button type="button" className="btn block" onClick={() => set({ shortcutsOpen: true })}>
            <Keyboard size={14} /> Keyboard shortcuts
          </button>
        </div>
      </div>
    </>
  );
}

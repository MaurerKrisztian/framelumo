import { useId } from 'react';
import { Field, Range, Segmented, Select, Switch } from '@framelumo/ui';
import { formatBytes } from '@framelumo/media/format';
import { SIDE_PRESETS, SIZE_PRESETS, type FormatChoice, type Settings } from '../settings';

const FORMAT_OPTIONS: { value: FormatChoice; label: string; title: string }[] = [
  { value: 'auto', label: 'Same', title: 'Keep each image’s format (GIF, BMP and SVG become PNG)' },
  { value: 'jpeg', label: 'JPG', title: 'Photos, works everywhere' },
  { value: 'webp', label: 'WebP', title: 'Smaller than JPG, supports transparency' },
  { value: 'avif', label: 'AVIF', title: 'Smallest files, newer devices' },
  { value: 'png', label: 'PNG', title: 'Lossless, for screenshots and graphics' },
];

const FORMAT_HINT: Record<FormatChoice, string> = {
  auto: 'Each image keeps its format. GIF, BMP and SVG are saved as PNG.',
  jpeg: 'Best for photos. Plays everywhere. Transparent areas get the background colour.',
  webp: 'Around 25–35 % smaller than JPG at the same quality, keeps transparency.',
  avif: 'The smallest files, often half of JPG. Encoding is slower. Works in all current browsers.',
  png: 'Lossless: perfect for screenshots, logos and text. Photos stay large.',
};

export function SettingsPanel({ settings, onChange, canAvif }: { settings: Settings; onChange: (s: Settings) => void; canAvif: boolean }) {
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => onChange({ ...settings, [k]: v });
  const sizeId = useId();
  const sideId = useId();
  const bgId = useId();
  const showPng = settings.format === 'png' || settings.format === 'auto';
  const showBg = settings.format === 'jpeg' || settings.format === 'auto';

  return (
    <div className="ic-settings">
      <Field label="Format" hint={FORMAT_HINT[settings.format]}>
        <Segmented
          label="Output format"
          options={FORMAT_OPTIONS.map((o) => ({ ...o, disabled: o.value === 'avif' && !canAvif }))}
          value={settings.format}
          onChange={(v) => set('format', v)}
        />
      </Field>

      <Field label="Compression">
        <Segmented
          label="Compression mode"
          options={[
            { value: 'quality', label: 'Quality' },
            { value: 'size', label: 'Size limit' },
          ]}
          value={settings.mode}
          onChange={(v) => set('mode', v)}
        />
      </Field>

      {settings.mode === 'quality' ? (
        <Field label="Quality" aside={`${settings.quality}%`} hint={settings.quality >= 90 ? 'Very high: larger files.' : settings.quality <= 50 ? 'Low: visible artefacts on photos.' : '75–85 % looks like the original for most photos.'}>
          <Range label="Quality" min={10} max={100} value={settings.quality} onChange={(v) => set('quality', v)} />
        </Field>
      ) : (
        <Field label="Each image at most" htmlFor={sizeId} hint="The highest quality that fits is used; images are scaled down only when needed.">
          <div className="ic-size-row">
            <div className="fl-input-group">
              <input
                id={sizeId}
                className="fl-input"
                type="number"
                min={10}
                step={10}
                value={settings.maxKb}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (v >= 10) set('maxKb', Math.round(v));
                }}
              />
              <span className="fl-input-suffix">kB</span>
            </div>
            <div className="ic-chips">
              {SIZE_PRESETS.map((kb) => (
                <button key={kb} type="button" className={`ic-chip${settings.maxKb === kb ? ' is-on' : ''}`} onClick={() => set('maxKb', kb)}>
                  {formatBytes(kb * 1000)}
                </button>
              ))}
            </div>
          </div>
        </Field>
      )}

      <Field label="Resize" htmlFor={sideId} hint="Longest side. Images that are already smaller are not enlarged.">
        <Select
          id={sideId}
          value={settings.maxSide}
          onChange={(v) => set('maxSide', v)}
          options={SIDE_PRESETS.map((px) => ({ value: px, label: px ? `${px} px${px === 1920 ? ' (Full HD)' : px === 3840 ? ' (4K)' : px === 1080 ? ' (Instagram)' : ''}` : 'Original size' }))}
        />
      </Field>

      {showPng && (
        <div className="fl-field">
          <Switch checked={settings.pngColors} onChange={(v) => set('pngColors', v)} label="Reduce PNG colours" hint="256 colours, like TinyPNG: often 60–80 % smaller, slight banding on photos." />
        </div>
      )}

      {showBg && (
        <Field label="Background for transparent areas" htmlFor={bgId} hint="JPG has no transparency, so see-through parts are filled with this colour.">
          <div className="ic-color">
            <input id={bgId} type="color" value={settings.background} onChange={(e) => set('background', e.target.value)} />
            <span className="fl-mono">{settings.background}</span>
          </div>
        </Field>
      )}

      <div className="fl-field">
        <Switch checked={settings.keepSmaller} onChange={(v) => set('keepSmaller', v)} label="Keep originals that are already smaller" hint="When the result would be bigger in the same format." />
      </div>
    </div>
  );
}

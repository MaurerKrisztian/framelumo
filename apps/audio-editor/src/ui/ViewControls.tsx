import { useEffect, useRef, useState } from 'react';
import { Settings2 } from 'lucide-react';
import { Field, Segmented } from '@framelumo/ui';
import { editor, useEditor, type SpecSettings, type ViewMode } from '../store';

/** Waveform, spectrogram or both, and the spectrogram's settings, at the top right of the view. */
export function ViewControls() {
  const mode = useEditor((s) => s.viewMode);
  const spec = useEditor((s) => s.spec);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  // The settings close on a click elsewhere or Escape.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('pointerdown', onDown);
    return () => window.removeEventListener('pointerdown', onDown);
  }, [open]);
  useEffect(() => {
    if (mode === 'wave') setOpen(false);
  }, [mode]);

  return (
    <div
      ref={box}
      className="ae-viewctl"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.preventDefault();
          setOpen(false);
        }
      }}
    >
      <Segmented<ViewMode>
        label="View"
        value={mode}
        onChange={(m) => editor.setViewMode(m)}
        options={[
          { value: 'wave', label: 'Waveform', title: 'Waveform (S)' },
          { value: 'both', label: 'Both', title: 'Waveform and spectrogram (S)' },
          { value: 'spec', label: 'Spectrogram', title: 'Spectrogram: frequencies over time (S)' },
        ]}
      />
      {mode !== 'wave' && (
        <button type="button" className="ae-viewgear" aria-label="Spectrogram settings" aria-expanded={open} title="Spectrogram settings" onClick={() => setOpen((o) => !o)}>
          <Settings2 aria-hidden="true" />
        </button>
      )}
      {open && mode !== 'wave' && (
        <div className="ae-popover" role="group" aria-label="Spectrogram settings">
          <Field label="Frequency scale">
            <Segmented<SpecSettings['scale']>
              label="Frequency scale"
              value={spec.scale}
              onChange={(scale) => editor.setSpec({ scale })}
              options={[
                { value: 'log', label: 'Logarithmic' },
                { value: 'linear', label: 'Linear' },
              ]}
            />
          </Field>
          <Field label="Detail" hint="Sharper in time shows clicks and drums; sharper in pitch shows notes and hum.">
            <Segmented<SpecSettings['size']>
              label="Detail"
              value={spec.size}
              onChange={(size) => editor.setSpec({ size })}
              options={[
                { value: 1024, label: 'Time' },
                { value: 2048, label: 'Balanced' },
                { value: 4096, label: 'Pitch' },
              ]}
            />
          </Field>
          <Field label="Range" hint="A wider range also shows quiet sounds, like background noise.">
            <Segmented<SpecSettings['range']>
              label="Range"
              value={spec.range}
              onChange={(range) => editor.setSpec({ range })}
              options={[60, 80, 100, 120].map((r) => ({ value: r as SpecSettings['range'], label: `${r} dB` }))}
            />
          </Field>
        </div>
      )}
    </div>
  );
}

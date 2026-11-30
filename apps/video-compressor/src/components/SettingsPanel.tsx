import { useEffect, useState } from 'react';
import { ChevronDown, Film, Minimize2, Music, RefreshCw, Target } from 'lucide-react';
import { Choices, Field, Segmented, Select, Switch, type Option } from '@framelumo/ui';
import { codecLabel, encodableVideoCodecs, FORMAT_MAP, type QualityPreset } from '@framelumo/media';
import type { VideoCodec } from 'mediabunny';
import { SIZE_PRESETS, type AudioFormatId, type Goal, type Settings, type VideoFormatId } from '../settings';

export const GOALS: Option<Goal>[] = [
  { value: 'size', label: 'Fit a size', description: 'Under a limit, like Discord’s 20 MB', icon: <Target /> },
  { value: 'shrink', label: 'Shrink', description: 'Smaller file that still looks great', icon: <Minimize2 /> },
  { value: 'convert', label: 'Convert', description: 'Change format, keep the quality', icon: <RefreshCw /> },
  { value: 'gif', label: 'GIF', description: 'Animated GIF from a clip', icon: <Film /> },
  { value: 'audio', label: 'Audio', description: 'Save the sound as MP3, WAV…', icon: <Music /> },
];

const QUALITY: Option<QualityPreset>[] = [
  { value: 'high', label: 'High' },
  { value: 'balanced', label: 'Balanced' },
  { value: 'small', label: 'Smallest' },
];

const QUALITY_HINT: Record<QualityPreset, string> = {
  high: 'Looks like the original, saves a good amount of space.',
  balanced: 'Hard to tell apart from the original, much smaller. Best for most videos.',
  small: 'As small as possible while staying watchable.',
};

const VIDEO_FORMATS: VideoFormatId[] = ['mp4', 'webm', 'mov', 'mkv'];
const AUDIO_FORMATS: AudioFormatId[] = ['mp3', 'm4a', 'wav', 'ogg'];
const RESOLUTIONS: { value: Settings['resolution']; label: string }[] = [
  { value: 'auto', label: 'Automatic' },
  { value: 2160, label: '4K (2160p)' },
  { value: 1440, label: '1440p' },
  { value: 1080, label: '1080p' },
  { value: 720, label: '720p' },
  { value: 480, label: '480p' },
  { value: 360, label: '360p' },
];
const FRAME_RATES: { value: Settings['fps']; label: string }[] = [
  { value: 'auto', label: 'Automatic' },
  { value: 60, label: '60 fps' },
  { value: 30, label: '30 fps' },
  { value: 24, label: '24 fps' },
  { value: 15, label: '15 fps' },
];

export function SettingsPanel({ settings, onChange, disabled }: { settings: Settings; onChange: (s: Settings) => void; disabled?: boolean }) {
  const set = <K extends keyof Settings>(key: K, value: Settings[K]) => onChange({ ...settings, [key]: value });
  const [encodable, setEncodable] = useState<VideoCodec[] | null>(null);
  const [more, setMore] = useState(settings.resolution !== 'auto' || settings.fps !== 'auto' || settings.codec !== 'auto' || !settings.keepAudio);

  useEffect(() => {
    void encodableVideoCodecs(['avc', 'hevc', 'vp9', 'av1', 'vp8'], 1920, 1080).then(setEncodable);
  }, []);

  const goal = settings.goal;
  const videoGoal = goal === 'size' || goal === 'shrink' || goal === 'convert';
  const fmt = FORMAT_MAP[settings.format];
  const codecOptions = [
    { value: 'auto' as const, label: `Automatic (${codecLabel(fmt.videoCodecs[0])})` },
    ...fmt.videoCodecs.map((c) => ({
      value: c,
      label: `${codecLabel(c)}${encodable && !encodable.includes(c) ? ' (not available here)' : ''}`,
      disabled: !!encodable && !encodable.includes(c),
    })),
  ];

  return (
    <fieldset className="vc-settings" disabled={disabled}>
      <div className="fl-section-title">What do you need?</div>
      <Choices label="Goal" options={GOALS} value={goal} onChange={(g) => set('goal', g)} columns={140} />

      <div className="vc-goal-options">
        {goal === 'size' && (
          <>
            <Field label="Size limit">
              <div className="vc-chips" role="radiogroup" aria-label="Size limit">
                {SIZE_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    role="radio"
                    aria-checked={settings.sizePreset === p.id}
                    className="vc-chip"
                    title={p.hint}
                    onClick={() => set('sizePreset', p.id)}
                  >
                    <span>{p.label}</span>
                    {p.mb !== null && !p.label.endsWith('MB') && <small>{p.mb} MB</small>}
                  </button>
                ))}
              </div>
            </Field>
            {settings.sizePreset === 'custom' && (
              <Field label="Custom limit" htmlFor="vc-custom-mb">
                <div className="fl-input-group">
                  <input
                    id="vc-custom-mb"
                    className="fl-input"
                    type="number"
                    min={0.5}
                    step={0.5}
                    inputMode="decimal"
                    value={settings.customMB}
                    onChange={(e) => set('customMB', Math.max(0.5, Number(e.target.value) || 0.5))}
                  />
                  <span className="fl-input-suffix">MB</span>
                </div>
              </Field>
            )}
            <p className="fl-hint">Resolution and frame rate are picked automatically for the best look that fits. If an encode comes out too big, it is redone smaller, so the file always fits.</p>
          </>
        )}

        {goal === 'shrink' && (
          <Field label="Quality" hint={QUALITY_HINT[settings.quality]}>
            <Segmented label="Quality" options={QUALITY} value={settings.quality} onChange={(q) => set('quality', q)} />
          </Field>
        )}

        {videoGoal && (
          <Field label="Format" hint={goal === 'convert' ? fmt.description + '. Compatible video and sound are copied without re-encoding.' : fmt.description}>
            <Segmented
              label="Format"
              options={VIDEO_FORMATS.map((f) => ({ value: f, label: FORMAT_MAP[f].label }))}
              value={settings.format}
              onChange={(f) => onChange({ ...settings, format: f, codec: 'auto' })}
            />
          </Field>
        )}

        {goal === 'gif' && (
          <>
            <Field label="Width">
              <Segmented
                label="GIF width"
                options={[320, 480, 640, 800].map((w) => ({ value: w, label: `${w}px` }))}
                value={settings.gifWidth}
                onChange={(w) => set('gifWidth', w)}
              />
            </Field>
            <Field label="Frame rate" hint="Lower frame rates and widths make much smaller GIFs.">
              <Segmented
                label="GIF frame rate"
                options={[10, 15, 20, 25].map((f) => ({ value: f, label: `${f} fps` }))}
                value={settings.gifFps}
                onChange={(f) => set('gifFps', f)}
              />
            </Field>
            <Switch checked={settings.gifLoop} onChange={(v) => set('gifLoop', v)} label="Loop forever" />
          </>
        )}

        {goal === 'audio' && (
          <>
            <Field label="Format" hint={FORMAT_MAP[settings.audioFormat].description}>
              <Segmented
                label="Audio format"
                options={AUDIO_FORMATS.map((f) => ({ value: f, label: FORMAT_MAP[f].label }))}
                value={settings.audioFormat}
                onChange={(f) => set('audioFormat', f)}
              />
            </Field>
            {settings.audioFormat !== 'wav' && (
              <Field label="Quality" htmlFor="vc-kbps">
                <Select
                  id="vc-kbps"
                  options={[320, 256, 192, 160, 128, 96, 64].map((k) => ({ value: k, label: `${k} kbps${k === 192 ? ' (recommended)' : k === 320 ? ' (best)' : ''}` }))}
                  value={settings.audioKbps}
                  onChange={(k) => set('audioKbps', k)}
                />
              </Field>
            )}
          </>
        )}
      </div>

      {videoGoal && (
        <div className="vc-more">
          <button type="button" className="vc-more-toggle" aria-expanded={more} onClick={() => setMore((m) => !m)}>
            <ChevronDown aria-hidden="true" />
            More options
          </button>
          {more && (
            <div className="vc-more-body">
              <div className="vc-grid2">
                <Field label="Resolution" htmlFor="vc-res">
                  <Select id="vc-res" options={RESOLUTIONS} value={settings.resolution} onChange={(r) => set('resolution', r)} />
                </Field>
                <Field label="Frame rate" htmlFor="vc-fps">
                  <Select id="vc-fps" options={FRAME_RATES} value={settings.fps} onChange={(f) => set('fps', f)} />
                </Field>
              </div>
              <Field label="Video codec" htmlFor="vc-codec" hint="H.264 plays everywhere. HEVC and AV1 look better at the same size but don't play on every device.">
                <Select id="vc-codec" options={codecOptions} value={settings.codec} onChange={(c) => set('codec', c)} />
              </Field>
              <Switch checked={settings.keepAudio} onChange={(v) => set('keepAudio', v)} label="Keep sound" hint="Turn off to remove the audio track" />
            </div>
          )}
        </div>
      )}
    </fieldset>
  );
}

import { useEffect, useState } from 'react';
import { Check, Cpu, FileText, Sparkles, Zap } from 'lucide-react';
import { Badge, Button, Choices, Field, Segmented, Select, Switch, pickFiles } from '@framelumo/ui';
import { gpuSettingHint } from '@framelumo/media/gpu';
import { hasWebGpu, isModelCached, LANGUAGES, MODELS, type ModelSize } from '@framelumo/whisper';
import { LENGTHS, type CaptionLength, type GenerateOptions } from '../store';

export function GeneratePanel({
  options,
  onChange,
  onGenerate,
  onImport,
  busy,
}: {
  options: GenerateOptions;
  onChange: (o: GenerateOptions) => void;
  onGenerate: () => void;
  onImport: (file: File) => void;
  busy?: boolean;
}) {
  const [cached, setCached] = useState<Partial<Record<ModelSize, boolean>>>({});
  const [gpu, setGpu] = useState<boolean | null>(null);
  useEffect(() => {
    void Promise.all((Object.keys(MODELS) as ModelSize[]).map(async (m) => [m, await isModelCached(m)] as const)).then((pairs) => setCached(Object.fromEntries(pairs)));
    void hasWebGpu().then(setGpu);
  }, []);
  const set = <K extends keyof GenerateOptions>(k: K, v: GenerateOptions[K]) => onChange({ ...options, [k]: v });
  const nonEnglish = options.language !== null && options.language !== 'en';

  return (
    <div className="sg-generate">
      <div className="sg-generate-head">
        <Sparkles aria-hidden="true" />
        <div>
          <h3>Generate subtitles</h3>
          <p className="fl-dim">Speech recognition runs on this device. Your file is never uploaded.</p>
        </div>
      </div>

      <Field label="Spoken language" htmlFor="sg-lang" hint="Auto-detect works well; choosing the language is a little faster and more accurate.">
        <Select id="sg-lang" options={LANGUAGES.map((l) => ({ value: l.code ?? 'auto', label: l.name }))} value={options.language ?? 'auto'} onChange={(v) => set('language', v === 'auto' ? null : v)} />
      </Field>

      <Field label="Accuracy">
        <Choices
          label="Speech model"
          columns={120}
          value={options.model}
          onChange={(m) => set('model', m)}
          options={(Object.keys(MODELS) as ModelSize[]).map((m) => ({
            value: m,
            label: MODELS[m].label,
            description: cached[m] ? 'Downloaded' : `${MODELS[m].mb} MB download`,
            badge: cached[m] ? <Check aria-label="Downloaded" style={{ width: 14, height: 14, color: 'var(--success)' }} /> : undefined,
            title: MODELS[m].hint,
          }))}
        />
      </Field>
      {nonEnglish && options.model === 'tiny' && <p className="fl-hint">For languages other than English, Balanced or Accurate give much better results.</p>}

      <Field label="Caption length">
        <Segmented<CaptionLength>
          label="Caption length"
          options={(Object.keys(LENGTHS) as CaptionLength[]).map((k) => ({ value: k, label: LENGTHS[k].label }))}
          value={options.length}
          onChange={(v) => set('length', v)}
        />
      </Field>

      <Switch checked={options.task === 'translate'} onChange={(v) => set('task', v ? 'translate' : 'transcribe')} label="Translate to English" hint="Subtitles in English, whatever language is spoken" />

      <Button variant="primary" size="lg" block icon={<Zap />} onClick={onGenerate} disabled={busy}>
        Generate subtitles
      </Button>
      <div className="sg-generate-foot">
        {gpu !== null && (
          <Badge tone={gpu ? 'success' : undefined} title={gpu ? 'WebGPU is available' : 'WebGPU is not available; the CPU is used'}>
            <Cpu aria-hidden="true" />
            {gpu ? 'Uses your GPU' : 'Runs on your CPU'}
          </Badge>
        )}
        <Button
          variant="ghost"
          size="sm"
          icon={<FileText />}
          onClick={async () => {
            const [f] = await pickFiles('.srt,.vtt,text/vtt,application/x-subrip', false);
            if (f) onImport(f);
          }}
        >
          Import .srt / .vtt instead
        </Button>
      </div>
      {gpu === false && gpuSettingHint() && <p className="fl-hint">{gpuSettingHint()}</p>}
    </div>
  );
}

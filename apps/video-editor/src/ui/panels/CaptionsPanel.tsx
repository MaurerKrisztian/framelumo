import { Captions, Download, Loader2, Lock, Paintbrush, Trash2, Wand2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { gpuSettingHint } from '@framelumo/media/gpu';
import { DEFAULT_CAPTION_OPTIONS, hasWebGpu, toSRT, toVTT } from '@framelumo/whisper';
import {
  applyCaptions,
  CAPTION_STYLES,
  captionLayout,
  captionsFromTimeline,
  LANGUAGES,
  MODELS,
  removeSubtitles,
  restyleSubtitles,
  subtitleClips,
  transcribe,
  type CaptionStyleId,
  type ModelSize,
  type TranscribeProgress,
} from '../../captions/transcribe';
import { buildAudioSegments } from '../../core/scene';
import { formatDuration } from '../../core/time';
import { downloadBlob } from '../../state/actions';
import { useEditor } from '../../state/store';
import { cls, Segmented, Slider, Toggle } from '../common/controls';

const KEY = 'quickcut.captions';

interface Saved {
  language?: string | null;
  model?: ModelSize;
  style?: CaptionStyleId;
  maxWords?: number;
  translate?: boolean;
  gpu?: boolean;
}

function load(): Saved {
  try {
    return JSON.parse(localStorage.getItem(KEY) || '{}') as Saved;
  } catch {
    return {};
  }
}


/** The browser's language when Whisper supports it (more reliable than auto-detect on short clips). */
function browserLanguage(): string | null {
  const code = typeof navigator !== 'undefined' ? navigator.language?.slice(0, 2).toLowerCase() : '';
  return LANGUAGES.some((l) => l.code === code) ? code : null;
}

export function CaptionsPanel() {
  const saved = useMemo(load, []);
  const project = useEditor((s) => s.project);
  const selection = useEditor((s) => s.selection);
  const hasAudio = useMemo(() => buildAudioSegments(project).length > 0, [project]);
  const selectedMedia = selection.filter((id) => {
    const c = project.clips[id];
    return c && (c.type === 'video' || c.type === 'audio') && c.assetId && project.assets[c.assetId]?.hasAudio;
  });
  const subtitleCount = useMemo(() => subtitleClips(project).length, [project]);

  const [scope, setScope] = useState<'timeline' | 'selection'>('timeline');
  const [language, setLanguage] = useState<string | null>(saved.language !== undefined ? saved.language : browserLanguage());
  const [translate, setTranslate] = useState(saved.translate ?? false);
  const [model, setModel] = useState<ModelSize>(saved.model ?? 'base');
  const [style, setStyle] = useState<CaptionStyleId>(saved.style ?? 'classic');
  const [maxWords, setMaxWords] = useState(saved.maxWords ?? captionLayout(saved.style ?? 'classic', project).maxWords);
  const [gpu, setGpu] = useState(saved.gpu ?? true);
  // Whether there is a graphics card for the speech model (null until checked).
  const [hasWebGPU, setHasWebGPU] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    void hasWebGpu().then((ok) => alive && setHasWebGPU(ok));
    return () => {
      alive = false;
    };
  }, []);
  const [progress, setProgress] = useState<TranscribeProgress | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify({ language, model, style, maxWords, translate, gpu } satisfies Saved));
    } catch {
      /* storage unavailable */
    }
  }, [language, model, style, maxWords, translate, gpu]);

  useEffect(() => () => abortRef.current?.abort(), []);
  useEffect(() => {
    if (scope === 'selection' && !selectedMedia.length) setScope('timeline');
  }, [scope, selectedMedia.length]);

  const generate = async () => {
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setError(null);
    setResult(null);
    setProgress({ stage: 'Starting', progress: 0 });
    try {
      const layout = captionLayout(style, useEditor.getState().project);
      const r = await transcribe(
        {
          scope,
          language,
          task: translate ? 'translate' : 'transcribe',
          model,
          preferGpu: gpu,
          captions: { ...DEFAULT_CAPTION_OPTIONS, maxWords, maxCharsPerLine: layout.maxCharsPerLine },
        },
        setProgress,
        ctrl.signal,
      );
      if (!r.captions.length) {
        setResult('No speech was recognised.');
      } else {
        const n = applyCaptions(r.captions, r.range, style);
        setResult(`Added ${n} subtitle${n === 1 ? '' : 's'} in ${formatDuration(r.seconds)} (${r.device === 'webgpu' ? 'GPU' : 'CPU'}).`);
        useEditor.getState().toast('success', `Added ${n} subtitles`);
      }
    } catch (e) {
      if ((e as Error).name !== 'AbortError') {
        console.error(e);
        setError((e as Error).message || String(e));
      }
    } finally {
      abortRef.current = null;
      setProgress(null);
    }
  };

  const download = (format: 'srt' | 'vtt') => {
    const caps = captionsFromTimeline(useEditor.getState().project);
    const text = format === 'srt' ? toSRT(caps) : toVTT(caps);
    const name = `${useEditor.getState().project.name || 'subtitles'}.${format}`;
    void downloadBlob(new Blob([text], { type: format === 'srt' ? 'application/x-subrip' : 'text/vtt' }), name);
  };

  const running = progress !== null;
  const m = MODELS[model];
  return (
    <div className="panel-body">
      <div className="tool-card">
        <h4>
          <Captions size={15} /> Auto subtitles
        </h4>
        <span className="hint">
          <Lock size={11} style={{ verticalAlign: -1 }} /> Speech-to-text runs on your device with Whisper. The speech model is downloaded once from Hugging Face and
          cached; your audio is never uploaded.
        </span>

        <div className="field row2">
          <span className="field-label">Source</span>
          <Segmented<'timeline' | 'selection'>
            value={scope}
            onChange={setScope}
            options={[
              { value: 'timeline', label: 'Timeline' },
              { value: 'selection', label: selectedMedia.length ? `Selected (${selectedMedia.length})` : 'Selected', title: 'Select clips with sound first' },
            ]}
          />
        </div>
        <div className="field row2">
          <span className="field-label">Language</span>
          <select className="select" value={language ?? ''} onChange={(e) => setLanguage(e.target.value || null)} disabled={running}>
            {LANGUAGES.map((l) => (
              <option key={l.code ?? 'auto'} value={l.code ?? ''}>
                {l.name}
              </option>
            ))}
          </select>
        </div>
        <div className="row">
          <span className="field-label grow">Translate to English</span>
          <Toggle value={translate} onChange={setTranslate} title="Write English subtitles for speech in any language" />
        </div>
        <div className="field row2">
          <span className="field-label">Quality</span>
          <Segmented<ModelSize> value={model} onChange={setModel} options={(Object.keys(MODELS) as ModelSize[]).map((k) => ({ value: k, label: MODELS[k].label, title: MODELS[k].hint }))} />
        </div>
        <div className="hint" style={{ marginTop: -2 }}>
          {m.hint}. About {m.mb} MB download{hasWebGPU && gpu ? ' (a bit more on GPU)' : ''}.
          {model === 'tiny' && language !== 'en' && (
            <>
              {' '}
              <b style={{ color: 'var(--warning)' }}>
                For {language ? LANGUAGES.find((l) => l.code === language)?.name : 'languages other than English'}, Balanced or Accurate is much more reliable.
              </b>
            </>
          )}
          {language === null && ' Picking the language helps on short clips.'}
        </div>

        <div className="field row2">
          <span className="field-label">Style</span>
          <div className="chips">
            {CAPTION_STYLES.map((s) => (
              <button key={s.id} type="button" className={cls('chip', style === s.id && 'on')} onClick={() => setStyle(s.id)}>
                {s.name}
              </button>
            ))}
          </div>
        </div>
        <Slider label="Words / caption" value={maxWords} min={2} max={12} step={1} defaultValue={8} format={(v) => String(Math.round(v))} onChange={(v) => setMaxWords(Math.round(v))} />
        {hasWebGPU && (
          <div className="row">
            <span className="field-label grow">Use GPU (WebGPU) when available</span>
            <Toggle value={gpu} onChange={setGpu} />
          </div>
        )}
        {hasWebGPU === false && gpuSettingHint() && <div className="hint">{gpuSettingHint()}</div>}

        {running ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div className="row">
              <Loader2 size={14} className="spin" />
              <span className="grow" style={{ fontSize: 12 }}>
                {progress.stage}…
              </span>
              <span style={{ fontFamily: 'var(--mono)', fontSize: 11 }}>{Math.round(progress.progress * 100)}%</span>
            </div>
            <div className="progress">
              <div style={{ width: `${Math.round(progress.progress * 100)}%` }} />
            </div>
            <button type="button" className="btn danger small" onClick={() => abortRef.current?.abort()}>
              Cancel
            </button>
          </div>
        ) : (
          <button type="button" className="btn primary" disabled={!hasAudio || (scope === 'selection' && !selectedMedia.length)} onClick={() => void generate()}>
            <Wand2 size={14} /> Generate subtitles
          </button>
        )}
        {!hasAudio && <div className="hint">Add a clip with sound to the timeline first.</div>}
        {result && <div className="callout good" style={{ padding: '8px 10px' }}>{result}</div>}
        {error && (
          <div className="callout warn" style={{ padding: '8px 10px' }}>
            <div>
              <b>Couldn’t create subtitles.</b> {error}
            </div>
          </div>
        )}
      </div>

      {subtitleCount > 0 && (
        <div className="tool-card">
          <h4>
            <Captions size={15} /> {subtitleCount} subtitle{subtitleCount === 1 ? '' : 's'} on the timeline
          </h4>
          <span className="hint">Click a subtitle on the “Subtitles” track to fix its text or timing. Export the video to burn them in, or save a subtitle file.</span>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            <button type="button" className="btn small" onClick={() => download('srt')}>
              <Download size={13} /> .srt
            </button>
            <button type="button" className="btn small" onClick={() => download('vtt')}>
              <Download size={13} /> .vtt
            </button>
            <button type="button" className="btn small" onClick={() => restyleSubtitles(style)} title="Apply the selected style to all subtitles">
              <Paintbrush size={13} /> Restyle
            </button>
            <button type="button" className="btn small" onClick={removeSubtitles}>
              <Trash2 size={13} /> Remove
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

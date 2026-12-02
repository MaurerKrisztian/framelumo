import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AudioLines, Captions, Cpu, Download, FileText, FolderOpen, Lock, MessagesSquare, Play, Sparkles, Square, Trash2, Type, Volume2, Wand2, X } from 'lucide-react';
import {
  AppShell,
  Button,
  DropOverlay,
  Field,
  Notice,
  OpenInMenu,
  ProgressBar,
  SaveToLibraryButton,
  Segmented,
  Select,
  Spinner,
  Switch,
  Toaster,
  pickFiles,
  toast,
  useBeforeUnload,
  useFileDrop,
  useIncomingFiles,
  usePersistentState,
  useWebMcpTools,
} from '@framelumo/ui';
import { downloadFile } from '@framelumo/media/download';
import { findGpu, gpuSettingHint } from '@framelumo/media/gpu';
import { formatBytes, formatDuration } from '@framelumo/media/format';
import { pageTitle } from '@framelumo/media/site';
import { parseSubtitles } from '@framelumo/whisper/subtitles';
import { AUDIO_FORMATS, encodeAudio, isAudioFormat, piecesToSrt, type AudioFormat } from './tts/audio';
import { isEngineCached, tts, useEnginePhases, type EnginePhase } from './tts/client';
import { MAX_TEXT, piecesForDialogue, piecesForSubtitles, piecesForText, synthesize, type Rendered, type SpeakPiece } from './tts/generate';
import { LivePlayer } from './tts/player';
import { estimateSeconds, parseDialogue, speakersOf } from './tts/text';
import { castVoices, DEFAULT_VOICE, ENGINES, isLang, LANGUAGES, previewLine, VOICE_MAP, voicesFor, type Engine, type LangId, type Voice } from './tts/voices';
import type { RunRequest } from './webmcp';

/** The tools for AI agents (WebMCP), loaded only in browsers that support it. */
const loadAgentTools = () => import('./webmcp');

const ACCENT: [string, string] = ['#22d3ee', '#a78bfa'];

export type Mode = 'text' | 'dialogue' | 'subtitles';

const EXAMPLES: Record<Mode, string> = {
  text: 'Welcome to Framelumo. Every word you hear was spoken by an AI voice running right here in your browser.\n\nNothing was uploaded: not the text, not the audio. [pause] Paste your own script, pick a voice, and press Generate.',
  dialogue: 'Alex: Did you know this voice runs entirely in your browser?\nSam: Really? Nothing gets uploaded?\nAlex: Not a single word. [pause] Pretty cool, right?\nSam: Very. Let\'s make a podcast intro with it.',
  subtitles: '1\n00:00:00,500 --> 00:00:03,000\nWelcome back to the channel.\n\n2\n00:00:03,400 --> 00:00:06,500\nToday we turn subtitles into a voice-over.\n\n3\n00:00:07,000 --> 00:00:10,000\nEvery line starts exactly on its cue.\n',
};

export interface Result {
  id: string;
  file: File;
  url: string;
  title: string;
  voice: string;
  duration: number;
  srt: string;
  mode: Mode;
  late: number;
}

interface Prefs {
  lang: LangId;
  voice: string;
  speed: number;
  steps: number;
  format: AudioFormat;
  gpu: boolean;
  live: boolean;
}

const DEFAULT_PREFS: Prefs = { lang: 'en-us', voice: 'af_heart', speed: 1, steps: 5, format: 'mp3', gpu: true, live: true };
const isPrefs = (v: unknown): v is Prefs => {
  const p = v as Prefs;
  return !!p && typeof p === 'object' && isLang(p.lang) && typeof p.voice === 'string' && typeof p.speed === 'number' && isAudioFormat(p.format);
};

type Phase = { kind: 'idle' } | { kind: 'running'; label: string; done: number; total: number } | { kind: 'error'; message: string };

const slug = (text: string) =>
  text
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(/\s+/)
    .slice(0, 6)
    .join('-')
    .toLowerCase() || 'speech';

export function App() {
  const [prefs, setPrefs] = usePersistentState<Prefs>('framelumo.tts.prefs', DEFAULT_PREFS, isPrefs);
  const [mode, setMode] = usePersistentState<Mode>('framelumo.tts.mode', 'text', (v): v is Mode => v === 'text' || v === 'dialogue' || v === 'subtitles');
  const [drafts, setDrafts] = usePersistentState<Record<Mode, string>>('framelumo.tts.drafts', { text: '', dialogue: '', subtitles: '' });
  const [cast, setCast] = useState<Record<string, string>>({});
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [results, setResults] = useState<Result[]>([]);
  const [previewing, setPreviewing] = useState<string | null>(null);
  const phases = useEnginePhases();
  // How to get a graphics card for the voices, once it's known there is none (null otherwise).
  const [gpuSetting, setGpuSetting] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void findGpu().then((gpu) => alive && !gpu && setGpuSetting(gpuSettingHint()));
    return () => {
      alive = false;
    };
  }, []);
  const abort = useRef<AbortController | null>(null);
  const player = useRef(new LivePlayer());
  const previews = useRef(new Map<string, HTMLAudioElement>());

  const text = drafts[mode] ?? '';
  const setText = (t: string) => setDrafts((d) => ({ ...d, [mode]: t }));
  const voice: Voice = VOICE_MAP[prefs.voice]?.lang === prefs.lang ? VOICE_MAP[prefs.voice] : VOICE_MAP[DEFAULT_VOICE[prefs.lang]];
  const langVoices = useMemo(() => voicesFor(prefs.lang), [prefs.lang]);

  // Dialogue: give every speaker a voice (keeping choices already made).
  const speakers = useMemo(() => (mode === 'dialogue' ? speakersOf(parseDialogue(text)) : []), [mode, text]);
  useEffect(() => {
    if (!speakers.length) return;
    setCast((c) => {
      const auto = castVoices(prefs.lang, speakers.length);
      const next: Record<string, string> = {};
      speakers.forEach((s, i) => (next[s] = c[s] && VOICE_MAP[c[s]]?.lang === prefs.lang ? c[s] : i === 0 ? voice.id : auto[i]));
      return next;
    });
  }, [speakers.join('\u0001'), prefs.lang]); // speakers as a stable key

  const subtitleInfo = useMemo(() => {
    if (mode !== 'subtitles' || !text.trim()) return null;
    try {
      const caps = parseSubtitles(text);
      return { caps, error: null as string | null };
    } catch (e) {
      return { caps: [], error: (e as Error).message };
    }
  }, [mode, text]);

  const running = phase.kind === 'running';
  useBeforeUnload(running, 'The speech is still being made.');
  useEffect(() => {
    const base = 'Text to Speech · Framelumo';
    document.title = running && phase.total ? `${Math.round((phase.done / phase.total) * 100)}% · ${base}` : pageTitle;
  }, [running, phase]);

  // Text files can be dropped or pasted.
  const openTextFile = useCallback(
    async (files: File[]) => {
      const f = files[0];
      if (!f) return;
      if (f.size > 5_000_000) {
        toast('That file is too large for a text.', { tone: 'error' });
        return;
      }
      const content = await f.text();
      const isSubs = /\.(srt|vtt)$/i.test(f.name) || /-->/.test(content.slice(0, 2000));
      if (isSubs) {
        setMode('subtitles');
        setDrafts((d) => ({ ...d, subtitles: content }));
      } else setDrafts((d) => ({ ...d, [mode === 'subtitles' ? 'text' : mode]: content }));
      if (isSubs !== (mode === 'subtitles')) setMode(isSubs ? 'subtitles' : 'text');
      toast(`Opened ${f.name}`, { tone: 'success' });
    },
    [mode, setDrafts, setMode],
  );
  const dragging = useFileDrop((files) => void openTextFile(files), { accept: '.txt,.md,.srt,.vtt,text/plain', multiple: false, paste: false }, (bad) => toast(`${bad[0].name} isn’t a text or subtitle file.`, { tone: 'error' }));
  // Text and subtitle files opened with the installed app or shared to it.
  useIncomingFiles((r) => {
    const files = r.files.filter((f) => /\.(txt|md|srt|vtt)$/i.test(f.name) || f.type.startsWith('text/'));
    if (files.length) void openTextFile(files);
  });

  const buildPieces = (m: Mode, source: string, v: Voice, castMap: Record<string, string>): SpeakPiece[] => {
    if (m === 'dialogue') {
      const voices = Object.fromEntries(Object.entries(castMap).map(([s, id]) => [s, VOICE_MAP[id] ?? v]));
      return piecesForDialogue(source, voices, v);
    }
    if (m === 'subtitles') return piecesForSubtitles(parseSubtitles(source), v);
    return piecesForText(source, v);
  };

  /** Makes a recording; shared by the button and the AI tools. */
  const run = async (req: RunRequest): Promise<Result> => {
    if (running) throw new Error('Speech is already being made. Wait for it to finish or cancel it.');
    if (req.text.length > MAX_TEXT) throw new Error(`That is ${req.text.length.toLocaleString()} characters; one recording takes up to ${MAX_TEXT.toLocaleString()} (about an hour). Split it into parts.`);
    const v = req.voice;
    const pieces = buildPieces(req.mode, req.text, v, req.cast ?? {});
    abort.current?.abort();
    const ctrl = new AbortController();
    abort.current = ctrl;
    if (req.live) player.current.start();
    setPhase({ kind: 'running', label: 'Starting…', done: 0, total: pieces.filter((p) => p.text).length });
    try {
      const rendered: Rendered = await synthesize(pieces, {
        speed: req.speed,
        steps: req.steps,
        preferGpu: req.gpu,
        signal: ctrl.signal,
        onProgress: (p) => setPhase({ kind: 'running', label: p.phase === 'loading' ? `Loading the ${ENGINES[p.engine ?? 'kokoro'].label} voices…` : 'Speaking…', done: p.done, total: p.total }),
        onPiece: req.live ? (s, rate, at) => player.current.push(s, rate, at) : undefined,
      });
      setPhase({ kind: 'running', label: 'Saving…', done: 1, total: 1 });
      const name = `${slug(req.text)}-${v.name.toLowerCase()}`;
      const file = await encodeAudio(rendered.samples, rendered.sampleRate, req.format, name);
      const result: Result = {
        id: `r${Date.now().toString(36)}`,
        file,
        url: URL.createObjectURL(file),
        title: req.text.replace(/\[[^\]]*\]/g, ' ').replace(/^\s*\d+\s*\n.*-->.*\n/m, '').replace(/\s+/g, ' ').trim().slice(0, 90) || 'Speech',
        voice: req.mode === 'dialogue' && Object.keys(req.cast ?? {}).length > 1 ? `${Object.keys(req.cast ?? {}).length} voices` : v.name,
        duration: rendered.duration,
        srt: piecesToSrt(rendered.timeline.map((t) => ({ ...t, text: t.speaker && req.mode === 'dialogue' ? `${t.speaker}: ${t.text}` : t.text }))),
        mode: req.mode,
        late: rendered.late,
      };
      setResults((r) => [result, ...r]);
      setPhase({ kind: 'idle' });
      if (rendered.late) toast(`${rendered.late} line${rendered.late === 1 ? '' : 's'} didn't fit in their time even read faster, so they start a little late.`, { tone: 'info' });
      return result;
    } catch (e) {
      player.current.stop();
      if ((e as Error).name === 'AbortError') {
        setPhase({ kind: 'idle' });
        throw new Error('Canceled.');
      }
      setPhase({ kind: 'error', message: (e as Error).message });
      throw e;
    } finally {
      if (abort.current === ctrl) abort.current = null;
    }
  };

  const generate = () => {
    void run({ mode, text, voice, cast, speed: prefs.speed, steps: prefs.steps, format: prefs.format, gpu: prefs.gpu, live: prefs.live }).catch(() => {});
  };

  const cancel = () => {
    abort.current?.abort();
    tts.cancel();
    player.current.stop();
    setPhase({ kind: 'idle' });
  };

  const preview = async (v: Voice) => {
    previews.current.forEach((a) => a.pause());
    const cached = previews.current.get(v.id);
    if (cached) {
      cached.currentTime = 0;
      void cached.play();
      return;
    }
    if (running) return;
    setPreviewing(v.id);
    try {
      const r = await synthesize([{ text: previewLine(v), voice: v, pause: 0 }], { speed: prefs.speed, steps: prefs.steps, preferGpu: prefs.gpu });
      const file = await encodeAudio(r.samples, r.sampleRate, 'wav', 'preview');
      const audio = new Audio(URL.createObjectURL(file));
      previews.current.set(v.id, audio);
      void audio.play();
    } catch (e) {
      toast((e as Error).message, { tone: 'error' });
    } finally {
      setPreviewing(null);
    }
  };

  const removeResult = (id: string) =>
    setResults((list) => {
      const r = list.find((x) => x.id === id);
      if (r) URL.revokeObjectURL(r.url);
      return list.filter((x) => x.id !== id);
    });

  // The same actions for AI agents (WebMCP).
  const runRef = useRef(run);
  runRef.current = run;
  useWebMcpTools(loadAgentTools, (m) =>
    m.ttsTools({
      run: (req) => {
        // Show what the agent asked for in the editor too.
        setMode(req.mode);
        setDrafts((d) => ({ ...d, [req.mode]: req.text }));
        setPrefs((p) => ({ ...p, lang: req.voice.lang, voice: req.voice.id }));
        return runRef.current(req);
      },
      state: () => ({ prefs, mode, phase, results, phases, voice }),
    }),
  );

  const chars = text.length;
  const engineUsed = new Set<Engine>([voice.engine, ...(mode === 'dialogue' ? Object.values(cast).map((id) => VOICE_MAP[id]?.engine).filter((e): e is Engine => !!e) : [])]);
  const usesSupertonic = engineUsed.has('supertonic');
  const canGenerate = !running && (mode === 'subtitles' ? !!subtitleInfo?.caps.length : !!text.trim());

  return (
    <AppShell title="Text to Speech" icon="./favicon.svg" accent={ACCENT} tool="text-to-speech">
      <DropOverlay visible={dragging} label="Drop a text or subtitle file" />
      <div className="tts-hero fl-hero">
        <h2>
          Natural voices, <span className="fl-grad">made on your device</span>
        </h2>
        <p>Turn scripts, articles and subtitles into speech with AI voices that run in your browser. Free, private, no limits on what you can make.</p>
      </div>
      <div className="tts-layout">
        <section className="tts-main">
          <div className="fl-panel tts-editor">
            <div className="tts-editor-head">
              <Segmented<Mode>
                label="What to read"
                value={mode}
                onChange={setMode}
                options={[
                  { value: 'text', label: <span className="tts-tab"><Type aria-hidden="true" /> Text</span> },
                  { value: 'dialogue', label: <span className="tts-tab"><MessagesSquare aria-hidden="true" /> Dialogue</span> },
                  { value: 'subtitles', label: <span className="tts-tab"><Captions aria-hidden="true" /> Subtitles</span> },
                ]}
              />
              <div className="tts-editor-tools">
                <Button size="sm" variant="ghost" icon={<Sparkles />} onClick={() => setText(EXAMPLES[mode])} title="Fill in an example">
                  Example
                </Button>
                <Button size="sm" variant="ghost" icon={<FolderOpen />} onClick={async () => void openTextFile(await pickFiles('.txt,.md,.srt,.vtt,text/plain', false))} title="Open a .txt, .srt or .vtt file">
                  Open
                </Button>
                {text && <Button size="sm" variant="ghost" iconOnly icon={<X />} title="Clear" onClick={() => setText('')} />}
              </div>
            </div>
            <textarea
              className="tts-textarea"
              value={text}
              onChange={(e) => setText(e.target.value)}
              spellCheck
              aria-label={mode === 'subtitles' ? 'Subtitles (SRT or VTT)' : 'Text to read'}
              placeholder={
                mode === 'dialogue'
                  ? 'Write one line per speaker:\n\nAlex: Hello there!\nSam: Hi, Alex.'
                  : mode === 'subtitles'
                    ? 'Paste SRT or VTT subtitles, or open a subtitle file. Each line is spoken at its time, ready to lay under your video.'
                    : 'Type or paste your text. Add [pause] or [pause 2s] for a break; a blank line starts a new paragraph.'
              }
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && canGenerate) generate();
              }}
            />
            <div className="tts-editor-foot fl-num">
              {mode === 'subtitles' ? (
                subtitleInfo?.error ? (
                  <span className="tts-warn">{subtitleInfo.error}</span>
                ) : subtitleInfo?.caps.length ? (
                  <span>
                    {subtitleInfo.caps.length} lines · {formatDuration(subtitleInfo.caps[subtitleInfo.caps.length - 1].end)} long · each line starts on its cue
                  </span>
                ) : (
                  <span>SRT or VTT</span>
                )
              ) : (
                <span>
                  {chars.toLocaleString()} characters{chars > 0 && <> · about {formatDuration(Math.max(1, estimateSeconds(text, prefs.speed)))}</>}
                  {chars > MAX_TEXT && <span className="tts-warn"> · too long for one recording</span>}
                </span>
              )}
              <span className="tts-kbd-hint">Ctrl+Enter to generate</span>
            </div>
          </div>

          {mode === 'dialogue' && speakers.length > 0 && (
            <div className="fl-panel fl-panel-pad tts-cast">
              <div className="fl-section-title">Voices for the speakers</div>
              {speakers.map((s) => (
                <div key={s} className="tts-cast-row">
                  <span className="tts-cast-name" title={s}>
                    {s}
                  </span>
                  <Select label={`Voice for ${s}`} value={cast[s] ?? voice.id} onChange={(id) => setCast((c) => ({ ...c, [s]: id }))} options={langVoices.map((v) => ({ value: v.id, label: `${v.name} · ${v.gender}${v.engine === 'supertonic' && prefs.lang.startsWith('en') ? ' · fast' : ''}` }))} />
                  <Button size="sm" variant="ghost" iconOnly icon={previewing === cast[s] ? <Spinner /> : <Play />} title="Preview" disabled={!!previewing} onClick={() => VOICE_MAP[cast[s]] && void preview(VOICE_MAP[cast[s]])} />
                </div>
              ))}
            </div>
          )}

          {phase.kind === 'error' && (
            <Notice tone="error" title="Something went wrong">
              {phase.message}
            </Notice>
          )}

          {results.length > 0 && (
            <div className="tts-results">
              <div className="fl-section-title">Made in this session</div>
              {results.map((r) => (
                <ResultCard key={r.id} r={r} onRemove={() => removeResult(r.id)} />
              ))}
            </div>
          )}
        </section>

        <aside className="tts-side">
          <div className="fl-panel fl-panel-pad">
            <Field label="Language">
              <Select<LangId> label="Language" value={prefs.lang} onChange={(lang) => setPrefs({ ...prefs, lang, voice: DEFAULT_VOICE[lang] })} options={LANGUAGES.map((l) => ({ value: l.id, label: l.label }))} />
            </Field>
            <div className="fl-field">
              <div className="fl-label">
                <span>{mode === 'dialogue' ? 'Narrator / first speaker' : 'Voice'}</span>
              </div>
              <VoiceList voices={langVoices} value={voice.id} onChange={(id) => setPrefs({ ...prefs, voice: id })} onPreview={(v) => void preview(v)} previewing={previewing} />
            </div>
            <Field label="Speed" aside={`${prefs.speed.toFixed(2)}×`}>
              <input className="fl-range tts-range" type="range" min={0.5} max={2} step={0.05} value={prefs.speed} onChange={(e) => setPrefs({ ...prefs, speed: Number(e.target.value) })} aria-label="Speaking speed" />
            </Field>
            {usesSupertonic && (
              <Field label="Quality" hint="Supertonic voices: more steps sound smoother but take longer.">
                <Segmented<number>
                  label="Quality"
                  value={prefs.steps}
                  onChange={(steps) => setPrefs({ ...prefs, steps })}
                  options={[
                    { value: 3, label: 'Fast' },
                    { value: 5, label: 'Balanced' },
                    { value: 10, label: 'Best' },
                  ]}
                />
              </Field>
            )}
            <Field label="Save as" hint={AUDIO_FORMATS[prefs.format].hint}>
              <Segmented<AudioFormat> label="File format" value={prefs.format} onChange={(format) => setPrefs({ ...prefs, format })} options={(Object.keys(AUDIO_FORMATS) as AudioFormat[]).map((f) => ({ value: f, label: AUDIO_FORMATS[f].label }))} />
            </Field>
            <div className="fl-field">
              <Switch checked={prefs.live} onChange={(live) => setPrefs({ ...prefs, live })} label="Play while it's being made" hint="Start listening after the first sentence." />
            </div>
            <div className="fl-field">
              <Switch checked={prefs.gpu} onChange={(gpu) => setPrefs({ ...prefs, gpu })} label="Use the graphics card" hint={gpuHint(phases[voice.engine], voice.engine, prefs.gpu, gpuSetting)} />
            </div>

            <div className="tts-actions">
              {running ? (
                <>
                  <ProgressBar value={phase.total ? phase.done / phase.total : null} label="Progress" />
                  <div className="tts-status">
                    <span className="fl-dim fl-num">
                      {phase.label} {phase.total > 1 ? `${phase.done} / ${phase.total}` : ''}
                    </span>
                    <Button size="sm" variant="ghost" icon={<Square />} onClick={cancel}>
                      Stop
                    </Button>
                  </div>
                </>
              ) : (
                <Button variant="primary" size="lg" block icon={<Wand2 />} disabled={!canGenerate} onClick={generate}>
                  Generate speech
                </Button>
              )}
            </div>
            <ModelStatus engines={[...engineUsed]} phases={phases} gpu={prefs.gpu} />
          </div>
          <ul className="tts-points">
            <li>
              <Lock aria-hidden="true" /> Your text never leaves this device.
            </li>
            <li>
              <Cpu aria-hidden="true" /> The voices download once ({ENGINES.kokoro.cpu.mb}–{ENGINES.supertonic.cpu.mb} MB), then work offline.
            </li>
            <li>
              <AudioLines aria-hidden="true" /> Use the audio anywhere: videos, podcasts, presentations.
            </li>
          </ul>
        </aside>
      </div>
      <Toaster />
    </AppShell>
  );
}

/** `setting`: how to turn WebGPU on in this browser, when it's off and a setting would help. */
function gpuHint(p: EnginePhase, engine: Engine, gpu: boolean, setting: string | null): string {
  if (p.phase === 'ready') return `Running on the ${p.device === 'webgpu' ? 'graphics card (WebGPU)' : 'processor (WebAssembly)'}.${p.device === 'wasm' && gpu && setting ? ` ${setting}` : ''}`;
  if (gpu && setting) return `Much faster when WebGPU is available. ${setting}`;
  const e = ENGINES[engine];
  return gpu && e.gpu.mb !== e.cpu.mb ? `Much faster with WebGPU; the GPU model is a larger download (${e.gpu.mb} MB).` : 'Much faster when WebGPU is available.';
}

function VoiceList({ voices, value, onChange, onPreview, previewing }: { voices: Voice[]; value: string; onChange: (id: string) => void; onPreview: (v: Voice) => void; previewing: string | null }) {
  const groups = useMemo(() => {
    const map = new Map<Engine, Voice[]>();
    for (const v of voices) map.set(v.engine, [...(map.get(v.engine) ?? []), v]);
    return [...map.entries()];
  }, [voices]);
  return (
    <div className="tts-voices" role="radiogroup" aria-label="Voice">
      {groups.map(([engine, list]) => (
        <div key={engine} className="tts-voice-group">
          {groups.length > 1 && (
            <div className="tts-voice-group-head">
              {ENGINES[engine].label} <span>· {ENGINES[engine].blurb}</span>
            </div>
          )}
          {list.map((v) => (
            <div key={v.id} className={`tts-voice${v.id === value ? ' is-on' : ''}`}>
              <button type="button" role="radio" aria-checked={v.id === value} className="tts-voice-main" onClick={() => onChange(v.id)}>
                <span className={`tts-avatar tts-avatar-${v.gender}`} aria-hidden="true">
                  {v.name[0]}
                </span>
                <span className="tts-voice-text">
                  <span className="tts-voice-name">
                    {v.name}
                    {v.grade && v.grade.startsWith('A') && <span className="tts-badge">Best</span>}
                    {v.grade && v.grade.startsWith('B') && <span className="tts-badge tts-badge-soft">Great</span>}
                  </span>
                  <span className="tts-voice-meta">
                    {v.gender === 'female' ? 'Female' : 'Male'}
                    {v.style ? ` · ${v.style}` : ''}
                  </span>
                </span>
              </button>
              <button type="button" className="tts-voice-play" title={`Hear ${v.name}`} aria-label={`Preview ${v.name}`} disabled={!!previewing} onClick={() => onPreview(v)}>
                {previewing === v.id ? <Spinner /> : <Volume2 aria-hidden="true" />}
              </button>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

function ModelStatus({ engines, phases, gpu }: { engines: Engine[]; phases: Record<Engine, EnginePhase>; gpu: boolean }) {
  const [cached, setCached] = useState<Record<string, boolean>>({});
  useEffect(() => {
    void Promise.all(engines.map(async (e) => [e, await isEngineCached(ENGINES[e].repo)] as const)).then((l) => setCached(Object.fromEntries(l)));
  }, [engines.join(','), phases.kokoro.phase, phases.supertonic.phase]); // re-check when models load
  return (
    <div className="tts-models">
      {engines.map((e) => {
        const p = phases[e];
        const info = ENGINES[e];
        const mb = gpu ? info.gpu.mb : info.cpu.mb;
        if (p.phase === 'downloading')
          return (
            <div key={e} className="tts-model">
              <span>
                Downloading the {info.label} voices ({formatBytes(p.total || mb * 1e6)}). Only once; then they work offline.
              </span>
              <ProgressBar value={p.total ? p.loaded / p.total : null} label="Model download" />
            </div>
          );
        if (p.phase === 'error')
          return (
            <Notice key={e} tone="error" title={`The ${info.label} voices couldn't start`}>
              {p.message}
            </Notice>
          );
        return (
          <p key={e} className="tts-model-line fl-dim">
            {p.phase === 'ready' ? `${info.label} voices ready` : p.phase === 'loading' ? `Starting the ${info.label} voices…` : cached[e] ? `${info.label} voices downloaded, work offline` : `${info.label} voices: ${mb} MB download on first use`}
            <span className="fl-faint"> · {info.license}</span>
          </p>
        );
      })}
    </div>
  );
}

function ResultCard({ r, onRemove }: { r: Result; onRemove: () => void }) {
  return (
    <div className="fl-panel tts-result">
      <div className="tts-result-head">
        <span className="tts-result-icon">
          <FileText aria-hidden="true" />
        </span>
        <div className="tts-result-body">
          <div className="tts-result-title" title={r.title}>
            {r.title}
          </div>
          <div className="fl-dim tts-result-meta fl-num">
            {r.voice} · {formatDuration(r.duration)} · {r.file.name.split('.').pop()?.toUpperCase()} · {formatBytes(r.file.size)}
          </div>
        </div>
        <Button size="sm" variant="ghost" iconOnly icon={<Trash2 />} title="Remove" onClick={onRemove} />
      </div>
      <audio className="tts-audio" src={r.url} controls preload="metadata" />
      <div className="tts-result-actions">
        <Button size="sm" variant="primary" icon={<Download />} onClick={() => downloadFile(r.file, r.file.name)}>
          Download
        </Button>
        <SaveToLibraryButton file={r.file} from="text-to-speech" />
        <OpenInMenu file={r.file} from="text-to-speech" size="sm" save={false} />
        <Button size="sm" variant="ghost" icon={<Captions />} title="Subtitles that match this recording" onClick={() => downloadFile(new Blob([r.srt], { type: 'text/plain' }), r.file.name.replace(/\.[^.]+$/, '.srt'))}>
          SRT
        </Button>
      </div>
    </div>
  );
}

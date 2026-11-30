import { AudioWaveform, Mic, PaintBucket, Snowflake, Square, Volume2, Wand2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createClip } from '../../core/defaults';
import { formatDuration } from '../../core/time';
import { clipEnd, firstTrackOfKind, insertClip, mainVideoTrack, splitAtTime, trackClips } from '../../core/timeline';
import type { ID } from '../../core/types';
import { media } from '../../media/media-manager';
import { previews } from '../../media/previews';
import { engine } from '../../playback/engine';
import { addColorClip, findSilences, importFiles, normalizeClips, removeSilences } from '../../state/actions';
import { useEditor, usePlayhead } from '../../state/store';
import { Slider } from '../common/controls';

function useAudioTargets(): ID[] {
  const selection = useEditor((s) => s.selection);
  const clips = useEditor((s) => s.project.clips);
  const assets = useEditor((s) => s.project.assets);
  return useMemo(() => {
    const sel = selection.map((id) => clips[id]).filter(Boolean);
    const pool = sel.length ? sel : Object.values(clips);
    return pool.filter((c) => (c.type === 'video' || c.type === 'audio') && c.assetId && assets[c.assetId]?.hasAudio && !c.muted).map((c) => c.id);
  }, [selection, clips, assets]);
}

export function ToolsPanel() {
  return (
    <div className="panel-body">
      <SilenceTool />
      <NormalizeTool />
      <VoiceoverTool />
      <div className="tool-card">
        <h4>
          <Snowflake size={15} /> Freeze frame
        </h4>
        <span className="hint">Inserts a 2 second still of the current frame at the playhead on the main track.</span>
        <button type="button" className="btn" onClick={() => void freezeFrame()}>
          Freeze current frame
        </button>
      </div>
      <div className="tool-card">
        <h4>
          <PaintBucket size={15} /> Color clip
        </h4>
        <span className="hint">A solid color card — great as a background or title card behind text.</span>
        <div className="row">
          {['#000000', '#ffffff', '#111827', '#7c5cff', '#0ea5e9', '#f43f5e', '#f59e0b'].map((c) => (
            <button
              key={c}
              type="button"
              title={`Add ${c}`}
              onClick={() => addColorClip(c)}
              style={{ width: 26, height: 26, borderRadius: 6, border: '1px solid var(--border-strong)', background: c }}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

function SilenceTool() {
  const targets = useAudioTargets();
  const selection = useEditor((s) => s.selection);
  const [threshold, setThreshold] = useState(-38);
  const [minSilence, setMinSilence] = useState(0.6);
  const [padding, setPadding] = useState(0.12);
  const [, force] = useState(0);
  useEffect(() => previews.subscribe(() => force((x) => x + 1)), []);
  const clips = useEditor((s) => s.project.clips);
  const opts = { thresholdDb: threshold, minSilence, padding };
  let found = 0;
  let total = 0;
  let pending = 0;
  for (const id of targets) {
    const c = clips[id];
    if (!c?.assetId) continue;
    const pk = previews.getPeaks(c.assetId);
    if (!pk?.done) {
      pending++;
      continue;
    }
    for (const r of findSilences(c, opts)) {
      found++;
      total += (r.end - r.start) / c.speed;
    }
  }
  return (
    <div className="tool-card">
      <h4>
        <AudioWaveform size={15} /> Remove silences
      </h4>
      <span className="hint">
        Cuts out quiet parts of {selection.length ? 'the selected clips' : 'all clips with sound'} and closes the gaps. Perfect for talking-head videos & podcasts.
      </span>
      <Slider label="Threshold" value={threshold} min={-70} max={-15} step={1} defaultValue={-38} format={(v) => `${v} dB`} onChange={setThreshold} />
      <Slider label="Min. silence" value={minSilence} min={0.2} max={3} step={0.05} defaultValue={0.6} format={(v) => `${v.toFixed(2)}s`} onChange={setMinSilence} />
      <Slider label="Keep padding" value={padding} min={0} max={0.5} step={0.01} defaultValue={0.12} format={(v) => `${v.toFixed(2)}s`} onChange={setPadding} />
      <div className="hint">
        {targets.length === 0
          ? 'No clips with audio.'
          : pending
            ? 'Analyzing audio…'
            : found
              ? `Found ${found} silent part${found > 1 ? 's' : ''} · ${formatDuration(total)} will be removed`
              : 'No silences found with these settings.'}
      </div>
      <button
        type="button"
        className="btn primary"
        disabled={!found}
        onClick={() => {
          const r = removeSilences(targets, opts);
          useEditor.getState().toast('success', `Removed ${r.removed} silent part${r.removed === 1 ? '' : 's'} (${formatDuration(r.seconds)})`);
        }}
      >
        <Wand2 size={14} /> Remove silences
      </button>
    </div>
  );
}

function NormalizeTool() {
  const targets = useAudioTargets();
  return (
    <div className="tool-card">
      <h4>
        <Volume2 size={15} /> Normalize volume
      </h4>
      <span className="hint">Sets each clip's volume so its loudest peak reaches −1 dB.</span>
      <button
        type="button"
        className="btn"
        disabled={!targets.length}
        onClick={() => {
          const n = normalizeClips(targets);
          useEditor.getState().toast(n ? 'success' : 'info', n ? `Normalized ${n} clip${n > 1 ? 's' : ''}` : 'Waveforms are still being analyzed, try again in a moment.');
        }}
      >
        Normalize {targets.length ? `${targets.length} clip${targets.length > 1 ? 's' : ''}` : ''}
      </button>
    </div>
  );
}

function VoiceoverTool() {
  const [rec, setRec] = useState<{ mr: MediaRecorder; start: number; at: number } | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const chunks = useRef<Blob[]>([]);
  useEffect(() => {
    if (!rec) return;
    const id = setInterval(() => setElapsed((performance.now() - rec.start) / 1000), 200);
    return () => clearInterval(id);
  }, [rec]);

  const start = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      const mime = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4'].find((m) => MediaRecorder.isTypeSupported(m)) ?? '';
      const mr = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      chunks.current = [];
      mr.ondataavailable = (e) => e.data.size && chunks.current.push(e.data);
      const at = usePlayhead.getState().time;
      mr.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const type = mr.mimeType || 'audio/webm';
        const ext = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm';
        const file = new File(chunks.current, `Voiceover ${new Date().toLocaleTimeString().replace(/:/g, '-')}.${ext}`, { type });
        const [id] = await importFiles([file], { addToTimeline: false });
        if (id) {
          useEditor.getState().update((d) => {
            const meta = d.assets[id];
            const track = firstTrackOfKind(d, 'audio');
            insertClip(d, createClip('audio', track.id, { assetId: id, name: 'Voiceover', start: at, duration: meta.duration }));
          });
        }
      };
      mr.start(250);
      setRec({ mr, start: performance.now(), at });
      setElapsed(0);
      // Play the timeline while recording so you can narrate along.
      if (!engine.isPlaying) void engine.play();
    } catch (e) {
      useEditor.getState().toast('error', `Microphone unavailable: ${(e as Error).message}`);
    }
  };
  const stop = () => {
    rec?.mr.stop();
    setRec(null);
    if (engine.isPlaying) engine.pause();
  };
  return (
    <div className="tool-card">
      <h4>
        <Mic size={15} /> Record voiceover
      </h4>
      <span className="hint">Records from your microphone while the timeline plays, then places it at the playhead.</span>
      {rec ? (
        <button type="button" className="btn danger" onClick={stop}>
          <Square size={13} fill="currentColor" /> Stop · {elapsed.toFixed(1)}s
        </button>
      ) : (
        <button type="button" className="btn" onClick={() => void start()} disabled={typeof MediaRecorder === 'undefined'}>
          <Mic size={14} /> Start recording
        </button>
      )}
    </div>
  );
}

async function freezeFrame() {
  const blob = await engine.snapshot();
  if (!blob) return;
  const t = usePlayhead.getState().time;
  const file = new File([blob], `Freeze ${t.toFixed(2)}s.png`, { type: 'image/png' });
  const [id] = await importFiles([file], { addToTimeline: false });
  if (!id || !media.get(id)) return;
  useEditor.getState().update((d) => {
    const track = mainVideoTrack(d);
    const under = trackClips(d, track.id).find((c) => c.start < t && clipEnd(c) > t);
    if (under) splitAtTime(d, t, [under.id]);
    const clip = createClip('image', track.id, { assetId: id, name: 'Freeze frame', start: t, duration: 2 });
    insertClip(d, clip);
  });
}

import { useEffect, useRef, useState } from 'react';
import { Mic, Pause, Square } from 'lucide-react';
import { Button, Dialog, Notice, Select, Switch, usePersistentState } from '@framelumo/ui';
import { listMicrophones, MicRecorder, type MicDevice } from '../engine/recorder';
import { editor, useEditor } from '../store';
import { formatClock } from './time';

type Phase = 'starting' | 'ready' | 'recording' | 'paused' | 'saving' | 'error';

/** Records from a microphone into the editor: a new file, or inserted at the cursor. */
export function RecordDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const doc = useEditor((s) => s.doc);
  const cursor = useEditor((s) => s.cursor);
  const [device, setDevice] = usePersistentState<string>('framelumo.audio-editor.mic', '');
  const [processing, setProcessing] = usePersistentState<boolean>('framelumo.audio-editor.voiceProcessing', false);
  const [devices, setDevices] = useState<MicDevice[]>([]);
  const [phase, setPhase] = useState<Phase>('starting');
  const [error, setError] = useState('');
  const rec = useRef<MicRecorder | null>(null);
  const meter = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const clock = useRef<HTMLSpanElement>(null);

  // Open the microphone while the dialog is open (and again when the device or setting changes).
  useEffect(() => {
    if (!open) return;
    let alive = true;
    setPhase('starting');
    setError('');
    MicRecorder.open(device || null, processing).then(
      async (r) => {
        if (!alive) return r.close();
        rec.current = r;
        setPhase('ready');
        setDevices(await listMicrophones());
      },
      (e: unknown) => {
        if (!alive) return;
        const name = e instanceof DOMException ? e.name : '';
        setError(
          name === 'NotAllowedError'
            ? 'The microphone is blocked. Allow it in the address bar (the icon on the left), then try again.'
            : name === 'NotFoundError' || name === 'OverconstrainedError'
              ? 'No microphone was found. Plug one in, or choose another.'
              : e instanceof Error
                ? e.message
                : String(e),
        );
        setPhase('error');
        if (device && (name === 'NotFoundError' || name === 'OverconstrainedError')) setDevice('');
      },
    );
    return () => {
      alive = false;
      rec.current?.close();
      rec.current = null;
    };
  }, [open, device, processing, setDevice]);

  // Level meter, clock and the live waveform.
  useEffect(() => {
    if (!open) return;
    let raf = 0;
    const tick = () => {
      const r = rec.current;
      if (r) {
        const lv = r.level();
        const db = lv > 0 ? 20 * Math.log10(lv) : -100;
        if (meter.current) {
          meter.current.style.transform = `scaleX(${Math.max(0, Math.min(1, (db + 60) / 60))})`;
          meter.current.classList.toggle('is-hot', lv > 0.97);
        }
        if (clock.current) clock.current.textContent = formatClock(r.seconds, 1);
        const c = canvas.current;
        if (c) {
          const dpr = Math.min(2, window.devicePixelRatio || 1);
          const w = c.clientWidth;
          const h = c.clientHeight;
          if (c.width !== Math.round(w * dpr)) c.width = Math.round(w * dpr);
          if (c.height !== Math.round(h * dpr)) c.height = Math.round(h * dpr);
          const g = c.getContext('2d')!;
          g.setTransform(dpr, 0, 0, dpr, 0, 0);
          g.clearRect(0, 0, w, h);
          const hist = r.history;
          const n = Math.floor(w / 3);
          const from = Math.max(0, hist.length - n);
          g.fillStyle = '#f472b6';
          for (let i = from; i < hist.length; i++) {
            const v = Math.sqrt(hist[i]) * (h / 2 - 2);
            g.fillRect((i - from) * 3, h / 2 - v, 2, Math.max(1, v * 2));
          }
        }
      }
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [open]);

  const finish = async () => {
    const r = rec.current;
    if (!r) return;
    setPhase('saving');
    const rate = r.sampleRate;
    const channels = r.channels;
    const blocks = await r.finish();
    rec.current = null;
    await editor.addRecording(blocks, rate, channels);
    onClose();
  };

  const where = doc ? `It goes in at the cursor (${formatClock(cursor / doc.sampleRate, 2)}).` : 'It opens as a new file.';

  return (
    <Dialog
      open={open}
      onClose={() => {
        if (phase === 'saving') return;
        onClose();
      }}
      title="Record audio"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={phase === 'saving'}>
            {phase === 'recording' || phase === 'paused' ? 'Discard' : 'Cancel'}
          </Button>
          <Button variant="primary" icon={<Square />} disabled={phase !== 'recording' && phase !== 'paused'} loading={phase === 'saving'} onClick={() => void finish()}>
            Stop and add
          </Button>
        </>
      }
    >
      <div className="ae-rec">
        {phase === 'error' ? (
          <Notice tone="error" title="Can’t record">
            {error}
          </Notice>
        ) : (
          <>
            <div className="ae-rec-main">
              <button
                type="button"
                className={`ae-rec-btn${phase === 'recording' ? ' is-on' : ''}`}
                disabled={phase === 'starting' || phase === 'saving'}
                aria-label={phase === 'recording' ? 'Pause recording' : phase === 'paused' ? 'Continue recording' : 'Start recording'}
                onClick={() => {
                  const r = rec.current;
                  if (!r) return;
                  if (phase === 'recording') {
                    r.pause();
                    setPhase('paused');
                  } else {
                    r.start();
                    setPhase('recording');
                  }
                }}
              >
                {phase === 'recording' ? <Pause aria-hidden="true" /> : <Mic aria-hidden="true" />}
              </button>
              <div className="ae-rec-info">
                <span ref={clock} className="ae-rec-clock fl-mono">
                  0:00.0
                </span>
                <span className="fl-dim">{phase === 'starting' ? 'Starting the microphone…' : phase === 'recording' ? 'Recording' : phase === 'paused' ? 'Paused' : 'Ready'}</span>
              </div>
            </div>
            <canvas ref={canvas} className="ae-rec-wave" aria-hidden="true" />
            <div className="ae-meter-track ae-rec-meter" role="img" aria-label="Microphone level">
              <div ref={meter} className="ae-meter-bar" />
            </div>
          </>
        )}
        {devices.length > 1 && (
          <Select<string> label="Microphone" value={device || devices[0].id} onChange={(v) => setDevice(v)} options={devices.map((d) => ({ value: d.id, label: d.label }))} disabled={phase === 'recording' || phase === 'paused'} />
        )}
        <Switch
          checked={processing}
          onChange={setProcessing}
          disabled={phase === 'recording' || phase === 'paused'}
          label="Voice call processing"
          hint="The browser’s echo cancelling, noise suppression and automatic level. Leave off for music and the best sound."
        />
        <p className="fl-hint">{where} Nothing leaves your device.</p>
      </div>
    </Dialog>
  );
}

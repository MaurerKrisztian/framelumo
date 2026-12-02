import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { Pause, PictureInPicture2, Play, Square, Trash2 } from 'lucide-react';
import { Button, useTicker } from '@framelumo/ui';
import { formatBytes } from '@framelumo/media';
import { pageTitle } from '@framelumo/media/site';
import { discardRecording, getRecorder, stopRecording, togglePause, updateBubble, useSession } from '../session';
import type { RecorderSettings } from '../recorder/settings';

const clock = (s: number) => {
  const t = Math.floor(s);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const r = String(t % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
};

interface DocumentPip {
  requestWindow(opts: { width: number; height: number }): Promise<Window>;
  window: Window | null;
}
const documentPip = (): DocumentPip | undefined => (window as unknown as { documentPictureInPicture?: DocumentPip }).documentPictureInPicture;

/** Copies the page's styles into the floating window so the controls look the same. */
function copyStyles(target: Window) {
  for (const sheet of [...document.styleSheets]) {
    try {
      const style = target.document.createElement('style');
      style.textContent = [...sheet.cssRules].map((r) => r.cssText).join('\n');
      target.document.head.appendChild(style);
    } catch {
      if (sheet.href) {
        const link = target.document.createElement('link');
        link.rel = 'stylesheet';
        link.href = sheet.href;
        target.document.head.appendChild(link);
      }
    }
  }
  for (const v of ['--accent', '--accent-2']) target.document.documentElement.style.setProperty(v, document.documentElement.style.getPropertyValue(v));
}

export function Recording({ settings, onSettings }: { settings: RecorderSettings; onSettings: (s: RecorderSettings) => void }) {
  const { liveStream, liveSize, paused, capturingSystemAudio, phase } = useSession();
  const video = useRef<HTMLVideoElement>(null);
  const [pip, setPip] = useState<Window | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  useTicker(phase === 'recording', 250);
  const rec = getRecorder();
  const elapsed = rec?.elapsed ?? 0;

  useEffect(() => {
    if (video.current) video.current.srcObject = liveStream;
  }, [liveStream]);

  useEffect(() => {
    document.title = `${paused ? '❚❚' : '●'} ${clock(elapsed)} · Recording`;
  }, [elapsed, paused]);
  useEffect(() => () => void (document.title = pageTitle), []);

  // Close the floating window when the recording ends.
  useEffect(() => () => pip?.close(), [pip]);

  const openPip = async () => {
    const api = documentPip();
    if (!api) return;
    const w = await api.requestWindow({ width: 300, height: 76 });
    copyStyles(w);
    w.document.body.classList.add('sr-pip-body');
    w.addEventListener('pagehide', () => setPip(null), { once: true });
    setPip(w);
  };

  const controls = (compact: boolean) => (
    <div className={`sr-bar${compact ? ' is-compact' : ''}`}>
      <span className={`sr-dot${paused ? ' is-paused' : ''}`} aria-hidden="true" />
      <span className="sr-clock fl-mono" aria-live="off">
        {clock(elapsed)}
      </span>
      {!compact && <span className="fl-dim fl-num">{formatBytes(rec?.bytes ?? 0)}</span>}
      <span style={{ flex: 1 }} />
      <Button size={compact ? 'sm' : 'md'} variant="secondary" icon={paused ? <Play /> : <Pause />} onClick={togglePause}>
        {paused ? 'Resume' : 'Pause'}
      </Button>
      <Button size={compact ? 'sm' : 'md'} variant="primary" icon={<Square />} onClick={() => void stopRecording()}>
        Stop
      </Button>
    </div>
  );

  return (
    <div className="sr-recording">
      <div className="sr-live" style={{ '--ar': liveSize ? liveSize.width / liveSize.height : 16 / 9 } as CSSProperties}>
        <video ref={video} autoPlay muted playsInline />
        {paused && <div className="sr-paused">Paused</div>}
      </div>
      {controls(false)}
      <div className="sr-recording-foot">
        {documentPip() && !pip && (
          <Button variant="ghost" icon={<PictureInPicture2 />} onClick={() => void openPip()} title="Keep the timer and buttons on top of other windows">
            Floating controls
          </Button>
        )}
        {settings.camera && settings.mode === 'screen' && (
          <span className="sr-move">
            Camera:
            {(['tl', 'tr', 'bl', 'br'] as const).map((c) => (
              <button
                key={c}
                type="button"
                className={`sr-move-btn${settings.bubbleCorner === c ? ' is-on' : ''}`}
                aria-label={`Move camera to ${c.includes('t') ? 'top' : 'bottom'} ${c.includes('l') ? 'left' : 'right'}`}
                onClick={() => {
                  const next = { ...settings, bubbleCorner: c };
                  onSettings(next);
                  updateBubble(next);
                }}
              >
                <span className={`sr-move-dot sr-corner-${c}`} />
              </button>
            ))}
          </span>
        )}
        <span style={{ flex: 1 }} />
        {confirmDiscard ? (
          <>
            <span className="fl-dim">Throw this recording away?</span>
            <Button variant="danger" size="sm" onClick={() => void discardRecording()}>
              Discard
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setConfirmDiscard(false)}>
              Keep recording
            </Button>
          </>
        ) : (
          <Button variant="ghost" size="sm" icon={<Trash2 />} onClick={() => setConfirmDiscard(true)}>
            Discard
          </Button>
        )}
      </div>
      {settings.mode === 'screen' && settings.systemAudio && !capturingSystemAudio && (
        <p className="fl-hint">No computer sound is being recorded. To include it, stop and choose a tab or screen with “Share audio” ticked.</p>
      )}
      {pip && createPortal(controls(true), pip.document.body)}
    </div>
  );
}

export function Countdown({ value, onCancel }: { value: number; onCancel: () => void }) {
  return (
    <div className="sr-countdown-overlay" role="status">
      <div className="sr-countdown-num" key={value}>
        {value}
      </div>
      <p>Recording starts in a moment…</p>
      <Button variant="secondary" onClick={onCancel}>
        Cancel
      </Button>
    </div>
  );
}

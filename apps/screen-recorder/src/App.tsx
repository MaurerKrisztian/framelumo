import { useEffect, useMemo } from 'react';
import { Infinity as InfinityIcon, Lock, MonitorPlay, Pause, Zap } from 'lucide-react';
import { AppShell, Notice, Spinner, Toaster, useBeforeUnload, usePersistentState, useWebMcpTools } from '@framelumo/ui';
import { pageTitle } from '@framelumo/media/site';
import { Setup } from './components/Setup';
import { Countdown, Recording } from './components/Recording';
import { AreaSelector } from './components/AreaSelector';
import { Review } from './components/Review';
import { Library } from './components/Library';
import { canEncode } from './recorder/devices';
import { DEFAULT_SETTINGS, sanitizeSettings, type RecorderSettings } from './recorder/settings';
import { cancelCountdown, clearError, initLibrary, useSession } from './session';

/** The tools for AI agents (WebMCP), loaded only in browsers that support it. */
const loadAgentTools = () => import('./webmcp');

const ACCENT: [string, string] = ['#f43f5e', '#a78bfa'];

export function App() {
  const { phase, countdown, error, review, selectStream } = useSession();
  const [stored, setStored] = usePersistentState<RecorderSettings>('framelumo.recorder.settings', DEFAULT_SETTINGS);
  const settings = useMemo(() => sanitizeSettings(stored), [stored]);

  useEffect(() => void initLibrary(), []);
  useWebMcpTools(loadAgentTools, (m) => m.recorderTools());
  // The shared window usually gets the focus, so show the countdown in the tab title too.
  useEffect(() => {
    if (phase === 'countdown') document.title = `Recording in ${countdown}…`;
    else if (phase === 'select') document.title = 'Select the area to record · Screen Recorder';
    else if (phase === 'setup' || phase === 'review') document.title = pageTitle;
  }, [phase, countdown]);
  useBeforeUnload(phase === 'recording' || phase === 'countdown' || phase === 'saving', 'A recording is in progress.');

  return (
    <AppShell title="Screen Recorder" icon="./favicon.svg" accent={ACCENT} tool="screen-recorder">
      {!canEncode() && (
        <div style={{ marginBottom: 16 }}>
          <Notice tone="error" title="Your browser can’t record video">
            Use a recent Chrome, Edge, Firefox or Safari.
          </Notice>
        </div>
      )}
      {error && phase === 'setup' && (
        <div style={{ marginBottom: 16 }}>
          <Notice tone="error" action={<button className="fl-btn fl-btn-sm fl-btn-ghost" onClick={clearError}>Dismiss</button>}>
            {error}
          </Notice>
        </div>
      )}

      {phase === 'setup' && (
        <>
          <div className="fl-hero sr-hero">
            <h2>
              Record your screen, <span className="fl-grad">straight to MP4</span>
            </h2>
            <p>Screen, window or tab, with your camera and microphone. Saved on your device as you record: no sign-up, no time limit, no watermark.</p>
          </div>
          <Setup settings={settings} onChange={setStored} />
          <Library />
          <ul className="fl-features">
            <li className="fl-feature">
              <Lock aria-hidden="true" />
              <div>
                <h3>Private</h3>
                <p>Recordings are made and kept on your device. Nothing is uploaded.</p>
              </div>
            </li>
            <li className="fl-feature">
              <InfinityIcon aria-hidden="true" />
              <div>
                <h3>No time limit</h3>
                <p>Video is written to disk while you record, so long recordings don’t fill up memory.</p>
              </div>
            </li>
            <li className="fl-feature">
              <Zap aria-hidden="true" />
              <div>
                <h3>Ready to share</h3>
                <p>Real MP4 files that play everywhere. Compress for Discord or add subtitles in one click.</p>
              </div>
            </li>
            <li className="fl-feature">
              <Pause aria-hidden="true" />
              <div>
                <h3>Pause and resume</h3>
                <p>Take a break mid-recording; floating controls stay on top of other windows.</p>
              </div>
            </li>
          </ul>
        </>
      )}

      {phase === 'select' && selectStream && <AreaSelector stream={selectStream} settings={settings} onSettings={setStored} />}
      {phase === 'countdown' && <Countdown value={countdown} onCancel={cancelCountdown} />}
      {phase === 'recording' && <Recording settings={settings} onSettings={setStored} />}
      {phase === 'saving' && (
        <div className="sr-saving" role="status">
          <Spinner />
          <span>Saving your recording…</span>
        </div>
      )}
      {phase === 'review' && review && <Review review={review} />}
      {phase === 'review' && <Library />}
      <Toaster />
      {phase === 'setup' && (
        <p className="sr-tip fl-faint">
          <MonitorPlay aria-hidden="true" /> Tip: share a single tab to include its sound on any computer. The recording stops automatically when you stop sharing.
        </p>
      )}
    </AppShell>
  );
}

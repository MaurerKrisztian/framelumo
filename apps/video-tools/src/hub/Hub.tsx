import { Lock, Zap } from 'lucide-react';
import { AppShell } from '@framelumo/ui';
import { ACCENT, PAGES } from '../pages';

/** /video-tools/: the list of quick tools (also linked from the home page). */
export default function Hub() {
  return (
    <AppShell title="Quick Video Tools" icon="./favicon.svg" accent={ACCENT} tool="video-tools">
      <div className="fl-hero">
        <h2>
          Small fixes, <span className="fl-grad">done in seconds</span>
        </h2>
        <p>Single-purpose tools for everyday video chores. Pick one, drop your file, download the result. Everything runs in your browser.</p>
      </div>
      <ul className="vt-hub">
        {PAGES.map((p) => (
          <li key={p.path}>
            <a href={`./${p.path}/`}>
              <img src={`./icons/${p.path}.svg`} alt="" width={44} height={44} />
              <span>
                <strong>{p.title}</strong>
                <span className="fl-dim">{p.description}</span>
              </span>
            </a>
          </li>
        ))}
      </ul>
      <ul className="fl-features">
        <li className="fl-feature">
          <Zap aria-hidden="true" />
          <div>
            <h3>Fast</h3>
            <p>Rotating and muting copy the video without re-encoding, so even big files take seconds.</p>
          </div>
        </li>
        <li className="fl-feature">
          <Lock aria-hidden="true" />
          <div>
            <h3>Private</h3>
            <p>Your videos never leave your device. No account, no watermark, works offline.</p>
          </div>
        </li>
      </ul>
    </AppShell>
  );
}

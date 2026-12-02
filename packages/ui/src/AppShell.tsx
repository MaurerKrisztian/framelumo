import { createElement, useEffect, useId, type CSSProperties, type ReactNode } from 'react';
import { ShieldCheck } from 'lucide-react';
import { defineBrandElement } from '@framelumo/media/brand';
import { siteRoot } from '@framelumo/media/site';
import type { ToolSlug } from '@framelumo/media/tools';
import { MyFilesButton, type LibraryImport } from './library';
import { useSiteTools } from './webmcp';

export interface AppShellProps {
  /** Tool name shown in the header, e.g. "Video Compressor". */
  title: string;
  /** URL of the tool's icon (an SVG in the app's public folder). */
  icon?: string;
  /** Two accent colours for buttons, highlights and the page glow. */
  accent?: [string, string];
  /** Extra controls on the right of the header. */
  actions?: ReactNode;
  /** Footer content; a default privacy line is shown when omitted. */
  footer?: ReactNode;
  /** Slug of this tool (left out of "Open in" lists, recorded as the source of saved files). */
  tool?: ToolSlug;
  /** How this tool opens files from My files (the header button lists them with "Use here"). */
  library?: LibraryImport;
  children: ReactNode;
}

/** The Framelumo logo mark (same artwork as the site favicon). */
export function BrandMark() {
  const id = useId();
  return (
    <svg viewBox="0 0 64 64" aria-hidden="true">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#8fb4ff" />
          <stop offset="1" stopColor="#c58fff" />
        </linearGradient>
      </defs>
      <rect x="4" y="4" width="56" height="56" rx="14" fill="#16181f" />
      <rect x="16" y="18" width="32" height="28" rx="5" fill="none" stroke={`url(#${id})`} strokeWidth="4" />
      <circle cx="32" cy="32" r="6" fill={`url(#${id})`} />
    </svg>
  );
}

/**
 * The Framelumo logo and name linking to the home page, with a menu of every tool on hover.
 * `current` is the slug of the tool on screen (highlighted in the menu).
 */
export function BrandLink({ current }: { current?: string }) {
  defineBrandElement();
  return createElement('framelumo-brand', { current });
}

/**
 * Ref of the slot between the tool and the footer: moves the page's About section into it. The
 * section is static HTML added after #root when the site is assembled (scripts/seo.mjs), so search
 * engines read it without running the app; it stays hidden until it is here (styles.css).
 */
function placeAboutSection(slot: HTMLDivElement | null) {
  const about = document.getElementById('fl-about');
  if (slot && about && about.parentElement !== slot) slot.appendChild(about);
}

/**
 * Page layout shared by every tool: a sticky header with a link back to the Framelumo home page,
 * the tool's name and a privacy badge, the page content, the page's About section (in the built
 * site), and a footer.
 */
export function AppShell({ title, icon, accent, actions, footer, tool, library, children }: AppShellProps) {
  const home = siteRoot();
  useSiteTools(tool);
  useEffect(() => {
    if (!accent) return;
    const root = document.documentElement;
    root.style.setProperty('--accent', accent[0]);
    root.style.setProperty('--accent-2', accent[1]);
  }, [accent]);

  return (
    <div className="fl-shell" style={accent ? ({ '--accent': accent[0], '--accent-2': accent[1] } as CSSProperties) : undefined}>
      <header className="fl-header">
        <BrandLink current={tool} />
        <span className="fl-header-sep" aria-hidden="true" />
        <div className="fl-app-title">
          {icon && <img src={icon} alt="" width={26} height={26} />}
          <h1>{title}</h1>
        </div>
        <div className="fl-header-actions">
          {actions}
          <MyFilesButton from={tool} importTo={library} />
          <span className="fl-private" title="Files are processed on this device and never uploaded">
            <ShieldCheck aria-hidden="true" />
            <span>Private · runs on your device</span>
          </span>
        </div>
      </header>
      <main className="fl-main" id="main">
        {children}
      </main>
      <div className="fl-about-slot" ref={placeAboutSection} />
      <footer className="fl-footer">
        {footer ?? (
          <p>
            Part of <a href={home}>Framelumo</a>, free tools that run in your browser. Your files never leave your device.
          </p>
        )}
      </footer>
    </div>
  );
}

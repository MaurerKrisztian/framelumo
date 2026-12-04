/**
 * The Framelumo brand link at the top left of every tool: the logo and name, linking to the home
 * page, with a compact menu of all the tools that opens on hover (or keyboard focus).
 *
 * It is a framework-free custom element, so tools on any React version (or none) show exactly the
 * same thing: `<framelumo-brand current="video-compressor"></framelumo-brand>` after calling
 * `defineBrandElement()`. Its styles live in a shadow root, so the app's own CSS can't change it.
 * `size="large"` is the bigger version for the home page (its font comes from `--fl-brand-font`).
 */
import { siteRoot } from './site';

interface BrandTool {
  /** URL folder of the tool (relative to the site root). */
  slug: string;
  /** Short name for the menu. */
  title: string;
  /** Icon path inside the tool's folder. */
  icon: string;
}

/** The tools in home-page order (keep in step with `framelumo.order` in each app's package.json). */
export const BRAND_TOOLS: BrandTool[] = [
  { slug: 'video-editor', title: 'Video Editor', icon: 'favicon.svg' },
  { slug: 'audio-editor', title: 'Audio Editor', icon: 'favicon.svg' },
  { slug: 'music-mixer', title: 'Music Mixer', icon: 'favicon.svg' },
  { slug: 'image-editor', title: 'Image Editor', icon: 'favicon.svg' },
  { slug: 'music-visualizer', title: 'Music Visualizer', icon: 'logo.svg' },
  { slug: 'video-compressor', title: 'Video Compressor', icon: 'favicon.svg' },
  { slug: 'social-reframe', title: 'Social Reframe', icon: 'favicon.svg' },
  { slug: 'subtitle-generator', title: 'Subtitle Generator', icon: 'favicon.svg' },
  { slug: 'text-to-speech', title: 'Text to Speech', icon: 'favicon.svg' },
  { slug: 'audio-cleaner', title: 'Audio Cleaner', icon: 'favicon.svg' },
  { slug: 'vocal-remover', title: 'Vocal Remover', icon: 'favicon.svg' },
  { slug: 'screen-recorder', title: 'Screen Recorder', icon: 'favicon.svg' },
  { slug: 'background-remover', title: 'Background Remover', icon: 'favicon.svg' },
  { slug: 'object-remover', title: 'Object Remover', icon: 'favicon.svg' },
  { slug: 'image-upscaler', title: 'Image Upscaler', icon: 'favicon.svg' },
  { slug: 'image-to-text', title: 'Image to Text', icon: 'favicon.svg' },
  { slug: 'image-compressor', title: 'Image Compressor', icon: 'favicon.svg' },
  { slug: 'zip', title: 'Zip & Unzip', icon: 'favicon.svg' },
];

/** The quick video tools (pages of the `video-tools` app). */
export const BRAND_QUICK_TOOLS: BrandTool[] = [
  { slug: 'video-tools/stabilize-video', title: 'Stabilize', icon: '../icons/stabilize-video.svg' },
  { slug: 'video-tools/rotate-video', title: 'Rotate & Flip', icon: '../icons/rotate-video.svg' },
  { slug: 'video-tools/mute-video', title: 'Remove Audio', icon: '../icons/mute-video.svg' },
  { slug: 'video-tools/change-video-speed', title: 'Change Speed', icon: '../icons/change-video-speed.svg' },
  { slug: 'video-tools/merge-videos', title: 'Merge Videos', icon: '../icons/merge-videos.svg' },
  { slug: 'video-tools/extract-frames', title: 'Extract Frames', icon: '../icons/extract-frames.svg' },
  { slug: 'video-tools/media-info', title: 'Media Info', icon: '../icons/media-info.svg' },
];

const TAG = 'framelumo-brand';

const LOGO = `
<svg viewBox="0 0 64 64" aria-hidden="true" class="logo">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#8fb4ff" />
      <stop offset="1" stop-color="#c58fff" />
    </linearGradient>
  </defs>
  <rect x="4" y="4" width="56" height="56" rx="14" fill="#16181f" />
  <rect x="16" y="18" width="32" height="28" rx="5" fill="none" stroke="url(#g)" stroke-width="4" />
  <circle cx="32" cy="32" r="6" fill="url(#g)" />
</svg>`;

const STYLES = `
:host {
  position: relative;
  display: inline-flex;
  flex: none;
  font-family: 'Inter Variable', Inter, ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
  font-size: 13px;
  font-style: normal;
  letter-spacing: normal;
  text-transform: none;
  line-height: 1.2;
  z-index: 60;
}
a { color: inherit; text-decoration: none; }
.brand {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 5px 8px 5px 4px;
  border-radius: 8px;
  color: #a3a6b8;
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
  transition: color 0.12s, background-color 0.12s;
}
:host(:hover) .brand, .brand:focus-visible {
  color: #f2f3f8;
  background: rgba(255, 255, 255, 0.07);
}
.brand:focus-visible, .menu a:focus-visible { outline: 2px solid #8fb4ff; outline-offset: 1px; }
.logo { width: 24px; height: 24px; flex: none; display: block; }
.chev {
  width: 12px; height: 12px; flex: none; margin-left: -2px; opacity: 0.55;
  transition: transform 0.15s, opacity 0.15s;
}
:host(:hover) .chev, :host(:focus-within) .chev { transform: rotate(180deg); opacity: 0.9; }

/* The panel sits a few pixels below the link; its padding bridges the gap so the pointer can cross it. */
.pop {
  position: absolute;
  top: 100%;
  left: 0;
  padding-top: 6px;
  visibility: hidden;
  opacity: 0;
  transform: translateY(-4px);
  transition: opacity 0.14s ease, transform 0.14s ease, visibility 0s linear 0.14s;
  transition-delay: 0.12s;
}
:host(:focus-within) .pop {
  visibility: visible; opacity: 1; transform: none; transition-delay: 0s;
}
@media (hover: hover) {
  :host(:hover) .pop { visibility: visible; opacity: 1; transform: none; transition-delay: 0.06s; }
}
.menu {
  width: 376px;
  max-width: calc(100vw - 16px);
  max-height: calc(100vh - 80px);
  overflow: hidden auto;
  box-sizing: border-box;
  padding: 6px;
  background: #15161d;
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 12px;
  box-shadow: 0 18px 44px rgba(0, 0, 0, 0.55), 0 2px 8px rgba(0, 0, 0, 0.35);
  color: #d9dbe5;
}
.label {
  display: block;
  margin: 2px 0 2px;
  padding: 4px 8px;
  border-radius: 6px;
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #6f7286;
}
.label:hover { color: #c9cbd6; }
.grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1px; margin: 0; padding: 0; list-style: none; }
.grid.quick { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.grid > li { min-width: 0; }
.menu a.tool {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 7px;
  border-radius: 7px;
  font-size: 12.5px;
  font-weight: 500;
  color: #c9cbd6;
  min-width: 0;
}
.quick a.tool { gap: 6px; font-size: 11.5px; padding: 5px 6px; }
.menu a.tool span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.menu a.tool:hover { background: rgba(255, 255, 255, 0.07); color: #fff; }
.menu a.tool[aria-current='page'] { background: rgba(143, 180, 255, 0.12); color: #fff; }
.menu img { width: 20px; height: 20px; flex: none; border-radius: 5px; }
.quick img { width: 16px; height: 16px; border-radius: 4px; }
.sep { height: 1px; margin: 6px 4px; background: rgba(255, 255, 255, 0.08); }
.menu a.home {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 7px 8px;
  border-radius: 7px;
  font-size: 12px;
  color: #9ea1b3;
}
.menu a.home:hover { background: rgba(255, 255, 255, 0.07); color: #fff; }
@media (max-width: 640px) {
  :host(:not([size='large'])) .name, :host(:not([size='large'])) .chev { display: none; }
  :host(:not([size='large'])) .brand { padding: 5px; }
}
:host([size='large']) .brand {
  gap: 10px;
  padding: 6px 10px 6px 6px;
  margin-left: -6px;
  color: #f2f3f8;
  font-family: var(--fl-brand-font, inherit);
  font-size: 18px;
  letter-spacing: -0.02em;
}
:host([size='large']) .logo { width: 28px; height: 28px; }
:host([size='large']) .chev { width: 14px; height: 14px; }
:host([size='large']) .pop { padding-top: 8px; }
@media (prefers-reduced-motion: reduce) {
  .pop, .chev { transition: none; }
}
`;

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

function toolLink(t: BrandTool, root: string, current: string | null): string {
  const href = `${root}${t.slug}/`;
  const here = current === t.slug ? ' aria-current="page"' : '';
  return `<li><a class="tool" href="${esc(href)}"${here}><img src="${esc(href + t.icon)}" alt="" width="20" height="20" loading="lazy" decoding="async" /><span>${esc(t.title)}</span></a></li>`;
}

/** Registers `<framelumo-brand>`. Safe to call more than once. */
export function defineBrandElement(): void {
  if (typeof window === 'undefined' || !window.customElements || customElements.get(TAG)) return;

  class FramelumoBrand extends HTMLElement {
    static observedAttributes = ['current', 'size'];

    constructor() {
      super();
      const shadow = this.attachShadow({ mode: 'open' });
      // Escape closes the menu (it stays open while something in it has keyboard focus).
      shadow.addEventListener('keydown', (e) => {
        if ((e as KeyboardEvent).key === 'Escape') (shadow.activeElement as HTMLElement | null)?.blur();
      });
    }

    connectedCallback() {
      this.render();
    }

    attributeChangedCallback() {
      if (this.isConnected) this.render();
    }

    private render() {
      const root = siteRoot();
      const current = this.getAttribute('current');
      const shadow = this.shadowRoot!;
      shadow.innerHTML = `
<style>${STYLES}</style>
<a class="brand" href="${esc(root)}" title="All Framelumo tools" aria-haspopup="true">
  ${LOGO}<span class="name">Framelumo</span>
  <svg class="chev" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
</a>
<div class="pop">
  <nav class="menu" aria-label="Framelumo tools">
    <ul class="grid">${BRAND_TOOLS.map((t) => toolLink(t, root, current)).join('')}</ul>
    <div class="sep"></div>
    <a class="label" href="${esc(`${root}video-tools/`)}">Quick video tools</a>
    <ul class="grid quick">${BRAND_QUICK_TOOLS.map((t) => toolLink(t, root, current)).join('')}</ul>
    <div class="sep"></div>
    <a class="home" href="${esc(root)}"><span>All tools &amp; My files</span><span aria-hidden="true">→</span></a>
  </nav>
</div>`;
      // A missing icon shouldn't leave a broken-image mark.
      for (const img of shadow.querySelectorAll('img')) img.addEventListener('error', () => (img.style.visibility = 'hidden'), { once: true });
    }
  }

  customElements.define(TAG, FramelumoBrand);
}

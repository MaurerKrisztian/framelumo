/**
 * Where the Framelumo site root is, relative to the current page.
 *
 * Tools live at `/<slug>/`, so the root is `../`. Pages one level deeper (the quick tools at
 * `/video-tools/<page>/`) declare their depth with `<meta name="framelumo:root" content="../../">`.
 */
export function siteRoot(): string {
  if (typeof document === 'undefined') return '../';
  const meta = document.querySelector<HTMLMetaElement>('meta[name="framelumo:root"]');
  const value = meta?.content?.trim();
  if (!value) return '../';
  return value.endsWith('/') ? value : `${value}/`;
}

/**
 * The page's title as written in its index.html, read when this module loads, before a tool
 * changes it. Tools show it whenever there is nothing more useful for the tab (no progress, no open
 * file): search engines read the title after the page has run, so a shorter one set at start-up
 * would replace the one written for them.
 */
export const pageTitle: string = typeof document === 'undefined' ? '' : document.title;

/** Absolute URL of a page of the site, e.g. `siteUrl('video-compressor/')`. */
export function siteUrl(path = ''): string {
  return new URL(`${siteRoot()}${path.replace(/^\/+/, '')}`, window.location.href).href;
}

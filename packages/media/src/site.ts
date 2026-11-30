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

/** Absolute URL of a page of the site, e.g. `siteUrl('video-compressor/')`. */
export function siteUrl(path = ''): string {
  return new URL(`${siteRoot()}${path.replace(/^\/+/, '')}`, window.location.href).href;
}

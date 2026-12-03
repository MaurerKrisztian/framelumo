/**
 * Absolute URLs for the app's files. Tools switch pages without reloading (the URL changes from
 * /pdf/ to /pdf/merge-pdf/ and back), so relative URLs would point to the wrong folder.
 */

/** The app's folder (e.g. https://framelumo.com/pdf/), from `data-app-root` on #root. */
export const APP_BASE: string = (() => {
  if (typeof document === 'undefined') return 'http://localhost/';
  const root = document.getElementById('root');
  return new URL(root?.dataset.appRoot ?? './', window.location.href).href;
})();

/** URL of a file in the app's folder (public/ or pdfjs/). */
export const asset = (path: string) => new URL(path.replace(/^\/+/, ''), APP_BASE).href;

/** Icon of a tool page, or of the app. */
export const toolIcon = (path: string | 'hub') => asset(path === 'hub' ? 'favicon.svg' : `icons/${path}.svg`);

/** URL of a tool page (or of the hub). */
export const pageUrl = (path: string | 'hub') => (path === 'hub' ? APP_BASE : asset(`${path}/`));

/**
 * Switching tools without reloading: links between PDF tools change the URL (/pdf/ →
 * /pdf/merge-pdf/), the page's title and description, and the tool on screen, while the open files
 * stay. Back and Forward work as usual. The About section (static HTML written for search engines)
 * is fetched from the new page and swapped in.
 */
import { useSyncExternalStore, type MouseEvent } from 'react';
import { PAGE, isPageId, type PageId } from './pages';
import { APP_BASE, pageUrl, toolIcon } from './lib/paths';

export type Route = PageId | 'hub';

function routeFromUrl(): Route {
  const rel = window.location.pathname.slice(new URL(APP_BASE).pathname.length).replace(/\/+$/, '').split('/')[0];
  return rel && isPageId(rel) ? rel : 'hub';
}

const rootEl = document.getElementById('root');
let route: Route = ((rootEl?.dataset.tool && isPageId(rootEl.dataset.tool) ? rootEl.dataset.tool : null) ?? routeFromUrl()) as Route;
const listeners = new Set<() => void>();
const hubTitle = route === 'hub' ? document.title : 'PDF Tools — Merge, split, compress, edit and sign PDFs free · Framelumo';
const hubDescription =
  route === 'hub' ? (document.querySelector<HTMLMetaElement>('meta[name="description"]')?.content ?? '') : 'Every PDF tool in one place, free and private: merge, split, compress, edit, sign, rotate and convert PDFs right in your browser.';

function setMeta(selector: string, attr: string, value: string) {
  const el = document.querySelector<HTMLElement>(selector);
  if (el) el.setAttribute(attr, value);
}

/** Title, description, canonical link, social tags and icon of the page now shown. */
function applyHead(r: Route) {
  const page = r === 'hub' ? null : PAGE[r];
  document.title = page ? page.seoTitle : hubTitle;
  const description = page ? page.seoDescription : hubDescription;
  setMeta('meta[name="description"]', 'content', description);
  setMeta('meta[property="og:title"]', 'content', page ? `${page.title} — Framelumo` : 'PDF Tools — Framelumo');
  setMeta('meta[property="og:description"]', 'content', page ? page.description : description);
  setMeta('meta[property="og:url"]', 'content', pageUrl(r));
  setMeta('link[rel="canonical"]', 'href', pageUrl(r));
  setMeta('link[rel="icon"]', 'href', toolIcon(r));
}

const aboutCache = new Map<Route, Promise<Element | null>>();

/** The About section of another page, as written in its HTML. */
function aboutOf(r: Route): Promise<Element | null> {
  let p = aboutCache.get(r);
  if (!p) {
    p = fetch(pageUrl(r))
      .then((res) => (res.ok ? res.text() : ''))
      .then((html) => new DOMParser().parseFromString(html, 'text/html').getElementById('fl-about'))
      .catch(() => null);
    aboutCache.set(r, p);
  }
  return p;
}

async function swapAbout(r: Route) {
  const current = document.getElementById('fl-about');
  if (!current) return;
  const next = await aboutOf(r);
  if (r !== route) return;
  if (next) current.replaceWith(document.importNode(next, true));
  else current.remove();
}

function set(r: Route, push: boolean) {
  if (r === route) return;
  if (push) history.pushState({ pdfRoute: r }, '', pageUrl(r));
  route = r;
  applyHead(r);
  void swapAbout(r);
  window.scrollTo({ top: 0 });
  for (const l of listeners) l();
}

window.addEventListener('popstate', () => set(routeFromUrl(), false));

export function navigate(r: Route) {
  set(r, true);
}

export function useRoute(): Route {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => route,
  );
}

/** Props for an <a> that switches tools in place (still a real link: new tab, copy link…). */
export function linkTo(r: Route) {
  return {
    href: pageUrl(r),
    onClick: (e: MouseEvent<HTMLAnchorElement>) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      navigate(r);
    },
  };
}

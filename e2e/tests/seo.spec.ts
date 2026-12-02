import type { APIRequestContext } from '@playwright/test';
import { expect, test } from '../support/test';

/*
 * What search engines and social sites read (scripts/seo.mjs): every page in the sitemap has its
 * canonical URL, a preview image that exists and valid structured data, and tool pages link to every
 * other page. The site is built for its real domain but served under /framelumo/ here, so absolute
 * URLs are mapped back to the local server.
 */

const decode = (s: string) => s.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const all = (text: string, re: RegExp) => [...text.matchAll(re)].map((m) => decode(m[1]));
const meta = (html: string, attr: 'name' | 'property', key: string) =>
  all(html, new RegExp(`<meta\\s+${attr}="${key}"\\s+content="([^"]*)"`, 'gi'));

/** The site's root URL (from robots.txt) and every page URL in the sitemap. */
async function readSite(request: APIRequestContext) {
  const robots = await (await request.get('robots.txt')).text();
  const sitemapUrl = robots.match(/^Sitemap: (\S+)$/m)?.[1] ?? '';
  expect(sitemapUrl, 'robots.txt names the sitemap').toMatch(/^https:\/\/.+\/sitemap\.xml$/);
  const root = sitemapUrl.replace(/sitemap\.xml$/, '');
  const sitemap = await request.get('sitemap.xml');
  expect(sitemap.status()).toBe(200);
  const pages = all(await sitemap.text(), /<loc>([^<]+)<\/loc>/g);
  /** A URL of the site as a path the local server serves (relative to the base). */
  const local = (url: string) => url.slice(root.length) || './';
  return { root, pages, local };
}

test('every page in the sitemap has its canonical URL, a preview image and structured data', async ({ request }) => {
  const { root, pages, local } = await readSite(request);
  expect(pages[0]).toBe(root);
  expect(pages.length).toBeGreaterThan(10);

  const images = new Set<string>();
  for (const url of pages) {
    const res = await request.get(local(url));
    expect(res.status(), url).toBe(200);
    const html = await res.text();

    expect(all(html, /<link\s+rel="canonical"\s+href="([^"]+)"/gi), url).toEqual([url]);
    expect(meta(html, 'property', 'og:url'), url).toEqual([url]);
    expect(meta(html, 'name', 'description')[0]?.length ?? 0, `${url} has a description`).toBeGreaterThan(50);
    for (const key of ['og:title', 'og:description', 'og:image', 'og:image:alt']) {
      expect(meta(html, 'property', key), `${url} ${key}`).toHaveLength(1);
    }
    expect(meta(html, 'name', 'twitter:card'), url).toEqual(['summary_large_image']);
    const image = meta(html, 'property', 'og:image')[0];
    expect(image.startsWith(root), image).toBe(true);
    images.add(image);

    const ld = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    expect(ld, `${url} has one JSON-LD block`).toHaveLength(1);
    const graph = (JSON.parse(ld[0]) as { '@graph': { '@type': string; url?: string }[] })['@graph'];
    const types = graph.map((node) => node['@type']);
    expect(types, url).toEqual(expect.arrayContaining(['Organization', 'WebSite']));
    if (url === root) {
      expect(types).toContain('ItemList');
    } else {
      expect(types, url).toEqual(expect.arrayContaining(['WebApplication', 'BreadcrumbList']));
      expect(graph.find((node) => node['@type'] === 'WebApplication')?.url).toBe(url);
    }
  }

  for (const image of images) {
    const res = await request.get(local(image));
    expect(res.status(), image).toBe(200);
    expect(res.headers()['content-type'], image).toMatch(/^image\/(jpeg|png)/);
  }

  const llms = await (await request.get('llms.txt')).text();
  for (const url of pages.slice(1)) expect(llms, `llms.txt lists ${url}`).toContain(`(${url})`);
  // …and tells AI agents how to use the tools (WebMCP), with the tools shared by every page.
  expect(llms).toContain('[WebMCP](');
  for (const name of ['list_framelumo_tools', 'open_framelumo_tool', 'list_my_files']) expect(llms).toContain(`\`${name}\``);
  expect(llms, 'tools list their own WebMCP tools').toMatch(/\(https:[^)]+\/zip\/\): .+ WebMCP tools: `zip_/);
});

test('tool pages link to every other page of the site, and the links work', async ({ request }) => {
  const { root, pages, local } = await readSite(request);
  const status = new Map<string, number>();
  let withAbout = 0;
  for (const url of pages.slice(1)) {
    const path = local(url);
    const html = await (await request.get(path)).text();
    const about = html.match(/<section id="fl-about"[\s\S]*?<\/section>/)?.[0];
    if (!about) continue; // the apps that fill the window have none (framelumo.about: false)
    withAbout++;
    const links = all(about, /<a href="([^"]+)"/g);
    expect(new Set(links.map((href) => new URL(href, url).href)), path).toEqual(new Set(pages.filter((u) => u !== root && u !== url)));
    for (const ref of [...links, ...all(about, /<img src="([^"]+)"/g)]) {
      const target = local(new URL(ref, url).href);
      if (!status.has(target)) status.set(target, (await request.get(target)).status());
      expect(status.get(target), `${path} → ${ref}`).toBe(200);
    }
  }
  expect(withAbout).toBeGreaterThan(10);
});

test('pages keep the title written for search engines once they have started', async ({ page, request }) => {
  // Search engines read the title after the page has run, so a tool that sets a shorter one at
  // start-up would replace it (tools use pageTitle from @framelumo/media/site when idle).
  const { pages, local } = await readSite(request);
  for (const url of pages) {
    const html = await (await request.get(local(url))).text();
    const title = decode(html.match(/<title>([\s\S]*?)<\/title>/)?.[1].trim() ?? '');
    expect(title.length, `${url} has a title`).toBeGreaterThan(20);
    await page.goto(local(url));
    await page.waitForLoadState('networkidle');
    expect(await page.title(), url).toBe(title);
  }
});

test('the About section sits between a tool and its footer, and full-window apps have a heading instead', async ({ page }) => {
  await page.goto('zip/');
  await expect(page.locator('.fl-about-slot > #fl-about')).toBeVisible();
  const inOrder = await page.evaluate(() => {
    const [main, about, footer] = ['.fl-main', '#fl-about', '.fl-footer'].map((s) => document.querySelector(s));
    if (!main || !about || !footer) return false;
    const after = (a: Node, b: Node) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    return after(main, about) && after(about, footer);
  });
  expect(inOrder, 'tool, then About, then footer').toBe(true);

  for (const [path, title] of [
    ['video-editor/', 'Video Editor'],
    ['music-visualizer/', 'Music Visualizer'],
  ]) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1, name: title, exact: true })).toBeVisible();
    await expect(page.locator('#fl-about')).toHaveCount(0);
  }
});

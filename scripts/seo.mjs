// What search engines, social sites and AI assistants read about the site, generated when the
// apps are assembled (see assemble-site.mjs):
//
// - In every page's <head>: canonical URL, robots directives, Open Graph and Twitter card tags with
//   a preview image (site-root/og/, made by `pnpm og`), and structured data (JSON-LD): the site and
//   its publisher, each tool as a free WebApplication, and breadcrumbs.
// - On tool pages: an "About" section with the page's description, highlights and links to every
//   other tool, as static HTML that crawlers read without running the app. AppShell
//   (@framelumo/ui) moves it between the tool and the footer; it stays hidden until then.
// - sitemap.xml (with each page's last change from git), robots.txt and llms.txt (with the WebMCP
//   tools AI agents can call on each page).
//
// Text comes from each app's index.html (<title>, meta description) and package.json `framelumo`
// field (title, description, tags, category), so there is one source for each.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
// A TypeScript file with type-only imports: Node (22.18+) strips the types when loading it.
import { DIRECTORY, SHARED_TOOL_NAMES } from '../packages/webmcp/src/directory.ts';
import site from '../site.config.mjs';
import { repoRoot } from './tools.mjs';

/** @typedef {import('./tools.mjs').Tool} Tool */
/** @typedef {import('./tools.mjs').ToolPage} ToolPage */
/**
 * One HTML page of the assembled site.
 * @typedef {object} SitePage
 * @property {Tool} app        the app that builds it
 * @property {ToolPage} [page] the page of a multi-page app, if it is one
 * @property {string} path     path below the site root: '' (home), 'zip/', 'video-tools/rotate-video/'
 * @property {string} url      absolute URL
 * @property {string} root     relative URL of the site root from the page: './', '../', '../../'
 * @property {string} [image]  social preview image, relative to the site root (e.g. 'og/zip.jpg')
 */

const SITE_ROOT = join(repoRoot, 'site-root');
const base = site.siteUrl;
const ORG_ID = `${base}/#organization`;
const WEBSITE_ID = `${base}/#website`;
/** Where the tools run, as the home page says. */
const OPERATING_SYSTEMS = 'Windows, macOS, Linux, ChromeOS';

const escHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const decodeHtml = (s) =>
  String(s)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&#x27;|&apos;/g, "'")
    .replace(/&amp;/g, '&');
/** JSON for a <script> element: `<` escaped so the text can never close the element. */
const scriptJson = (value) => JSON.stringify(value).replace(/</g, '\\u003c');

/** First sentence of a description. */
export const firstSentence = (text) => text.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? text;

/** The text this page's own index.html already gives search engines. */
export function readHead(html) {
  const meta = (attr, name) => {
    const m = html.match(new RegExp(`<meta\\s+${attr}="${name}"\\s+content="([^"]*)"`, 'i'));
    return m ? decodeHtml(m[1].trim()) : undefined;
  };
  const title = html.match(/<title>([\s\S]*?)<\/title>/i)?.[1];
  return {
    title: title ? decodeHtml(title.trim()) : undefined,
    description: meta('name', 'description'),
    ogTitle: meta('property', 'og:title'),
    ogDescription: meta('property', 'og:description'),
    ogType: meta('property', 'og:type'),
  };
}

/** Name and description of what a page is about (the page of a multi-page app, or the app). */
const subject = (p) => p.page ?? p.app;

/** The page's <title> without the " · Framelumo" suffix, e.g. "Rotate Video — Fix sideways videos…". */
function headline(p, head) {
  const title = head.title ?? subject(p).title;
  return title.replace(new RegExp(`\\s*[·|–—-]\\s*${site.name}\\s*$`), '');
}

/** Social preview image for a page: its own if `pnpm og` made one, else the home page's. */
export function previewImage(p) {
  const own = p.app.root ? 'og/home.jpg' : p.page ? `og/${p.app.slug}/${p.page.path}.jpg` : `og/${p.app.slug}.jpg`;
  if (existsSync(join(SITE_ROOT, own))) return own;
  if (existsSync(join(SITE_ROOT, 'og/home.jpg'))) {
    console.warn(`  ! ${p.path || '/'}: no ${own}, using the home page's preview. Run \`pnpm og\`.`);
    return 'og/home.jpg';
  }
  return undefined;
}

function organization() {
  return {
    '@type': 'Organization',
    '@id': ORG_ID,
    name: site.name,
    url: `${base}/`,
    ...(existsSync(join(SITE_ROOT, 'logo.png'))
      ? { logo: { '@type': 'ImageObject', url: `${base}/logo.png`, width: 512, height: 512 } }
      : {}),
    ...(site.repoUrl ? { sameAs: [site.repoUrl] } : {}),
  };
}

function website() {
  return {
    '@type': 'WebSite',
    '@id': WEBSITE_ID,
    name: site.name,
    url: `${base}/`,
    description: site.tagline,
    inLanguage: 'en',
    publisher: { '@id': ORG_ID },
  };
}

/**
 * Structured data for a page. Every page describes the site and its publisher, so each one can be
 * understood on its own; tool pages add the tool (a free web app) and their breadcrumb trail.
 * @param {SitePage} p
 * @param {{ tools: Tool[] }} ctx
 */
export function structuredData(p, head, ctx) {
  const graph = [organization(), website()];
  if (p.app.root) {
    graph.push({
      '@type': 'ItemList',
      name: `${site.name} tools`,
      itemListElement: [
        ...ctx.tools.map((t) => ({ url: `${base}/${t.slug}/`, name: t.title })),
        ...ctx.tools.flatMap((t) => (t.pages ?? []).map((pg) => ({ url: `${base}/${t.slug}/${pg.path}/`, name: pg.title }))),
      ].map((item, i) => ({ '@type': 'ListItem', position: i + 1, ...item })),
    });
  } else {
    const it = subject(p);
    graph.push({
      '@type': 'WebApplication',
      '@id': `${p.url}#app`,
      name: it.title,
      url: p.url,
      description: head.description ?? it.description,
      applicationCategory: p.app.category ?? 'MultimediaApplication',
      operatingSystem: OPERATING_SYSTEMS,
      browserRequirements: 'Requires a modern web browser with JavaScript enabled.',
      isAccessibleForFree: true,
      offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
      ...(it.tags?.length ? { featureList: it.tags } : {}),
      ...(p.image ? { image: `${base}/${p.image}` } : {}),
      inLanguage: 'en',
      publisher: { '@id': ORG_ID },
      isPartOf: { '@id': WEBSITE_ID },
    });
    const crumbs = [
      { name: site.name, item: `${base}/` },
      { name: p.app.title, item: `${base}/${p.app.slug}/` },
      ...(p.page ? [{ name: p.page.title, item: p.url }] : []),
    ];
    graph.push({
      '@type': 'BreadcrumbList',
      itemListElement: crumbs.map((c, i) => ({ '@type': 'ListItem', position: i + 1, ...c })),
    });
  }
  return { '@context': 'https://schema.org', '@graph': graph };
}

// Tags this module owns: removed from the built page before the current ones are added, so a page
// never has two (e.g. an og:url left over in an index.html).
const OWNED = [
  /\s*<link\s+rel="canonical"[^>]*>/gi,
  /\s*<link\s+rel="apple-touch-icon"[^>]*>/gi,
  /\s*<meta\s+(?:name|property)="(?:robots|og:url|og:site_name|og:locale|og:image(?::[a-z_]+)?|twitter:[a-z:_]+)"[^>]*>/gi,
  /\s*<script\s+type="application\/ld\+json"[^>]*>[\s\S]*?<\/script>/gi,
];

/**
 * Adds the canonical URL, robots directives, Open Graph / Twitter tags and structured data to a
 * built page, keeping the title, description and og:title/og:description it already has.
 * @param {string} html
 * @param {SitePage} p
 * @param {{ tools: Tool[] }} ctx
 */
export function withHead(html, p, ctx) {
  const head = readHead(html);
  for (const re of OWNED) html = html.replace(re, '');
  const it = subject(p);
  const attr = escHtml;
  const tags = [
    `<link rel="canonical" href="${attr(p.url)}" />`,
    '<meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1" />',
    `<meta property="og:url" content="${attr(p.url)}" />`,
    `<meta property="og:site_name" content="${attr(site.name)}" />`,
    '<meta property="og:locale" content="en_US" />',
  ];
  if (!head.ogType) tags.push('<meta property="og:type" content="website" />');
  if (!head.ogTitle && head.title) tags.push(`<meta property="og:title" content="${attr(head.title)}" />`);
  if (!head.ogDescription && head.description) tags.push(`<meta property="og:description" content="${attr(head.description)}" />`);
  if (p.image) {
    const alt = p.app.root
      ? `${site.name}: ${ctx.tools.length} free tools for video, audio, images and PDFs that run in your browser`
      : `${it.title}: ${firstSentence(it.description)}`;
    tags.push(
      `<meta property="og:image" content="${attr(`${base}/${p.image}`)}" />`,
      `<meta property="og:image:type" content="${p.image.endsWith('.png') ? 'image/png' : 'image/jpeg'}" />`,
      '<meta property="og:image:width" content="1200" />',
      '<meta property="og:image:height" content="630" />',
      `<meta property="og:image:alt" content="${attr(alt)}" />`,
    );
  }
  tags.push('<meta name="twitter:card" content="summary_large_image" />');
  if (p.app.root && existsSync(join(SITE_ROOT, 'apple-touch-icon.png'))) {
    tags.push(`<link rel="apple-touch-icon" href="${p.root}apple-touch-icon.png" />`);
  }
  tags.push(`<script type="application/ld+json">${scriptJson(structuredData(p, head, ctx))}</script>`);
  return html.replace(/\n?[ \t]*<\/head>/i, () => `\n${tags.map((t) => `    ${t}\n`).join('')}  </head>`);
}

/**
 * The "About" section of a tool page (see the top of this file). Links are relative, so the site
 * works under any base path.
 * @param {string} html the page as built, for its title and description
 * @param {SitePage} p
 * @param {{ tools: Tool[], dist: string }} ctx dist: the assembled site, to skip icons that are missing
 */
export function aboutSection(html, p, ctx) {
  const head = readHead(html);
  const it = subject(p);
  const icon = (slug, file) =>
    file && existsSync(join(ctx.dist, slug, file))
      ? `<img src="${p.root}${escHtml(slug)}/${escHtml(file)}" alt="" width="20" height="20" loading="lazy" decoding="async" />`
      : '';
  const link = (href, title, img) => `<li><a href="${p.root}${escHtml(href)}">${img}<span>${escHtml(title)}</span></a></li>`;

  const others = ctx.tools.filter((t) => t !== p.app || p.page);
  const groups = ctx.tools
    .filter((t) => t.pages?.length)
    .map((t) => {
      const pages = t.pages.filter((pg) => !(p.app === t && p.page === pg));
      if (!pages.length) return '';
      return `
      <h3>${escHtml(t.title)}</h3>
      <ul class="fl-about-links">${pages.map((pg) => link(`${t.slug}/${pg.path}/`, pg.title, icon(t.slug, pg.icon))).join('')}</ul>`;
    })
    .join('');
  const tags = it.tags?.length
    ? `<ul class="fl-about-tags" aria-label="Highlights">${it.tags.map((t) => `<li>${escHtml(t)}</li>`).join('')}</ul>`
    : '';

  return `
<section id="fl-about" class="fl-about" aria-labelledby="fl-about-title">
  <div class="fl-about-intro">
    <h2 id="fl-about-title">${escHtml(headline(p, head))}</h2>
    <p>${escHtml(head.description ?? it.description)}</p>
    ${tags}
  </div>
  <ul class="fl-about-points">
    <li><h3>Private by design</h3><p>Your files are processed on your own device and never uploaded to a server.</p></li>
    <li><h3>Free, no account</h3><p>No sign-up, no watermark, no trial. Open the tool and start working.</p></li>
    <li><h3>Nothing to install</h3><p>Runs in any modern browser on ${OPERATING_SYSTEMS.replace(/, (?=[^,]*$)/, ' and ')}.</p></li>
  </ul>
  <div class="fl-about-more">
    <h2>More free tools from ${escHtml(site.name)}</h2>
    <ul class="fl-about-links">${others.map((t) => link(`${t.slug}/`, t.title, icon(t.slug, t.icon))).join('')}</ul>${groups}
  </div>
</section>
`;
}

let shallowClone;
/**
 * Date (YYYY-MM-DD) of the last commit that touched any of `paths` (relative to the repo root), or
 * undefined without git history (e.g. a shallow CI checkout, where every date would be the same).
 */
export function lastChanged(paths) {
  try {
    shallowClone ??= execFileSync('git', ['rev-parse', '--is-shallow-repository'], { cwd: repoRoot, encoding: 'utf8' }).trim() === 'true';
    if (shallowClone) return undefined;
    return execFileSync('git', ['log', '-1', '--format=%cs', '--', ...paths], { cwd: repoRoot, encoding: 'utf8' }).trim() || undefined;
  } catch {
    return undefined;
  }
}

/** @param {{ url: string, lastmod?: string }[]} entries */
export function sitemapXml(entries) {
  const url = ({ url, lastmod }) => `  <url><loc>${escHtml(url)}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ''}</url>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries.map(url).join('\n')}
</urlset>
`;
}

export function robotsTxt() {
  return `User-agent: *\nAllow: /\n\nSitemap: ${base}/sitemap.xml\n`;
}

/**
 * llms.txt (https://llmstxt.org): what the site is, where each tool is and how AI agents can use
 * it (WebMCP; the tool names come from packages/webmcp/src/directory.ts, as agents get them).
 */
export function llmsTxt(tools) {
  const webmcp = new Map(DIRECTORY.map((d) => [d.slug, d.tools]));
  const names = (list) => list.map((n) => `\`${n}\``).join(', ');
  const line = (slug, title, description) => {
    const own = webmcp.get(slug);
    return `- [${title}](${base}/${slug}/): ${description}${own?.length ? ` WebMCP tools: ${names(own)}.` : ''}`;
  };
  const groups = tools
    .filter((t) => t.pages?.length)
    .map((t) => `\n## ${t.title}\n\n${t.pages.map((pg) => line(`${t.slug}/${pg.path}`, pg.title, pg.description)).join('\n')}\n`)
    .join('');
  const shared = SHARED_TOOL_NAMES.includes('list_framelumo_tools')
    ? `${names(SHARED_TOOL_NAMES)}. \`list_framelumo_tools\` describes every tool below with its own WebMCP tools`
    : names(SHARED_TOOL_NAMES);
  return `# ${site.name}

> ${site.tagline}

Every tool runs in the browser on the visitor's own device: files are never uploaded to a server. The tools are free, with no sign-up and no watermark, and work in any modern browser on ${OPERATING_SYSTEMS.replace(/, (?=[^,]*$)/, ' and ')}.

AI agents can use every tool through [WebMCP](https://webmachinelearning.github.io/webmcp/). In browsers that support it (\`document.modelContext\`), each page offers its features as WebMCP tools that run the same code as the page's buttons, on the user's device, and check their input against a JSON Schema.

- Files go in and out through My files, the storage all the tools share: tools take a My files key or a URL and save their results there, so one tool's output is the next one's input.
- Shared WebMCP tools on every page: ${shared}.
- Each tool's own WebMCP tools are listed with it below; they are there once its page is open.

## Tools

${tools.map((t) => line(t.slug, t.title, t.description)).join('\n')}
${groups}${site.repoUrl ? `\n## Optional\n\n- [Source code](${site.repoUrl}): the site is open source\n` : ''}`;
}

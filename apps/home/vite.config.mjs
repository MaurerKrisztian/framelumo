import { defineConfig } from 'vite';
import site from '../../site.config.mjs';
import { listTools } from '../../scripts/tools.mjs';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const isColor = (c) => typeof c === 'string' && /^#[0-9a-f]{3,8}$/i.test(c);

/** Accent pair for a tool's card glow; falls back to the site colours. */
function accents(tool) {
  const [a, b] = Array.isArray(tool.accent) ? tool.accent : [tool.accent];
  const a1 = isColor(a) ? a : '#8b7bff';
  return [a1, isColor(b) ? b : a1];
}

function card(t) {
  const [a1, a2] = accents(t);
  const href = `./${esc(t.slug)}/`;
  const tags = (t.tags ?? []).map((tag) => `<li>${esc(tag)}</li>`).join('');
  const art = t.preview
    ? `<img src="${href}${esc(t.preview)}" alt="" width="480" height="300" loading="lazy" decoding="async" />`
    : t.icon
      ? `<img class="card-art-icon" src="${href}${esc(t.icon)}" alt="" width="96" height="96" loading="lazy" />`
      : '';
  return `
        <li class="card" style="--a1:${a1};--a2:${a2}">
          <a href="${href}">
            <div class="card-art">${art}</div>
            <div class="card-body">
              <div class="card-head">
                ${t.icon ? `<img class="card-icon" src="${href}${esc(t.icon)}" alt="" width="32" height="32" loading="lazy" />` : ''}
                <h3>${esc(t.title)}</h3>
              </div>
              <p>${esc(t.description)}</p>
              ${tags ? `<ul class="tags" aria-label="Features">${tags}</ul>` : ''}
              <span class="card-cta">Open ${esc(t.title)} <span aria-hidden="true">→</span></span>
            </div>
          </a>
        </li>`;
}

/** A small tile for one page of a multi-page tool (e.g. the quick video tools). */
function quickTile(tool, page) {
  const href = `./${esc(tool.slug)}/${esc(page.path)}/`;
  const icon = page.icon ? `<img src="./${esc(tool.slug)}/${esc(page.icon)}" alt="" width="40" height="40" loading="lazy" />` : '';
  return `
        <li>
          <a href="${href}">
            ${icon}
            <span><strong>${esc(page.title)}</strong><span>${esc(page.description)}</span></span>
          </a>
        </li>`;
}

/** Renders the tool list into index.html at build time, so the page is plain static HTML (good for SEO). */
function renderTools() {
  return {
    name: 'framelumo-tools',
    transformIndexHtml(html) {
      const tools = listTools();
      const primary = tools[0];
      const jsonLd = {
        '@context': 'https://schema.org',
        '@graph': [
          { '@type': 'WebSite', name: site.name, url: `${site.siteUrl}/`, description: site.tagline },
          {
            '@type': 'ItemList',
            itemListElement: [
              ...tools.map((t) => ({ url: `${site.siteUrl}/${t.slug}/`, name: t.title })),
              ...tools.flatMap((t) => (t.pages ?? []).map((pg) => ({ url: `${site.siteUrl}/${t.slug}/${pg.path}/`, name: pg.title }))),
            ].map((item, i) => ({ '@type': 'ListItem', position: i + 1, ...item })),
          },
        ],
      };
      const repoLink = site.repoUrl
        ? `<a href="${esc(site.repoUrl)}" rel="noopener">GitHub</a>`
        : '';
      return html
        .replaceAll('%SITE_NAME%', esc(site.name))
        .replaceAll('%SITE_TAGLINE%', esc(site.tagline))
        .replaceAll('%TOOL_COUNT%', String(tools.length))
        .replaceAll('%PRIMARY_URL%', primary ? `./${esc(primary.slug)}/` : '#tools')
        .replaceAll('%PRIMARY_TITLE%', primary ? esc(primary.title) : 'the tools')
        .replaceAll('<!--repo-link-->', repoLink)
        .replace('<!--tools-->', tools.map(card).join(''))
        .replace('<!--quick-tools-->', tools.flatMap((t) => (t.pages ?? []).map((pg) => quickTile(t, pg))).join(''))
        .replace('<!--json-ld-->', `<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, '\\u003c')}</script>`);
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [renderTools()],
  server: { port: 5170 },
});

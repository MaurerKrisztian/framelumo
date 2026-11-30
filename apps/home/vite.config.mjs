import { defineConfig } from 'vite';
import site from '../../site.config.mjs';
import { listTools } from '../../scripts/tools.mjs';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Renders the tool list into index.html at build time, so the page is plain static HTML (good for SEO). */
function renderTools() {
  return {
    name: 'framelumo-tools',
    transformIndexHtml(html) {
      const tools = listTools();
      const cards = tools
        .map(
          (t) => `
        <li>
          <a class="card" href="./${esc(t.slug)}/">
            ${t.icon ? `<img class="card-icon" src="./${esc(t.slug)}/${esc(t.icon)}" alt="" width="40" height="40" loading="lazy" />` : ''}
            <span class="card-body">
              <span class="card-title">${esc(t.title)}</span>
              <span class="card-desc">${esc(t.description)}</span>
            </span>
            <span class="card-arrow" aria-hidden="true">→</span>
          </a>
        </li>`,
        )
        .join('');
      const jsonLd = {
        '@context': 'https://schema.org',
        '@type': 'ItemList',
        itemListElement: tools.map((t, i) => ({
          '@type': 'ListItem',
          position: i + 1,
          url: `${site.siteUrl}/${t.slug}/`,
          name: t.title,
        })),
      };
      return html
        .replaceAll('%SITE_NAME%', esc(site.name))
        .replaceAll('%SITE_TAGLINE%', esc(site.tagline))
        .replace('<!--tools-->', cards)
        .replace('<!--json-ld-->', `<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, '\\u003c')}</script>`);
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [renderTools()],
  server: { port: 5170 },
});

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

/** Id of the home page section of a tool that has one (`homeSection` in its framelumo field). */
const sectionId = (tool) => `${tool.slug}-tools`;

/** A section of its own for the pages of a tool with many of them (e.g. the PDF tools). */
function pageSection(tool) {
  const s = tool.homeSection;
  const id = esc(sectionId(tool));
  return `
      <section id="${id}" class="section" aria-labelledby="${id}-heading">
        <div class="section-head">
          <p class="eyebrow">${esc(s.eyebrow ?? tool.title)}</p>
          <h2 id="${id}-heading">${esc(s.title ?? tool.title)}</h2>
          ${s.lead ? `<p class="section-lead">${esc(s.lead)}</p>` : ''}
        </div>
        <ul class="quick">${(tool.pages ?? []).map((pg) => quickTile(tool, pg)).join('')}</ul>
        <p class="section-more"><a class="btn btn-ghost" href="./${esc(tool.slug)}/">Open ${esc(tool.title)} <span aria-hidden="true">→</span></a></p>
      </section>`;
}

/**
 * Renders the tool list into index.html at build time, so the page is plain static HTML (good for SEO).
 * Structured data, Open Graph tags and the canonical URL are added when the site is assembled
 * (scripts/seo.mjs).
 */
function renderTools() {
  return {
    name: 'framelumo-tools',
    transformIndexHtml(html) {
      const tools = listTools();
      const sections = tools.filter((t) => t.homeSection && t.pages?.length);
      const quick = tools.filter((t) => !sections.includes(t));
      const primary = tools[0];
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
        // Tools with a section of their own list their pages there; the others' pages are quick tools.
        .replace('<!--quick-tools-->', quick.flatMap((t) => (t.pages ?? []).map((pg) => quickTile(t, pg))).join(''))
        .replace('<!--tool-sections-->', sections.map(pageSection).join(''))
        .replace('<!--section-links-->', sections.map((t) => `<a href="#${esc(sectionId(t))}">${esc(t.homeSection.eyebrow ?? t.title)}</a>`).join(''));
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [renderTools()],
  server: { port: 5170 },
});

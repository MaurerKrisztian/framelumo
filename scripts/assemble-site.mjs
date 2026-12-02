// Assembles the built apps into one static website in dist/ (deployed to GitHub Pages):
//
//   dist/                 ← apps/home/dist
//   dist/<slug>/          ← apps/<tool>/dist   (one folder per tool)
//   dist/<slug>/<page>/   ← further pages of a multi-page tool (framelumo.pages)
//   dist/og/, logo.png…   ← site-root/ (social preview images and icons, made by `pnpm og`)
//   dist/sitemap.xml, robots.txt, llms.txt, 404.html, .nojekyll, CNAME (when a custom domain is set)
//
// It also adds what search engines and social sites read to every page (canonical URL, Open Graph
// tags, structured data) and an "About" section with links to the other tools to tool pages. See
// seo.mjs. Run after `turbo run build` (the root `pnpm build` does both).
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import site from '../site.config.mjs';
import { aboutSection, lastChanged, llmsTxt, previewImage, robotsTxt, sitemapXml, withHead } from './seo.mjs';
import { listApps, repoRoot } from './tools.mjs';

const out = join(repoRoot, 'dist');
const apps = listApps();
const home = apps.find((a) => a.root);
const tools = apps.filter((a) => !a.root);

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

function appDist(app) {
  const dist = join(app.dir, 'dist');
  if (!existsSync(join(dist, 'index.html'))) {
    throw new Error(`${app.name}: ${dist}/index.html is missing. Build the apps first (pnpm build).`);
  }
  return dist;
}

if (home) {
  cpSync(appDist(home), out, { recursive: true });
  // A tool folder must not collide with something the home app emitted.
  for (const tool of tools) {
    if (existsSync(join(out, tool.slug))) {
      throw new Error(`Slug "${tool.slug}" collides with a file or folder emitted by ${home.name}`);
    }
  }
}
for (const tool of tools) {
  cpSync(appDist(tool), join(out, tool.slug), { recursive: true });
}

// Files served from the site root: social preview images and icons (`pnpm og`).
const siteRoot = join(repoRoot, 'site-root');
if (existsSync(siteRoot)) {
  for (const entry of readdirSync(siteRoot)) {
    if (existsSync(join(out, entry))) throw new Error(`site-root/${entry} collides with a file or folder of the assembled site`);
  }
  cpSync(siteRoot, out, { recursive: true });
}

/** Every HTML page of the site. @type {import('./seo.mjs').SitePage[]} */
const pages = [
  ...(home ? [{ app: home, path: '' }] : []),
  ...tools.flatMap((tool) => [
    { app: tool, path: `${tool.slug}/` },
    ...(tool.pages ?? []).map((page) => ({ app: tool, page, path: `${tool.slug}/${page.path}/` })),
  ]),
].map((p) => {
  const page = { ...p, url: `${site.siteUrl}/${p.path}`, root: '../'.repeat(p.path.split('/').filter(Boolean).length) || './' };
  return { ...page, image: previewImage(page) };
});

const ctx = { tools, dist: out };
for (const p of pages) {
  const file = join(out, p.path, 'index.html');
  if (!existsSync(file)) {
    throw new Error(`${p.app.name}: page "${p.page?.path}" is listed in framelumo.pages but ${p.page?.path}/index.html wasn't built`);
  }
  let html = readFileSync(file, 'utf8');
  if (!p.app.root && p.app.about !== false) {
    const root = /<div id="root"[^>]*><\/div>/;
    if (!root.test(html)) throw new Error(`${relative(repoRoot, file)}: no empty <div id="root"> to put the About section after`);
    const about = aboutSection(html, p, ctx);
    html = html.replace(root, (m) => `${m}${about}`);
  }
  writeFileSync(file, withHead(html, p, ctx));
}

// sitemap.xml, with when each page last changed: the app's folder for a tool; for the home page,
// which lists every tool, its own folder, the site config and every app's package.json.
const changed = new Map();
const lastmod = (p) => {
  const key = p.app.dir;
  if (!changed.has(key)) {
    const paths = p.app.root
      ? [relative(repoRoot, p.app.dir), 'site.config.mjs', ...apps.map((a) => relative(repoRoot, join(a.dir, 'package.json')))]
      : [relative(repoRoot, p.app.dir)];
    changed.set(key, lastChanged(paths));
  }
  return changed.get(key);
};
writeFileSync(join(out, 'sitemap.xml'), sitemapXml(pages.map((p) => ({ url: p.url, lastmod: lastmod(p) }))));
writeFileSync(join(out, 'robots.txt'), robotsTxt());
writeFileSync(join(out, 'llms.txt'), llmsTxt(tools));

// GitHub Pages serves 404.html for any missing path, at that path, so it must not use relative URLs.
if (!existsSync(join(out, '404.html'))) {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  writeFileSync(
    join(out, '404.html'),
    `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="robots" content="noindex" />
    <title>Page not found · ${esc(site.name)}</title>
    <style>
      html { color-scheme: dark; }
      body { margin: 0; min-height: 100vh; display: grid; place-items: center; font: 16px/1.5 system-ui, sans-serif; background: #0d0e12; color: #e8e9ee; }
      main { text-align: center; padding: 24px; max-width: 720px; }
      h1 { font-size: 20px; margin: 0 0 8px; }
      a { color: #8fb4ff; }
      ul { list-style: none; padding: 0; margin: 24px 0 0; display: flex; flex-wrap: wrap; justify-content: center; gap: 8px 18px; }
    </style>
  </head>
  <body>
    <main>
      <h1>Page not found</h1>
      <p><a href="${esc(site.siteUrl)}/">Back to ${esc(site.name)}</a>, or open one of the tools:</p>
      <ul>
${tools.map((t) => `        <li><a href="${esc(`${site.siteUrl}/${t.slug}/`)}">${esc(t.title)}</a></li>`).join('\n')}
      </ul>
    </main>
  </body>
</html>
`,
  );
}

writeFileSync(join(out, '.nojekyll'), '');
if (site.customDomain) writeFileSync(join(out, 'CNAME'), `${site.customDomain}\n`);

console.log(`Assembled ${out}`);
if (home) console.log(`  /            ← ${home.name}`);
for (const t of tools) {
  console.log(`  /${t.slug}/ ← ${t.name}`);
  for (const pg of t.pages ?? []) console.log(`  /${t.slug}/${pg.path}/ ← ${t.name}`);
}

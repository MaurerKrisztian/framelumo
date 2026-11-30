// Assembles the built apps into one static website in dist/ (deployed to GitHub Pages):
//
//   dist/                 ← apps/home/dist
//   dist/<slug>/          ← apps/<tool>/dist   (one folder per tool)
//   dist/<slug>/<page>/   ← further pages of a multi-page tool (framelumo.pages)
//   dist/sitemap.xml, robots.txt, 404.html, .nojekyll, CNAME (when a custom domain is set)
//
// It also adds a canonical link and og:url to each app's index.html so search engines index the
// final URLs. Run after `turbo run build` (the root `pnpm build` does both).
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import site from '../site.config.mjs';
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

const escapeAttr = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/** Adds (or replaces) <link rel="canonical"> and og:url in an index.html. */
function setCanonical(file, url) {
  let html = readFileSync(file, 'utf8');
  html = html
    .replace(/\s*<link\s+rel="canonical"[^>]*>/gi, '')
    .replace(/\s*<meta\s+property="og:url"[^>]*>/gi, '');
  const tags = `    <link rel="canonical" href="${escapeAttr(url)}" />\n    <meta property="og:url" content="${escapeAttr(url)}" />\n`;
  html = html.replace(/<\/head>/i, `${tags}  </head>`);
  writeFileSync(file, html);
}

const pageUrl = (slug) => `${site.siteUrl}/${slug ? `${slug}/` : ''}`;
if (home) setCanonical(join(out, 'index.html'), pageUrl(''));
for (const tool of tools) {
  setCanonical(join(out, tool.slug, 'index.html'), pageUrl(tool.slug));
  for (const page of tool.pages ?? []) {
    const file = join(out, tool.slug, page.path, 'index.html');
    if (!existsSync(file)) throw new Error(`${tool.name}: page "${page.path}" is listed in framelumo.pages but ${page.path}/index.html wasn't built`);
    setCanonical(file, pageUrl(`${tool.slug}/${page.path}`));
  }
}

// sitemap.xml + robots.txt
const today = new Date().toISOString().slice(0, 10);
const urls = [...(home ? [pageUrl('')] : []), ...tools.flatMap((t) => [pageUrl(t.slug), ...(t.pages ?? []).map((pg) => pageUrl(`${t.slug}/${pg.path}`))])];
writeFileSync(
  join(out, 'sitemap.xml'),
  `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((u) => `  <url><loc>${u}</loc><lastmod>${today}</lastmod></url>`).join('\n')}
</urlset>
`,
);
writeFileSync(join(out, 'robots.txt'), `User-agent: *\nAllow: /\n\nSitemap: ${site.siteUrl}/sitemap.xml\n`);

// GitHub Pages serves 404.html for any missing path, at that path, so it must not use relative URLs.
if (!existsSync(join(out, '404.html'))) {
  writeFileSync(
    join(out, '404.html'),
    `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="robots" content="noindex" />
    <title>Page not found · ${site.name}</title>
    <style>
      html { color-scheme: dark; }
      body { margin: 0; min-height: 100vh; display: grid; place-items: center; font: 16px/1.5 system-ui, sans-serif; background: #0d0e12; color: #e8e9ee; }
      main { text-align: center; padding: 24px; }
      h1 { font-size: 20px; margin: 0 0 8px; }
      a { color: #8fb4ff; }
    </style>
  </head>
  <body>
    <main>
      <h1>Page not found</h1>
      <p><a href="${site.siteUrl}/">Back to ${site.name}</a></p>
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

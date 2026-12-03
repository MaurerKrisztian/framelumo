// Writes the HTML pages of the PDF tools and their list in package.json from src/pages.json, so a
// tool's title, description and search snippet are written once:
//
//   index.html                 the hub (/pdf/): every PDF tool in one place
//   <path>/index.html          one page per tool (/pdf/merge-pdf/ …), each with its own <title> and
//                              meta description for search engines
//   package.json               framelumo.pages (the home page, sitemap and About sections read it)
//
// Run `pnpm --filter @framelumo/pdf pages` after editing src/pages.json. `src/pages.test.ts`
// fails when the files are out of date.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const appDir = join(dirname(fileURLToPath(import.meta.url)), '..');

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export const HUB = {
  seoTitle: 'PDF Tools — Merge, split, compress, edit and sign PDFs free · Framelumo',
  seoDescription:
    'Every PDF tool in one place, free and private: merge, split, compress, edit, sign, rotate and convert PDFs right in your browser. Nothing is uploaded, no sign-up, no watermark.',
  ogTitle: 'PDF Tools — Framelumo',
  ogDescription: 'Merge, split, compress, edit, sign and convert PDFs in your browser. Your files never leave your device.',
};

function page({ root, appRoot, tool, icon, manifest, title, description, ogTitle, ogDescription }) {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
    <meta name="theme-color" content="#0a0b10" />
    <meta name="color-scheme" content="dark" />
    <meta name="framelumo:root" content="${root}" />
    <meta name="description" content="${esc(description)}" />
    <meta property="og:title" content="${esc(ogTitle)}" />
    <meta property="og:description" content="${esc(ogDescription)}" />
    <meta property="og:type" content="website" />
    <link rel="icon" type="image/svg+xml" href="${icon}" />
    <link rel="manifest" href="${manifest}" />
    <title>${esc(title)}</title>
  </head>
  <body>
    <div id="root" data-tool="${tool}" data-app-root="${appRoot}"></div>
    <noscript>The PDF tools need JavaScript to run.</noscript>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
`;
}

/** Every generated file: path relative to the app → contents. */
export function render() {
  const pages = JSON.parse(readFileSync(join(appDir, 'src/pages.json'), 'utf8'));
  const files = new Map();
  files.set(
    'index.html',
    page({
      root: '../',
      appRoot: './',
      tool: 'hub',
      icon: 'favicon.svg',
      manifest: 'manifest.webmanifest',
      title: HUB.seoTitle,
      description: HUB.seoDescription,
      ogTitle: HUB.ogTitle,
      ogDescription: HUB.ogDescription,
    }),
  );
  for (const p of pages) {
    files.set(
      `${p.path}/index.html`,
      page({
        root: '../../',
        appRoot: '../',
        tool: p.path,
        icon: `../icons/${p.path}.svg`,
        manifest: '../manifest.webmanifest',
        title: p.seoTitle,
        description: p.seoDescription,
        ogTitle: `${p.title} — Framelumo`,
        ogDescription: p.description,
      }),
    );
  }
  const pkg = JSON.parse(readFileSync(join(appDir, 'package.json'), 'utf8'));
  pkg.framelumo.pages = pages.map((p) => ({ path: p.path, title: p.title, description: p.description, icon: `icons/${p.path}.svg`, tags: p.tags }));
  files.set('package.json', `${JSON.stringify(pkg, null, 2)}\n`);
  return files;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const [path, text] of render()) {
    mkdirSync(dirname(join(appDir, path)), { recursive: true });
    writeFileSync(join(appDir, path), text);
  }
  console.log('Wrote the PDF tool pages and package.json framelumo.pages from src/pages.json.');
}

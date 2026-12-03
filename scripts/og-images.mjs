// Renders the images search engines and social sites show for the site into site-root/, which
// assemble-site.mjs copies to the root of the assembled site:
//
//   site-root/og/home.jpg                  social preview (Open Graph, 1200×630) of the home page
//   site-root/og/<slug>.jpg                … of each tool
//   site-root/og/<slug>/<page>.jpg         … of each page of a multi-page tool (framelumo.pages)
//   site-root/logo.png                     512×512 logo for structured data (Organization.logo)
//   site-root/apple-touch-icon.png         180×180 icon for iOS home screens
//   site-root/favicon.ico                  16/32/48 px icon for clients that ask for /favicon.ico
//
// The images are committed, so the build needs no browser. Run again after changing a tool's
// title, description, tags, accent colours or preview art, or after adding a tool:
//
//   pnpm og
//
// Uses Playwright from the e2e package with the installed Google Chrome, like the e2e tests
// (set E2E_CHANNEL to use another installed browser).
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import site from '../site.config.mjs';
import { listApps, repoRoot } from './tools.mjs';

const require = createRequire(join(repoRoot, 'e2e', 'package.json'));
const { chromium } = require('@playwright/test');

const out = join(repoRoot, 'site-root');
const apps = listApps();
const home = apps.find((a) => a.root);
const tools = apps.filter((a) => !a.root);

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const isColor = (c) => typeof c === 'string' && /^#[0-9a-f]{3,8}$/i.test(c);
const host = new URL(site.siteUrl).host;

/** A file as a data: URL, so the page needs no file access. */
function dataUrl(file, type) {
  return `data:${type};base64,${readFileSync(file).toString('base64')}`;
}

/** The brand fonts, from the packages that ship them to the site. */
function font(pkgDir, pkg, file) {
  const path = join(repoRoot, pkgDir, 'node_modules', pkg, 'files', file);
  if (!existsSync(path)) throw new Error(`${path} is missing. Run pnpm install first.`);
  return dataUrl(path, 'font/woff2');
}
const fonts = {
  display: font('apps/home', '@fontsource-variable/space-grotesk', 'space-grotesk-latin-wght-normal.woff2'),
  body: font('packages/ui', '@fontsource-variable/inter', 'inter-latin-wght-normal.woff2'),
};

const logo = dataUrl(join(home.dir, 'public', 'favicon.svg'), 'image/svg+xml');

/** First sentence of a description (the cards' descriptions run to two or three). */
const firstSentence = (text) => text.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? text;

function accents(app) {
  const [a, b] = Array.isArray(app.accent) ? app.accent : [app.accent];
  const a1 = isColor(a) ? a : '#8b7bff';
  return [a1, isColor(b) ? b : '#22d3ee'];
}

const STYLE = `
  @font-face { font-family: 'Display'; src: url(${fonts.display}) format('woff2'); font-weight: 300 700; }
  @font-face { font-family: 'Body'; src: url(${fonts.body}) format('woff2'); font-weight: 100 900; }
  * { box-sizing: border-box; }
  html, body { margin: 0; width: 1200px; height: 630px; overflow: hidden; background: #07070c; }
  .card {
    position: relative; width: 1200px; height: 630px; overflow: hidden; color: #f1f1f6;
    font-family: 'Body', sans-serif;
    background:
      radial-gradient(720px 520px at 92% 6%, color-mix(in srgb, var(--a1) 30%, transparent), transparent 70%),
      radial-gradient(640px 480px at 0% 104%, color-mix(in srgb, var(--a2) 22%, transparent), transparent 70%),
      #07070c;
  }
  .card::before {
    content: ''; position: absolute; inset: 0; opacity: 0.5;
    background-image: linear-gradient(rgba(255,255,255,.035) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,.035) 1px, transparent 1px);
    background-size: 48px 48px;
    mask-image: radial-gradient(900px 600px at 70% 40%, #000, transparent 75%);
  }
  .brand { position: absolute; left: 72px; top: 60px; display: flex; align-items: center; gap: 14px; font: 600 30px/1 'Display'; letter-spacing: -0.01em; }
  .brand img { width: 46px; height: 46px; }
  .badge {
    position: absolute; right: 72px; top: 64px; display: flex; align-items: center; gap: 10px;
    font: 500 20px/1 'Body'; color: #c9c9d6; padding: 10px 16px; border-radius: 999px;
    border: 1px solid rgba(255,255,255,.12); background: rgba(255,255,255,.04);
  }
  .badge svg { width: 20px; height: 20px; color: #34d399; }
  .text { position: absolute; left: 72px; top: 166px; width: var(--text-w, 520px); }
  .eyebrow { font: 600 20px/1 'Body'; letter-spacing: .08em; text-transform: uppercase; margin: 0 0 18px; color: color-mix(in srgb, var(--a1) 70%, #fff); }
  h1 { font: 700 66px/1.04 'Display'; letter-spacing: -0.025em; margin: 0 0 22px; }
  h1 .grad { background: linear-gradient(100deg, var(--a1), var(--a2)); -webkit-background-clip: text; background-clip: text; color: transparent; }
  p { font: 400 25px/1.45 'Body'; color: #a9a9bd; margin: 0; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
  .chips { position: absolute; left: 72px; bottom: 60px; display: flex; gap: 10px; }
  .chip { flex: none; font: 500 19px/1 'Body'; padding: 10px 16px; border-radius: 999px; border: 1px solid rgba(255,255,255,.13); background: rgba(255,255,255,.045); color: #d9d9e4; }
  .url { position: absolute; right: 72px; bottom: 68px; font: 500 22px/1 'Body'; color: #8b8ba4; }
  .art {
    position: absolute; right: 64px; top: 165px; width: 480px; height: 300px; border-radius: 22px; overflow: hidden;
    box-shadow: 0 30px 90px rgba(0,0,0,.6), 0 0 0 1px rgba(255,255,255,.09);
  }
  .art img { width: 100%; height: 100%; display: block; object-fit: cover; }
  .art.icon { display: grid; place-items: center; background: radial-gradient(circle at 50% 40%, color-mix(in srgb, var(--a1) 28%, #12131a), #0d0e14 75%); }
  .art.icon img { width: 200px; height: 200px; object-fit: contain; filter: drop-shadow(0 18px 40px rgba(0,0,0,.5)); }
  .icons { position: absolute; right: 64px; top: 140px; display: grid; grid-template-columns: repeat(4, 80px); gap: 16px; }
  .icons span {
    width: 80px; height: 80px; border-radius: 20px; display: grid; place-items: center;
    background: rgba(255,255,255,.04); border: 1px solid rgba(255,255,255,.09);
  }
  .icons img { width: 50px; height: 50px; }
`;

const SHIELD =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l7 3v5c0 4.5-3 8.4-7 10-4-1.6-7-5.5-7-10V6l7-3z"/><path d="M9 12l2 2 4-4"/></svg>';

function cardHtml({ a1, a2, eyebrow, title, text, chips, art, textWidth }) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>${STYLE}</style></head><body>
<div class="card" style="--a1:${a1};--a2:${a2};--text-w:${textWidth ?? 520}px">
  <div class="brand"><img src="${logo}" alt="">${esc(site.name)}</div>
  <div class="badge">${SHIELD}Free · Runs on your device</div>
  <div class="text">
    ${eyebrow ? `<div class="eyebrow">${esc(eyebrow)}</div>` : ''}
    <h1>${title}</h1>
    <p>${esc(text)}</p>
  </div>
  ${art}
  <div class="chips">${chips.map((c) => `<span class="chip">${esc(c)}</span>`).join('')}</div>
  <div class="url">${esc(host)}</div>
</div></body></html>`;
}

/** Shrinks the title until it fits in two lines, and drops chips that would run into the URL. */
async function fit(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    const h1 = document.querySelector('h1');
    let size = parseFloat(getComputedStyle(h1).fontSize);
    while (size > 40 && (h1.getBoundingClientRect().height > size * 1.04 * 2 + 2 || h1.scrollWidth > h1.clientWidth)) {
      size -= 2;
      h1.style.fontSize = `${size}px`;
    }
    const chips = document.querySelector('.chips');
    const url = document.querySelector('.url').getBoundingClientRect();
    const limit = url.left - 40;
    for (const chip of [...chips.children].reverse()) {
      if (chip.getBoundingClientRect().right <= limit) break;
      chip.remove();
    }
  });
}

function toolCard(tool) {
  const [a1, a2] = accents(tool);
  const preview = tool.preview && join(tool.dir, 'public', tool.preview);
  const art =
    preview && existsSync(preview)
      ? `<div class="art"><img src="${dataUrl(preview, 'image/svg+xml')}" alt=""></div>`
      : `<div class="art icon"><img src="${dataUrl(join(tool.dir, 'public', tool.icon ?? 'favicon.svg'), 'image/svg+xml')}" alt=""></div>`;
  return cardHtml({ a1, a2, title: esc(tool.title), text: firstSentence(tool.description), chips: tool.tags ?? [], art });
}

function pageCard(tool, page) {
  const [a1, a2] = accents(tool);
  const icon = join(tool.dir, 'public', page.icon ?? tool.icon ?? 'favicon.svg');
  const art = `<div class="art icon"><img src="${dataUrl(icon, 'image/svg+xml')}" alt=""></div>`;
  return cardHtml({ a1, a2, eyebrow: tool.title, title: esc(page.title), text: firstSentence(page.description), chips: page.tags ?? [], art });
}

function homeCard() {
  const icons = tools
    .slice(0, 16)
    .map((t) => `<span><img src="${dataUrl(join(t.dir, 'public', t.icon ?? 'favicon.svg'), 'image/svg+xml')}" alt=""></span>`)
    .join('');
  return cardHtml({
    a1: '#8b7bff',
    a2: '#22d3ee',
    title: 'Edit video, audio, images and PDFs <span class="grad">in your browser</span>',
    text: `${tools.length} free tools that run on your own device. No upload, no sign-up, no watermark.`,
    chips: ['Video', 'Audio', 'Images', 'PDF', 'AI on your device'],
    art: `<div class="icons">${icons}</div>`,
    textWidth: 560,
  });
}

/** An .ico holding PNG images (supported by every browser since Windows Vista-era IE). */
function ico(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = 6 + 16 * images.length;
  const entries = images.map(({ size, data }) => {
    const e = Buffer.alloc(16);
    e.writeUInt8(size >= 256 ? 0 : size, 0);
    e.writeUInt8(size >= 256 ? 0 : size, 1);
    e.writeUInt16LE(1, 4); // colour planes
    e.writeUInt16LE(32, 6); // bits per pixel
    e.writeUInt32LE(data.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += data.length;
    return e;
  });
  return Buffer.concat([header, ...entries, ...images.map((i) => i.data)]);
}

function write(file, data) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, data);
  console.log(`  ${file.slice(repoRoot.length + 1)}  ${(data.length / 1000).toFixed(0)} kB`);
}

const browser = await chromium.launch({ channel: process.env.E2E_CHANNEL || 'chrome' });
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
  const shoot = async (html, file) => {
    await page.setContent(html, { waitUntil: 'load' });
    await fit(page);
    write(file, await page.screenshot({ type: 'jpeg', quality: 90 }));
  };

  console.log('Social preview images:');
  await shoot(homeCard(), join(out, 'og', 'home.jpg'));
  for (const tool of tools) {
    await shoot(toolCard(tool), join(out, 'og', `${tool.slug}.jpg`));
    for (const pg of tool.pages ?? []) await shoot(pageCard(tool, pg), join(out, 'og', tool.slug, `${pg.path}.jpg`));
  }

  console.log('Icons:');
  // The logo on its own background colour: iOS and search results fill transparent corners
  // with black or white, which would show around the rounded square.
  const icon = async (size, solid) => {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(
      `<!doctype html><html><body style="margin:0;background:${solid ? '#16181f' : 'transparent'}"><img src="${logo}" style="display:block;width:${size}px;height:${size}px"></body></html>`,
    );
    return page.screenshot({ type: 'png', omitBackground: !solid });
  };
  write(join(out, 'logo.png'), await icon(512, true));
  write(join(out, 'apple-touch-icon.png'), await icon(180, true));
  const sizes = [16, 32, 48];
  const pngs = [];
  for (const size of sizes) pngs.push({ size, data: await icon(size, false) });
  write(join(out, 'favicon.ico'), ico(pngs));
} finally {
  await browser.close();
}

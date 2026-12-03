import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Locator, Page } from '@playwright/test';
import { expect, test } from '../support/test';

interface ToolMeta {
  slug: string;
  title: string;
  root?: boolean;
  pages?: { path: string; title: string }[];
  /** Its pages are listed in a section of their own (#<slug>-tools) instead of among the quick tools. */
  homeSection?: object;
}

// The tools as the site build sees them: every app with a `framelumo` field in its package.json.
const appsDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'apps');
const tools: ToolMeta[] = readdirSync(appsDir)
  .map((d) => join(appsDir, d, 'package.json'))
  .filter((p) => existsSync(p))
  .map((p) => JSON.parse(readFileSync(p, 'utf8')).framelumo as ToolMeta | undefined)
  .filter((m): m is ToolMeta => !!m && !m.root);
const quickPages = tools.flatMap((t) => (t.pages ?? []).map((p) => ({ ...p, slug: t.slug, section: t.homeSection ? `${t.slug}-tools` : 'quick' })));

test('the home page lists every tool and quick tool', async ({ page }) => {
  await page.goto('./');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Edit video, audio, images and PDFs');

  const cards = page.locator('#tools .card a');
  await expect(cards).toHaveCount(tools.length);
  for (const t of tools) {
    await expect(page.locator(`#tools a[href="./${t.slug}/"]`), t.slug).toContainText(t.title);
  }
  for (const p of quickPages) {
    await expect(page.locator(`#${p.section} a[href="./${p.slug}/${p.path}/"]`), p.path).toContainText(p.title);
  }
  // A section of its own is in the menu.
  for (const t of tools.filter((t) => t.homeSection)) {
    await expect(page.locator(`header nav a[href="#${t.slug}-tools"]`), t.slug).toHaveCount(1);
  }

  // A card leads to its tool.
  await page.locator('#tools a[href="./video-compressor/"]').click();
  await expect(page).toHaveURL(/\/framelumo\/video-compressor\/$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Video Compressor & Converter');
});

/** What each page shows once it has started (the tools without the shared header have their own). */
const PAGES: { path: string; ready: (page: Page) => Locator }[] = [
  { path: 'video-editor/', ready: (p) => p.getByText('Import media') },
  { path: 'music-visualizer/', ready: (p) => p.getByRole('button', { name: 'Open audio' }) },
  ...[
    ['image-editor/', 'Image Editor'],
    ['audio-editor/', 'Audio Editor'],
    ['music-mixer/', 'Music Mixer'],
    ['text-to-speech/', 'Text to Speech'],
    ['video-compressor/', 'Video Compressor & Converter'],
    ['social-reframe/', 'Social Reframe'],
    ['subtitle-generator/', 'Subtitle Generator'],
    ['audio-cleaner/', 'Audio Cleaner'],
    ['screen-recorder/', 'Screen Recorder'],
    ['background-remover/', 'Background Remover'],
    ['image-compressor/', 'Image Compressor'],
    ['vocal-remover/', 'Vocal Remover'],
    ['object-remover/', 'Object Remover'],
    ['image-upscaler/', 'Image Upscaler'],
    ['image-to-text/', 'Image to Text'],
    ['zip/', 'Zip & Unzip'],
    ['video-tools/', 'Quick Video Tools'],
    ['pdf/', 'PDF Tools'],
    ...quickPages.map((p) => [`${p.slug}/${p.path}/`, p.title]),
  ].map(([path, title]) => ({ path, ready: (p: Page) => p.getByRole('heading', { level: 1, name: title, exact: true }) })),
];

test('every tool is in the smoke list', () => {
  const listed = new Set(PAGES.map((p) => p.path));
  for (const t of tools) expect(listed, `add ${t.slug} to PAGES`).toContain(`${t.slug}/`);
});

for (const { path, ready } of PAGES) {
  test(`${path} starts without errors`, async ({ page, blocked }) => {
    const consoleErrors: string[] = [];
    page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));
    await page.goto(path);
    await expect(ready(page)).toBeVisible();
    await page.waitForLoadState('networkidle'); // let lazily loaded parts start too
    // Nothing is fetched from other sites just by opening a tool.
    expect(blocked).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });
}

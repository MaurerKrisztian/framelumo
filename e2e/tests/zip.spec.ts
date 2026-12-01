import { chooseFiles, download, dropZone, expect, openTool, setSwitch, test } from '../support/test';
import { fixture, fixtureBytes, imageType, zipEntries } from '../support/media';
import type { Page } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await openTool(page, 'zip/');
});

const mode = (page: Page, name: 'Compress' | 'Extract') => page.getByRole('radiogroup', { name: 'What to do' }).getByRole('radio', { name }).click();
const tree = (page: Page) => page.getByRole('tree');
/** A file or folder row's main button, by its name (a lock icon may add to the accessible name). */
const row = (page: Page, name: string) => tree(page).getByRole('button', { name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) });

/** Opens an archive from e2e/fixtures/ in the Extract view. */
async function openArchive(page: Page, name: string) {
  await mode(page, 'Extract');
  await chooseFiles(dropZone(page), fixture(name));
  await expect(page.getByRole('heading', { level: 2, name })).toBeVisible();
}

test('makes a ZIP of several files under a chosen name', async ({ page, blocked }) => {
  await chooseFiles(dropZone(page), [fixture('photo.jpg'), fixture('captions.srt')]);
  await expect(page.getByText('2 files', { exact: true })).toBeVisible();
  await page.locator('#zp-name').fill('holiday');
  await page.getByRole('button', { name: 'Create ZIP' }).click();

  const result = page.locator('.zp-result');
  await expect(result.getByText('Ready', { exact: true })).toBeVisible();
  const zip = await download(page, () => result.getByRole('button', { name: 'Download' }).click());

  expect(zip.name).toBe('holiday.zip');
  const entries = zipEntries(zip.data);
  expect(entries.map((e) => e.name).sort()).toEqual(['captions.srt', 'photo.jpg']);
  expect(blocked).toEqual([]);
});

test('makes a 7Z with a password and hidden names, then opens it again', async ({ page, blocked }) => {
  await chooseFiles(dropZone(page), [fixture('photo.png'), fixture('captions.srt')]);
  await page.getByRole('radiogroup', { name: 'Archive format' }).getByRole('radio', { name: '7Z' }).click();
  await setSwitch(page, 'Protect with a password', true);
  await expect(page.getByRole('switch', { name: 'Hide the file names too' })).toBeChecked();
  await page.getByLabel('Archive password').fill('s3cret-pass');
  await page.getByRole('button', { name: 'Create 7Z' }).click();

  const result = page.locator('.zp-result');
  await expect(result.getByText('Ready', { exact: true })).toBeVisible({ timeout: 60_000 });
  const file = await download(page, () => result.getByRole('button', { name: 'Download' }).click());
  expect(file.name).toBe('archive.7z');
  expect(file.data.subarray(0, 6)).toEqual(Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]));
  // The names are encrypted too: they can't be read from the file.
  expect(file.data.includes('captions.srt')).toBe(false);

  // Look inside: the names are hidden, so even the list needs the password.
  await result.getByRole('button', { name: 'Look inside' }).click();
  await expect(page.getByText('This archive is locked with a password.')).toBeVisible();
  await page.getByLabel('Password for the archive').fill('s3cret-pass');
  await page.getByRole('button', { name: 'Unlock' }).click();
  await expect(row(page, 'photo.png')).toBeVisible();
  await expect(row(page, 'captions.srt')).toBeVisible();

  const png = await download(page, () => page.getByRole('button', { name: 'Download photo.png' }).click());
  expect(png.data.equals(fixtureBytes('photo.png'))).toBe(true);
  expect(blocked).toEqual([]);
});

test('opens a 7Z locked by 7-Zip: wrong password, right password, preview and download', async ({ page, blocked }) => {
  await openArchive(page, 'secret.7z');
  await expect(page.getByText('This archive is locked with a password.')).toBeVisible();

  await page.getByLabel('Password for the archive').fill('wrong');
  await page.getByRole('button', { name: 'Unlock' }).click();
  await expect(page.getByText('That password isn’t right. Try again.')).toBeVisible();

  await page.getByLabel('Password for the archive').fill('framelumo');
  await page.getByRole('button', { name: 'Unlock' }).click();
  // A lone top folder opens by itself.
  await expect(row(page, 'notes.txt')).toBeVisible();

  await row(page, 'notes.txt').click();
  await expect(page.locator('.zp-text')).toHaveText('Packed by 7-Zip with a password.\n');

  const png = await download(page, () => page.getByRole('button', { name: 'Download photo.png' }).click());
  expect(png.name).toBe('photo.png');
  expect(imageType(png.data)).toBe('png');
  expect(png.data.equals(fixtureBytes('photo.png'))).toBe(true);
  expect(blocked).toEqual([]);
});

test('opens a TAR.XZ and downloads everything as a ZIP that keeps the folder', async ({ page, blocked }) => {
  await openArchive(page, 'docs.tar.xz');
  await expect(page.getByText(/· 2 files ·/)).toBeVisible();
  await expect(row(page, 'readme.md')).toBeVisible();

  await row(page, 'readme.md').click();
  await expect(page.locator('.zp-text')).toHaveText('# Hello from a TAR.XZ\n');

  const zip = await download(page, () => page.getByRole('button', { name: 'Download all as ZIP' }).click());
  expect(zip.name).toMatch(/\.zip$/);
  const entries = zipEntries(zip.data).filter((e) => !e.name.endsWith('/'));
  expect(entries.map((e) => e.name).sort()).toEqual(['docs/captions.srt', 'docs/readme.md']);
  expect(entries.find((e) => e.name === 'docs/readme.md')?.size).toBe(22);
  expect(blocked).toEqual([]);
});

test('opens a solid RAR5 and extracts one file from the middle', async ({ page, blocked }) => {
  await openArchive(page, 'solid.rar');
  await expect(page.getByText(/· 4 files ·/)).toBeVisible();
  for (const n of ['test1.bin', 'test2.bin', 'test3.bin', 'test4.bin']) await expect(row(page, n)).toBeVisible();

  // Solid: reaching test3.bin means unpacking the two before it.
  const bin = await download(page, () => page.getByRole('button', { name: 'Download test3.bin' }).click());
  expect(bin.name).toBe('test3.bin');
  expect(bin.data.length).toBe(4096);
  expect(blocked).toEqual([]);
});

test('ticks some files and downloads just those as a ZIP', async ({ page }) => {
  await openArchive(page, 'solid.rar');
  await tree(page).getByRole('checkbox', { name: 'Select test2.bin' }).check();
  await tree(page).getByRole('checkbox', { name: 'Select test4.bin' }).check();
  await expect(page.getByText('2 selected')).toBeVisible();

  const zip = await download(page, () => page.getByRole('button', { name: 'Download as ZIP' }).click());
  const entries = zipEntries(zip.data);
  expect(entries.map((e) => e.name).sort()).toEqual(['test2.bin', 'test4.bin']);
  for (const e of entries) expect(e.size).toBe(4096);
});

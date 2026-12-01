import { chooseFiles, download, dropZone, expect, openTool, test } from '../support/test';
import { fixture, fixtureBytes, imageType, inspectImage, zipEntries } from '../support/media';

test.beforeEach(async ({ page }) => {
  await openTool(page, 'image-compressor/');
});

test('converts a photo to WebP and makes it smaller', async ({ page, blocked }) => {
  await chooseFiles(dropZone(page), fixture('photo.jpg'));
  await page.getByRole('radiogroup', { name: 'Output format' }).getByRole('radio', { name: 'WebP' }).click();

  const card = page.locator('.ic-card', { hasText: 'photo.jpg' });
  await expect(card.locator('.fl-badge', { hasText: 'WebP' })).toBeVisible();
  const file = await download(page, () => card.getByRole('button', { name: 'Download' }).click());

  expect(file.name).toBe('photo.webp');
  expect(imageType(file.data)).toBe('webp');
  expect(file.data.length).toBeLessThan(fixtureBytes('photo.jpg').length);
  const img = await inspectImage(page, file.data);
  expect([img.width, img.height]).toEqual([1280, 960]);
  // The picture survived: testsrc2 is full of saturated colour bars.
  expect(img.saturation).toBeGreaterThan(0.2);
  expect(blocked).toEqual([]);
});

test('fits a batch under a size limit and downloads it as a ZIP', async ({ page }) => {
  await chooseFiles(dropZone(page), [fixture('photo.jpg'), fixture('photo.png')]);
  await page.getByRole('radiogroup', { name: 'Output format' }).getByRole('radio', { name: 'JPG' }).click();
  await page.getByRole('radiogroup', { name: 'Compression mode' }).getByRole('radio', { name: 'Size limit' }).click();
  await page.getByLabel('Each image at most').fill('20');

  // Settings changes re-encode after a short delay: wait until both cards show results under 20 kB.
  const kB = (text: string) => parseFloat(text) * ({ B: 0.001, kB: 1, MB: 1000 }[text.split(' ')[1]] ?? NaN);
  await expect.poll(async () => (await page.locator('.ic-card .ic-after').allTextContents()).map(kB).filter((s) => s <= 20).length).toBe(2);
  await expect(page.getByText('Over the limit')).toHaveCount(0);
  const zip = await download(page, () => page.getByRole('button', { name: 'Download all (2) as ZIP' }).click());

  expect(zip.name).toBe('compressed-images-2.zip');
  const entries = zipEntries(zip.data);
  // Both inputs are called "photo", so the ZIP numbers the second one.
  expect(entries.map((e) => e.name).sort()).toEqual(['photo (2).jpg', 'photo.jpg']);
  for (const e of entries) expect(e.size, e.name).toBeLessThanOrEqual(20_000);
});

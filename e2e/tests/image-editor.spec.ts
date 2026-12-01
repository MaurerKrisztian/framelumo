import { chooseFiles, dialog, download, dropZone, expect, openTool, test } from '../support/test';
import { fixture, imageType, inspectImage } from '../support/media';
import type { Page } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await openTool(page, 'image-editor/');
});

const tool = (page: Page, name: string) => page.getByRole('navigation', { name: 'Tools' }).getByRole('button', { name });

test('crops a photo to a square, makes it black and white and exports a PNG', async ({ page }) => {
  await chooseFiles(dropZone(page), fixture('photo.png'));
  await expect(page.locator('.ie-dims')).toHaveText('640 × 480');

  await tool(page, 'Crop').click();
  await page.getByRole('button', { name: '1:1', exact: true }).click();
  await expect(page.locator('.ie-dims')).toHaveText('480 × 480');

  await tool(page, 'Filters').click();
  await page.getByRole('radiogroup', { name: 'Filter' }).getByRole('radio', { name: 'B&W' }).click();

  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const exporter = dialog(page, 'Export');
  await exporter.getByRole('radiogroup', { name: 'Format' }).getByRole('radio', { name: 'PNG' }).click();
  const file = await download(page, () => exporter.getByRole('button', { name: 'Download' }).click());

  expect(file.name).toMatch(/\.png$/);
  expect(imageType(file.data)).toBe('png');
  const img = await inspectImage(page, file.data);
  expect([img.width, img.height]).toEqual([480, 480]);
  expect(img.saturation).toBeLessThan(0.02); // grey all over (the original is colour bars)
  expect(img.luma).toBeGreaterThan(0.05);
});

test('makes a graphic on a blank canvas with text, undo and a resized JPG export', async ({ page }) => {
  await page.getByRole('button', { name: /Square post/ }).click();
  await expect(page.locator('.ie-dims')).toHaveText('1080 × 1080');

  // The blank canvas opens with the text tool.
  await page.getByRole('button', { name: 'Add text' }).click();
  const text = page.getByRole('textbox', { name: 'Text', exact: true });
  await text.fill('FRAMELUMO');
  await page.getByRole('group', { name: 'Text colour' }).getByRole('button', { name: '#000000' }).click();

  // Undo takes the colour back, redo restores it.
  const undo = page.getByRole('button', { name: 'Undo (Ctrl+Z)' });
  const redo = page.getByRole('button', { name: 'Redo (Ctrl+Shift+Z)' });
  await undo.click();
  await expect(redo).toBeEnabled();
  await redo.click();
  await expect(redo).toBeDisabled();

  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const exporter = dialog(page, 'Export');
  await exporter.getByRole('radiogroup', { name: 'Format' }).getByRole('radio', { name: 'JPG' }).click();
  await exporter.getByRole('button', { name: '25%' }).click();
  await expect(exporter.getByLabel('Width in pixels')).toHaveValue('270');
  const file = await download(page, () => exporter.getByRole('button', { name: 'Download' }).click());

  expect(imageType(file.data)).toBe('jpeg');
  const img = await inspectImage(page, file.data);
  expect([img.width, img.height]).toEqual([270, 270]);
  // A white canvas with black lettering: mostly white, but clearly some dark pixels.
  expect(img.luma).toBeGreaterThan(0.8);
  expect(img.dark).toBeGreaterThan(0.005);
});

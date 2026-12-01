/**
 * The tools work together: results kept in "My files" open in every tool, and "Open in…" hands a
 * file straight to another tool. Both rely on the tools sharing one origin (the assembled site).
 */
import { chooseFiles, dialog, dropZone, expect, openTool, test } from '../support/test';
import { fixture } from '../support/media';

test('a result saved to My files shows on the home page and opens in another tool', async ({ page }) => {
  await openTool(page, 'video-tools/mute-video/');
  await chooseFiles(dropZone(page), fixture('clip.mp4'));
  await page.getByRole('button', { name: 'Remove the sound' }).click();
  const result = page.locator('.vt-result');
  await result.getByRole('button', { name: 'Save to My files' }).click();
  await expect(result.getByRole('button', { name: 'Saved to My files' })).toBeDisabled();

  await page.goto('./');
  const section = page.locator('#your-files');
  await expect(section).toBeVisible(); // hidden while My files is empty
  await expect(section.getByText('clip-muted.mp4')).toBeVisible();

  await page.goto('video-tools/media-info/');
  await page.getByRole('button', { name: 'My files', exact: true }).click(); // the header button
  const library = dialog(page, 'My files');
  await library.getByRole('listitem').filter({ hasText: 'clip-muted.mp4' }).getByRole('button', { name: 'Use here' }).click();
  await expect(page.locator('.vt-file-name')).toHaveText('clip-muted.mp4');
  await expect(page.locator('section', { hasText: /^Video · track/ })).toBeVisible();
  await expect(page.locator('section', { hasText: /^Audio · track/ })).toHaveCount(0);
});

test('“Open in…” hands a result to another tool in a new tab', async ({ page }) => {
  await openTool(page, 'image-compressor/');
  await chooseFiles(dropZone(page), fixture('photo.png'));
  await page.locator('.ic-card', { hasText: 'photo.png' }).getByRole('button', { name: 'Open in' }).click();

  const [editor] = await Promise.all([page.context().waitForEvent('page'), page.getByRole('menuitem', { name: /Edit in Image Editor/ }).click()]);
  const errors: string[] = [];
  editor.on('pageerror', (e) => errors.push(e.message));
  await expect(editor).toHaveURL(/\/framelumo\/image-editor\//);
  await expect(editor.locator('.ie-dims')).toHaveText('640 × 480');
  expect(errors).toEqual([]);
});

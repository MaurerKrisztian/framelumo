import { chooseFiles, dialog, download, expect, openTool, test } from '../support/test';
import { fixture, probeMedia } from '../support/media';

test('imports a clip, trims it on the timeline and exports an MP4', async ({ page, blocked }) => {
  await openTool(page, 'video-editor/');
  await chooseFiles(page.getByRole('button', { name: /Import media/ }), fixture('clip.mp4'));

  // The first clip lands on the timeline and sets the project's size, frame rate and name.
  await expect(page.locator('.media-item', { hasText: 'clip.mp4' })).toBeVisible();
  await expect(page.getByLabel('Project name')).toHaveValue('clip');
  const exportButton = page.getByRole('button', { name: 'Export', exact: true });
  await expect(exportButton).toBeEnabled();

  // Keyboard editing: back to the start, one second forward, trim the clip's end to the playhead.
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('w');

  await exportButton.click();
  const exporter = dialog(page, 'Export');
  await expect(exporter).toContainText('· 1s · 640×360'); // the export's length and size
  const start = exporter.getByRole('button', { name: 'Export MP4' });
  await expect(start).toBeEnabled(); // once an encoder has been found
  // The file downloads by itself when the export is done.
  const file = await download(page, () => start.click());
  await expect(exporter).toContainText('was downloaded');

  expect(file.name).toBe('clip.mp4');
  const out = await probeMedia(file.data);
  expect(out.container).toBe('MP4');
  expect(out.video).toMatchObject({ codec: 'avc', width: 640, height: 360 });
  expect(out.audio).not.toBeNull();
  expect(out.duration).toBeCloseTo(1, 1);
  expect(blocked).toEqual([]);
});

/** The quick video tools: one page per task, each tested on its main job. */
import { chooseFiles, download, dropZone, expect, openTool, test } from '../support/test';
import { fixture, probeMedia, zipEntries } from '../support/media';
import type { Page } from '@playwright/test';

/** Opens a quick tool with clip.mp4 (or other fixtures) loaded. */
async function open(page: Page, tool: string, files: string[] = ['clip.mp4']) {
  await openTool(page, `video-tools/${tool}/`);
  await chooseFiles(dropZone(page), files.map(fixture));
}

/** Downloads the file from the "Result" panel the tools show when a job is done. */
async function result(page: Page) {
  const panel = page.locator('.vt-result');
  await expect(panel).toBeVisible({ timeout: 90_000 });
  const file = await download(page, () => panel.getByRole('button', { name: 'Download' }).click());
  return { name: file.name, media: await probeMedia(file.data) };
}

/** A row of the Media Info tables, e.g. row(page, 'General', 'Container'). */
const row = (page: Page, section: string | RegExp, label: string) =>
  page.locator('section', { hasText: section }).locator('.vt-info > div', { has: page.locator('dt', { hasText: new RegExp(`^${label}$`) }) }).locator('dd');

test('media info shows what is inside a file', async ({ page }) => {
  await open(page, 'media-info');
  await expect(row(page, 'General', 'Container')).toHaveText('MP4');
  await expect(row(page, 'General', 'Tracks')).toHaveText('2');
  await expect(row(page, /^Video · track/, 'Resolution')).toHaveText('640×360');
  await expect(row(page, /^Video · track/, 'Codec')).toContainText('H.264');
  await expect(row(page, /^Video · track/, 'Frame rate')).toHaveText('30 fps');
  await expect(row(page, /^Audio · track/, 'Codec')).toContainText('AAC');
  await expect(row(page, /^Audio · track/, 'Channels')).toHaveText('Stereo');

  const json = await download(page, () => page.getByRole('button', { name: 'JSON' }).click());
  expect(json.name).toBe('clip-info.json');
  expect(JSON.parse(json.data.toString('utf8')).tracks).toHaveLength(2);
});

test('remove audio drops the sound track and keeps the picture', async ({ page }) => {
  await open(page, 'mute-video');
  await page.getByRole('button', { name: 'Remove the sound' }).click();
  const out = await result(page);
  expect(out.name).toBe('clip-muted.mp4');
  expect(out.media.audio).toBeNull();
  expect(out.media.video).toMatchObject({ codec: 'avc', width: 640, height: 360 });
  expect(out.media.duration).toBeCloseTo(3, 1);
});

test('rotate turns the video a quarter turn without re-encoding', async ({ page }) => {
  await open(page, 'rotate-video');
  await expect(page.locator('.vt-angle')).toHaveText('90°'); // a quarter turn right is the default
  await page.getByRole('button', { name: 'Save rotated video' }).click();
  const out = await result(page);
  expect(out.name).toBe('clip-rotated.mp4');
  expect(out.media.video).toMatchObject({ codec: 'avc', rotation: 90, width: 360, height: 640 });
  expect(out.media.audio?.codec).toBe('aac');
});

test('change speed makes a video twice as fast', async ({ page }) => {
  await open(page, 'change-video-speed');
  await page.getByRole('button', { name: '2×', exact: true }).click();
  await page.getByRole('button', { name: 'Make it 2×' }).click();
  const out = await result(page);
  expect(out.media.duration).toBeCloseTo(1.5, 1);
  expect(out.media.video).toMatchObject({ width: 640, height: 360 });
  expect(out.media.audio).not.toBeNull(); // voices keep their pitch by default
});

test('merge joins clips of different sizes and formats', async ({ page }) => {
  await open(page, 'merge-videos', ['clip.mp4', 'clip.webm']);
  const clips = page.locator('.vt-clips li');
  await expect(clips).toHaveCount(2);
  await expect(clips.nth(1)).toContainText('480×270');
  await page.getByRole('button', { name: 'Merge 2 clips' }).click();
  const out = await result(page);
  expect(out.media.container).toBe('MP4');
  expect(out.media.video).toMatchObject({ width: 640, height: 360 }); // "Like clip 1"
  expect(out.media.duration).toBeCloseTo(5, 0);
  expect(out.media.audio).not.toBeNull();
});

test('extract frames saves evenly spaced stills as a ZIP', async ({ page }) => {
  await open(page, 'extract-frames');
  await page.getByRole('radiogroup', { name: 'Which frames' }).getByRole('radio', { name: 'How many' }).click();
  await page.getByRole('button', { name: 'Extract 12 frames' }).click();
  await expect(page.getByRole('img', { name: /^Frame at / })).toHaveCount(12, { timeout: 60_000 });

  const zip = await download(page, () => page.getByRole('button', { name: 'Download all (ZIP)' }).click());
  expect(zip.name).toBe('clip-frames.zip');
  const entries = zipEntries(zip.data);
  expect(entries).toHaveLength(12);
  for (const e of entries) expect(e.name).toMatch(/^clip-.*\.jpg$/);
});

test('stabilize takes the shake out and keeps the size and the sound', async ({ page }) => {
  await open(page, 'stabilize-video', ['shaky.mp4']);
  // The camera movement is measured on its own; then the page says how much shake is gone.
  const shake = page.locator('.vt-stab-stats > div').first().locator('strong');
  await expect(shake).toHaveText(/^−\d+%$/, { timeout: 60_000 });
  const smooth = (await shake.textContent())!;
  expect(Number(smooth.replace(/\D/g, ''))).toBeGreaterThanOrEqual(90);
  await expect(page.getByLabel(/^Stabilized preview/)).toBeVisible();

  // Settings apply at once, without measuring again.
  const camera = page.getByRole('radiogroup', { name: 'Camera' });
  await camera.getByRole('radio', { name: 'Locked' }).click();
  await expect(shake).not.toHaveText(smooth);
  await camera.getByRole('radio', { name: 'Smooth' }).click();
  await expect(shake).toHaveText(smooth);

  await page.getByRole('button', { name: 'Save stabilized video' }).click();
  const out = await result(page);
  expect(out.name).toBe('shaky-stabilized.mp4');
  expect(out.media.video).toMatchObject({ codec: 'avc', width: 640, height: 360, rotation: 0 });
  expect(out.media.duration).toBeCloseTo(3, 1);
  expect(out.media.audio?.codec).toBe('aac');
});

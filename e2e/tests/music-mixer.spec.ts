import { chooseFiles, dialog, download, dropZone, expect, openTool, test, type FilePayload } from '../support/test';
import { beatLoop, probeMedia } from '../support/media';
import type { Page } from '@playwright/test';

// Playwright can't answer Chrome's file system picker (showOpenFilePicker), so these tests take the
// plain file dialog: the way browsers without the File System Access API add songs.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    delete w.showOpenFilePicker;
    delete w.showDirectoryPicker;
  });
});

const loop = (name: string, bpm: number, seconds = 30): FilePayload => ({ name, mimeType: 'audio/wav', buffer: beatLoop({ bpm, seconds }) });

async function addSongs(page: Page, files: FilePayload[]) {
  await chooseFiles(dropZone(page), files);
  await expect(page.locator('.mx-song')).toHaveCount(files.length);
  // Tempo, beats, key and loudness of every song.
  await expect(page.locator('.mx-analysing')).toHaveCount(0, { timeout: 60_000 });
}

/** Names of the saved mixes, read from the mixer's database. */
const savedMixes = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<string[]>((resolve, reject) => {
        const open = indexedDB.open('framelumo-music-mixer');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const all = open.result.transaction('projects').objectStore('projects').getAll();
          all.onsuccess = () => resolve((all.result as { name: string }[]).map((p) => p.name));
          all.onerror = () => reject(all.error);
        };
      }),
  );

test('beat-matches songs, orders them by tempo and exports the mix as an MP3 with a tracklist', async ({ page, blocked }) => {
  await openTool(page, 'music-mixer/');
  await addSongs(page, [loop('Artist C - Third.wav', 128), loop('Artist A - First.wav', 120), loop('Artist B - Second.wav', 124)]);
  await expect(page.locator('.mx-song-bpm')).toHaveText(['128.0', '120.0', '124.0']);

  await page.getByRole('combobox', { name: 'Order songs' }).selectOption('bpm-up');
  await expect(page.locator('.mx-song-title')).toHaveText(['First', 'Second', 'Third']);
  await expect(page.locator('.mx-song-artist')).toHaveText(['Artist A', 'Artist B', 'Artist C']);
  // A transition between each pair, with the beats lined up.
  await expect(page.locator('.mx-chip')).toHaveCount(2);
  await expect(page.locator('.mx-chip-note')).toHaveCount(0);

  // It plays.
  await page.getByRole('button', { name: 'Play (Space)' }).click();
  await expect(page.locator('.mx-clock-now')).not.toHaveText('0:00', { timeout: 15_000 });
  await page.getByRole('button', { name: 'Pause (Space)' }).click();

  await page.getByRole('button', { name: 'Export mix' }).click();
  const d = dialog(page, 'Export the mix');
  await d.getByRole('radio', { name: /^MP3/ }).click();
  await d.locator('#mx-export-name').fill('Test set');
  const file = await download(page, () => d.getByRole('button', { name: 'Export MP3' }).click());
  expect(file.name).toBe('Test set.mp3');
  const out = await probeMedia(file.data);
  expect(out.container).toBe('MP3');
  expect(out.audio?.channels).toBe(2);
  expect(out.tags.title).toBe('Test set');
  // Three 30 s songs that overlap in two transitions.
  expect(out.duration).toBeGreaterThan(45);
  expect(out.duration).toBeLessThan(90);

  const done = dialog(page, 'Your mix is ready');
  const list = done.locator('.mx-tracklist pre');
  await expect(list).toContainText('0:00 Artist A – First');
  await expect(list).toContainText('Artist B – Second');
  await expect(list).toContainText('Artist C – Third');
  const cue = await download(page, () => done.getByRole('button', { name: '.cue' }).click());
  expect(cue.name).toBe('Test set.cue');
  expect(cue.data.toString()).toContain('FILE "Test set.mp3" MP3');
  expect(cue.data.toString().match(/TRACK \d+ AUDIO/g)).toHaveLength(3);
  expect(blocked).toEqual([]);
});

test('edits a transition, undoes it, and keeps the mix after a reload', async ({ page }) => {
  await openTool(page, 'music-mixer/');
  const songs = [loop('one.wav', 122, 20), loop('two.wav', 122, 20)];
  await addSongs(page, songs);

  const chip = page.locator('.mx-chip-main');
  await expect(chip).toContainText('auto');
  await chip.click();
  await page.getByRole('complementary', { name: 'Transition' }).getByRole('radio', { name: /^Echo out/ }).click();
  await expect(chip).toContainText('Echo out');
  await expect(chip).not.toContainText('auto');
  await page.keyboard.press('Control+z');
  await expect(chip).toContainText('auto');

  await page.locator('.mx-name').click();
  await page.getByRole('textbox', { name: 'Mix name' }).fill('Friday');
  await page.keyboard.press('Enter');
  await expect(page.locator('.mx-name')).toHaveText('Friday');

  // The mix saves itself. After a reload it opens again; without the File System Access API the
  // songs are pointed at once more, and found by name and size.
  await expect.poll(() => savedMixes(page)).toContain('Friday');
  await page.reload();
  await expect(page.locator('.mx-name')).toHaveText('Friday');
  const notFound = page.getByText(/2 songs’ files were not found/);
  await expect(notFound).toBeVisible();
  await chooseFiles(page.getByRole('button', { name: 'Choose files' }), songs);
  await expect(notFound).toHaveCount(0);
  await expect(page.locator('.mx-analysing')).toHaveCount(0);
  await expect(page.locator('.mx-song-bpm')).toHaveText(['122.0', '122.0']);
});

test('saves the mix straight into a file the person picks', async ({ page }) => {
  // Playwright can't answer Chrome's save dialog, so this one hands back a file in the page's private storage.
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    w.showSaveFilePicker = async (o: { suggestedName: string }) => {
      w.picked = o.suggestedName;
      return (await navigator.storage.getDirectory()).getFileHandle(o.suggestedName, { create: true });
    };
  });
  await openTool(page, 'music-mixer/');
  await addSongs(page, [loop('one.wav', 124, 15), loop('two.wav', 124, 15)]);

  await page.getByRole('button', { name: 'Export mix' }).click();
  const d = dialog(page, 'Export the mix');
  await d.getByRole('radio', { name: /^MP3/ }).click();
  await d.locator('#mx-export-name').fill('Picked');
  await d.getByText('Choose where to save', { exact: true }).click();
  await expect(d.getByRole('switch', { name: /^Choose where to save/ })).toBeChecked();
  const downloads: string[] = [];
  page.on('download', (f) => downloads.push(f.suggestedFilename()));
  await d.getByRole('button', { name: 'Export MP3…' }).click();

  const done = dialog(page, 'Your mix is ready');
  await expect(done).toContainText('It is where you chose to save it.');
  const saved = await page.evaluate(async () => {
    const name = (window as unknown as { picked: string }).picked;
    const file = await (await (await navigator.storage.getDirectory()).getFileHandle(name)).getFile();
    const bytes = new Uint8Array(await file.arrayBuffer());
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { name, base64: btoa(s) };
  });
  expect(saved.name).toBe('Picked.mp3');
  const out = await probeMedia(Buffer.from(saved.base64, 'base64'));
  expect(out.container).toBe('MP3');
  expect(out.duration).toBeGreaterThan(20);
  // Nothing was downloaded as well.
  expect(downloads).toEqual([]);
});

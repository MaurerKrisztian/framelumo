import type { Page } from '@playwright/test';
import { chooseFiles, dialog, download, dropZone, expect, openTool, test } from '../support/test';
import { fixture, imageType, inspectImage, zipEntries, zipFile } from '../support/media';
import { appendixPdf, formPdf, formValues, needsPassword, photosPdf, readPdf, reportPdf } from '../support/pdf';

/** The "Your file is ready" panel a tool shows when it is done. */
const result = (page: Page) => page.getByRole('region', { name: 'Result' });

/** Downloads the one file in the result panel. */
const downloadResult = (page: Page) => download(page, () => result(page).getByRole('button', { name: 'Download', exact: true }).click());

/** Downloads every file in the result panel as one ZIP. */
const downloadZip = (page: Page) => download(page, () => result(page).getByRole('button', { name: /^Download all/ }).click());

test('opens files on the hub, then merges them in the tool picked there', async ({ page, blocked }) => {
  await openTool(page, 'pdf/');
  await chooseFiles(dropZone(page), [await reportPdf(), await appendixPdf()]);
  const open = page.getByRole('region', { name: 'Open files' });
  await expect(open).toContainText('2 files are open');

  // The tool opens in place, with the files still open.
  await open.getByRole('link', { name: 'Merge PDF' }).click();
  await expect(page).toHaveURL(/\/pdf\/merge-pdf\/$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Merge PDF');
  await page.getByRole('button', { name: 'Merge 2 files' }).click();
  const file = await downloadResult(page);

  expect(file.name).toBe('report-merged.pdf');
  const pdf = await readPdf(file.data);
  expect(pdf.pages.map((p) => p.text.match(/Chapter \d|Appendix [AB]/)?.[0])).toEqual(['Chapter 1', 'Chapter 2', 'Chapter 3', 'Chapter 4', 'Appendix A', 'Appendix B']);
  // Pages keep their size and turn: Letter, the sideways page, then A4.
  expect(pdf.pages.map((p) => [p.width, p.height, p.rotation])).toEqual([
    [612, 792, 0],
    [612, 792, 0],
    [792, 612, 90],
    [612, 792, 0],
    [595, 842, 0],
    [595, 842, 0],
  ]);

  // "Continue with" opens the merged file in the next tool, without downloading it first.
  await result(page).getByRole('button', { name: /^Compress/ }).click();
  await expect(page).toHaveURL(/\/pdf\/compress-pdf\/$/);
  await page.getByRole('button', { name: 'Compress PDF' }).click();
  const compressed = await downloadResult(page);
  expect(compressed.name).toBe('report-merged-compressed.pdf');
  expect((await readPdf(compressed.data)).pages).toHaveLength(6);
  expect(blocked).toEqual([]);
});

test('splits a PDF into one file per page', async ({ page }) => {
  await openTool(page, 'pdf/split-pdf/');
  await chooseFiles(dropZone(page), await reportPdf());
  await page.getByRole('radio', { name: 'Every page' }).click();
  await page.getByRole('button', { name: 'Split into 4 files' }).click();
  const zip = await downloadZip(page);

  expect(zip.name).toBe('report-split.zip');
  const names = zipEntries(zip.data).map((e) => e.name);
  expect(names).toEqual(['report-page-1.pdf', 'report-page-2.pdf', 'report-page-3.pdf', 'report-page-4.pdf']);
  for (const [i, name] of names.entries()) {
    const part = await readPdf(zipFile(zip.data, name));
    expect(part.pages, name).toHaveLength(1);
    expect(part.pages[0].text, name).toContain(`Chapter ${i + 1}: Results`);
  }
});

test('turns and deletes pages', async ({ page }) => {
  await openTool(page, 'pdf/organize-pdf/');
  await chooseFiles(dropZone(page), await reportPdf());
  const cells = page.locator('.pd-cell');
  await expect(cells).toHaveCount(4);
  await cells.nth(0).getByRole('button', { name: 'Turn right' }).click();
  await cells.nth(3).getByRole('button', { name: 'Delete' }).click();
  await expect(cells).toHaveCount(3);
  await page.getByRole('button', { name: 'Save 3 pages' }).click();
  const file = await downloadResult(page);

  const pdf = await readPdf(file.data);
  expect(pdf.pages.map((p) => p.rotation)).toEqual([90, 0, 90]);
  expect(pdf.pages.map((p) => p.text.match(/Chapter \d/)?.[0])).toEqual(['Chapter 1', 'Chapter 2', 'Chapter 3']);
});

test('compresses a PDF of photos, keeping its text', async ({ page }) => {
  await openTool(page, 'pdf/compress-pdf/');
  const input = await photosPdf();
  await chooseFiles(dropZone(page), input);
  await page.getByRole('button', { name: 'Compress PDF' }).click();
  // The summary shows the saving, e.g. "161 kB → 70 kB −57%".
  await expect(result(page).locator('.pd-saved')).toHaveText(/^−\d+%$/);
  const file = await downloadResult(page);

  expect(file.name).toBe('photos-compressed.pdf');
  // The photos are sharper than the pages need, so they are scaled down to 150 dpi and saved again.
  expect(file.data.length).toBeLessThan(input.buffer.length * 0.7);
  const pdf = await readPdf(file.data);
  expect(pdf.pages.map((p) => p.text)).toEqual(['Harbour at dawn', 'Old town square']);
  expect(pdf.pages.map((p) => p.images)).toEqual([1, 1]);
});

test('turns pictures into a PDF, one page each', async ({ page }) => {
  await openTool(page, 'pdf/image-to-pdf/');
  await chooseFiles(dropZone(page), [fixture('photo.jpg'), fixture('photo.png')]);
  await page.getByRole('button', { name: 'Make the PDF (2 pages)' }).click();
  const file = await downloadResult(page);

  expect(file.name).toBe('photo-and-1-more.pdf');
  const pdf = await readPdf(file.data);
  expect(pdf.pages.map((p) => p.images)).toEqual([1, 1]);
});

test('saves pages as JPG pictures', async ({ page }) => {
  await openTool(page, 'pdf/pdf-to-image/');
  await chooseFiles(dropZone(page), await reportPdf());
  await page.getByRole('button', { name: 'Save 4 pages as JPG' }).click();
  const zip = await downloadZip(page);

  const entries = zipEntries(zip.data);
  expect(entries).toHaveLength(4);
  expect(entries.every((e) => e.name.endsWith('.jpg'))).toBe(true);
  // At the default 150 dpi a Letter page is 1275 × 1650 pixels; the third page is sideways.
  const first = zipFile(zip.data, entries[0].name);
  expect(imageType(first)).toBe('jpeg');
  const img = await inspectImage(page, first);
  expect([img.width, img.height]).toEqual([1275, 1650]);
  const third = await inspectImage(page, zipFile(zip.data, entries[2].name));
  expect([third.width, third.height]).toEqual([1650, 1275]);
});

test('adds text to a page in the editor', async ({ page }) => {
  await openTool(page, 'pdf/edit-pdf/');
  await chooseFiles(dropZone(page), await reportPdf());
  const sheet = page.locator('.pd-ed-page').first();
  await expect(sheet).toBeVisible();
  await page.getByRole('button', { name: 'Add text', exact: true }).click();
  const box = (await sheet.boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.15, box.y + box.height * 0.6);
  await page.keyboard.type('Approved for release');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const file = await downloadResult(page);

  expect(file.name).toBe('report-edited.pdf');
  const pdf = await readPdf(file.data);
  expect(pdf.pages[0].text).toContain('Approved for release');
  expect(pdf.pages[0].text).toContain('Chapter 1: Results');
  expect(pdf.pages).toHaveLength(4);
});

test('signs a PDF with a drawn signature', async ({ page }) => {
  await openTool(page, 'pdf/sign-pdf/');
  await chooseFiles(dropZone(page), await reportPdf());
  // Sign PDF asks for the signature first.
  const sign = dialog(page, 'Your signature');
  await expect(sign).toBeVisible();
  const pad = (await sign.locator('.pd-sig-canvas').boundingBox())!;
  await page.mouse.move(pad.x + 40, pad.y + pad.height * 0.6);
  await page.mouse.down();
  for (let i = 1; i <= 30; i++) await page.mouse.move(pad.x + 40 + i * 10, pad.y + pad.height * 0.6 - Math.sin(i / 3) * 30);
  await page.mouse.up();
  await sign.getByRole('button', { name: 'Use it' }).click();
  await expect(sign).toBeHidden();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const file = await downloadResult(page);

  expect(file.name).toBe('report-signed.pdf');
  const pdf = await readPdf(file.data);
  // A drawn signature is kept as ink (vector lines), on the page in view: the first, which had none.
  expect(pdf.pages.map((p) => p.paths > 0)).toEqual([true, false, false, false]);
  expect(pdf.pages[0].text).toContain('Chapter 1: Results');
});

test('fills in a form', async ({ page }) => {
  await openTool(page, 'pdf/fill-pdf-form/');
  await chooseFiles(dropZone(page), await formPdf());
  await page.getByLabel('name', { exact: true }).fill('Ada Lovelace');
  await page.getByLabel('agree', { exact: true }).check();
  await page.getByLabel('country', { exact: true }).selectOption('Japan');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const file = await downloadResult(page);

  expect(file.name).toBe('form-filled.pdf');
  expect(await formValues(file.data)).toEqual({ name: 'Ada Lovelace', agree: true, country: ['Japan'] });
});

test('locks a PDF with a password and unlocks it again', async ({ page }) => {
  await openTool(page, 'pdf/protect-pdf/');
  await chooseFiles(dropZone(page), await reportPdf());
  await page.getByLabel('Password', { exact: true }).fill('correct horse');
  await page.getByLabel('Type the password again', { exact: true }).fill('correct horse');
  await page.getByRole('button', { name: 'Protect PDF' }).click();
  const locked = await downloadResult(page);

  expect(locked.name).toBe('report-protected.pdf');
  expect(await needsPassword(locked.data)).toBe(true);
  expect((await readPdf(locked.data, 'correct horse')).pages).toHaveLength(4);

  // Unlock PDF asks for the password, and says so when it is wrong.
  await openTool(page, 'pdf/unlock-pdf/');
  await chooseFiles(dropZone(page), { name: locked.name, mimeType: 'application/pdf', buffer: locked.data });
  await page.getByLabel('Password', { exact: true }).fill('wrong guess');
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.getByText('That password is not right. Try again.')).toBeVisible();
  await page.getByLabel('Password', { exact: true }).fill('correct horse');
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await page.getByRole('button', { name: 'Save an unlocked copy' }).click();
  const unlocked = await downloadResult(page);

  expect(unlocked.name).toBe('report-protected-unlocked.pdf');
  expect(await needsPassword(unlocked.data)).toBe(false);
  const pdf = await readPdf(unlocked.data);
  expect(pdf.pages).toHaveLength(4);
  expect(pdf.pages[3].text).toContain('Chapter 4: Results');
});

test('numbers the pages', async ({ page }) => {
  await openTool(page, 'pdf/add-page-numbers/');
  await chooseFiles(dropZone(page), await reportPdf());
  await page.getByLabel('Number style', { exact: true }).selectOption({ label: 'Page 1 of 9' });
  await page.getByRole('button', { name: 'Add page numbers' }).click();
  const file = await downloadResult(page);

  expect(file.name).toBe('report-numbered.pdf');
  const pdf = await readPdf(file.data);
  expect(pdf.pages.map((p) => p.text.match(/Page \d of \d/)?.[0])).toEqual(['Page 1 of 4', 'Page 2 of 4', 'Page 3 of 4', 'Page 4 of 4']);
});

test('stamps a watermark on every page', async ({ page }) => {
  await openTool(page, 'pdf/watermark-pdf/');
  await chooseFiles(dropZone(page), await reportPdf());
  await page.getByRole('button', { name: 'Add watermark' }).click();
  const file = await downloadResult(page);

  expect(file.name).toBe('report-watermarked.pdf');
  const pdf = await readPdf(file.data);
  for (const p of pdf.pages) expect(p.text).toContain('CONFIDENTIAL');
});

test('redacts email addresses: the text is gone, not just covered', async ({ page }) => {
  await openTool(page, 'pdf/redact-pdf/');
  await chooseFiles(dropZone(page), await reportPdf());
  await page.getByRole('radio', { name: 'Emails' }).click();
  await expect(page.getByText('4 matches on 4 pages')).toBeVisible();
  await page.getByRole('button', { name: 'Redact all' }).click();
  await page.getByRole('button', { name: 'Redact 4 areas' }).click();
  const file = await downloadResult(page);

  expect(file.name).toBe('report-redacted.pdf');
  const pdf = await readPdf(file.data);
  expect(pdf.pages).toHaveLength(4);
  for (const p of pdf.pages) expect(p.text).not.toContain('jane.doe@example.com');
});

test('saves the text of a PDF as a .txt file', async ({ page }) => {
  await openTool(page, 'pdf/pdf-to-text/');
  await chooseFiles(dropZone(page), await reportPdf());
  const file = await download(page, () => page.getByRole('button', { name: 'Download .txt' }).click());

  expect(file.name).toBe('report.txt');
  const text = file.data.toString('utf8');
  for (let i = 1; i <= 4; i++) expect(text).toContain(`Chapter ${i}: Results`);
  expect(text).toContain('jane.doe@example.com');
});

test('changes the title and author', async ({ page }) => {
  await openTool(page, 'pdf/pdf-metadata/');
  await chooseFiles(dropZone(page), await reportPdf());
  // (Exact labels: the page's About section mentions titles and authors too.)
  const title = page.getByLabel('Title', { exact: true });
  await expect(title).toHaveValue('Quarterly report');
  await title.fill('Annual report');
  await page.getByLabel('Author', { exact: true }).fill('Ada Lovelace');
  await page.getByRole('button', { name: 'Save the PDF' }).click();
  const file = await downloadResult(page);

  const pdf = await readPdf(file.data);
  expect([pdf.title, pdf.author]).toEqual(['Annual report', 'Ada Lovelace']);
  expect(pdf.pages).toHaveLength(4);
});

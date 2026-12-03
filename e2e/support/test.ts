/**
 * The `test` every spec uses: Playwright's, plus two guards that run in every test.
 *
 * - Offline: requests to anything but the local preview server are blocked and recorded in
 *   `blocked`. The tools promise that files never leave the device, and the tests should not depend
 *   on the network either. Tests that download AI models opt out with
 *   `test.use({ allowNetwork: true })`: their page runs in a browser profile kept in e2e/.cache/,
 *   so the models are downloaded once and then cached the way a visitor's browser caches them.
 * - No crashes: an uncaught exception or unhandled rejection in the page fails the test.
 */
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test as base, expect, type Locator, type Page } from '@playwright/test';

export { expect };

const isLocal = (url: URL) => url.hostname === 'localhost' || url.hostname === '127.0.0.1';
const profileDir = join(dirname(fileURLToPath(import.meta.url)), '..', '.cache', 'chrome-profile');

interface Options {
  /** Let the page reach the internet (AI models), in a browser profile kept in e2e/.cache/. */
  allowNetwork: boolean;
}

interface Fixtures {
  /** URLs the page tried to load from other hosts (they were blocked). */
  blocked: string[];
  /** Uncaught errors in the page; the test fails if there are any. */
  pageErrors: string[];
}

export const test = base.extend<Options & Fixtures>({
  allowNetwork: [false, { option: true }],

  page: async ({ page, allowNetwork, playwright, channel, headless, launchOptions, baseURL, viewport }, use) => {
    if (!allowNetwork) return use(page);
    // A persistent profile, so the models stay in the browser's caches between runs. (One test
    // at a time can use it.)
    const context = await playwright.chromium.launchPersistentContext(profileDir, {
      ...launchOptions,
      channel,
      headless,
      baseURL,
      viewport,
      acceptDownloads: true,
      serviceWorkers: 'block',
    });
    try {
      await use(context.pages()[0] ?? (await context.newPage()));
    } finally {
      await context.close();
    }
  },

  blocked: [
    async ({ context, allowNetwork }, use) => {
      const blocked: string[] = [];
      if (!allowNetwork) {
        await context.route(
          (url) => !isLocal(url),
          (route) => {
            blocked.push(route.request().url());
            return route.abort('blockedbyclient');
          },
        );
      }
      await use(blocked);
    },
    { auto: true },
  ],

  pageErrors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(`${e.name}: ${e.message}`));
      await use(errors);
      expect(errors, 'uncaught errors in the page').toEqual([]);
    },
    { auto: true },
  ],
});

/**
 * Opens a page of the site. The path is relative to the site root ("video-compressor/"), without a
 * leading slash, so it stays under the /framelumo/ base.
 */
export async function openTool(page: Page, path: string): Promise<void> {
  if (path.startsWith('/')) throw new Error(`Use a relative path: "${path.slice(1)}"`);
  await page.goto(path);
}

/** A file made in memory, for chooseFiles(). */
export interface FilePayload {
  name: string;
  mimeType: string;
  buffer: Buffer;
}

/** Picks files through the file dialog that clicking `opener` shows, like a person would. */
export async function chooseFiles(opener: Locator, files: string | string[] | FilePayload | FilePayload[]): Promise<void> {
  const [chooser] = await Promise.all([opener.page().waitForEvent('filechooser'), opener.click()]);
  await chooser.setFiles(files);
}

/** The large "drop files here / click to choose" area of a tool (from @framelumo/ui). */
export const dropZone = (page: Page): Locator => page.locator('.fl-drop');

/**
 * Turns a switch (from @framelumo/ui) on or off by clicking its label, as a person would: the
 * styled track covers the checkbox itself.
 */
export async function setSwitch(page: Page, label: string | RegExp, on: boolean): Promise<void> {
  const box = page.getByRole('switch', { name: label });
  if ((await box.isChecked()) !== on) await page.locator('label.fl-switch', { has: box }).click();
  await (on ? expect(box).toBeChecked() : expect(box).not.toBeChecked());
}

/** An open dialog, by its accessible name (its heading). */
export const dialog = (page: Page, title: string | RegExp): Locator => page.getByRole('dialog', { name: title });

/** Runs `trigger` and returns the file it downloads. */
export async function download(page: Page, trigger: () => Promise<unknown>, timeout = 90_000): Promise<{ name: string; data: Buffer }> {
  const [file] = await Promise.all([page.waitForEvent('download', { timeout }), trigger()]);
  const path = await file.path();
  return { name: file.suggestedFilename(), data: await readFile(path) };
}

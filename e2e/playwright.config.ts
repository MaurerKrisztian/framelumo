import { defineConfig } from '@playwright/test';

/**
 * End-to-end tests for the assembled site (dist/), served the way GitHub Pages serves it: under
 * /framelumo/, so a tool that assumes it lives at the domain root fails here too.
 *
 * Run `pnpm build` first, or `pnpm test:e2e` from the repo root, which builds and then tests.
 */
const port = Number(process.env.E2E_PORT ?? 4199);
const base = '/framelumo/';

export default defineConfig({
  testDir: './tests',
  outputDir: './test-results',
  // Encoding video on the CPU in a headless browser is slow; most tests finish in seconds.
  timeout: 120_000,
  expect: { timeout: 20_000 },
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : '50%',
  reporter: [['list'], ['html', { open: 'never', outputFolder: './playwright-report' }]],
  use: {
    baseURL: `http://localhost:${port}${base}`,
    // Google Chrome rather than Playwright's Chromium: the tools read and write H.264 and AAC,
    // which only branded builds include. Install it with `pnpm exec playwright install chrome`
    // if it is missing, or set E2E_CHANNEL (e.g. "msedge") to use another installed browser.
    channel: process.env.E2E_CHANNEL || 'chrome',
    viewport: { width: 1440, height: 900 },
    // Clicks and typing fail fast on a wrong selector; long jobs wait with explicit timeouts.
    actionTimeout: 20_000,
    acceptDownloads: true,
    // The offline service workers only cache files; they would get in the way of request checks.
    serviceWorkers: 'block',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: `node ../scripts/preview.mjs --port ${port} --base ${base}`,
    url: `http://localhost:${port}${base}`,
    reuseExistingServer: !process.env.CI,
    stdout: 'ignore',
  },
});

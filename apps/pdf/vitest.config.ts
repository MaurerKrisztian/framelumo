import { defineConfig } from 'vitest/config';

// Tests run in Node: the PDF engine (pdf-lib) needs no browser.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});

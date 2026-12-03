import { defineConfig } from 'vitest/config';

// The OCR engine's geometry, decoding, layout and PDF writing are plain functions: tested in Node.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});

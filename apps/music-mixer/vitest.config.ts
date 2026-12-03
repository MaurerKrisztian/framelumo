import { defineConfig } from 'vitest/config';

// The engine (planning, DSP, rendering, analysis) is plain TypeScript and is tested in Node.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});

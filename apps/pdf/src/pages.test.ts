import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { appDir, render } from '../scripts/pages.mjs';
import { PAGES } from './pages';
import { hasTool } from './registry';

describe('tool pages', () => {
  it('match src/pages.json (run `pnpm --filter @framelumo/pdf pages` after editing it)', () => {
    for (const [path, text] of render()) expect(readFileSync(join(appDir, path), 'utf8'), path).toBe(text);
  });

  it('each have a tool, an icon and search text', () => {
    for (const p of PAGES) {
      expect(hasTool(p.path), p.path).toBe(true);
      expect(readFileSync(join(appDir, 'public/icons', `${p.path}.svg`), 'utf8')).toContain('<svg');
      expect(p.seoTitle.length, p.path).toBeLessThanOrEqual(72);
      expect(p.seoDescription.length, p.path).toBeLessThanOrEqual(165);
      expect(p.keywords.length, p.path).toBeGreaterThan(0);
    }
  });
});

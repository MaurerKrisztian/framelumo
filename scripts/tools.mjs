// Discovers the tools in apps/*: every package whose package.json has a `framelumo` field.
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const appsDir = join(repoRoot, 'apps');

/**
 * A page of a multi-page app (served at `/<slug>/<path>/`), e.g. one of the quick video tools.
 * @typedef {{ path: string, title: string, description: string, icon?: string, tags?: string[] }} ToolPage
 * The `framelumo` field of an app's package.json. Besides what the home page shows (title,
 * description, icon, preview, accent, tags), SEO uses:
 *   category  schema.org applicationCategory of the tool (default 'MultimediaApplication')
 *   about     false for apps that fill the window, which have no room for the static About section
 *             that tool pages get (see scripts/seo.mjs)
 * and the home page:
 *   homeSection  lists the app's pages in a section of their own (with a link in the menu) instead
 *                of among the quick tools, for apps with many pages (the PDF tools)
 * @typedef {{ eyebrow?: string, title?: string, lead?: string }} HomeSection
 * @typedef {{ slug: string, title: string, description: string, order?: number, root?: boolean, pages?: ToolPage[],
 *   icon?: string, preview?: string, accent?: string | string[], tags?: string[], category?: string, about?: boolean,
 *   homeSection?: HomeSection }} ToolMeta
 * @typedef {ToolMeta & { name: string, dir: string }} Tool
 */

/** @returns {Tool[]} all apps (home included), sorted by `order` then title. */
export function listApps() {
  const apps = [];
  for (const entry of readdirSync(appsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = join(appsDir, entry.name);
    const pkgPath = join(dir, 'package.json');
    if (!existsSync(pkgPath)) continue;
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    if (!pkg.framelumo) continue;
    const meta = pkg.framelumo;
    if (!meta.root && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(meta.slug ?? '')) {
      throw new Error(`${pkgPath}: framelumo.slug must be lowercase-kebab-case, got ${JSON.stringify(meta.slug)}`);
    }
    for (const page of meta.pages ?? []) {
      if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(page.path ?? '') || !page.title || !page.description) {
        throw new Error(`${pkgPath}: every framelumo.pages entry needs a lowercase-kebab-case path, a title and a description`);
      }
    }
    const paths = (meta.pages ?? []).map((pg) => pg.path);
    if (new Set(paths).size !== paths.length) throw new Error(`${pkgPath}: framelumo.pages paths must be unique`);
    apps.push({ ...meta, name: pkg.name, dir });
  }
  const slugs = apps.filter((a) => !a.root).map((a) => a.slug);
  const dupe = slugs.find((s, i) => slugs.indexOf(s) !== i);
  if (dupe) throw new Error(`Two apps use the slug "${dupe}"`);
  if (apps.filter((a) => a.root).length > 1) throw new Error('Only one app can have framelumo.root = true');
  return apps.sort((a, b) => (a.order ?? 100) - (b.order ?? 100) || a.title.localeCompare(b.title));
}

/** @returns {Tool[]} the tools listed on the home page (everything except the root app). */
export function listTools() {
  return listApps().filter((a) => !a.root);
}

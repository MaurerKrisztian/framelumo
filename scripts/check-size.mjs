// Checks every app's build against its size budget (`framelumo.budget` in its package.json), so a
// heavy dependency or an accidental static import shows up in CI instead of on users' phones.
//
//   initialKb  JS + CSS a page loads before it can be used (entry, preloaded chunks, stylesheets),
//              gzip-compressed, in kB. For multi-page apps the heaviest page counts.
//   totalMb    everything in the app's dist/ (models, WASM, fonts…, uncompressed), in MB.
//
// Run after `pnpm build`: `pnpm size`. Prints a table; exits with 1 when an app is over budget.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { listApps } from './tools.mjs';

const KB = 1000;
const MB = 1000 * 1000;

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(p));
    else if (!entry.name.endsWith('.map')) out.push(p);
  }
  return out;
}

/** gzip size of the scripts, preloads and stylesheets an HTML page references. */
function initialBytes(htmlFile, dist) {
  const html = readFileSync(htmlFile, 'utf8');
  const refs = new Set();
  for (const m of html.matchAll(/<script[^>]+type="module"[^>]+src="([^"]+)"/g)) refs.add(m[1]);
  for (const m of html.matchAll(/<link[^>]+rel="(?:modulepreload|stylesheet)"[^>]+href="([^"]+)"/g)) refs.add(m[1]);
  for (const m of html.matchAll(/<link[^>]+href="([^"]+)"[^>]+rel="(?:modulepreload|stylesheet)"/g)) refs.add(m[1]);
  let total = 0;
  for (const ref of refs) {
    if (/^(https?:)?\/\//.test(ref)) continue;
    const file = resolve(dirname(htmlFile), ref.split('?')[0]);
    if (!file.startsWith(dist) || !existsSync(file)) continue;
    total += gzipSync(readFileSync(file)).length;
  }
  return total;
}

const rows = [];
let failed = false;
for (const app of listApps()) {
  const dist = join(app.dir, 'dist');
  if (!existsSync(join(dist, 'index.html'))) {
    console.error(`${app.name}: no build found in ${relative(process.cwd(), dist)}. Run pnpm build first.`);
    process.exit(1);
  }
  const pages = walk(dist).filter((f) => f.endsWith('index.html'));
  const initial = Math.max(...pages.map((p) => initialBytes(p, dist)));
  const total = walk(dist).reduce((n, f) => n + statSync(f).size, 0);
  const budget = app.budget ?? {};
  const overInitial = budget.initialKb !== undefined && initial > budget.initialKb * KB;
  const overTotal = budget.totalMb !== undefined && total > budget.totalMb * MB;
  if (overInitial || overTotal) failed = true;
  rows.push({
    app: app.name.replace('@framelumo/', ''),
    initial: `${(initial / KB).toFixed(0)} kB${budget.initialKb !== undefined ? ` / ${budget.initialKb}` : ''}${overInitial ? '  ✗ OVER' : ''}`,
    total: `${(total / MB).toFixed(1)} MB${budget.totalMb !== undefined ? ` / ${budget.totalMb}` : ''}${overTotal ? '  ✗ OVER' : ''}`,
  });
}

const w = { app: Math.max(3, ...rows.map((r) => r.app.length)), initial: Math.max(18, ...rows.map((r) => r.initial.length)) };
console.log(`${'App'.padEnd(w.app)}  ${'First load (gzip)'.padEnd(w.initial)}  Total`);
for (const r of rows) console.log(`${r.app.padEnd(w.app)}  ${r.initial.padEnd(w.initial)}  ${r.total}`);
if (failed) {
  console.error('\nSome apps are over their size budget (framelumo.budget in their package.json).');
  console.error('Make heavy code load on demand (dynamic import), or raise the budget if the growth is intended.');
  process.exit(1);
}

// "My files" on the home page: everything kept in this browser by any tool (saved results,
// screen recordings, files passed between tools), with buttons to open each in another tool,
// download, rename, keep or delete it, and how much space each kind of data takes. It is the same
// library the tools show behind their "My files" button. The section stays hidden while empty.
import { cleanupTempFiles, listDirectory, storageEstimate, storageSupported } from '@framelumo/media/storage';
import { SHARE_CACHE, sendToTool } from '@framelumo/media/handoff';
import {
  clearLibrary,
  keepInLibrary,
  libraryFile,
  libraryThumbnail,
  listLibrary,
  onLibraryChange,
  removeLibraryItem,
  renameLibraryItem,
} from '@framelumo/media/library';
import { handoffActions, toolTitle } from '@framelumo/media/tools';
import { downloadFile } from '@framelumo/media/download';
import { formatBytes, formatDuration } from '@framelumo/media/format';

const section = document.getElementById('your-files');
const thumbUrls = [];

function ago(ms) {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  const d = Math.round(s / 86400);
  return d === 1 ? 'yesterday' : `${d} days ago`;
}

async function dirSize(path) {
  let total = 0;
  for (const entry of await listDirectory(path)) {
    if (entry.kind === 'file') total += (await entry.getFile().catch(() => null))?.size ?? 0;
    else total += await dirSize([...path, entry.name]);
  }
  return total;
}

async function cacheSize(name) {
  if (typeof caches === 'undefined' || !(await caches.has(name))) return 0;
  const cache = await caches.open(name);
  let total = 0;
  for (const req of await cache.keys()) {
    const res = await cache.match(req);
    if (!res) continue;
    const len = Number(res.headers.get('content-length'));
    total += len > 0 ? len : (await res.blob()).size;
  }
  return total;
}

async function cacheNames(test) {
  if (typeof caches === 'undefined') return [];
  return (await caches.keys()).filter(test);
}

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) node.setAttribute(k, v);
  }
  for (const c of [].concat(children)) if (c !== null && c !== undefined && c !== false) node.append(c);
  return node;
}

/** A button that asks once more before doing something destructive. */
function confirmButton(label, confirmLabel, action) {
  const btn = el('button', { class: 'link-btn', type: 'button' }, label);
  btn.addEventListener('click', async () => {
    if (btn.dataset.confirm !== '1') {
      btn.dataset.confirm = '1';
      btn.textContent = confirmLabel;
      return;
    }
    btn.disabled = true;
    await action();
  });
  btn.addEventListener('blur', () => {
    if (btn.disabled) return;
    btn.dataset.confirm = '';
    btn.textContent = label;
  });
  return btn;
}

function thumbnail(item) {
  const box = el('span', { class: 'file-thumb', 'data-kind': item.kind ?? 'other' });
  void libraryThumbnail(item).then((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    thumbUrls.push(url);
    box.append(el('img', { src: url, alt: '', loading: 'lazy' }));
  });
  if (item.duration) box.append(el('span', { class: 'file-dur' }, formatDuration(item.duration)));
  return box;
}

function renderFiles(items) {
  thumbUrls.splice(0).forEach((u) => URL.revokeObjectURL(u));
  const list = section.querySelector('[data-recent]');
  const empty = section.querySelector('[data-recent-empty]');
  list.replaceChildren();
  empty.hidden = items.length > 0;
  for (const item of items) {
    const actions = handoffActions(item.kind, { exclude: item.from });
    const select = el('select', { class: 'open-in', 'aria-label': `Open ${item.name} in a tool` }, [
      el('option', { value: '' }, 'Open in…'),
      ...actions.map((a) => el('option', { value: a.id }, a.label)),
    ]);
    select.addEventListener('change', async () => {
      const action = actions.find((a) => a.id === select.value);
      select.value = '';
      if (!action) return;
      try {
        // Opens the tool in a new tab right away; the file is read from where it is kept, not copied.
        await sendToTool(action.slug, () => libraryFile(item), { from: 'home', intent: action.intent, newTab: true, path: item.path });
      } catch (e) {
        alert(e.message);
      }
    });

    const name = el('strong', { title: item.name }, item.name);
    const rename = el('button', { class: 'link-btn', type: 'button' }, 'Rename');
    rename.addEventListener('click', () => {
      const input = el('input', { class: 'rename', value: item.name, 'aria-label': 'New name' });
      const done = async (save) => {
        if (save && input.value.trim() && input.value.trim() !== item.name) await renameLibraryItem(item, input.value);
        else input.replaceWith(name);
      };
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') void done(true);
        if (e.key === 'Escape') void done(false);
      });
      input.addEventListener('blur', () => void done(true));
      name.replaceWith(input);
      input.focus();
      input.select();
    });

    const from = toolTitle(item.from);
    list.append(
      el('li', { class: item.temporary ? 'is-temporary' : undefined }, [
        thumbnail(item),
        el('div', { class: 'file-main' }, [
          name,
          el('span', { class: 'muted' }, [formatBytes(item.size), item.width && item.height ? `${item.width}×${item.height}` : null, from ? `from ${from}` : null, ago(item.createdAt)].filter(Boolean).join(' · ')),
          item.temporary ? el('span', { class: 'tag' }, 'Temporary: passed between tools, removed after a day') : null,
          el('div', { class: 'file-actions' }, [
            actions.length ? select : null,
            item.temporary
              ? el('button', { class: 'link-btn', type: 'button', onclick: () => void keepInLibrary(item) }, 'Keep')
              : rename,
            el('button', { class: 'link-btn', type: 'button', onclick: () => void libraryFile(item).then((f) => downloadFile(f, f.name)) }, 'Download'),
            confirmButton('Delete', 'Delete for good?', () => removeLibraryItem(item)),
          ]),
        ]),
      ]),
    );
  }
}

async function categories(items) {
  const modelCaches = await cacheNames((n) => n === 'transformers-cache' || n === 'framelumo-models');
  const appCaches = await cacheNames((n) => (n.startsWith('framelumo-') || n.startsWith('quickcut-')) && n !== SHARE_CACHE && n !== 'framelumo-models');
  const sum = async (names) => (await Promise.all(names.map(cacheSize))).reduce((a, b) => a + b, 0);
  const bySource = (source) => items.filter((i) => i.source === source).reduce((n, i) => n + i.size, 0);
  return [
    { label: 'Saved files', size: bySource('saved'), clear: () => clearLibrary('saved') },
    { label: 'Screen recordings', size: bySource('recording'), clear: () => clearLibrary('recording') },
    {
      label: 'Files passed between tools',
      size: (await dirSize(['handoff'])) + (await cacheSize(SHARE_CACHE)),
      clear: async () => {
        await clearLibrary('handoff');
        if (typeof caches !== 'undefined') await caches.delete(SHARE_CACHE);
      },
    },
    { label: 'Temporary files (removed when tools close)', size: await dirSize(['tmp']), clear: () => cleanupTempFiles() },
    { label: 'AI models (speech, voices, images, vocals, faces)', size: await sum(modelCaches), clear: async () => void (await Promise.all(modelCaches.map((n) => caches.delete(n)))) },
    { label: 'Offline copies of the tools', size: await sum(appCaches), clear: async () => void (await Promise.all(appCaches.map((n) => caches.delete(n)))) },
  ];
}

async function refresh() {
  const items = await listLibrary();
  const [cats, estimate] = await Promise.all([categories(items), storageEstimate()]);
  const known = cats.reduce((n, c) => n + c.size, 0);
  section.hidden = !items.length && known < 1_000_000;
  const navLink = document.querySelector('[data-files-link]');
  if (navLink) navLink.hidden = section.hidden;
  if (section.hidden) return;
  renderFiles(items);

  const meter = section.querySelector('[data-meter] span');
  const usage = section.querySelector('[data-usage]');
  if (estimate && estimate.quota) {
    meter.style.width = `${Math.min(100, (estimate.usage / estimate.quota) * 100).toFixed(1)}%`;
    usage.textContent = `${formatBytes(estimate.usage)} used of ${formatBytes(estimate.quota)} available to this site.`;
  } else {
    usage.textContent = `${formatBytes(known)} used.`;
  }

  const list = section.querySelector('[data-storage]');
  list.replaceChildren();
  const other = estimate ? Math.max(0, estimate.usage - known) : 0;
  const rows = [...cats, ...(other > 1_000_000 ? [{ label: 'Projects and settings', size: other, clear: null }] : [])];
  for (const c of rows.filter((r) => r.size > 0)) {
    const action = c.clear
      ? confirmButton('Clear', 'Clear for good?', async () => {
          await c.clear();
          void refresh();
        })
      : el('span', { class: 'muted small' }, 'Managed in the tools');
    list.append(el('li', {}, [el('span', {}, c.label), el('span', { class: 'size' }, formatBytes(c.size)), action]));
  }
}

if (section) {
  void storageSupported().then((ok) => {
    if (!ok) return;
    const update = () => void refresh().catch((e) => console.warn('[home] My files failed to load', e));
    update();
    // Saved, renamed or deleted in another tab or tool: show it here too.
    onLibraryChange(update);
    window.addEventListener('pageshow', update);
  });
}

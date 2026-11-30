// "Your files & storage": recordings and hand-offs kept in this browser (Origin Private File
// System, shared by every tool on this site), and how much space each kind of data takes, with
// buttons to free it. The section stays hidden when nothing is stored.
import { cleanupTempFiles, listDirectory, readFileAt, readJson, removeEntry, storageEstimate, storageSupported } from '@framelumo/media/storage';
import { SHARE_CACHE, sendToTool } from '@framelumo/media/handoff';
import { fileKind, handoffActions } from '@framelumo/media/tools';
import { downloadFile } from '@framelumo/media/download';
import { formatBytes } from '@framelumo/media/format';

const section = document.getElementById('your-files');

const TOOL_NAMES = {
  'screen-recorder': 'Screen Recorder',
  'video-compressor': 'Video Compressor',
  'video-editor': 'Video Editor',
  'subtitle-generator': 'Subtitle Generator',
  'audio-cleaner': 'Audio Cleaner',
  'background-remover': 'Background Remover',
  'image-compressor': 'Image Compressor',
  'social-reframe': 'Social Reframe',
  'music-visualizer': 'Canvasbeats',
};
const toolName = (slug) => TOOL_NAMES[slug] ?? (slug?.startsWith('video-tools') ? 'Quick tools' : null);

function ago(ms) {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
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

/** Recordings and files handed between tools, newest first. */
async function recentFiles() {
  const items = [];
  const seen = new Set();
  for (const e of await listDirectory(['recordings'])) {
    if (e.kind !== 'file' || !e.name.endsWith('.json')) continue;
    const meta = await readJson(['recordings', e.name]);
    if (!meta) continue;
    const path = ['recordings', `${meta.id}.${meta.ext}`];
    const file = await readFileAt(path);
    if (!file) continue;
    seen.add(path.join('/'));
    const name = `${(meta.name || 'Recording').replace(/[\\/:*?"<>|]+/g, '-').trim() || 'Recording'}.${meta.ext}`;
    items.push({
      name,
      type: meta.mime || file.type,
      size: file.size,
      at: meta.createdAt ?? file.lastModified,
      from: 'screen-recorder',
      path,
      file,
      remove: async () => {
        await removeEntry(path);
        await removeEntry(['recordings', `${meta.id}.json`]);
        await removeEntry(['recordings', `${meta.id}.jpg`]);
      },
    });
  }
  for (const e of await listDirectory(['handoff'])) {
    if (e.kind !== 'directory') continue;
    const meta = await readJson(['handoff', e.name, 'meta.json']);
    if (!meta) continue;
    const path = meta.path ?? ['handoff', e.name, meta.name];
    if (seen.has(path.join('/'))) continue;
    const file = await readFileAt(path);
    if (!file) continue;
    seen.add(path.join('/'));
    items.push({ name: meta.name, type: meta.type || file.type, size: file.size, at: meta.createdAt, from: meta.from, path, file, remove: () => removeEntry(['handoff', e.name]) });
  }
  return items.sort((a, b) => b.at - a.at).slice(0, 12);
}

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null) node.setAttribute(k, v);
  }
  for (const c of [].concat(children)) if (c !== null && c !== undefined) node.append(c);
  return node;
}

function renderRecent(items) {
  const list = section.querySelector('[data-recent]');
  const empty = section.querySelector('[data-recent-empty]');
  list.replaceChildren();
  empty.hidden = items.length > 0;
  for (const item of items) {
    const kind = fileKind({ name: item.name, type: item.type });
    const actions = handoffActions(kind, { exclude: item.from });
    const select = el('select', { class: 'open-in', 'aria-label': `Open ${item.name} in a tool` }, [
      el('option', { value: '' }, 'Open in…'),
      ...actions.map((a) => el('option', { value: a.id }, a.label)),
    ]);
    select.addEventListener('change', () => {
      const action = actions.find((a) => a.id === select.value);
      select.value = '';
      if (!action) return;
      const file = new File([item.file], item.name, { type: item.type });
      void sendToTool(action.slug, file, { from: 'home', intent: action.intent, newTab: true, path: item.path }).catch((e) => alert(e.message));
    });
    const del = el('button', { class: 'link-btn', type: 'button', title: `Delete ${item.name}` }, 'Delete');
    del.addEventListener('click', async () => {
      if (del.dataset.confirm !== '1') {
        del.dataset.confirm = '1';
        del.textContent = 'Delete for good?';
        return;
      }
      await item.remove();
      void refresh();
    });
    const from = toolName(item.from);
    list.append(
      el('li', {}, [
        el('div', { class: 'recent-main' }, [
          el('strong', { title: item.name }, item.name),
          el('span', { class: 'muted' }, [formatBytes(item.size), from ? ` · from ${from}` : '', ` · ${ago(item.at)}`].join('')),
        ]),
        el('div', { class: 'recent-actions' }, [
          actions.length ? select : null,
          el('button', { class: 'link-btn', type: 'button', onclick: () => downloadFile(item.file, item.name) }, 'Download'),
          del,
        ]),
      ]),
    );
  }
}

async function categories() {
  const modelCaches = await cacheNames((n) => n === 'transformers-cache' || n === 'framelumo-models');
  const appCaches = await cacheNames((n) => (n.startsWith('framelumo-') || n.startsWith('quickcut-')) && n !== SHARE_CACHE && n !== 'framelumo-models');
  const sum = async (names) => (await Promise.all(names.map(cacheSize))).reduce((a, b) => a + b, 0);
  return [
    { id: 'recordings', label: 'Screen recordings', size: await dirSize(['recordings']), clear: () => removeEntry(['recordings']) },
    {
      id: 'handoff',
      label: 'Files passed between tools',
      size: (await dirSize(['handoff'])) + (await cacheSize(SHARE_CACHE)),
      clear: async () => {
        await removeEntry(['handoff']);
        if (typeof caches !== 'undefined') await caches.delete(SHARE_CACHE);
      },
    },
    { id: 'tmp', label: 'Temporary files (removed when tools close)', size: await dirSize(['tmp']), clear: () => cleanupTempFiles() },
    { id: 'models', label: 'AI models (speech, background, faces)', size: await sum(modelCaches), clear: async () => void (await Promise.all(modelCaches.map((n) => caches.delete(n)))) },
    { id: 'offline', label: 'Offline copies of the tools', size: await sum(appCaches), clear: async () => void (await Promise.all(appCaches.map((n) => caches.delete(n)))) },
  ];
}

async function refresh() {
  const [recent, cats, estimate] = await Promise.all([recentFiles(), categories(), storageEstimate()]);
  const known = cats.reduce((n, c) => n + c.size, 0);
  section.hidden = !recent.length && known < 1_000_000;
  if (section.hidden) return;
  renderRecent(recent);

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
  const rows = [...cats, ...(other > 1_000_000 ? [{ id: 'other', label: 'Projects and settings', size: other, clear: null }] : [])];
  for (const c of rows.filter((r) => r.size > 0)) {
    const btn = c.clear ? el('button', { class: 'link-btn', type: 'button' }, 'Clear') : el('span', { class: 'muted small' }, 'Managed in the tools');
    if (c.clear) {
      btn.addEventListener('click', async () => {
        if (btn.dataset.confirm !== '1') {
          btn.dataset.confirm = '1';
          btn.textContent = 'Clear for good?';
          return;
        }
        btn.disabled = true;
        btn.textContent = 'Clearing…';
        await c.clear();
        void refresh();
      });
    }
    list.append(el('li', {}, [el('span', {}, c.label), el('span', { class: 'size' }, formatBytes(c.size)), btn]));
  }
}

if (section) {
  void storageSupported().then((ok) => {
    if (ok) void refresh().catch((e) => console.warn('[home] storage overview failed', e));
  });
}

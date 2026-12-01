/** Folder trees: of an archive's entries (to browse it) and of the files going into a new one. */
import type { Entry } from './protocol';

export interface TreeNode {
  name: string;
  path: string;
  dir: boolean;
  entry: Entry | null;
  children: TreeNode[];
  /** For folders: files inside, at any depth, and their total size (unknown sizes count as 0). */
  files: number;
  size: number;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Builds the folder tree of an archive; folders that only appear in paths are added. */
export function buildTree(entries: Entry[]): TreeNode {
  const root: TreeNode = { name: '', path: '', dir: true, entry: null, children: [], files: 0, size: 0 };
  const dirs = new Map<string, TreeNode>([['', root]]);
  const dirNode = (path: string): TreeNode => {
    const found = dirs.get(path);
    if (found) return found;
    const cut = path.lastIndexOf('/');
    const parent = dirNode(cut < 0 ? '' : path.slice(0, cut));
    const node: TreeNode = { name: path.slice(cut + 1), path, dir: true, entry: null, children: [], files: 0, size: 0 };
    parent.children.push(node);
    dirs.set(path, node);
    return node;
  };
  for (const e of entries) {
    if (e.dir) {
      dirNode(e.path).entry = e;
      continue;
    }
    const cut = e.path.lastIndexOf('/');
    const parent = dirNode(cut < 0 ? '' : e.path.slice(0, cut));
    parent.children.push({ name: e.path.slice(cut + 1), path: e.path, dir: false, entry: e, children: [], files: 1, size: Math.max(0, e.size) });
  }
  const finish = (n: TreeNode) => {
    if (!n.dir) return;
    n.files = 0;
    n.size = 0;
    for (const c of n.children) {
      finish(c);
      n.files += c.files;
      n.size += c.size;
    }
    n.children.sort((a, b) => (a.dir !== b.dir ? (a.dir ? -1 : 1) : collator.compare(a.name, b.name)));
  };
  finish(root);
  return root;
}

/** Every file path under a node. */
export function filesUnder(node: TreeNode): string[] {
  if (!node.dir) return [node.path];
  return node.children.flatMap(filesUnder);
}

/** Nodes whose name matches `query` (case-insensitive), with their folders kept so they stay findable. */
export function filterTree(node: TreeNode, query: string): TreeNode | null {
  const q = query.trim().toLowerCase();
  if (!q) return node;
  if (!node.dir) return node.name.toLowerCase().includes(q) ? node : null;
  const children = node.children.map((c) => filterTree(c, q)).filter((c): c is TreeNode => !!c);
  if (!children.length && !(node.path && node.name.toLowerCase().includes(q))) return null;
  return { ...node, children: children.length ? children : node.children };
}

// ---------------------------------------------------------------------------
// Files going into a new archive
// ---------------------------------------------------------------------------

export interface Group {
  /** Top-level name (a file, or a folder whose files are all listed under it). */
  name: string;
  dir: boolean;
  files: number;
  size: number;
}

/** The top level of what will go into the archive. */
export function groupItems(items: { path: string; file: File | null }[]): Group[] {
  const map = new Map<string, Group>();
  for (const i of items) {
    const slash = i.path.indexOf('/');
    const name = slash < 0 ? i.path : i.path.slice(0, slash);
    const dir = slash >= 0 || !i.file;
    const g = map.get(name) ?? { name, dir, files: 0, size: 0 };
    g.dir ||= dir;
    if (i.file) {
      g.files++;
      g.size += i.file.size;
    }
    map.set(name, g);
  }
  return [...map.values()].sort((a, b) => (a.dir !== b.dir ? (a.dir ? -1 : 1) : collator.compare(a.name, b.name)));
}

/**
 * Gives added items unique top-level names: a second "photo.jpg" becomes "photo (2).jpg", and a
 * second "Trip" folder "Trip (2)" with all its insides.
 */
export function uniquePaths<T extends { path: string }>(existing: T[], added: T[]): T[] {
  const top = (p: string) => p.split('/')[0];
  const taken = new Set(existing.map((i) => top(i.path).toLowerCase()));
  const renames = new Map<string, string>();
  for (const item of added) {
    const t = top(item.path);
    if (renames.has(t)) continue;
    let name = t;
    const dot = item.path.includes('/') ? -1 : t.lastIndexOf('.');
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = dot > 0 ? `${t.slice(0, dot)} (${n})${t.slice(dot)}` : `${t} (${n})`;
    taken.add(name.toLowerCase());
    renames.set(t, name);
  }
  return added.map((item) => {
    const t = top(item.path);
    const r = renames.get(t) ?? t;
    return r === t ? item : { ...item, path: r + item.path.slice(t.length) };
  });
}

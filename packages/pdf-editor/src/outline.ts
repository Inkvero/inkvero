// Bookmarks (the PDF outline) of the working document. Until the user edits them they are derived from the
// loaded sources' own outlines (read with pdf.js, resolved to pages of the document); the first edit
// materialises that tree into `doc.outline` (OutlineNode, types.ts), which from then on is the truth for the
// panel and the export. The tree operations below are pure (no DOM): scripts/test-outline.mjs runs them.
import { useEffect, useMemo, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { sources } from './pdf';
import { checkpoint, getState, setDoc, useStore } from './store';
import type { OutlineNode, PageRec } from './types';

/** One bookmark of a source, as read from the file. `page` is a 0-based page index of that source, or null
 *  when it has no (usable) destination: a URL, an action, a broken or remote link, or a heading only.
 *  `link`: it opens something other than a page (a web address, a file, an action), which editing loses. */
interface RawNode {
  title: string; page: number | null; bold: boolean; italic: boolean; open: boolean; link: boolean; children: RawNode[];
  /** index path in the source's outline */ path: number[];
  color?: [number, number, number]; url?: string;
}

/** A bookmark as shown for the current document. `page` is a PageRec id, null when the target page is gone
 *  or the bookmark does not point at a page. `key` is stable for a given source and position (derived) or is
 *  the OutlineNode id (edited). */
export interface ShownNode {
  key: string; title: string; page: string | null; bold: boolean; italic: boolean; open: boolean; children: ShownNode[];
  /** The bookmark points at a page that is no longer in the document. */
  gone: boolean;
  /** It opens a web address or runs an action rather than going to a page (kept when the bookmarks are edited). */
  link: boolean;
  color?: [number, number, number]; url?: string;
  /** derived: the source and index path of the file's own item; edited: OutlineNode.orig */
  orig?: OutlineNode['orig'];
}
export interface OutlineSection { src: number; name: string; nodes: ShownNode[] }
export interface OutlineTree {
  sections: OutlineSection[];
  /** Show each section under a heading with its file name (more than one source has bookmarks). */
  headings: boolean;
  /** Number of bookmarks over all sections. */
  count: number;
  /** The tree is `doc.outline` (the user has edited the bookmarks), not derived from the sources. */
  edited: boolean;
}
const EMPTY: OutlineTree = { sections: [], headings: false, count: 0, edited: false };

// ---- reading (once per source; sources are append-only) -----------------------
const cache = new Map<number, Promise<RawNode[]>>();

type Dest = string | unknown[] | null;
async function pageOfDest(src: number, dest: Dest): Promise<number | null> {
  const pdf = sources[src].pdf;
  let d: unknown = dest;
  if (typeof d === 'string') d = await pdf.getDestination(d); // named destination
  if (!Array.isArray(d)) return null;
  const target = d[0];
  let index: number | null = null;
  if (typeof target === 'number') index = target; // some files (and remote links) give the index itself
  else if (target && typeof target === 'object') index = await pdf.getPageIndex(target as { num: number; gen: number });
  return index !== null && Number.isInteger(index) && index >= 0 && index < pdf.numPages ? index : null;
}

type Item = Awaited<ReturnType<PDFDocumentProxy['getOutline']>>[number] & { action?: unknown; attachment?: unknown; setOCGState?: unknown };
async function readItems(src: number, items: Item[], at: number[] = []): Promise<RawNode[]> {
  return Promise.all(items.map(async (it, i) => {
    const page = it.url ? null : await pageOfDest(src, it.dest).catch(() => null); // a broken one must not sink the rest
    const path = [...at, i];
    const children = await readItems(src, it.items ?? [], path);
    const c = it.color ? Array.from(it.color as ArrayLike<number>) : [];
    const url = it.url || (typeof it.unsafeUrl === 'string' ? it.unsafeUrl : '');
    return {
      path, ...(c.length === 3 && c.some((v) => v > 0) ? { color: c.map((v) => Math.round((v / 255) * 1000) / 1000) as [number, number, number] } : null),
      ...(url && !it.dest ? { url } : null),
      title: (it.title ?? '').replace(/\s+/g, ' ').trim() || 'Untitled',
      page, bold: !!it.bold, italic: !!it.italic,
      open: children.length > 0 && (it.count ?? 0) > 0, // pdf.js: count > 0 = shown open, < 0 = closed
      link: !it.dest && !!(it.url || it.unsafeUrl || it.action || it.attachment || it.setOCGState),
      children,
    };
  }));
}

/** The bookmarks of source `src`, cached. Never rejects: a file with a damaged outline simply has none. */
export function loadOutline(src: number): Promise<RawNode[]> {
  let p = cache.get(src);
  if (!p) {
    p = sources[src].pdf.getOutline().then((o) => readItems(src, o ?? [])).catch(() => []);
    cache.set(src, p);
  }
  return p;
}

// ---- deriving the tree for the current document --------------------------------
/** What the tree depends on: which pages exist, in which order, and which source page each shows. Rotating,
 *  cropping or editing objects changes `pages` or the store but not this string. */
const keyCache = new WeakMap<PageRec[], string>();
export function pagesKey(pages: PageRec[]): string {
  let k = keyCache.get(pages);
  if (k === undefined) keyCache.set(pages, k = pages.map((p) => `${p.id}.${p.src}.${p.index}`).join(' '));
  return k;
}

function build(key: string, raw: Map<number, RawNode[]>): OutlineTree {
  // First PageRec of each (src, index); sources in the order their pages first appear.
  const first = new Map<string, string>();
  const order: number[] = [];
  for (const e of key ? key.split(' ') : []) {
    const [id, s, i] = e.split('.');
    if (!first.has(`${s}.${i}`)) first.set(`${s}.${i}`, id);
    if (!order.includes(+s)) order.push(+s);
  }
  let count = 0;
  const conv = (src: number, nodes: RawNode[], path: string): ShownNode[] => nodes.map((n, i) => {
    count++;
    const k = `${path}/${i}`;
    const page = n.page === null ? null : first.get(`${src}.${n.page}`) ?? null;
    return {
      key: k, title: n.title, page, gone: n.page !== null && page === null, link: n.link,
      bold: n.bold, italic: n.italic, open: n.open, children: conv(src, n.children, k),
      ...(n.color ? { color: n.color } : null), ...(n.url ? { url: n.url } : null),
      ...(n.link ? { orig: { src, path: n.path, title: n.title } } : null),
    };
  });
  const sections: OutlineSection[] = [];
  for (const src of order) {
    const nodes = raw.get(src);
    if (nodes?.length) sections.push({ src, name: sources[src].name, nodes: conv(src, nodes, String(src)) });
  }
  return { sections, headings: sections.length > 1, count, edited: false };
}

/** The tree shown for an edited outline: `key` is the node id; a page id not in the document is `gone`. */
export function shownOf(nodes: OutlineNode[], pageIds: ReadonlySet<string>): OutlineTree {
  let count = 0;
  const conv = (ns: OutlineNode[]): ShownNode[] => ns.map((n) => {
    count++;
    const live = n.page !== null && pageIds.has(n.page);
    return {
      key: n.id, title: n.title, page: live ? n.page : null, gone: n.page !== null && !live, link: !!(n.url || n.orig),
      bold: !!n.bold, italic: !!n.italic, open: !!n.open && n.children.length > 0, children: conv(n.children),
      ...(n.color ? { color: n.color } : null), ...(n.url ? { url: n.url } : null), ...(n.orig ? { orig: n.orig } : null),
    };
  });
  const top = conv(nodes);
  return { sections: top.length ? [{ src: -1, name: '', nodes: top }] : [], headings: false, count, edited: true };
}

/** Bookmarks of the open document. Loads each source's outline once; the result keeps its identity until the
 *  set of pages, the edited outline (or an outline finishing loading) changes it, so panels using it do not
 *  redraw on other edits. */
export function useOutline(): OutlineTree {
  const key = useStore((s) => pagesKey(s.doc.pages)); // a string: compared by value
  const edited = useStore((s) => s.doc.outline);
  const srcs = useMemo(() => [...new Set(key ? key.split(' ').map((e) => +e.split('.')[1]) : [])], [key]);
  const [raw, setRaw] = useState<Map<number, RawNode[]>>(new Map());
  useEffect(() => {
    let gone = false;
    for (const s of srcs) {
      if (raw.has(s)) continue;
      void loadOutline(s).then((nodes) => { if (!gone) setRaw((m) => (m.has(s) ? m : new Map(m).set(s, nodes))); });
    }
    return () => { gone = true; };
  }, [srcs, raw]);
  return useMemo(() => {
    if (edited) return shownOf(edited, new Set(key ? key.split(' ').map((e) => e.split('.')[0]) : []));
    return key && raw.size ? build(key, raw) : EMPTY;
  }, [key, raw, edited]);
}

// ---- tree operations (pure) -----------------------------------------------------------------
/** The shown tree as an editable outline. Sections are concatenated in order (per-source headings are dropped:
 *  the export has always written the sources' outlines one after the other, without headings). A bookmark
 *  whose page is gone becomes a title only (`page: null`); one that opens a web address or runs an action keeps
 *  its `url` and a reference to the file's own item (`orig`), colour is kept. `isOpen`: the open state as shown
 *  (the panel's own toggles). `lost`: how many web links / actions were dropped (one with neither url nor orig). */
export function materialise(tree: OutlineTree, isOpen: (n: ShownNode) => boolean = (n) => n.open): { nodes: OutlineNode[]; lost: number } {
  let lost = 0;
  const conv = (ns: ShownNode[]): OutlineNode[] => ns.map((n) => {
    if (n.link && !n.url && !n.orig) lost++;
    const children = conv(n.children);
    const out: OutlineNode = { id: n.key, title: n.title, page: n.gone ? null : n.page, children };
    if (n.color) out.color = n.color;
    if (n.url) out.url = n.url;
    if (n.orig) out.orig = n.orig;
    if (children.length && isOpen(n)) out.open = true;
    if (n.bold) out.bold = true;
    if (n.italic) out.italic = true;
    return out;
  });
  return { nodes: tree.sections.flatMap((s) => conv(s.nodes)), lost };
}

/** Index path of node `id` (null when absent). */
export function pathOf(nodes: OutlineNode[], id: string): number[] | null {
  for (let i = 0; i < nodes.length; i++) {
    if (nodes[i].id === id) return [i];
    const sub = pathOf(nodes[i].children, id);
    if (sub) return [i, ...sub];
  }
  return null;
}
export function nodeAt(nodes: OutlineNode[], path: number[]): OutlineNode {
  let n = nodes[path[0]];
  for (const i of path.slice(1)) n = n.children[i];
  return n;
}
export const findNode = (nodes: OutlineNode[], id: string): OutlineNode | null => {
  const p = pathOf(nodes, id);
  return p ? nodeAt(nodes, p) : null;
};
/** Replace the list of children at `parent` (an index path; [] = the top level) by `fn(list)`. */
function withList(nodes: OutlineNode[], parent: number[], fn: (list: OutlineNode[]) => OutlineNode[]): OutlineNode[] {
  if (!parent.length) return fn(nodes);
  const [i, ...rest] = parent;
  const copy = nodes.slice();
  copy[i] = { ...nodes[i], children: withList(nodes[i].children, rest, fn) };
  return copy;
}
const update = (nodes: OutlineNode[], id: string, fn: (n: OutlineNode) => OutlineNode): OutlineNode[] => {
  const p = pathOf(nodes, id);
  if (!p) return nodes;
  const i = p[p.length - 1];
  return withList(nodes, p.slice(0, -1), (l) => { const c = l.slice(); c[i] = fn(l[i]); return c; });
};

/** Insert `node` right after node `after` (as its next sibling), or at the end of the top level. */
export function addNode(nodes: OutlineNode[], after: string | null, node: OutlineNode): OutlineNode[] {
  const p = after ? pathOf(nodes, after) : null;
  if (!p) return [...nodes, node];
  const i = p[p.length - 1];
  return withList(nodes, p.slice(0, -1), (l) => [...l.slice(0, i + 1), node, ...l.slice(i + 1)]);
}
/** Rename; a blank title leaves the node as it is (the same array comes back). */
export function renameNode(nodes: OutlineNode[], id: string, title: string): OutlineNode[] {
  const t = title.replace(/\s+/g, ' ').trim();
  const n = findNode(nodes, id);
  if (!n || !t || t === n.title) return nodes;
  return update(nodes, id, (x) => ({ ...x, title: t }));
}
/** Remove a node and everything under it. */
export function removeNode(nodes: OutlineNode[], id: string): OutlineNode[] {
  const p = pathOf(nodes, id);
  if (!p) return nodes;
  const i = p[p.length - 1];
  return withList(nodes, p.slice(0, -1), (l) => l.filter((_, k) => k !== i));
}
/** Make the node the last child of its previous sibling (which is opened to show it). */
export function indentNode(nodes: OutlineNode[], id: string): OutlineNode[] {
  const p = pathOf(nodes, id);
  if (!p || p[p.length - 1] === 0) return nodes;
  const i = p[p.length - 1];
  return withList(nodes, p.slice(0, -1), (l) => {
    const prev = l[i - 1];
    const c = l.filter((_, k) => k !== i);
    c[i - 1] = { ...prev, open: true, children: [...prev.children, l[i]] };
    return c;
  });
}
/** Make the node the next sibling of its parent (the siblings after it stay with the parent). */
export function outdentNode(nodes: OutlineNode[], id: string): OutlineNode[] {
  const p = pathOf(nodes, id);
  if (!p || p.length < 2) return nodes;
  const i = p[p.length - 1], pi = p[p.length - 2];
  const node = nodeAt(nodes, p);
  return withList(nodes, p.slice(0, -2), (l) => {
    const parent = l[pi];
    const kids = parent.children.filter((_, k) => k !== i);
    const np: OutlineNode = { ...parent, children: kids };
    if (!kids.length) delete np.open;
    return [...l.slice(0, pi), np, node, ...l.slice(pi + 1)];
  });
}
/** Move the node `delta` places among its siblings (clamped; the same array when it cannot move). */
export function moveNode(nodes: OutlineNode[], id: string, delta: number): OutlineNode[] {
  const p = pathOf(nodes, id);
  if (!p) return nodes;
  const i = p[p.length - 1], n = p.length > 1 ? nodeAt(nodes, p.slice(0, -1)).children.length : nodes.length;
  const j = Math.max(0, Math.min(n - 1, i + delta));
  if (j === i) return nodes;
  return withList(nodes, p.slice(0, -1), (l) => {
    const c = l.filter((_, k) => k !== i);
    c.splice(j, 0, l[i]);
    return c;
  });
}
/** Where a dragged bookmark can be dropped, relative to a target bookmark: its sibling above or below, or its
 *  last child. */
export type DropPos = 'before' | 'after' | 'into';
/** Move node `id` (with everything under it) to `pos` relative to node `target`. Dropping into a node opens it; a
 *  parent left without children loses its open mark. The same array comes back when nothing would change, and when
 *  the move is impossible: onto itself or into its own descendants, or an unknown id. */
export function moveNodeTo(nodes: OutlineNode[], id: string, target: string, pos: DropPos): OutlineNode[] {
  const from = pathOf(nodes, id);
  if (!from) return nodes;
  const node = nodeAt(nodes, from);
  if (target === id || findNode(node.children, target)) return nodes;
  let next = removeNode(nodes, id);
  const old = from.length > 1 ? nodeAt(nodes, from.slice(0, -1)).id : null;
  if (old && !findNode(next, old)!.children.length) next = update(next, old, (n) => { const c = { ...n }; delete c.open; return c; });
  const to = pathOf(next, target);
  if (!to) return nodes;
  if (pos === 'into') next = update(next, target, (n) => ({ ...n, open: true, children: [...n.children, node] }));
  else {
    const i = to[to.length - 1] + (pos === 'after' ? 1 : 0);
    next = withList(next, to.slice(0, -1), (l) => [...l.slice(0, i), node, ...l.slice(i)]);
  }
  const now = pathOf(next, id)!;
  const parent = now.length > 1 ? nodeAt(next, now.slice(0, -1)).id : null;
  return parent === old && now[now.length - 1] === from[from.length - 1] ? nodes : next;
}
/** Point the node at another page (a PageRec id, or null for a title only). */
export function retargetNode(nodes: OutlineNode[], id: string, page: string | null): OutlineNode[] {
  const n = findNode(nodes, id);
  if (!n || n.page === page) return nodes;
  return update(nodes, id, (x) => ({ ...x, page }));
}
export function setOpenNode(nodes: OutlineNode[], id: string, open: boolean): OutlineNode[] {
  const n = findNode(nodes, id);
  if (!n || !!n.open === open) return nodes;
  return update(nodes, id, (x) => { const c = { ...x }; if (open) c.open = true; else delete c.open; return c; });
}

// ---- store glue -------------------------------------------------------------------------------
/** Apply `fn` to the document's outline as one undo step, materialising `shown` first when the outline has not
 *  been edited yet. Nothing happens (no undo step, no materialising) when `fn` changes nothing. Returns the
 *  number of bookmark links lost by materialising (0 when already edited), or -1 when nothing changed. */
export function editOutline(shown: () => { nodes: OutlineNode[]; lost: number }, fn: (nodes: OutlineNode[]) => OutlineNode[]): number {
  const had = getState().doc.outline;
  const m = had ? { nodes: had, lost: 0 } : shown();
  const next = fn(m.nodes);
  if (next === m.nodes) return -1;
  checkpoint();
  setDoc((d) => ({ ...d, outline: next }));
  return m.lost;
}
/** Open or close an edited bookmark: changes the export (its /Count sign) but is not an undo step. */
export function setOutlineOpen(id: string, open: boolean) {
  const had = getState().doc.outline;
  if (!had) return;
  const next = setOpenNode(had, id, open);
  if (next !== had) setDoc((d) => ({ ...d, outline: next }));
}

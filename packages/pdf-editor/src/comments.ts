// The list behind the Comments panel (components/Comments.tsx): the source documents' own mark-up annotations
// (annots.ts) and Inkvero's mark-up objects as one list in page order, with replies nested, a text filter and
// counts. Also the page-by-page loading of the annotations and of the text under uncommented text mark-up.
import { annotKindName, annotText, hiddenIds, MARKUP, pageAnnots } from './annots';
import type { AnnotMarks, SrcAnnot } from './annots';
import { apply, ptsBox } from './geom';
import { getPage, pageMatrix } from './pdf';
import type { Obj, ObjType, PageRec, Rect } from './types';

export interface CommentRow {
  /** unique in the list (a source page shown twice gives its annotations two rows) */
  id: string;
  /** 'reply': a reply written in Inkvero (AnnotMark.replies) */
  kind: 'annot' | 'obj' | 'reply';
  /** DocState.annots key (for a reply: the annotation it answers; it names the page), or Obj id */
  ref: string;
  /** kind 'reply': its id */
  reply?: string;
  /** kind 'annot': the comment as in the file (an edit back to it drops the edit) */
  orig?: string;
  page: string;       // PageRec.id
  num: number;        // 1-based page number
  /** annotation subtype, or object type */
  type: string;
  label: string;
  color: string;      // '#rrggbb', '' = none
  author: string;
  text: string;       // the comment ('' = none)
  marked: string;     // the page text under text mark-up that has no comment ('' = none or not known)
  box: Rect;          // visible display space
  depth: number;      // 0; replies 1, 2, ...
  /** false: does not match the search itself, shown because a reply under it does */
  match: boolean;
}
export interface CommentGroup { page: string; num: number; rows: CommentRow[] }
export interface CommentList {
  groups: CommentGroup[];
  count: number;      // matching rows (all of them without a search)
  total: number;      // rows without the search
  pages: number;      // pages with a matching row
}
export interface CommentOptions {
  query?: string;
  /** also list Inkvero's text boxes and drawn shapes */
  drawings?: boolean;
  /** the text under a text mark-up annotation or object, when known */
  markedOf?: (item: SrcAnnot | Obj, rec: PageRec) => string | undefined;
}

const TEXT_MARKUP = new Set(['Highlight', 'Underline', 'Squiggly', 'StrikeOut']);

const ALWAYS: Partial<Record<ObjType, string>> = { note: 'Comment', caret: 'Insert here', highlight: 'Highlight', underline: 'Underline', strike: 'Strikeout' };
const DRAWINGS: Partial<Record<ObjType, string>> = {
  text: 'Text box', rect: 'Rectangle', ellipse: 'Ellipse', line: 'Line', arrow: 'Arrow', freehand: 'Drawing',
};
const isTextMark = (t: ObjType) => t === 'highlight' || t === 'underline' || t === 'strike';

const topLeft = (a: { box: Rect }, b: { box: Rect }) => a.box.y - b.box.y || a.box.x - b.box.x;
const fold = (s: string) => s.replace(/\s+/g, ' ').trim().toLocaleLowerCase();

/** A top-level row and everything answering it, in reading order. */
type Thread = { box: Rect; rows: CommentRow[] };

function annotThreads(rec: PageRec, num: number, list: readonly SrcAnnot[], marks: AnnotMarks | undefined, markedOf: CommentOptions['markedOf']): Thread[] {
  const gone = hiddenIds(marks, rec.id, list.map((a) => ({ id: a.id, inReplyTo: a.replyTo })));
  const shown = list.filter((a) => MARKUP.has(a.subtype) && !gone.has(a.id));
  const byId = new Map(shown.map((a) => [a.id, a]));
  const kids = new Map<string, SrcAnnot[]>();
  const roots: SrcAnnot[] = [];
  for (const a of shown) {
    if (a.replyTo && a.replyTo !== a.id && byId.has(a.replyTo)) {
      const l = kids.get(a.replyTo);
      if (l) l.push(a); else kids.set(a.replyTo, [a]);
    } else roots.push(a);
  }
  const seen = new Set<string>();
  const thread = (root: SrcAnnot): Thread => {
    const rows: CommentRow[] = [];
    const todo: [SrcAnnot | CommentRow, number][] = [[root, 0]];
    while (todo.length) {
      const [a, depth] = todo.pop()!;
      if (!('subtype' in a)) { rows.push(a); continue; } // an Inkvero reply
      if (seen.has(a.id)) continue;
      seen.add(a.id);
      const text = annotText(marks, a).trim();
      rows.push({
        id: `a:${a.key}@${rec.id}`, kind: 'annot', ref: a.key, orig: a.contents, page: rec.id, num, type: a.subtype,
        label: depth ? 'Reply' : annotKindName(a.subtype), color: a.color, author: a.author.trim(), text,
        marked: !text && TEXT_MARKUP.has(a.subtype) ? markedOf?.(a, rec) ?? '' : '', box: a.box, depth, match: true,
      });
      // the file's replies first, then the ones written here (in the order written)
      const mine = marks?.[a.key]?.replies ?? [];
      for (let i = mine.length - 1; i >= 0; i--) {
        const r = mine[i];
        todo.push([{
          id: `r:${r.id}@${rec.id}`, kind: 'reply', ref: a.key, reply: r.id, page: rec.id, num, type: 'Text',
          label: 'Reply', color: a.color, author: r.author.trim(), text: r.text.trim(), marked: '', box: a.box, depth: depth + 1, match: true,
        }, depth + 1]);
      }
      const l = kids.get(a.id);
      if (l) for (let i = l.length - 1; i >= 0; i--) todo.push([l[i], depth + 1]);
    }
    return { box: root.box, rows };
  };
  const out = roots.map(thread);
  // a reply chain that runs in a circle has no root: start anywhere in it
  for (const a of shown) if (!seen.has(a.id)) out.push(thread(a));
  return out;
}

function objThread(o: Obj, rec: PageRec, num: number, label: string, markedOf: CommentOptions['markedOf']): Thread {
  const text = o.type === 'note' || o.type === 'caret' || o.type === 'text' ? (o.text ?? '').trim() : '';
  const box = { x: o.x, y: o.y, w: o.w, h: o.h };
  return {
    box,
    rows: [{
      id: `o:${o.id}`, kind: 'obj', ref: o.id, page: rec.id, num, type: o.type, label,
      // a shape without an outline shows its fill
      color: (o.type === 'rect' || o.type === 'ellipse') && !o.stroke ? o.fill : o.color,
      author: '', text, marked: isTextMark(o.type) ? markedOf?.(o, rec) ?? '' : '', box, depth: 0, match: true,
    }],
  };
}

/** The rows of a thread that match `q`, plus the rows they answer (match: false). */
function filterThread(rows: CommentRow[], q: string): CommentRow[] {
  const keep: CommentRow[] = [];
  const path: CommentRow[] = []; // the rows the current one answers, by depth
  const added = new Set<CommentRow>();
  for (const r of rows) {
    path.length = r.depth;
    path.push(r);
    if (![r.text, r.author, r.marked].some((s) => fold(s).includes(q))) continue;
    for (const p of path) {
      if (added.has(p)) continue;
      added.add(p);
      keep.push(p === r ? p : { ...p, match: false });
    }
    // a context row that turns out to match itself cannot happen: rows come before their replies
  }
  return keep;
}

/** The comment list of the document: pages in document order, on each page the threads top to bottom (then left
 *  to right), replies under what they answer. Deleted annotations (and the replies to them) are left out.
 *  `annotsOf`: a page's annotations as pageAnnots gives them, or undefined while they are not loaded. */
export function buildComments(
  pages: readonly PageRec[], objs: readonly Obj[], marks: AnnotMarks | undefined,
  annotsOf: (rec: PageRec) => readonly SrcAnnot[] | undefined, opts: CommentOptions = {},
): CommentList {
  const q = fold(opts.query ?? '');
  const onPage = new Map<string, Obj[]>();
  for (const o of objs) {
    if (!ALWAYS[o.type] && !(opts.drawings && DRAWINGS[o.type])) continue;
    const l = onPage.get(o.page);
    if (l) l.push(o); else onPage.set(o.page, [o]);
  }
  const out: CommentList = { groups: [], count: 0, total: 0, pages: 0 };
  pages.forEach((rec, i) => {
    const num = i + 1;
    const threads = annotThreads(rec, num, annotsOf(rec) ?? [], marks, opts.markedOf);
    for (const o of onPage.get(rec.id) ?? []) threads.push(objThread(o, rec, num, (ALWAYS[o.type] ?? DRAWINGS[o.type])!, opts.markedOf));
    threads.sort(topLeft);
    const rows: CommentRow[] = [];
    for (const t of threads) {
      out.total += t.rows.length;
      rows.push(...(q ? filterThread(t.rows, q) : t.rows));
    }
    if (!rows.length) return;
    out.count += rows.filter((r) => r.match).length;
    out.pages++;
    out.groups.push({ page: rec.id, num, rows });
  });
  return out;
}

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : one + 's'}`;
/** "12 comments on 5 pages"; during a search "3 of 12 comments on 2 pages". */
export function countLabel(l: CommentList, searching: boolean): string {
  if (!searching) return `${plural(l.count, 'comment')} on ${plural(l.pages, 'page')}`;
  return `${l.count} of ${plural(l.total, 'comment')}${l.count ? ` on ${plural(l.pages, 'page')}` : ''}`;
}

// ---- the text under text mark-up ---------------------------------------------------------------------------
/** The part of a pdf.js text item used here (PDF user space). */
export interface TextChunk { str: string; transform: number[]; width: number; height: number; fontName?: string; hasEOL?: boolean }
/** One character of the page: the middle of its x-height in visible display space. */
export interface CharPoint { c: string; x: number; y: number; item: number; i: number; space: boolean }

/** Where every character of a page sits. `m` = pageMatrix(page, rec, 1); `measure` (optional) gives relative
 *  text widths, else characters count as equally wide. */
export function charPoints(items: readonly TextChunk[], m: ArrayLike<number>, measure?: (s: string, font?: string) => number): CharPoint[] {
  const out: CharPoint[] = [];
  let end: [number, number] | null = null, eol = false;
  items.forEach((it, n) => {
    if (!it.str) { eol ||= !!it.hasEOL; return; }
    const t = it.transform, len = Math.hypot(t[0], t[1]) || 1, cos = t[0] / len, sin = t[1] / len;
    const h = it.height || Math.hypot(t[2], t[3]);
    // does a word break lie between the item before and this one?
    const space = !!end && (eol || Math.hypot(t[4] - end[0], t[5] - end[1]) > h * 0.15);
    const total = measure?.(it.str, it.fontName) || 0;
    const at = (i: number) => (total ? measure!(it.str.slice(0, i), it.fontName) / total : i / it.str.length) * it.width;
    let a = 0;
    for (let i = 0; i < it.str.length; i++) {
      const b = at(i + 1), mid = (a + b) / 2, up = h * 0.3;
      const [x, y] = apply(m, t[4] + cos * mid - sin * up, t[5] + sin * mid + cos * up);
      out.push({ c: it.str[i], x, y, item: n, i, space: i === 0 && space });
      a = b;
    }
    end = [t[4] + cos * it.width, t[5] + sin * it.width];
    eol = !!it.hasEOL;
  });
  return out;
}

const MARKED_MAX = 300;
/** The characters lying inside any of the areas, as running text. */
export function textInAreas(points: readonly CharPoint[], areas: readonly Rect[]): string {
  let s = '', last: CharPoint | null = null;
  for (const p of points) {
    if (!areas.some((r) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h)) continue;
    if (last && (p.item === last.item ? p.i !== last.i + 1 : p.space)) s += ' ';
    s += p.c;
    last = p;
  }
  s = s.replace(/\s+/g, ' ').trim();
  return s.length > MARKED_MAX ? s.slice(0, MARKED_MAX).trimEnd() + '…' : s;
}

/** The areas of a text mark-up: its quads, or the object's box (a flat underline or strikeout reaches to the
 *  text it was drawn along). */
export function markAreas(item: SrcAnnot | Obj): Rect[] {
  if ('subtype' in item) return item.quads?.length ? item.quads.map(ptsBox) : [item.box];
  const { x, y, w, h, type } = item;
  if (type === 'underline' && h < 8) return [{ x, y: y - 10, w, h: h + 10 }];
  if (type === 'strike' && h < 8) return [{ x, y: y - 3, w, h: h + 6 }];
  return [{ x, y, w, h }];
}

// ---- loading ------------------------------------------------------------------------------------------------
// PageRecs and objects are replaced, never changed, so they are the cache keys: only a page that is new or was
// rotated, cropped or straightened is placed again (annots.ts caches the reading per source page).
const loaded = new WeakMap<PageRec, SrcAnnot[]>();
const marked = new WeakMap<object, { rec: PageRec; text: string }>();
const textCache = new Map<string, ReturnType<typeof readText>>();
const points = new WeakMap<PageRec, Promise<CharPoint[]>>();
let writes = 0;
/** Grows whenever one of the caches below does: the list is worth building again. */
export const commentsRevision = () => writes;

export const cachedAnnots = (rec: PageRec): SrcAnnot[] | undefined => loaded.get(rec);
export const cachedMarked = (item: SrcAnnot | Obj, rec: PageRec): string | undefined => {
  const m = marked.get(item);
  return m?.rec === rec ? m.text : undefined;
};

async function readText(rec: PageRec) {
  return (await getPage(rec)).getTextContent();
}
let ctx: CanvasRenderingContext2D | null | undefined;
function pagePoints(rec: PageRec): Promise<CharPoint[]> {
  let p = points.get(rec);
  if (!p) {
    p = (async () => {
      const key = `${rec.src}:${rec.index}`;
      let tc = textCache.get(key);
      if (!tc) { tc = readText(rec); textCache.set(key, tc); tc.catch(() => textCache.delete(key)); }
      const { items, styles } = await tc;
      ctx ??= typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
      const measure = ctx ? (s: string, font?: string) => {
        ctx!.font = `100px ${(font && styles[font]?.fontFamily) || 'sans-serif'}`;
        return ctx!.measureText(s).width;
      } : undefined;
      return charPoints(items.filter((i) => 'str' in i) as TextChunk[], pageMatrix(await getPage(rec), rec, 1), measure);
    })();
    points.set(rec, p);
    p.catch(() => points.delete(rec));
  }
  return p;
}

/** Read the text under these mark-up items of one page. */
async function readMarked(rec: PageRec, items: readonly (SrcAnnot | Obj)[]): Promise<void> {
  const todo = items.filter((it) => marked.get(it)?.rec !== rec);
  if (!todo.length) return;
  const pts = await pagePoints(rec).catch(() => [] as CharPoint[]);
  for (const it of todo) marked.set(it, { rec, text: textInAreas(pts, markAreas(it)) });
  writes++;
}

const PAUSE_MS = 30, REPORT_MS = 150;
/** Calls `step` for each page, letting the browser breathe; `changed` is called now and then while the caches
 *  grow, and once at the end. */
async function eachPage(pages: readonly PageRec[], step: (rec: PageRec) => Promise<void>, changed: () => void, stale: () => boolean) {
  let rested = Date.now(), told = 0, rev = writes;
  for (const rec of pages) {
    if (stale()) return;
    await step(rec);
    if (stale()) return;
    const now = Date.now();
    if (writes !== rev && now - told >= REPORT_MS) { told = now; rev = writes; changed(); }
    if (now - rested >= PAUSE_MS) { await new Promise((r) => setTimeout(r, 0)); rested = Date.now(); }
  }
  changed();
}

/** Load the annotations of the pages not read yet, page by page, with the text under their uncommented text
 *  mark-up. A page that cannot be read counts as having none. */
export function loadAnnots(pages: readonly PageRec[], changed: () => void, stale: () => boolean = () => false): Promise<void> {
  return eachPage(pages, async (rec) => {
    if (loaded.has(rec)) return;
    const list = await pageAnnots(rec).catch((e) => { console.error('reading the comments of a page failed', e); return []; });
    await readMarked(rec, list.filter((a) => TEXT_MARKUP.has(a.subtype) && !a.contents.trim()));
    loaded.set(rec, list);
    writes++;
  }, changed, stale);
}

/** Read the text under Inkvero's highlights, underlines and strikeouts. */
export function loadObjMarked(pages: readonly PageRec[], objs: readonly Obj[], changed: () => void, stale: () => boolean = () => false): Promise<void> {
  const by = new Map<string, Obj[]>();
  for (const o of objs) {
    if (!isTextMark(o.type)) continue;
    const l = by.get(o.page);
    if (l) l.push(o); else by.set(o.page, [o]);
  }
  return eachPage(pages.filter((p) => by.has(p.id)), (rec) => readMarked(rec, by.get(rec.id)!), changed, stale);
}

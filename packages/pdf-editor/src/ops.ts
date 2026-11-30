// Pure-ish document operations (pages + objects). All of them snapshot for undo themselves.
import { addBlankSource, baseSize, fullSize, growOf, skewOf, sources, viewSize } from './pdf';
import {
  alignObjs, apply, baseStyle, clampMoveGroups, distributeObjs, groupBox, moveObj, mul, rotAbout, rotateObj, rotateRect, skewObj,
} from './geom';
import type { Align, Mat } from './geom';
import { checkpoint, getState, selection, setDoc, setSelection, setUI, uid } from './store';
import type { Obj, ObjType, PageRec, Rect } from './types';

export const curPage = (): PageRec | undefined => {
  const { doc, ui } = getState();
  return doc.pages.find((p) => p.id === ui.cur) ?? doc.pages[0];
};
export const pagesOfSource = (src: number): PageRec[] =>
  sources[src].pages.map((_, index) => ({ id: uid(), src, index, rot: 0, crop: null }));

/** Build a new object of `type` on `page` with base style + remembered defaults + overrides. */
export function makeObj(type: ObjType, page: string, box: Rect, extra: Partial<Obj> = {}): Obj {
  const { ui, doc } = getState();
  const o: Obj = { ...baseStyle(type), ...ui.defaults[type], id: uid(), page, ...box, rot: 0, ...extra, type };
  if (type === 'field' && !extra.name) {
    const used = new Set(doc.objs.map((x) => x.name));
    let n = 1; while (used.has(`field${n}`)) n++;
    o.name = `field${n}`;
  }
  return o;
}
/** Change style props of an object and remember them as the default for its type. */
export function styleObj(id: string, patch: Partial<Obj>) {
  const o = getState().doc.objs.find((x) => x.id === id);
  if (!o) return;
  checkpoint('style:' + id + Object.keys(patch).join());
  const drop = 'font' in patch || 'bold' in patch || 'italic' in patch ? { pf: undefined } : null;
  setDoc((d) => ({ ...d, objs: d.objs.map((x) => (x.id === id ? { ...x, ...patch, ...drop } : x)) }));
  const keep: Partial<Obj> = { ...patch }; delete keep.text; delete keep.name; delete keep.src;
  setToolDefaults(o.type, keep);
}
export function setToolDefaults(type: ObjType, patch: Partial<Obj>) {
  const { defaults } = getState().ui;
  setUI({ defaults: { ...defaults, [type]: { ...defaults[type], ...patch } } });
}
export function deleteObj(id: string) {
  checkpoint();
  setDoc((d) => ({ ...d, objs: d.objs.filter((o) => o.id !== id) }));
  setUI({ sel: null, editing: null });
}
export function duplicateObj(id: string, toPage?: string) {
  const o = getState().doc.objs.find((x) => x.id === id);
  if (!o) return;
  const copy = { ...moveObj(o, 12, 12), id: uid(), page: toPage ?? o.page };
  checkpoint();
  setDoc((d) => ({ ...d, objs: [...d.objs, copy] }));
  setUI({ sel: copy.id, tool: 'select' });
}
export function reorderObj(id: string, to: 'front' | 'back') {
  checkpoint();
  setDoc((d) => {
    const o = d.objs.find((x) => x.id === id);
    if (!o) return d;
    const rest = d.objs.filter((x) => x.id !== id);
    return { ...d, objs: to === 'front' ? [...rest, o] : [o, ...rest] };
  });
}

// ---- several objects (multi-selection) ---------------------------------------
/** The objects with these ids, in document (z) order. */
export const objsOf = (ids: readonly string[]): Obj[] => {
  const set = new Set(ids);
  return getState().doc.objs.filter((o) => set.has(o.id));
};
/** Replace objects by id (no undo snapshot). */
export function putObjs(list: readonly Obj[]) {
  if (!list.length) return;
  const by = new Map(list.map((o) => [o.id, o]));
  setDoc((d) => ({ ...d, objs: d.objs.map((o) => by.get(o.id) ?? o) }));
}
export function deleteObjs(ids: readonly string[]) {
  if (!ids.length) return;
  const set = new Set(ids);
  checkpoint();
  setDoc((d) => ({ ...d, objs: d.objs.filter((o) => !set.has(o.id)) }));
  setUI({ sel: null, editing: null });
}
/** Add copies of these objects (offset by 12pt, on `toPage` or their own page) and select the copies. One undo step. */
export function cloneObjs(objs: readonly Obj[], toPage?: string) {
  if (!objs.length) return;
  const copies = objs.map((o) => ({ ...moveObj(o, 12, 12), id: uid(), page: toPage ?? o.page }));
  checkpoint();
  setDoc((d) => ({ ...d, objs: [...d.objs, ...copies] }));
  setUI({ tool: 'select' });
  setSelection(copies.map((o) => o.id));
}
export const duplicateObjs = (ids: readonly string[], toPage?: string) => cloneObjs(objsOf(ids), toPage);
/** Bring to front / send to back, keeping the objects' order among themselves. */
export function reorderObjs(ids: readonly string[], to: 'front' | 'back') {
  if (!ids.length) return;
  const set = new Set(ids);
  checkpoint();
  setDoc((d) => {
    const mine = d.objs.filter((o) => set.has(o.id)), rest = d.objs.filter((o) => !set.has(o.id));
    return { ...d, objs: to === 'front' ? [...rest, ...mine] : [...mine, ...rest] };
  });
}
/** Visible size of a page, or null when it cannot be known (no such page, or its source is not loaded). */
function pageSize(id: string): { w: number; h: number } | null {
  const rec = getState().doc.pages.find((p) => p.id === id);
  if (!rec || !sources[rec.src]?.pages[rec.index]) return null;
  return viewSize(rec);
}
/** The objects grouped by page (document order inside each page; pages in order of first appearance). */
export function byPage<T extends Obj>(objs: readonly T[]): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const o of objs) { const l = m.get(o.page); if (l) l.push(o); else m.set(o.page, [o]); }
  return m;
}
/** Limit a move of these objects (possibly on several pages) so that on every page their joint box keeps at least
 *  8pt on that page (geom clampMoveGroups: per page, the tightest wins). */
export function clampObjsMove(objs: readonly Obj[], dx: number, dy: number): [number, number] {
  const groups: { box: Rect; W: number; H: number }[] = [];
  for (const [page, list] of byPage(objs)) {
    const sz = pageSize(page);
    if (sz) groups.push({ box: groupBox(list), W: sz.w, H: sz.h });
  }
  return clampMoveGroups(groups, dx, dy);
}
/** Move objects by (dx,dy), each in its own page's space, clamped so that no page's members leave it (see
 *  clampObjsMove). `key` coalesces repeated calls into one undo step (nudging). */
export function moveObjs(ids: readonly string[], dx: number, dy: number, key?: string) {
  const list = objsOf(ids);
  if (!list.length) return;
  const [cx, cy] = clampObjsMove(list, dx, dy);
  if (!cx && !cy) return;
  checkpoint(key);
  putObjs(list.map((o) => moveObj(o, cx, cy)));
}
/** Pages the current selection lies on (normally one). */
export const selectionPages = (): string[] => [...byPage(objsOf(selection())).keys()];
/** Align the selected objects' bboxes to the selection's bbox. One undo step. A selection spanning pages aligns to
 *  the same page coordinate on every page, each object staying on its own page. */
export function alignSelection(how: Align) {
  const list = objsOf(selection());
  if (list.length < 2) return;
  const next = alignObjs(list, how, selectionPages().length > 1 ? (o) => pageSize(o.page) : undefined);
  if (next.every((o, i) => o.x === list[i].x && o.y === list[i].y)) return; // nothing moves: no undo step
  checkpoint();
  putObjs(next);
}
/** Equal gaps between the selected objects (3 or more, all on one page: gaps have no meaning across pages). */
export function distributeSelection(axis: 'x' | 'y') {
  const list = objsOf(selection());
  if (list.length < 3 || selectionPages().length > 1) return;
  checkpoint();
  putObjs(distributeObjs(list, axis));
}

/** Cmd/Ctrl+A: select every object on the current page; when all of them already are, every object of the
 *  document (the selection may span pages). Returns false when there was nothing to select. */
export function selectAll(): boolean {
  const { doc, ui } = getState();
  const page = curPage()?.id;
  const here = doc.objs.filter((o) => o.page === page).map((o) => o.id);
  const cur = new Set(selection());
  const all = here.length > 0 && here.every((id) => cur.has(id));
  const ids = all ? doc.objs.map((o) => o.id) : here;
  if (!ids.length) return false;
  if (ids.length === cur.size && ids.every((id) => cur.has(id))) return true;
  setSelection(ids, ui.sel && ids.includes(ui.sel) ? ui.sel : undefined);
  return true;
}

// ---- restyling several objects ----------------------------------------------------
/** Style properties a group can change together, and which object types have each one (as the single-object
 *  controls in PropsBar show them). Text-only properties apply when every member is text. */
export type GroupStyleKey = 'color' | 'fill' | 'stroke' | 'font' | 'size' | 'bold' | 'italic';
const COLOR_TYPES = new Set<ObjType>(['text', 'rect', 'ellipse', 'line', 'arrow', 'freehand', 'underline', 'strike', 'highlight', 'note', 'check']);
const FILL_TYPES = new Set<ObjType>(['rect', 'ellipse', 'whiteout']);
const STROKE_TYPES = new Set<ObjType>(['rect', 'ellipse', 'line', 'arrow', 'freehand', 'underline', 'strike']);
/** Does an object of this type take this style property? `fill: ''` (no fill) is for rect / ellipse only. */
export function hasStyle(type: ObjType, key: GroupStyleKey): boolean {
  if (key === 'color') return COLOR_TYPES.has(type);
  if (key === 'fill') return FILL_TYPES.has(type);
  if (key === 'stroke') return STROKE_TYPES.has(type);
  return type === 'text';
}
/** Least stroke width a type allows (its single-object Width control's minimum). */
export const minStroke = (type: ObjType) => (type === 'rect' || type === 'ellipse' ? 0 : 0.5);
/** The value all the objects that have `key` agree on; `undefined` when they differ (mixed) or none has it. */
export function commonStyle<K extends GroupStyleKey>(objs: readonly Obj[], key: K): Obj[K] | undefined {
  const vs = objs.filter((o) => hasStyle(o.type, key)).map((o) => o[key]);
  return vs.length && vs.every((v) => v === vs[0]) ? vs[0] : undefined;
}
/** Apply one style change to every member that has the property, with the single-object semantics of styleObj
 *  (changing font / bold / italic drops a document font `pf`), as ONE undo step (a colour picker's drag coalesces).
 *  Unlike styleObj it does not remember the style as a tool default: a bulk edit across types is not a choice of
 *  defaults for any one tool. Text-only keys apply only when every member is text. */
export function styleObjs(ids: readonly string[], patch: Partial<Pick<Obj, GroupStyleKey>>) {
  const list = objsOf(ids);
  const keys = Object.keys(patch) as GroupStyleKey[];
  if (!list.length || !keys.length) return;
  const allText = list.every((o) => o.type === 'text');
  const change = (o: Obj): Obj | null => {
    let out: Obj | null = null;
    for (const k of keys) {
      if (!hasStyle(o.type, k) || (k !== 'color' && k !== 'fill' && k !== 'stroke' && !allText)) continue;
      let v = patch[k];
      if (k === 'fill' && v === '' && o.type === 'whiteout') continue; // a whiteout always has a fill
      if (k === 'stroke' && typeof v === 'number') v = Math.max(minStroke(o.type), v);
      if (o[k] === v) continue;
      out = { ...(out ?? o), [k]: v };
      // a custom line spacing keeps its multiple of the size, as the single-object Size control does
      if (k === 'size' && typeof v === 'number' && o.lineGap && o.size) out.lineGap = (o.lineGap * v) / o.size;
      if (k === 'font' || k === 'bold' || k === 'italic') out.pf = undefined;
    }
    return out;
  };
  const next = list.map(change).filter((o): o is Obj => !!o);
  if (!next.length) return;
  checkpoint('style:group:' + list.map((o) => o.id).join() + ':' + keys.join());
  putObjs(next);
}

// ---- pages -----------------------------------------------------------------
export function rotatePage(id: string, dir: 1 | -1) {
  checkpoint();
  setDoc((d) => {
    const rec = d.pages.find((p) => p.id === id);
    if (!rec) return d;
    const v = viewSize(rec), f = fullSize(rec);
    const next: PageRec = { ...rec, rot: (rec.rot + dir * 90 + 360) % 360, crop: rec.crop && rotateRect(rec.crop, f.w, f.h, dir) };
    return {
      ...d, pages: d.pages.map((p) => (p.id === id ? next : p)),
      objs: d.objs.map((o) => (o.page === id ? rotateObj(o, v.w, v.h, dir) : o)),
    };
  });
}
export function deletePage(id: string) {
  const { doc } = getState();
  if (doc.pages.length < 2) return;
  const i = doc.pages.findIndex((p) => p.id === id);
  checkpoint();
  setDoc((d) => ({ ...d, pages: d.pages.filter((p) => p.id !== id), objs: d.objs.filter((o) => o.page !== id) }));
  const pages = getState().doc.pages;
  setUI({ cur: pages[Math.min(i, pages.length - 1)].id });
  // members on the deleted page leave the selection (selection() drops ids that no longer exist); the rest stay
  setSelection(selection(), getState().ui.sel ?? undefined);
}
/** Move a page so that it ends up at index `to` (0-based, in the list after removal). */
export function movePage(id: string, to: number) {
  const { pages } = getState().doc;
  const from = pages.findIndex((p) => p.id === id);
  to = Math.max(0, Math.min(pages.length - 1, to));
  if (from < 0 || from === to) return;
  checkpoint();
  setDoc((d) => {
    const next = d.pages.filter((p) => p.id !== id);
    next.splice(to, 0, d.pages[from]);
    return { ...d, pages: next };
  });
}
/** Insert a blank page (same size as the given page) right after it. */
export async function insertBlankAfter(id: string) {
  const rec = getState().doc.pages.find((p) => p.id === id);
  if (!rec) return;
  const { w, h } = viewSize(rec);
  const src = await addBlankSource(w, h);
  const page = pagesOfSource(src)[0];
  checkpoint();
  setDoc((d) => {
    const i = d.pages.findIndex((p) => p.id === id);
    const pages = [...d.pages]; pages.splice(i + 1, 0, page);
    return { ...d, pages };
  });
  setUI({ cur: page.id });
}
/** Crop a page to `r` (given in the page's current VISIBLE display space). Objects keep their place on the paper. */
export function cropPage(id: string, r: Rect) {
  checkpoint();
  setDoc((d) => ({
    ...d,
    pages: d.pages.map((p) => (p.id === id ? { ...p, crop: { x: (p.crop?.x ?? 0) + r.x, y: (p.crop?.y ?? 0) + r.y, w: r.w, h: r.h } } : p)),
    objs: d.objs.map((o) => (o.page === id ? moveObj(o, -r.x, -r.y) : o)),
  }));
}
export function resetCrop(id: string) {
  const rec = getState().doc.pages.find((p) => p.id === id);
  if (!rec?.crop) return;
  const { x, y } = rec.crop;
  checkpoint();
  setDoc((d) => ({
    ...d, pages: d.pages.map((p) => (p.id === id ? { ...p, crop: null } : p)),
    objs: d.objs.map((o) => (o.page === id ? moveObj(o, x, y) : o)),
  }));
}

// ---- deskew ----------------------------------------------------------------
export const SKEW_MAX = 45;
/** The tilt (degrees, clockwise as displayed) of a line drawn from (0,0) to (dx,dy) in display space (y down),
 *  measured from level, or from upright when the line is nearer vertical (`vertical`). Direction does not matter.
 *  A page showing skew `a` with such a line is straightened by `a - tilt`. */
export function drawnTilt(dx: number, dy: number): { tilt: number; vertical: boolean } {
  let a = Math.atan2(dy, dx) * 180 / Math.PI; // (-180, 180], clockwise positive on screen
  if (a > 90) a -= 180; else if (a <= -90) a += 180; // the same line drawn the other way: (-90, 90]
  if (Math.abs(a) <= 45) return { tilt: a + 0, vertical: false };
  return { tilt: a > 0 ? a - 90 : a + 90, vertical: true };
}
/** How a page's crop and the matrix for its objects (visible space -> new visible space) change when its skew
 *  becomes `angle` and its growth `grow` (PageRec.grow; undefined keeps the page's). The content turns about the
 *  centre of the source page; a grown page's box is the bounding box of the turned page with the source page
 *  centred, so objects shift by the change in margin and stay on the same paper spot. A crop window follows the
 *  content under its centre (kept inside the page), so a small crop far from the centre stays on what it showed. */
export function skewChange(rec: PageRec, angle: number, grow?: boolean): { skew: number; grow: boolean; crop: Rect | null; m: Mat } {
  const skew = Math.round(Math.max(-SKEW_MAX, Math.min(SKEW_MAX, angle)) * 100) / 100;
  const g = skew !== 0 && (grow ?? !!rec.grow);
  const b = baseSize(rec), g0 = growOf(rec), f = fullSize({ ...rec, skew, grow: g }), g1 = growOf({ ...rec, skew, grow: g });
  // full space before -> full space after: off the old margin, turn about the source page's centre, onto the new margin
  const r = mul(mul([1, 0, 0, 1, -g0.x, -g0.y], rotAbout(skew - skewOf(rec), b.w / 2, b.h / 2)), [1, 0, 0, 1, g1.x, g1.y]);
  const c = rec.crop;
  if (!c) return { skew, grow: g, crop: null, m: r };
  const [qx, qy] = apply(r, c.x + c.w / 2, c.y + c.h / 2);
  const cw = Math.min(c.w, f.w), ch = Math.min(c.h, f.h);
  const crop = {
    x: Math.max(0, Math.min(f.w - cw, qx - cw / 2)), y: Math.max(0, Math.min(f.h - ch, qy - ch / 2)), w: cw, h: ch,
  };
  return { skew, grow: g, crop, m: mul(mul([1, 0, 0, 1, c.x, c.y], r), [1, 0, 0, 1, -crop.x, -crop.y]) };
}
/** Straighten pages: set each page's skew to the given angle (degrees, clockwise as displayed; 0 removes it).
 *  `grow` (PageRec.grow) applies to every listed page; undefined keeps each page's own choice.
 *  Objects on the page follow the paper and stay upright. One undo step for the whole call. */
export function skewPages(angles: Record<string, number>, grow?: boolean) {
  const { pages } = getState().doc;
  const ch = new Map<string, ReturnType<typeof skewChange>>();
  for (const p of pages) {
    if (!(p.id in angles)) continue;
    const c = skewChange(p, angles[p.id], grow);
    if (c.skew !== skewOf(p) || c.grow !== !!p.grow) ch.set(p.id, c);
  }
  if (!ch.size) return;
  checkpoint();
  setDoc((d) => ({
    ...d,
    pages: d.pages.map((p) => {
      const c = ch.get(p.id);
      if (!c) return p;
      const next: PageRec = { ...p, skew: c.skew, crop: c.crop, grow: true };
      if (!c.grow) delete next.grow;
      return next;
    }),
    objs: d.objs.map((o) => { const c = ch.get(o.page); return c ? skewObj(o, c.m) : o; }),
  }));
  setUI({ hits: [], hit: 0, sel: null, editing: null, skewPreview: null }); // search hits are display-space boxes
}
export const skewPage = (id: string, angle: number, grow?: boolean) => skewPages({ [id]: angle }, grow);

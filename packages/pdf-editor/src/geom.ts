// Object geometry in a page's visible display space (packages/core/SPEC.md, "Coordinate model").
import type { Glyph, Obj, ObjType, Rect } from './types';
import { NOTE_SIZE } from './types';

// ---- matrices (PDF convention): core/src/matrix.ts -------------------------
export { apply, invert, mul, rotAbout, type Mat } from '@inkvero/core/matrix';
import { apply, type Mat } from '@inkvero/core/matrix';

export const hasPts = (t: ObjType) => t === 'line' || t === 'arrow' || t === 'freehand';
export const isLine = (t: ObjType) => t === 'line' || t === 'arrow';

export function ptsBox(pts: number[]): Rect {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < pts.length; i += 2) {
    x0 = Math.min(x0, pts[i]); x1 = Math.max(x1, pts[i]);
    y0 = Math.min(y0, pts[i + 1]); y1 = Math.max(y1, pts[i + 1]);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
/** Replace an object's points and recompute its bbox. */
export const withPts = <T extends Obj>(o: T, pts: number[]): T => ({ ...o, pts, ...ptsBox(pts) });

export function moveObj<T extends Obj>(o: T, dx: number, dy: number): T {
  return { ...o, x: o.x + dx, y: o.y + dy, pts: o.pts?.map((v, i) => v + (i % 2 ? dy : dx)) };
}
// ---- groups (multi-selection) ------------------------------------------------
/** Union of the bboxes. */
export function groupBox(rs: readonly Rect[]): Rect {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const r of rs) { x0 = Math.min(x0, r.x); y0 = Math.min(y0, r.y); x1 = Math.max(x1, r.x + r.w); y1 = Math.max(y1, r.y + r.h); }
  return rs.length ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : { x: 0, y: 0, w: 0, h: 0 };
}
/** Limit a move (dx,dy) of box `b` on a W x H page so that at least `keep` points of it stay on the page along each
 *  axis. A box that is already further out is never pushed: the move may only bring it back. */
export function clampMove(b: Rect, dx: number, dy: number, W: number, H: number, keep = 8): [number, number] {
  const lim = (d: number, p: number, s: number, S: number) =>
    Math.max(Math.min(0, keep - p - s), Math.min(Math.max(0, S - keep - p), d));
  return [lim(dx, b.x, b.w, W), lim(dy, b.y, b.h, H)];
}
/** One move (dx,dy) for objects spread over several pages, each page's members moving by the same delta in that
 *  page's own space: clampMove per page (that page's members as one box on its W x H), then the tightest of them
 *  per axis (every per-page result has the sign of the move and is no longer than it). */
export function clampMoveGroups(groups: readonly { box: Rect; W: number; H: number }[], dx: number, dy: number, keep = 8): [number, number] {
  let cx = dx, cy = dy;
  for (const { box, W, H } of groups) {
    const [x, y] = clampMove(box, dx, dy, W, H, keep);
    if (Math.abs(x) < Math.abs(cx)) cx = x;
    if (Math.abs(y) < Math.abs(cy)) cy = y;
  }
  return [cx, cy];
}

/** Members of a scaled group that keep their own aspect ratio: text (its box is measured from the text and the font
 *  size), sticky notes (fixed-size icons, never scaled) and check marks. */
export const keepsAspect = (t: ObjType) => t === 'text' || t === 'note' || t === 'check';
export const MIN_TEXT_SIZE = 4; // the Size control's minimum

/** Scale a group of objects (one page) from the box `from` to the box `to` (both normally the group's bbox; `to`
 *  may be non-uniform). Positions follow the map x' = to.x + (x - from.x) * sx (same for y):
 *  - lines, arrows, freehand: every point is mapped (bbox recomputed);
 *  - box objects (rect, ellipse, image with any `rot`, whiteout, highlight, ...): the bbox is mapped, so a rotated
 *    image's local box (h,w) stretches with it;
 *  - text and check marks keep their own aspect: they scale by k = min(sx, sy) (k = s when uniform) about their
 *    mapped centre; text scales `size` (and `lineGap` when the object has one) and the editor re-measures its box;
 *  - sticky notes keep their size and only move (centre mapped).
 *  Minimum sizes: a box dimension does not shrink below `min` (one already smaller does not shrink further), a text
 *  size not below MIN_TEXT_SIZE; a clamped member stays centred where the map puts its centre. */
export function scaleObjs<T extends Obj>(objs: readonly T[], from: Rect, to: Rect, min = 4): T[] {
  const sx = from.w > 0 ? to.w / from.w : 1, sy = from.h > 0 ? to.h / from.h : 1;
  const mx = (x: number) => to.x + (x - from.x) * sx, my = (y: number) => to.y + (y - from.y) * sy;
  const floor = (v: number, orig: number) => Math.max(v, Math.min(orig, min));
  const around = <U extends Obj>(o: U, w: number, h: number): U => {
    const cx = mx(o.x + o.w / 2), cy = my(o.y + o.h / 2);
    return { ...o, x: cx - w / 2, y: cy - h / 2, w, h };
  };
  return objs.map((o) => {
    if (o.pts) return withPts(o, o.pts.map((v, i) => (i % 2 ? my(v) : mx(v))));
    if (o.type === 'note') return around(o, o.w, o.h);
    if (keepsAspect(o.type)) {
      let k = Math.min(sx, sy);
      if (o.type === 'text') {
        k = Math.max(k, Math.min(1, MIN_TEXT_SIZE / (o.size || MIN_TEXT_SIZE)));
        // `lineGap` (baseline distance, points) scales with the size when the object carries one
        const lg = (o as { lineGap?: unknown }).lineGap;
        const gap = typeof lg === 'number' ? { lineGap: lg * k } : null;
        return { ...around(o, o.w * k, o.h * k), size: o.size * k, ...gap };
      }
      k = Math.max(k, Math.min(1, min / (Math.min(o.w, o.h) || min)));
      return around(o, o.w * k, o.h * k);
    }
    const w = floor(o.w * sx, o.w), h = floor(o.h * sy, o.h);
    if (w === o.w * sx && h === o.h * sy) return { ...o, x: mx(o.x), y: my(o.y), w, h };
    return around(o, w, h);
  });
}

/** The box a group resize handle gives: `h` is the handle ('nw', 'n', ... 'w'), (dx,dy) the pointer's travel.
 *  The opposite edge (or corner) stays; the box never turns inside out and stays at least `min` along a dragged axis.
 *  Corner handles scale uniformly (as a single image's corner handles do); side handles stretch one axis.
 *  `page` (the page's display size) keeps the dragged edges on the page. */
export function handleBox(g: Rect, h: string, dx: number, dy: number, min = 4, page?: { w: number; h: number }): Rect {
  const ax = h.includes('w') ? -1 : h.includes('e') ? 1 : 0;
  const ay = h.includes('n') ? -1 : h.includes('s') ? 1 : 0;
  // with `page`: a dragged edge stops at the page edge (a box already past it may keep its size, never grow)
  const maxW = page && ax ? Math.max(g.w, ax > 0 ? page.w - g.x : g.x + g.w) : Infinity;
  const maxH = page && ay ? Math.max(g.h, ay > 0 ? page.h - g.y : g.y + g.h) : Infinity;
  let w = ax ? Math.min(maxW, Math.max(Math.min(min, g.w), g.w + ax * dx)) : g.w;
  let hh = ay ? Math.min(maxH, Math.max(Math.min(min, g.h), g.h + ay * dy)) : g.h;
  if (ax && ay && g.w > 0 && g.h > 0) {
    const s = Math.min(maxW / g.w, maxH / g.h, Math.max(w / g.w, hh / g.h, Math.min(1, min / Math.min(g.w, g.h))));
    w = g.w * s; hh = g.h * s;
  }
  return { x: ax < 0 ? g.x + g.w - w : g.x, y: ay < 0 ? g.y + g.h - hh : g.y, w, h: hh };
}

/** The box one object gets from its resize handle `h` ('nw' ... 'w') after the pointer travelled (dx,dy). The opposite
 *  edge (or corner) stays; a dragged edge may cross it (the box then extends the other way) and each dragged axis is
 *  at least `min`. With `uniform` (images, check marks) a corner handle keeps the aspect ratio; side handles stretch
 *  one axis. `page` (the page's display size) keeps the dragged edges on the page, as in handleBox: one already past
 *  an edge may stay where it is, never go further. */
export function resizeBox(
  o: Rect, h: string, dx: number, dy: number, min = 4, page?: { w: number; h: number }, uniform = false,
): Rect {
  const ax = h.includes('w') ? -1 : h.includes('e') ? 1 : 0;
  const ay = h.includes('n') ? -1 : h.includes('s') ? 1 : 0;
  /** One axis: the fixed edge, the signed extent from it, and how far it may reach in that direction. */
  const axis = (p: number, size: number, sign: number, d: number, S: number | undefined) => {
    const fixed = sign < 0 ? p + size : p, edge = sign < 0 ? p : p + size;
    const lo = S === undefined ? -Infinity : Math.min(0, edge), hi = S === undefined ? Infinity : Math.max(S, edge);
    let ext = Math.max(lo, Math.min(hi, edge + d)) - fixed;
    if (Math.abs(ext) < min) {
      ext = (ext === 0 ? sign : Math.sign(ext)) * min;
      if (fixed + ext < lo || fixed + ext > hi) ext = -ext; // no room on that side of the fixed edge
    }
    return { fixed, ext, room: ext < 0 ? fixed - lo : hi - fixed };
  };
  const X = ax ? axis(o.x, o.w, ax, dx, page?.w) : null, Y = ay ? axis(o.y, o.h, ay, dy, page?.h) : null;
  if (uniform && X && Y && o.w > 0 && o.h > 0) {
    const s = Math.min(X.room / o.w, Y.room / o.h, Math.max(Math.abs(X.ext) / o.w, Math.abs(Y.ext) / o.h, min / Math.min(o.w, o.h)));
    X.ext = Math.sign(X.ext) * o.w * s; Y.ext = Math.sign(Y.ext) * o.h * s;
  }
  return {
    x: X ? Math.min(X.fixed, X.fixed + X.ext) : o.x, y: Y ? Math.min(Y.fixed, Y.fixed + Y.ext) : o.y,
    w: X ? Math.abs(X.ext) : o.w, h: Y ? Math.abs(Y.ext) : o.h,
  };
}
/** Where a dragged end point (of a line or arrow) lands: it cannot leave the page; one already off the page may come
 *  back but does not go further out. */
export function movePoint(x: number, y: number, dx: number, dy: number, page: { w: number; h: number }): [number, number] {
  const lim = (v: number, d: number, S: number) => Math.max(Math.min(0, v), Math.min(Math.max(S, v), v + d));
  return [lim(x, dx, page.w), lim(y, dy, page.h)];
}

export type Align = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom';
/** Align the bboxes to the group's bbox edge or centre. Moves only (moveObj), so lines and freehand keep their shape.
 *  `pageOf` (for a selection spanning pages: the coordinates are each page's own, compared as they are) limits every
 *  object to its own page: it does not leave it, and one already past an edge does not go further out. */
export function alignObjs<T extends Obj>(
  objs: readonly T[], how: Align, pageOf?: (o: T) => { w: number; h: number } | null,
): T[] {
  const g = groupBox(objs);
  const lim = (d: number, p: number, s: number, S: number) => Math.max(Math.min(0, -p), Math.min(Math.max(0, S - s - p), d));
  return objs.map((o) => {
    let dx = 0, dy = 0;
    switch (how) {
      case 'left': dx = g.x - o.x; break;
      case 'center': dx = g.x + g.w / 2 - (o.x + o.w / 2); break;
      case 'right': dx = g.x + g.w - (o.x + o.w); break;
      case 'top': dy = g.y - o.y; break;
      case 'middle': dy = g.y + g.h / 2 - (o.y + o.h / 2); break;
      case 'bottom': dy = g.y + g.h - (o.y + o.h); break;
    }
    const sz = pageOf?.(o);
    if (sz) { dx = lim(dx, o.x, o.w, sz.w); dy = lim(dy, o.y, o.h, sz.h); }
    return moveObj(o, dx, dy);
  });
}
/** Equal gaps between the bboxes along an axis (ordered by centre). The first and the last keep their place;
 *  fewer than 3 objects are returned unchanged. Same order as the input. */
export function distributeObjs<T extends Obj>(objs: readonly T[], axis: 'x' | 'y'): T[] {
  if (objs.length < 3) return [...objs];
  const W = axis === 'x' ? 'w' : 'h';
  const order = objs.map((_, i) => i).sort((a, b) => objs[a][axis] + objs[a][W] / 2 - (objs[b][axis] + objs[b][W] / 2));
  const first = objs[order[0]], last = objs[order[order.length - 1]];
  const total = order.reduce((s, i) => s + objs[i][W], 0);
  const gap = (last[axis] + last[W] - first[axis] - total) / (objs.length - 1);
  const out = [...objs];
  let at = first[axis];
  for (const i of order) {
    const o = objs[i], d = at - o[axis];
    out[i] = axis === 'x' ? moveObj(o, d, 0) : moveObj(o, 0, d);
    at += o[W] + gap;
  }
  return out;
}

/** Give an object a new bbox; points (freehand) are scaled to fit. */
export function setBox<T extends Obj>(o: T, b: Rect): T {
  const sx = o.w ? b.w / o.w : 1, sy = o.h ? b.h / o.h : 1;
  return { ...o, ...b, pts: o.pts?.map((v, i) => (i % 2 ? b.y + (v - o.y) * sy : b.x + (v - o.x) * sx)) };
}
/** Size of the unrotated local content box (see Obj.rot). */
export const localSize = (o: Obj) => (o.rot % 180 ? { lw: o.h, lh: o.w } : { lw: o.w, lh: o.h });

/** Transform an object when its page (visible size W x H before rotation) turns 90deg. dir: 1 = clockwise, -1 = counter-clockwise. */
export function rotateObj<T extends Obj>(o: T, W: number, H: number, dir: 1 | -1): T {
  const p = (x: number, y: number) => (dir === 1 ? [H - y, x] : [y, W - x]);
  const [ax, ay] = p(o.x, o.y), [bx, by] = p(o.x + o.w, o.y + o.h);
  const pts = o.pts && o.pts.flatMap((_, i) => (i % 2 ? [] : p(o.pts![i], o.pts![i + 1])));
  return { ...o, x: Math.min(ax, bx), y: Math.min(ay, by), w: o.h, h: o.w, rot: (o.rot + dir * 90 + 360) % 360, pts };
}
export function rotateRect(r: Rect, W: number, H: number, dir: 1 | -1): Rect {
  return dir === 1 ? { x: H - (r.y + r.h), y: r.x, w: r.h, h: r.w } : { x: r.y, y: W - (r.x + r.w), w: r.h, h: r.w };
}

/** Carry an object along when its page content is turned by `m` (a small rotation, see ops.skewPages):
 *  points are mapped exactly; box objects keep their size and `rot`, and their centre is mapped. */
export function skewObj<T extends Obj>(o: T, m: Mat): T {
  if (o.pts) return withPts(o, o.pts.flatMap((_, i) => (i % 2 ? [] : apply(m, o.pts![i], o.pts![i + 1]))));
  const [cx, cy] = apply(m, o.x + o.w / 2, o.y + o.h / 2);
  return { ...o, x: cx - o.w / 2, y: cy - o.h / 2 };
}

/** Arrow head for a line [x1,y1,x2,y2]: triangle tip/left/right and `base`, where the shaft should stop. */
export function arrowHead(pts: number[], stroke: number) {
  const [x1, y1, x2, y2] = pts;
  const len = Math.hypot(x2 - x1, y2 - y1) || 1;
  const ux = (x2 - x1) / len, uy = (y2 - y1) / len;
  const L = Math.min(Math.max(10, stroke * 4), len), hw = L * 0.4;
  const bx = x2 - ux * L, by = y2 - uy * L;
  return { tip: [x2, y2], left: [bx - uy * hw, by + ux * hw], right: [bx + uy * hw, by - ux * hw], base: [bx, by] };
}

/** Check-mark glyphs in a unit box (y down). `lines`: polylines [x0,y0,x1,y1,...] stroked with round caps at
 *  width GLYPH_STROKE * min(lw,lh); `dot`: filled circle [cx,cy,r] (r relative to min(lw,lh), centre relative to box). */
export const GLYPH_STROKE = 0.12;
export const GLYPHS: Record<Glyph, { lines?: number[][]; dot?: [number, number, number] }> = {
  check: { lines: [[0.12, 0.55, 0.4, 0.85, 0.9, 0.15]] },
  cross: { lines: [[0.15, 0.15, 0.85, 0.85], [0.85, 0.15, 0.15, 0.85]] },
  caret: { lines: [[0.15, 0.85, 0.5, 0.2, 0.85, 0.85]] },
  dot: { dot: [0.5, 0.5, 0.32] },
};

/** Style a freshly created object of this type starts with (before UI.defaults[type] is applied). */
export function baseStyle(type: ObjType): Omit<Obj, 'id' | 'page' | 'x' | 'y' | 'w' | 'h'> {
  const b = { type, rot: 0, color: '#111111', fill: '', stroke: 2, font: 'Helvetica' as const, size: 14, bold: false, italic: false };
  switch (type) {
    case 'whiteout': return { ...b, fill: '#ffffff', stroke: 0 };
    case 'redact': return { ...b, color: '#d92d20', fill: '#000000', stroke: 0 };
    case 'highlight': return { ...b, color: '#ffe100' };
    case 'underline': case 'strike': return { ...b, color: '#d92d20', stroke: 1.5 };
    case 'note': return { ...b, color: '#f5b700', text: '' };
    case 'caret': return { ...b, color: '#1a56db', text: '' };
    case 'check': return { ...b, glyph: 'check' };
    case 'link': return { ...b, color: '#1a56db', text: '' };
    case 'field': return { ...b, kind: 'text', name: '', options: '' };
    case 'text': return { ...b, text: '' };
    default: return b;
  }
}
export { NOTE_SIZE };

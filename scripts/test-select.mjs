// Multi-selection: group geometry (packages/pdf-editor/src/geom.ts), selection model (src/store.ts), group ops (src/ops.ts):  node scripts/test-select.mjs
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const legacy = pathToFileURL(path.join(root, 'node_modules/pdfjs-dist/legacy/build/pdf.mjs')).href;
const legacyWorker = pathToFileURL(path.join(root, 'node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs')).href;
registerHooks({
  resolve(spec, ctx, next) {
    if (spec.endsWith('?url')) return { url: 'data:text/javascript,export default ' + encodeURIComponent(JSON.stringify(legacyWorker)), shortCircuit: true };
    if (spec === 'pdfjs-dist') return { url: legacy, shortCircuit: true };
    if (spec.startsWith('.') && !path.extname(spec) && ctx.parentURL?.endsWith('.ts')) {
      const f = path.resolve(path.dirname(fileURLToPath(ctx.parentURL)), spec + '.ts');
      if (existsSync(f)) return { url: pathToFileURL(f).href, shortCircuit: true };
    }
    return next(spec, ctx);
  },
});


const store = await import('../packages/pdf-editor/src/store.ts');
const ops = await import('../packages/pdf-editor/src/ops.ts');
const g = await import('../packages/pdf-editor/src/geom.ts');

let pass = 0, fail = 0;
const ok = (c, msg) => { if (c) pass++; else { fail++; console.log('FAIL', msg); } };
const near = (a, b, e = 1e-9) => Math.abs(a - b) <= e;
const box = (o) => [o.x, o.y, o.w, o.h];
const nearAll = (a, b, e = 1e-9) => a.length === b.length && a.every((v, i) => near(v, b[i], e));

// ---- pure geometry ----------------------------------------------------------
const P = 'p1';
const rect = (x, y, w, h, extra = {}) => ops.makeObj('rect', P, { x, y, w, h }, extra);
const line = (x1, y1, x2, y2) => g.withPts(ops.makeObj('line', P, { x: 0, y: 0, w: 0, h: 0 }), [x1, y1, x2, y2]);
const free = (pts) => g.withPts(ops.makeObj('freehand', P, { x: 0, y: 0, w: 0, h: 0 }), pts);

ok(nearAll(box(g.groupBox([{ x: 10, y: 20, w: 5, h: 5 }, { x: 0, y: 30, w: 50, h: 10 }])), [0, 20, 50, 20]), 'groupBox is the union');
ok(nearAll(box(g.groupBox([])), [0, 0, 0, 0]), 'groupBox of nothing');

// clampMove: at least `keep` points stay on the page; never pushes a box that is already further out
{
  const b = { x: 100, y: 100, w: 50, h: 20 };
  ok(nearAll(g.clampMove(b, 10, -5, 600, 800), [10, -5]), 'clampMove leaves a move inside the page alone');
  ok(nearAll(g.clampMove(b, -1000, 0, 600, 800, 8), [8 - 150, 0]), 'clampMove: left, keeps 8pt of the right edge on the page');
  ok(nearAll(g.clampMove(b, 1000, 0, 600, 800, 8), [600 - 8 - 100, 0]), 'clampMove: right, keeps 8pt of the left edge on the page');
  ok(nearAll(g.clampMove(b, 0, 2000, 600, 800, 8), [0, 800 - 8 - 100]), 'clampMove: down');
  const out = { x: -200, y: 10, w: 50, h: 20 };
  ok(nearAll(g.clampMove(out, -10, 0, 600, 800), [0, 0]), 'clampMove: a box already off the page does not go further');
  ok(nearAll(g.clampMove(out, 30, 0, 600, 800), [30, 0]), 'clampMove: ...but may come back');
  ok(nearAll(g.clampMove(out, 0, 0, 600, 800), [0, 0]), 'clampMove: never moves a box by itself');
}

// alignObjs: bboxes go to the group's edge / centre; lines and freehand keep their shape
{
  const objs = [rect(10, 10, 20, 20), rect(50, 40, 40, 10), line(100, 5, 140, 65), free([30, 80, 35, 90, 60, 85])];
  const gb = g.groupBox(objs);
  const shape = (o) => o.pts ? o.pts.map((v, i) => v - (i % 2 ? o.y : o.x)) : [o.w, o.h];
  for (const how of ['left', 'center', 'right', 'top', 'middle', 'bottom']) {
    const r = g.alignObjs(objs, how);
    const val = (o) => ({ left: o.x, center: o.x + o.w / 2, right: o.x + o.w, top: o.y, middle: o.y + o.h / 2, bottom: o.y + o.h })[how];
    const want = val(gb);
    ok(r.every((o) => near(val(o), want)), `align ${how}: every bbox on the group ${how}`);
    ok(r.every((o, i) => nearAll(shape(o), shape(objs[i])) && near(o.w, objs[i].w) && near(o.h, objs[i].h)), `align ${how}: shapes kept`);
    const horiz = ['left', 'center', 'right'].includes(how);
    ok(r.every((o, i) => near(horiz ? o.y : o.x, horiz ? objs[i].y : objs[i].x)), `align ${how}: other axis untouched`);
    ok(r.every((o) => !o.pts || nearAll(box(g.ptsBox(o.pts)), box(o))), `align ${how}: pts and bbox agree`);
    ok(r.every((o, i) => o.id === objs[i].id), `align ${how}: same objects, same order`);
  }
}

// distributeObjs: equal gaps, first and last fixed, input order kept
{
  const objs = [rect(200, 0, 30, 10), rect(0, 50, 10, 10), rect(90, 20, 50, 10), line(300, 0, 340, 30)];
  const r = g.distributeObjs(objs, 'x');
  const sorted = [...r].sort((a, b) => a.x + a.w / 2 - (b.x + b.w / 2));
  const gaps = sorted.slice(1).map((o, i) => o.x - (sorted[i].x + sorted[i].w));
  ok(gaps.every((v) => near(v, gaps[0])), 'distribute x: equal gaps');
  ok(near(sorted[0].x, 0) && near(sorted[3].x + sorted[3].w, 340), 'distribute x: first and last keep their place');
  ok(r.every((o, i) => o.id === objs[i].id && near(o.y, objs[i].y)), 'distribute x: order kept, y untouched');
  ok(nearAll(r[3].pts, objs[3].pts), 'distribute x: the last (a line) did not move');
  const v = g.distributeObjs(objs, 'y');
  const sv = [...v].sort((a, b) => a.y + a.h / 2 - (b.y + b.h / 2));
  const gv = sv.slice(1).map((o, i) => o.y - (sv[i].y + sv[i].h));
  ok(gv.every((x) => near(x, gv[0])) && v.every((o, i) => near(o.x, objs[i].x)), 'distribute y: equal gaps, x untouched');
  const two = g.distributeObjs(objs.slice(0, 2), 'x');
  ok(two.every((o, i) => o === objs[i]), 'distribute: fewer than 3 unchanged');
}

// ---- selection model (store.ts) ----------------------------------------------
const page = { id: P, src: 0, index: 0, rot: 0, crop: null };
const page2 = { id: 'p2', src: 0, index: 1, rot: 0, crop: null };
const a = rect(10, 10, 20, 20), b = rect(100, 50, 30, 30), c = line(200, 200, 260, 230), d = { ...rect(5, 5, 5, 5), page: 'p2' };
store.resetDoc({ pages: [page, page2], objs: [a, b, c, d], forms: {} }, 't');
const ui = () => store.getState().ui;
ok(ui().sel === null && ui().sels.length === 0 && store.selection().length === 0, 'starts empty');
store.setSelection([a.id]);
ok(ui().sel === a.id && ui().sels.length === 0, 'one object: sel only, sels []');
ok(store.selection().join() === a.id, 'selection() = [sel]');
store.setSelection([a.id, b.id, a.id]);
ok(ui().sels.length === 2 && ui().sels.includes(ui().sel), 'two objects: sels has both (deduped), includes sel');
ok(ui().sel === b.id, 'primary defaults to the last');
store.setSelection([a.id, b.id, c.id], a.id);
ok(ui().sel === a.id && ui().sels.length === 3, 'primary given');
store.setUI({ editing: a.id });
ok(ui().sels.length === 3, 'editing alone does not touch the selection');
store.setSelection([a.id, b.id, c.id]);
ok(ui().editing === null, 'setSelection ends editing');
store.setUI({ sel: b.id });
ok(ui().sel === b.id && ui().sels.length === 0, 'setting sel alone ends the group');
store.setSelection([a.id, b.id]);
store.setUI({ sel: null, editing: null });
ok(ui().sel === null && ui().sels.length === 0, 'clearing sel clears sels (Escape, tool switch)');
store.setUI({ sels: [c.id] });
ok(ui().sel === c.id && ui().sels.length === 0, 'sels of one collapses to sel');
store.setUI({ sel: 'zzz', sels: [a.id, b.id] });
ok(ui().sel === b.id, 'sel outside sels is replaced by a member');
store.setSelection([]);
ok(ui().sel === null && ui().sels.length === 0, 'setSelection([]) clears');

// ---- group operations (ops.ts) -------------------------------------------------
const doc = () => store.getState().doc;
const before = doc();
store.setSelection([a.id, b.id, c.id]);
ops.deleteObjs(store.selection());
ok(doc().objs.length === 1 && doc().objs[0].id === d.id, 'deleteObjs removes all');
ok(ui().sel === null && ui().sels.length === 0, 'deleteObjs clears the selection');
store.undo();
ok(doc() === before, 'deleteObjs is one undo step');

store.setSelection([a.id, c.id]);
ops.duplicateObjs(store.selection());
const copies = doc().objs.slice(4);
ok(copies.length === 2 && ui().sels.length === 2 && copies.every((o) => ui().sels.includes(o.id)), 'duplicateObjs selects the copies');
ok(near(copies[0].x, a.x + 12) && nearAll(copies[1].pts, c.pts.map((v) => v + 12)), 'copies are offset by 12, keeping relative positions');
store.undo();
ok(doc() === before, 'duplicateObjs is one undo step');

ops.cloneObjs([a, b], 'p2');
const pasted = doc().objs.slice(4);
ok(pasted.every((o) => o.page === 'p2') && near(pasted[1].x - pasted[0].x, b.x - a.x) && near(pasted[1].y - pasted[0].y, b.y - a.y), 'cloneObjs to another page keeps relative positions');
store.undo();

ops.reorderObjs([a.id, b.id], 'front');
ok(doc().objs.map((o) => o.id).join() === [c.id, d.id, a.id, b.id].join(), 'bring to front keeps their order');
ops.reorderObjs([b.id, d.id], 'back');
ok(doc().objs.map((o) => o.id).join() === [d.id, b.id, c.id, a.id].join(), 'send to back keeps their (document) order');
store.undo(); store.undo();
ok(doc() === before, 'reorder: one undo step each');

ops.moveObjs([a.id, c.id], 1, 0, 'nudge:x'); ops.moveObjs([a.id, c.id], 1, 0, 'nudge:x'); ops.moveObjs([a.id, c.id], 0, 3, 'nudge:x');
const m = doc().objs;
ok(near(m[0].x, a.x + 2) && near(m[0].y, a.y + 3) && nearAll(m[2].pts, [202, 203, 262, 233]) && m[1] === b, 'moveObjs moves only those');
store.undo();
ok(doc() === before, 'nudges with one key coalesce into one undo step');

store.setSelection([a.id, b.id, c.id]);
ops.alignSelection('left');
ok(doc().objs.slice(0, 3).every((o) => near(o.x, 10)) && doc().objs[3] === d, 'alignSelection(left)');
ok(near(doc().objs[2].pts[2] - doc().objs[2].pts[0], 60), 'alignSelection keeps the line shape');
ok(ui().sels.length === 3, 'alignSelection keeps the selection');
store.undo();
ok(doc() === before, 'alignSelection is one undo step');
store.setSelection([a.id, b.id]);
ops.distributeSelection('x');
ok(doc() === before, 'distributeSelection needs 3');
store.setSelection([a.id, b.id, c.id]);
ops.distributeSelection('y');
ok(doc() !== before, 'distributeSelection with 3');
store.undo();
ok(doc() === before, 'distributeSelection is one undo step');
store.setSelection([a.id, b.id]);
store.undo(); // nothing to undo is fine; restore() clears the selection when it does run
store.setSelection([a.id, b.id]);
ops.moveObjs([a.id], 1, 1); store.undo();
ok(ui().sels.length === 0 && ui().sel === null, 'undo clears the selection');

// ---- group resize (geom scaleObjs / handleBox) -----------------------------------
{
  const img = { ...ops.makeObj('image', P, { x: 300, y: 40, w: 40, h: 80 }), rot: 90 }; // local box 80 x 40
  const shapes = [rect(100, 100, 50, 30), line(120, 200, 220, 260), free([200, 120, 230, 150, 260, 110]), img];
  const from = g.groupBox(shapes);
  const opp = { nw: 'se', n: 's', ne: 'sw', e: 'w', se: 'nw', s: 'n', sw: 'ne', w: 'e' };
  const pt = (r, h) => [h.includes('w') ? r.x : h.includes('e') ? r.x + r.w : r.x + r.w / 2, h.includes('n') ? r.y : h.includes('s') ? r.y + r.h : r.y + r.h / 2];
  for (const h of Object.keys(opp)) {
    // drag the handle outwards by 30 / 20 along its axes
    const dx = h.includes('w') ? -30 : h.includes('e') ? 30 : 0, dy = h.includes('n') ? -20 : h.includes('s') ? 20 : 0;
    const to = g.handleBox(from, h, dx, dy);
    ok(nearAll(pt(to, opp[h]), pt(from, opp[h]), 1e-9), `handle ${h}: the opposite handle stays`);
    const corner = h.length === 2;
    if (corner) ok(near(to.w / from.w, to.h / from.h), `handle ${h}: a corner scales uniformly`);
    else ok(h === 'n' || h === 's' ? near(to.w, from.w) && to.h > from.h : near(to.h, from.h) && to.w > from.w, `handle ${h}: a side stretches one axis`);
    const out = g.scaleObjs(shapes, from, to);
    ok(nearAll(box(g.groupBox(out)), box(to), 1e-9), `handle ${h}: scaled group fills the new box`);
    ok(out.every((o) => !o.pts || nearAll(box(g.ptsBox(o.pts)), box(o), 1e-9)), `handle ${h}: pts and bbox agree`);
    const sx = to.w / from.w, sy = to.h / from.h;
    ok(near(out[0].w, 50 * sx) && near(out[0].h, 30 * sy) && near(out[0].x, to.x + (100 - from.x) * sx), `handle ${h}: rect box mapped`);
    ok(near(out[1].pts[2] - out[1].pts[0], 100 * sx) && near(out[1].pts[3] - out[1].pts[1], 60 * sy), `handle ${h}: line points scaled`);
    ok(out[3].rot === 90 && near(out[3].w, 40 * sx) && near(out[3].h, 80 * sy) && near(g.localSize(out[3]).lw, 80 * sy), `handle ${h}: rotated image bbox mapped, local box follows`);
  }
  // text, notes and check marks keep their aspect; text scales its size (and lineGap when present)
  const tx = ops.makeObj('text', P, { x: 100, y: 300, w: 60, h: 20 }, { text: 'Hi', size: 14 });
  const tg = { ...tx, id: 'tg', lineGap: 20, rot: 270 };
  const nt = ops.makeObj('note', P, { x: 200, y: 300, w: 22, h: 22 });
  const ck = ops.makeObj('check', P, { x: 250, y: 320, w: 18, h: 18 });
  const mixed = [rect(100, 100, 100, 100), tx, tg, nt, ck];
  const f2 = g.groupBox(mixed);
  const up = g.scaleObjs(mixed, f2, g.handleBox(f2, 'se', f2.w, 0)); // corner: x2 uniform
  ok(near(up[1].size, 28) && near(up[1].w, 120) && near(up[1].h, 40), 'uniform x2: text size and box doubled');
  ok(near(up[2].size, 28) && near(up[2].lineGap, 40) && up[2].rot === 270, 'uniform x2: lineGap scales with the size, rot kept');
  ok(!('lineGap' in up[1]), 'no lineGap is added to text that has none');
  const cen = (o) => [o.x + o.w / 2, o.y + o.h / 2];
  ok(near(up[3].w, 22) && nearAll(cen(up[3]), [f2.x + (211 - f2.x) * 2, f2.y + (311 - f2.y) * 2]), 'uniform: a note keeps its size, its centre is mapped');
  ok(near(up[4].w, 36) && near(up[4].h, 36), 'uniform x2: check mark doubled');
  const wide = g.scaleObjs(mixed, f2, g.handleBox(f2, 'e', f2.w, 0)); // side: width x2, height x1
  ok(near(wide[0].w, 200) && near(wide[0].h, 100), 'non-uniform: rect stretches');
  ok(near(wide[1].size, 14) && near(wide[1].w, 60) && near(cen(wide[1])[0], f2.x + (130 - f2.x) * 2), 'non-uniform (wider): text keeps its size (k = min), its centre moves');
  ok(near(wide[4].w, 18) && near(wide[4].h, 18), 'non-uniform: check mark keeps its aspect');
  const narrow = g.scaleObjs(mixed, f2, g.handleBox(f2, 'e', -f2.w / 2, 0));
  ok(near(narrow[1].size, 7) && near(narrow[4].w, 9) && near(narrow[4].h, 9), 'non-uniform (narrower): text and check shrink by the smaller factor');
  // minimum sizes
  const tiny = g.handleBox(f2, 'se', -1e4, -1e4);
  ok(tiny.x === f2.x && tiny.y === f2.y && Math.min(tiny.w, tiny.h) >= 4 - 1e-9, 'handleBox: a corner dragged past the opposite one stops at the minimum, never flips');
  const tw = g.handleBox(f2, 'w', 1e4, 0);
  ok(near(tw.w, 4) && near(tw.x + tw.w, f2.x + f2.w), 'handleBox: a side stops at the minimum width');
  const small = g.scaleObjs(mixed, f2, { x: f2.x, y: f2.y, w: 4, h: 4 });
  ok(small[0].w >= 4 && small[0].h >= 4, 'scaleObjs: a box does not shrink below the minimum');
  ok(small[1].size >= 4 - 1e-9 && small[4].w >= 4 - 1e-9, 'scaleObjs: text size and check marks keep a minimum');
  // page edge: the dragged edges stop at the page (600 x 800), the opposite ones stay
  {
    const pg = { w: 600, h: 800 }, gb = { x: 400, y: 600, w: 100, h: 100 };
    const se = g.handleBox(gb, 'se', 500, 300, 4, pg);
    ok(near(se.x, 400) && near(se.y, 600) && near(se.x + se.w, 600) && near(se.w, se.h), 'page: a corner stops where the first edge meets the page, still uniform');
    const e = g.handleBox(gb, 'e', 1000, 0, 4, pg);
    ok(near(e.x + e.w, 600) && near(e.h, 100), 'page: a side handle stops at the page edge');
    const nw = g.handleBox(gb, 'nw', -1e4, -1e4, 4, pg);
    ok(nw.x >= -1e-9 && nw.y >= -1e-9 && near(nw.x + nw.w, 500) && near(nw.y + nw.h, 700) && near(nw.w, nw.h), 'page: nw corner stays on the page, opposite corner fixed');
    ok(near(g.handleBox(gb, 'se', -50, -50, 4, pg).w, 50), 'page: shrinking is not limited');
    const out = { x: 550, y: 10, w: 100, h: 50 }; // already past the right edge
    ok(near(g.handleBox(out, 'e', 40, 0, 4, pg).w, 100) && near(g.handleBox(out, 'e', -30, 0, 4, pg).w, 70), 'page: a box already past the edge does not grow, may shrink');
    const members = [rect(400, 600, 50, 50), line(450, 650, 500, 700)];
    const sc = g.scaleObjs(members, g.groupBox(members), g.handleBox(g.groupBox(members), 'se', 900, 900, 4, pg));
    const sb = g.groupBox(sc);
    ok(sb.x + sb.w <= 600 + 1e-9 && sb.y + sb.h <= 800 + 1e-9, 'page: every scaled member stays on the page');
  }
  const flat = rect(0, 0, 50, 2);
  ok(near(g.scaleObjs([flat, rect(0, 10, 50, 50)], { x: 0, y: 0, w: 50, h: 60 }, { x: 0, y: 0, w: 25, h: 30 })[0].h, 2), 'scaleObjs: a box already under the minimum does not shrink further');
}

// ---- resizing one object (geom resizeBox / movePoint) ------------------------------
{
  const pg = { w: 600, h: 800 };
  const o = { x: 100, y: 100, w: 100, h: 50 };
  const R = (h, dx, dy, uni = false, b = o, p = pg) => box(g.resizeBox(b, h, dx, dy, 4, p, uni));
  ok(nearAll(R('se', 20, 10), [100, 100, 120, 60]), 'resizeBox: corner, free');
  ok(nearAll(R('w', -30, 99), [70, 100, 130, 50]), 'resizeBox: a side stretches one axis');
  ok(nearAll(R('se', 5000, 5000), [100, 100, 500, 700]), 'resizeBox: stops at the right and bottom page edges');
  ok(nearAll(R('nw', -5000, -5000), [0, 0, 200, 150]), 'resizeBox: stops at the left and top page edges');
  ok(nearAll(R('e', -5000, 0), [0, 100, 100, 50]), 'resizeBox: dragged across the fixed edge it flips, and stops at the page edge');
  ok(nearAll(R('e', -100, 0), [100, 100, 4, 50]), 'resizeBox: at least the minimum size');
  ok(nearAll(box(g.resizeBox(o, 'e', 5000, 0)), [100, 100, 5100, 50]), 'resizeBox: no page, no limit');
  // aspect-locked corner: the tighter edge limits both axes
  const u = g.resizeBox(o, 'se', 5000, 5000, 4, pg, true);
  ok(nearAll(box(u), [100, 100, 500, 250], 1e-9), 'resizeBox uniform: limited by the width, aspect kept', box(u).join());
  const un = g.resizeBox(o, 'nw', -5000, 0, 4, pg, true);
  ok(near(un.w / un.h, 2) && near(un.x, 0) && near(un.y, 50) && near(un.x + un.w, 200) && near(un.y + un.h, 150), 'resizeBox uniform: north-west corner, opposite corner fixed', box(un).join());
  const uf = g.resizeBox(o, 'se', -5000, -5000, 4, pg, true);
  ok(near(uf.w / uf.h, 2) && uf.x >= -1e-9 && uf.y >= -1e-9 && near(uf.x + uf.w, 100) && near(uf.y + uf.h, 100), 'resizeBox uniform: flipped stays on the page', box(uf).join());
  ok(nearAll(R('e', 5000, 0, true), [100, 100, 500, 50]), 'resizeBox uniform: a side handle still stretches one axis');
  // already past an edge: may stay or come back, never further
  const past = { x: 560, y: 10, w: 80, h: 20 };
  ok(nearAll(R('e', 50, 0, false, past), [560, 10, 80, 20]), 'resizeBox: an edge already past the page does not go further');
  ok(nearAll(R('e', -30, 0, false, past), [560, 10, 50, 20]), 'resizeBox: ...but may come back');
  ok(nearAll(R('w', -10, 0, false, past), [550, 10, 90, 20]), 'resizeBox: the other edge moves freely');
  // fixed edge on the page edge: the minimum size goes inward
  const atEdge = { x: 590, y: 10, w: 10, h: 20 };
  const m = g.resizeBox(atEdge, 'w', 5000, 0, 4, pg);
  ok(m.x + m.w <= 600 + 1e-9 && near(m.w, 4), 'resizeBox: the minimum size never goes off the page', box(m).join());
  ok(nearAll(g.movePoint(100, 100, 5000, -5000, pg), [600, 0]), 'movePoint: an end point stops at the page edge');
  ok(nearAll(g.movePoint(100, 100, 5, -7, pg), [105, 93]), 'movePoint: inside the page');
  ok(nearAll(g.movePoint(-20, 900, -5, 5, pg), [-20, 900]) && nearAll(g.movePoint(-20, 900, 5, -50, pg), [-15, 850]), 'movePoint: already off the page: back only');
}

// ---- selections across pages -----------------------------------------------------
{
  const pdf = await import('../packages/pdf-editor/src/pdf.ts');
  pdf.sources[0] = { pages: [{ w: 600, h: 800, rotate: 0 }, { w: 300, h: 400, rotate: 0 }] };
  const p3 = { id: 'p3', src: 0, index: 1, rot: 0, crop: null };
  const x1 = rect(100, 100, 50, 50), x2 = { ...rect(200, 300, 20, 20), page: 'p2' }, x3 = { ...line(10, 10, 60, 40), page: 'p2' }, x4 = { ...rect(5, 5, 10, 10), page: 'p3' };
  store.resetDoc({ pages: [page, page2, p3], objs: [x1, x2, x3, x4], forms: {} }, 'x');
  const before2 = doc();
  // a cross-page move: same delta everywhere, the tightest page limits it
  ok(nearAll(g.clampMoveGroups([{ box: { x: 0, y: 0, w: 10, h: 10 }, W: 600, H: 800 }, { box: { x: 0, y: 0, w: 10, h: 10 }, W: 300, H: 400 }], 1000, -50), [300 - 8, -2]), 'clampMoveGroups: the tightest page wins, per axis');
  store.setSelection([x1.id, x2.id, x3.id]);
  ok(store.selection().length === 3 && ops.selectionPages().length === 2, 'a selection may span pages');
  ops.moveObjs(store.selection(), 1000, 0);
  const mv = doc().objs;
  // p2's members (x 10..220) on a 300-wide page allow 300 - 8 - 10 = 282; p1 would allow 492
  ok(near(mv[0].x, 100 + 282) && near(mv[1].x, 200 + 282) && nearAll(mv[2].pts, [10 + 282, 10, 60 + 282, 40]), 'moveObjs across pages: one delta, clamped by the tighter page');
  ok(mv[3] === x4, 'moveObjs: other objects untouched');
  store.undo();
  store.setSelection([x1.id, x2.id, x3.id]);
  ops.moveObjs(store.selection(), 0, -1000);
  ok(near(doc().objs[0].y, 100 - 142), 'moveObjs up: clamped by p1 (8 - 100 - 50 = -142; p2 would allow -312)');
  ok(near(doc().objs[0].y - 100, doc().objs[1].y - 300), 'moveObjs up: every member moved by the same delta');
  store.undo();
  ok(doc() === before2, 'cross-page moves undo');
  // distribute is within one page: a selection spanning pages is left alone
  store.setSelection([x1.id, x2.id, x3.id]);
  ops.distributeSelection('x'); ops.distributeSelection('y');
  ok(doc() === before2, 'distribute does nothing when the selection spans pages');
  store.setSelection([x2.id, x3.id]);
  ops.alignSelection('left');
  ok(near(doc().objs[1].x, 10) && near(doc().objs[2].x, 10), 'align on one page (not the first) still works');
  store.undo();
  // z-order across pages keeps relative order
  store.setSelection([x3.id, x1.id]);
  ops.reorderObjs(store.selection(), 'front');
  ok(doc().objs.map((o) => o.id).join() === [x2.id, x4.id, x1.id, x3.id].join(), 'bring to front across pages keeps document order');
  store.undo();
  // duplicate: each copy on its member's page
  store.setSelection([x1.id, x2.id]);
  ops.duplicateObjs(store.selection());
  const cp = doc().objs.slice(4);
  ok(cp.length === 2 && cp[0].page === P && cp[1].page === 'p2' && store.selection().length === 2, 'duplicate across pages: each copy on its own page, copies selected');
  store.undo();
  // deleting a page drops its members from the selection, keeps the others
  store.setSelection([x1.id, x2.id, x4.id], x2.id);
  ops.deletePage('p2');
  ok(store.selection().join() === [x1.id, x4.id].join() && ui().sels.length === 2, 'deletePage: members on that page leave the selection');
  store.undo();
  store.setSelection([x1.id, x2.id]);
  ops.deletePage('p2');
  ok(ui().sel === x1.id && ui().sels.length === 0, 'deletePage: one member left = a single selection');
  store.undo();
  // select all: the current page, then the whole document
  store.setUI({ cur: 'p2', sel: null });
  ok(ops.selectAll() && store.selection().join() === [x2.id, x3.id].join(), 'select all: every object on the current page');
  ok(ops.selectAll() && store.selection().length === 4, 'select all again: every object of the document');
  ok(ops.selectAll() && store.selection().length === 4, 'select all a third time: stays');
  store.setUI({ cur: P });
  ok(ops.selectAll() && store.selection().length === 4, 'select all with the whole page already selected extends (stays all)');
  store.setSelection([]);
  ok(ops.selectAll() && store.selection().join() === x1.id, 'select all on a page with one object');
  ok(doc() === before2, 'select all does not touch the document');
}

// ---- restyling a group (ops styleObjs) ------------------------------------------------
{
  const r1 = rect(0, 0, 10, 10, { fill: '#ff0000', stroke: 2 }), wo = ops.makeObj('whiteout', P, { x: 0, y: 0, w: 5, h: 5 });
  const ln = line(0, 0, 5, 5), im = ops.makeObj('image', P, { x: 0, y: 0, w: 5, h: 5 });
  const t1 = ops.makeObj('text', P, { x: 0, y: 0, w: 5, h: 5 }, { text: 'a', pf: { src: 0, key: 'F1', asc: 0.8 } });
  const t2 = ops.makeObj('text', 'p2', { x: 0, y: 0, w: 5, h: 5 }, { text: 'b', bold: true });
  store.resetDoc({ pages: [page, page2], objs: [r1, wo, ln, im, t1, t2], forms: {} }, 's');
  const b0 = doc(), defs = ui().defaults;
  const ids = [r1.id, wo.id, ln.id, im.id, t1.id];
  ops.styleObjs(ids, { color: '#00ff00' });
  const o1 = doc().objs;
  ok(o1[0].color === '#00ff00' && o1[2].color === '#00ff00' && o1[4].color === '#00ff00', 'colour: every member that has one');
  ok(o1[1] === wo && o1[3] === im, 'colour: whiteout and image untouched');
  ok(ui().defaults === defs, 'group restyle does not change tool defaults');
  ops.styleObjs(ids, { color: '#0000ff' });
  store.undo();
  ok(doc() === b0, 'a colour drag (same key, quick) is one undo step');
  ops.styleObjs(ids, { fill: '' });
  ok(doc().objs[0].fill === '' && doc().objs[1].fill === '#ffffff', 'no fill: rects and ellipses only, a whiteout keeps its fill');
  store.undo();
  ops.styleObjs(ids, { stroke: 0 });
  ok(doc().objs[0].stroke === 0 && doc().objs[2].stroke === 0.5 && doc().objs[1].stroke === wo.stroke, 'stroke width: clamped per type (a line keeps 0.5), whiteout untouched');
  store.undo();
  ops.styleObjs(ids, { bold: true });
  ok(doc() === b0, 'text-only properties need an all-text selection');
  ops.styleObjs([t1.id, t2.id], { bold: true, size: 20 });
  const o2 = doc().objs;
  ok(o2[4].bold && o2[4].size === 20 && o2[4].pf === undefined && o2[5].size === 20, 'all text: bold and size apply, the document font is dropped as styleObj does');
  ok(o2[5].bold, 'already bold stays');
  store.undo();
  ok(doc() === b0, 'one undo step');
  ok(ops.commonStyle(b0.objs.slice(0, 5), 'color') === '#111111' && ops.commonStyle([r1, { ...ln, color: '#123456' }], 'color') === undefined, 'commonStyle: agreeing and mixed colours');
  ok(ops.commonStyle([t1, t2], 'font') === 'Helvetica' && ops.commonStyle([t1, t2], 'bold') === undefined, 'commonStyle: agreeing and mixed');
  ok(ops.commonStyle([r1, ln], 'fill') === '#ff0000', 'commonStyle ignores members without the property');
}

// ---- align across pages ------------------------------------------------------------
{
  const x1 = rect(100, 100, 50, 50), x2 = { ...rect(200, 300, 20, 20), page: 'p2' }, x3 = { ...line(10, 10, 60, 40), page: 'p2' }, x4 = { ...rect(5, 5, 10, 10), page: 'p3' };
  const p3 = { id: 'p3', src: 0, index: 1, rot: 0, crop: null };
  store.resetDoc({ pages: [page, page2, p3], objs: [x1, x2, x3, x4], forms: {} }, 'a');
  const start = doc();
  const align = (how) => { store.setSelection([x1.id, x2.id, x3.id]); ops.alignSelection(how); return doc().objs; };
  let r = align('left');
  ok(r.slice(0, 3).every((o) => near(o.x, 10)) && r[3] === x4, 'align left across pages: every x = the smallest x selected');
  ok(r[1].page === 'p2' && near(r[1].y, 300) && nearAll(r[2].pts, [10, 10, 60, 40]), 'align across pages: pages and the other axis untouched');
  store.undo();
  ok(doc() === start, 'align across pages is one undo step');
  ok(align('top').slice(0, 3).every((o) => near(o.y, 10)), 'align top across pages');
  store.undo();
  ok(align('right').slice(0, 3).every((o) => near(o.x + o.w, 220)), 'align right across pages');
  store.undo();
  ok(align('center').slice(0, 3).every((o) => near(o.x + o.w / 2, (10 + 220) / 2)), 'align centre across pages: the centre of the joint box');
  // pages of different size: p1 is 600x800, p2 300x400. An object cannot be carried off its own page.
  const far = rect(500, 700, 50, 50), small = { ...rect(20, 30, 40, 40), page: 'p2' };
  const two = (objs, how) => {
    store.resetDoc({ pages: [page, page2], objs, forms: {} }, 'y');
    store.setSelection(objs.map((o) => o.id));
    ops.alignSelection(how);
    return doc().objs;
  };
  r = two([far, small], 'right');
  ok(near(r[1].x, 260) && near(r[0].x, 500), 'align right across pages: limited by the object\'s own page (300 wide)', String(r[1].x));
  r = two([far, small], 'bottom');
  ok(near(r[1].y, 360) && near(r[0].y, 700), 'align bottom across pages: limited by the page height');
  const off = { ...rect(-30, 10, 50, 20), page: 'p2' }, inside = rect(200, 200, 50, 50);
  r = two([off, inside], 'left');
  ok(near(r[0].x, -30) && near(r[1].x, 0), 'align across pages: an object already past the edge stays, the others stop at their page edge');
  const same = doc();
  ops.alignSelection('left');
  ok(doc() === same, 'align that moves nothing leaves the document alone');
}

// Abandoning an empty new text box (store.abandonObj, called by ObjView): no undo step, dirty flag as before
{
  const pg = { id: 'ab1', src: 0, index: 0, rot: 0, crop: null };
  const keep = { id: 'k1', type: 'rect', page: 'ab1', x: 1, y: 1, w: 5, h: 5, rot: 0 };
  store.resetDoc({ pages: [pg], objs: [keep], forms: {} }, 'abandon.pdf');
  const before = store.getState().doc;
  const fresh = { id: 'n1', type: 'text', page: 'ab1', x: 10, y: 10, w: 4, h: 14, rot: 0, text: '' };
  store.checkpoint(); store.addObj(fresh); store.updateObj('n1', { w: 6 }); // the editor measures the new box
  store.abandonObj('n1');
  ok(store.getState().doc === before && !store.canUndo() && !store.getState().ui.dirty, 'abandoned new text box: document, undo stack and clean flag as before');
  // after a real change the flag stays dirty and that change stays undoable
  store.checkpoint(); store.updateObj('k1', { x: 3 });
  const moved = store.getState().doc;
  store.checkpoint(); store.addObj(fresh); store.abandonObj('n1');
  ok(store.getState().doc === moved && store.getState().ui.dirty && store.canUndo(), 'abandoned after an edit: dirty stays, the edit stays undoable');
  store.undo();
  ok(store.getState().doc.objs.find((o) => o.id === 'k1').x === 1, 'one undo then undoes the edit, not an empty step');
  // an existing box emptied by editing is removed as an undoable step
  store.resetDoc({ pages: [pg], objs: [keep, { ...fresh, text: 'hi' }], forms: {} }, 'abandon.pdf');
  store.checkpoint(); store.updateObj('n1', { text: '' }); store.abandonObj('n1');
  ok(!store.getState().doc.objs.some((o) => o.id === 'n1') && store.canUndo(), 'an existing text box emptied: removed, and undo brings it back');
  store.undo();
  ok(store.getState().doc.objs.find((o) => o.id === 'n1')?.text === 'hi', '... with its text');
}

console.log(fail ? `${fail} FAILED, ${pass} passed` : `all passed (${pass})`);
process.exit(fail ? 1 : 0);

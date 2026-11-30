// Deskew geometry (packages/pdf-editor/src/geom.ts, src/pdf.ts, src/ops.ts) in Node:  node scripts/test-geom.mjs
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

const { PDFDocument, degrees } = await import('pdf-lib');
const pdf = await import('../packages/pdf-editor/src/pdf.ts');
const store = await import('../packages/pdf-editor/src/store.ts');
const ops = await import('../packages/pdf-editor/src/ops.ts');
const g = await import('../packages/pdf-editor/src/geom.ts');

let pass = 0, fail = 0;
const ok = (c, msg) => { if (c) pass++; else { fail++; console.log('FAIL', msg); } };
const near = (a, b, e = 1e-6) => Math.abs(a - b) <= e;
const nearAll = (a, b, e = 1e-6) => a.length === b.length && a.every((v, i) => near(v, b[i], e));

// fixture: 4 pages with /Rotate 0, 90, 180, 270 and a MediaBox that does not start at the origin
const d = await PDFDocument.create();
for (const r of [0, 90, 180, 270]) { const p = d.addPage([400, 600]); p.setMediaBox(30, 50, 400, 600); p.setRotation(degrees(r)); }
const pdfjs = pdf.pdfjs;
async function addSource(bytes, name) {
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const p = await doc.getPage(i); const vp = p.getViewport({ scale: 1 });
    pages.push({ w: vp.width, h: vp.height, rotate: p.rotate });
  }
  pdf.sources.push({ name, bytes, pdf: doc, pages });
  return pdf.sources.length - 1;
}
const src = await addSource(await d.save(), 'geom.pdf');
const base = ops.pagesOfSource(src);

// rotAbout: clockwise in y-down, fixes its centre
ok(nearAll(g.apply(g.rotAbout(90, 0, 0), 1, 0), [0, 1]), 'rotAbout 90 maps +x to +y (clockwise, y down)');
ok(nearAll(g.apply(g.rotAbout(17, 40, 70), 40, 70), [40, 70]), 'rotAbout fixes the centre');
ok(nearAll(g.mul(g.rotAbout(12, 5, 9), g.invert(g.rotAbout(12, 5, 9))), [1, 0, 0, 1, 0, 0]), 'invert');

for (const [i, b] of base.entries()) for (const rot of [0, 90, 180, 270]) for (const crop of [null, { x: 40, y: 60, w: 200, h: 150 }]) {
  const tag = `/Rotate ${i * 90} rot ${rot} crop ${!!crop}`;
  const page = await pdf.getPage(b);
  const rec0 = { ...b, rot, crop }, rec = { ...rec0, skew: 3 };
  const f = pdf.fullSize(rec);
  ok(nearAll(pdf.pageMatrix(page, rec0, 1.5), pdf.makeViewport(page, rec0, 1.5).transform), tag + ': pageMatrix == viewport.transform at skew 0');
  ok(pdf.skewTransform(rec0, 1) === null, tag + ': no transform at skew 0');
  ok(nearAll(pdf.userSkew(page, rec0), [1, 0, 0, 1, 0, 0]), tag + ': userSkew identity at skew 0');
  // the centre of the full page is fixed, in display and in user space
  const M0 = pdf.pageMatrix(page, rec0, 2), M = pdf.pageMatrix(page, rec, 2);
  const [x1, y1, x2, y2] = page.view, uc = [(x1 + x2) / 2, (y1 + y2) / 2];
  const cDisp = [(f.w / 2 - (crop?.x ?? 0)) * 2, (f.h / 2 - (crop?.y ?? 0)) * 2];
  ok(nearAll(g.apply(M0, ...uc), cDisp), tag + ': page centre maps to display centre');
  ok(nearAll(g.apply(M, ...uc), cDisp), tag + ': skew keeps the centre');
  const U = pdf.userSkew(page, rec);
  ok(nearAll(g.apply(U, ...uc), uc), tag + ': userSkew fixes the user-space centre');
  ok(near(U[0] * U[3] - U[1] * U[2], 1) && near(Math.hypot(U[0], U[1]), 1), tag + ': userSkew is a rotation');
  // export and view agree: showing U-transformed content with the plain viewport == pageMatrix
  for (const pt of [[35, 60], [300, 500], [123, 456]]) {
    ok(nearAll(g.apply(M0, ...g.apply(U, ...pt)), g.apply(M, ...pt), 1e-6), tag + ': viewport(U p) == pageMatrix(p)');
  }
  // direction: a point right of the centre moves DOWN on screen for a positive (clockwise) skew
  const right = g.apply(g.invert(M0), cDisp[0] + 100, cDisp[1]);
  ok(g.apply(M, ...right)[1] > cDisp[1] + 1, tag + ': positive skew is clockwise on screen');
}

// skewPages: objects follow the paper; round trip; undo; rotate commutes
const mk = (page) => [
  ops.makeObj('rect', page, { x: 50, y: 80, w: 60, h: 40 }),
  { ...ops.makeObj('line', page, { x: 100, y: 100, w: 120, h: 30 }), pts: [100, 100, 220, 130] },
  ops.makeObj('text', page, { x: 10, y: 400, w: 90, h: 20 }, { text: 'abc', rot: 90 }),
];
for (const crop of [null, { x: 100, y: 150, w: 200, h: 300 }]) {
  const tag = `skewPages crop ${!!crop}: `;
  const rec = { ...base[0], id: store.uid(), crop };
  const page = await pdf.getPage(rec);
  store.resetDoc({ pages: [rec], objs: mk(rec.id), forms: {} }, 't');
  const before = store.getState().doc;
  // where each object's centre is on the PAPER (user space) before
  const paper = (doc) => { const r = doc.pages[0], inv = g.invert(pdf.pageMatrix(page, r, 1)); return doc.objs.map((o) => g.apply(inv, o.x + o.w / 2, o.y + o.h / 2)); };
  const p0 = paper(before);
  ops.skewPage(rec.id, 4.2);
  const mid = store.getState().doc;
  ok(mid.pages[0].skew === 4.2, tag + 'skew stored');
  ok(paper(mid).every((p, i) => nearAll(p, p0[i], 1e-6)), tag + 'object centres stay on the same paper point');
  ok(mid.objs.every((o, i) => o.pts || (near(o.w, before.objs[i].w) && near(o.h, before.objs[i].h) && o.rot === before.objs[i].rot)), tag + 'box objects keep size and rot');
  const L0 = before.objs[1].pts, L1 = mid.objs[1].pts;
  ok(near(Math.hypot(L0[2] - L0[0], L0[3] - L0[1]), Math.hypot(L1[2] - L1[0], L1[3] - L1[1])), tag + 'line keeps its length');
  ok(near((Math.atan2(L1[3] - L1[1], L1[2] - L1[0]) - Math.atan2(L0[3] - L0[1], L0[2] - L0[0])) * 180 / Math.PI, 4.2, 1e-6), tag + 'line turns by the angle');
  if (crop) ok(near(mid.pages[0].crop.w, crop.w) && near(mid.pages[0].crop.h, crop.h), tag + 'crop keeps its size');
  ok(store.getState().ui.hits.length === 0, tag + 'hits cleared');
  ops.skewPage(rec.id, 0);
  const back = store.getState().doc;
  ok(back.objs.every((o, i) => near(o.x, before.objs[i].x) && near(o.y, before.objs[i].y)), tag + 'round trip restores objects');
  ok(!crop || (near(back.pages[0].crop.x, crop.x) && near(back.pages[0].crop.y, crop.y)), tag + 'round trip restores crop');
  store.undo(); store.undo();
  ok(store.getState().doc === before, tag + 'two undo steps restore the document');
  ops.skewPage(rec.id, 0);
  ok(store.getState().doc === before, tag + 'no-op change makes no undo step');
  // skew then rotate == rotate then skew
  ops.skewPage(rec.id, 3); ops.rotatePage(rec.id, 1);
  const a = store.getState().doc;
  store.resetDoc(before, 't'); ops.rotatePage(rec.id, 1); ops.skewPage(rec.id, 3);
  const b = store.getState().doc;
  ok(a.objs.every((o, i) => near(o.x, b.objs[i].x, 1e-6) && near(o.y, b.objs[i].y, 1e-6)) && JSON.stringify(a.pages[0].crop && Object.values(a.pages[0].crop).map((v) => +v.toFixed(6))) === JSON.stringify(b.pages[0].crop && Object.values(b.pages[0].crop).map((v) => +v.toFixed(6))), tag + 'skew and rotate commute');
  ok(paper(a).every((p, i) => nearAll(p, p0[i], 1e-6)), tag + 'still on the same paper point after rotate');
}
// clamp and rounding
{
  const rec = { ...base[0], id: store.uid() };
  store.resetDoc({ pages: [rec], objs: [], forms: {} }, 't');
  ops.skewPage(rec.id, 99); ok(store.getState().doc.pages[0].skew === 45, 'clamped to 45');
  ops.skewPage(rec.id, 1.23456); ok(store.getState().doc.pages[0].skew === 1.23, 'rounded to 0.01');
}

// ---- grown pages (PageRec.grow): the page box becomes the bounding box of the turned page, content centred
for (const [i, b] of base.entries()) for (const rot of [0, 90, 180, 270]) for (const skew of [6, -11]) {
  const tag = `grow /Rotate ${i * 90} rot ${rot} skew ${skew}`;
  const page = await pdf.getPage(b);
  const flat = { ...b, rot, crop: null, skew }, rec = { ...flat, grow: true };
  const bs = pdf.baseSize(rec), gm = pdf.growOf(rec), f = pdf.fullSize(rec), r = Math.abs(skew) * Math.PI / 180;
  ok(near(f.w, bs.w * Math.cos(r) + bs.h * Math.sin(r)) && near(f.h, bs.w * Math.sin(r) + bs.h * Math.cos(r)), tag + ': full size = bounding box of the turned page');
  ok(near(gm.x, (f.w - bs.w) / 2) && near(gm.y, (f.h - bs.h) / 2), tag + ': margins centre the source page');
  ok(pdf.growOf({ ...rec, skew: 0 }).x === 0 && pdf.growOf(flat).x === 0, tag + ': no margin without skew or without grow');
  ok(nearAll(pdf.userSkew(page, rec), pdf.userSkew(page, flat)), tag + ': userSkew does not depend on growth');
  const M = pdf.pageMatrix(page, rec, 1), Mf = pdf.pageMatrix(page, flat, 1);
  // every point maps to the clipped page's display point shifted by the margin
  for (const pt of [[35, 60], [300, 500], [123, 456]]) {
    const [x, y] = g.apply(Mf, ...pt);
    ok(nearAll(g.apply(M, ...pt), [x + gm.x, y + gm.y]), tag + ': grown = clipped + margin');
  }
  // the turned source page's corners all lie inside the grown page and touch its edges: nothing clipped, no slack
  const [x1, y1, x2, y2] = page.view;
  const cs = [[x1, y1], [x2, y1], [x1, y2], [x2, y2]].map((p) => g.apply(M, ...p));
  const xs = cs.map((c) => c[0]), ys = cs.map((c) => c[1]);
  ok(near(Math.min(...xs), 0, 1e-6) && near(Math.max(...xs), f.w, 1e-6) && near(Math.min(...ys), 0, 1e-6) && near(Math.max(...ys), f.h, 1e-6), tag + ': turned page fills the grown box exactly');
  // export and view agree on the grown page too
  const M0 = pdf.makeViewport(page, rec, 1).transform, U = pdf.userSkew(page, rec);
  for (const pt of [[35, 60], [300, 500]]) ok(nearAll(g.apply(M0, ...g.apply(U, ...pt)), g.apply(M, ...pt)), tag + ': viewport(U p) == pageMatrix(p)');
}
// skewPages with grow: objects stay on the same paper point through grow, crop, rotate, un-grow
for (const crop of [null, { x: 100, y: 150, w: 200, h: 300 }]) {
  const tag = `skewPages grow crop ${!!crop}: `;
  const rec = { ...base[1], id: store.uid(), crop };
  const page = await pdf.getPage(rec);
  store.resetDoc({ pages: [rec], objs: mk(rec.id), forms: {} }, 't');
  const before = store.getState().doc;
  const paper = (doc) => { const r = doc.pages[0], inv = g.invert(pdf.pageMatrix(page, r, 1)); return doc.objs.map((o) => g.apply(inv, o.x + o.w / 2, o.y + o.h / 2)); };
  const p0 = paper(before);
  ops.skewPage(rec.id, 5, true);
  const mid = store.getState().doc, pr = mid.pages[0];
  ok(pr.grow === true && pr.skew === 5, tag + 'grow stored');
  ok(paper(mid).every((p, i) => nearAll(p, p0[i], 1e-6)), tag + 'objects on the same paper point after growing');
  if (!crop) ok(near(pdf.viewSize(pr).w, pdf.fullSize(pr).w) && pdf.viewSize(pr).w > pdf.baseSize(pr).w, tag + 'visible page grew');
  else ok(near(pr.crop.w, crop.w) && near(pr.crop.h, crop.h), tag + 'crop keeps its size');
  ok(store.getState().doc.objs.every((o, i) => o.pts || near(o.w, before.objs[i].w)), tag + 'objects keep their size');
  // grow only (same angle): one step, objects shift by the margin
  ops.skewPage(rec.id, 5, false);
  const clipped = store.getState().doc;
  ok(!('grow' in clipped.pages[0]), tag + 'grow dropped when clipping again');
  ok(paper(clipped).every((p, i) => nearAll(p, p0[i], 1e-6)), tag + 'objects on the same paper point after un-growing');
  store.undo();
  ok(store.getState().doc === mid, tag + 'undo restores the grown page');
  // a grown page then cropped, then rotated, then turned further: still on the paper
  if (!crop) {
    ops.cropPage(rec.id, { x: 20, y: 30, w: 300, h: 400 });
    ok(paper(store.getState().doc).every((p, i) => nearAll(p, p0[i], 1e-6)), tag + 'grown then cropped: same paper point');
  }
  ops.rotatePage(rec.id, 1);
  ok(paper(store.getState().doc).every((p, i) => nearAll(p, p0[i], 1e-6)), tag + 'then rotated: same paper point');
  const rr = store.getState().doc.pages[0];
  ok(near(pdf.fullSize(rr).w, pdf.fullSize(pr).h) && near(pdf.fullSize(rr).h, pdf.fullSize(pr).w), tag + 'rotated: grown size turns with the page');
  ops.skewPage(rec.id, -3);
  ok(store.getState().doc.pages[0].grow === true, tag + 'undefined grow keeps the page grown');
  ok(paper(store.getState().doc).every((p, i) => nearAll(p, p0[i], 1e-6)), tag + 'then turned to -3: same paper point');
  ops.skewPage(rec.id, 0);
  const z = store.getState().doc.pages[0];
  ok(!('grow' in z) && near(pdf.fullSize(z).w, pdf.baseSize(z).w), tag + 'skew 0: grow dropped, page back to source size');
  ok(paper(store.getState().doc).every((p, i) => nearAll(p, p0[i], 1e-6)), tag + 'back to 0: same paper point');
}
// one angle for all pages: each page's own skew plus the change shown on the current page
{
  const recs = base.map((b, i) => ({ ...b, id: store.uid(), skew: [0, 2, -1, 0][i] }));
  store.resetDoc({ pages: recs, objs: [], forms: {} }, 't');
  const act = await import('../packages/pdf-editor/src/actions.ts').catch((e) => { console.log('actions.ts:', e.message); return null; });
  if (act) {
    const r = act.deskewAngleAll(recs[1].id, 5, false); // page 2 shows 5 (applied 2): every page turns by 3
    const sk = store.getState().doc.pages.map((p) => p.skew ?? 0);
    ok(nearAll(sk, [3, 5, 2, 3]) && r.changed === 4 && near(r.delta, 3), 'apply angle to all: added to each page', JSON.stringify(sk));
    store.undo();
    ok(store.getState().doc.pages.every((p, i) => (p.skew ?? 0) === recs[i].skew), 'apply angle to all: one undo step');
    const c = act.deskewAngleAll(recs[0].id, 44.5, true);
    ok(JSON.stringify(c.capped) === '[2]' && store.getState().doc.pages[1].skew === 45 && store.getState().doc.pages.every((p) => p.grow), 'apply angle to all: capped at 45, grown', JSON.stringify(c));
  } else ok(true, 'actions.ts not loadable in Node: skipped');
}
// the draw-a-line gesture
{
  const t = (dx, dy) => ops.drawnTilt(dx, dy);
  ok(near(t(100, 0).tilt, 0) && !t(100, 0).vertical, 'drawn: level line');
  ok(near(t(-100, 0).tilt, 0), 'drawn: level line drawn right to left');
  ok(near(t(100, 100 * Math.tan(3 * Math.PI / 180)).tilt, 3) && near(t(-100, -100 * Math.tan(3 * Math.PI / 180)).tilt, 3), 'drawn: 3° clockwise either way');
  ok(near(t(100, -100 * Math.tan(2 * Math.PI / 180)).tilt, -2), 'drawn: 2° anticlockwise');
  ok(near(t(0, 100).tilt, 0) && t(0, 100).vertical && near(t(0, -100).tilt, 0), 'drawn: upright line');
  ok(near(t(-100 * Math.tan(4 * Math.PI / 180), 100).tilt, 4) && t(-10, 100).vertical, 'drawn: upright line turned 4° clockwise');
  ok(near(t(100 * Math.tan(4 * Math.PI / 180), 100).tilt, -4), 'drawn: upright line turned 4° anticlockwise');
  // composing with the preview: content shown at skew a with a residual tilt t is straight at a - t
  const rec = { ...base[0], rot: 0, crop: null };
  const page = await pdf.getPage(rec);
  const M = (a) => pdf.pageMatrix(page, { ...rec, skew: a }, 1);
  // a "text line" in user space tilted by -7° on screen when unskewed; shown at 2°, its tilt is -5°
  const p1 = g.apply(g.invert(M(0)), 100, 300), p2 = g.apply(g.invert(M(0)), 100 + 300 * Math.cos(-7 * Math.PI / 180), 300 + 300 * Math.sin(-7 * Math.PI / 180));
  const s1 = g.apply(M(2), ...p1), s2 = g.apply(M(2), ...p2), d = ops.drawnTilt(s2[0] - s1[0], s2[1] - s1[1]);
  ok(near(d.tilt, -5, 1e-6), 'drawn on a previewed page: tilt relative to what is shown');
  const fix = 2 - d.tilt, q1 = g.apply(M(fix), ...p1), q2 = g.apply(M(fix), ...p2);
  ok(near(q1[1], q2[1], 1e-6), 'drawn on a previewed page: the composed angle makes the line level');
}
console.log(fail ? `${fail} FAILED, ${pass} passed` : `all passed (${pass})`);
process.exit(fail ? 1 : 0);

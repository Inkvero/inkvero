// Checks of packages/pdf-editor/src/annots.ts (the annotations a source PDF already contains) in Node:  node scripts/test-annots.mjs
// Loads the real packages/pdf-editor/src/*.ts modules (Node type stripping) with the resolve hook of test-export.mjs. The fixture
// (scripts/annots-fixture.mjs) has one of each convertible kind, a stamp, a note with a popup and a reply, a form
// field, on a normal, a rotated (/Rotate 90) and a cropped (/CropBox) page.
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pdfAssets = path.join(root, 'node_modules/pdfjs-dist') + '/';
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
  load(url, ctx, next) {
    const r = next(url, ctx);
    if (url.endsWith('/src/host.ts')) return { ...r, source: String(r.source).replace('resolveAssets();', `resolveAssets(${JSON.stringify({ pdfjs: pdfAssets, pdfjsWorker: legacyWorker })});`) };
    return r;
  },
});
// pdf.js warns about canvas-less FreeText appearances and font data in Node: not what is tested here
for (const k of ['log', 'warn']) {
  const f = console[k];
  console[k] = (...a) => { if (typeof a[0] === 'string' && a[0].startsWith('Warning:')) return; f(...a); };
}

const { PDFDocument, PDFName, PDFDict, PDFRef } = await import('pdf-lib');
const pdf = await import('../packages/pdf-editor/src/pdf.ts');
const store = await import('../packages/pdf-editor/src/store.ts');
const A = await import('../packages/pdf-editor/src/annots.ts');
const { buildPdf } = await import('../packages/pdf-editor/src/export.ts');
const { remapSources, usedSources } = await import('../packages/pdf-editor/src/autosave.ts');
const { apply, rotAbout } = await import('../packages/pdf-editor/src/geom.ts');
const { NOTE_SIZE } = await import('../packages/pdf-editor/src/types.ts');
const { buildFixture } = await import('./annots-fixture.mjs');
const pdfjs = await import(legacy);

let failures = 0, passes = 0;
const ok = (cond, msg, extra = '') => {
  if (cond) passes++; else failures++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}${extra ? '  ' + extra : ''}`);
};
const near = (a, b, eps = 0.01) => Math.abs(a - b) <= eps;
const nearAll = (a, b, eps = 0.01) => !!a && a.length === b.length && a.every((v, i) => near(v, b[i], eps));
const nearBox = (r, b, eps = 0.01) => !!r && near(r.x, b.x, eps) && near(r.y, b.y, eps) && near(r.w, b.w, eps) && near(r.h, b.h, eps);
const fmt = (r) => r ? JSON.stringify({ x: +r.x.toFixed(2), y: +r.y.toFixed(2), w: +r.w.toFixed(2), h: +r.h.toFixed(2) }) : String(r);

async function addSource(bytes, name) {
  const doc = await pdfjs.getDocument({ data: bytes.slice(), standardFontDataUrl: pdfAssets + 'standard_fonts/' }).promise;
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const p = await doc.getPage(i); const vp = p.getViewport({ scale: 1 });
    pages.push({ w: vp.width, h: vp.height, rotate: p.rotate });
  }
  pdf.sources.push({ name, bytes, pdf: doc, pages });
  return pdf.sources.length - 1;
}

const { bytes, ids } = await buildFixture();
const S = await addSource(bytes, 'annots.pdf');
const P0 = { id: 'p0', src: S, index: 0, rot: 0, crop: null };
const P1 = { id: 'p1', src: S, index: 1, rot: 0, crop: null };
const P2 = { id: 'p2', src: S, index: 2, rot: 0, crop: null };
const key = (rec, name) => A.annotKey(rec.id, ids[name]);
store.resetDoc({ pages: [P0, P1, P2], objs: [], forms: {} }, 'annots.pdf');

// ---- listing and placement ---------------------------------------------------------------------------
const l0 = await A.pageAnnots(P0);
const by = (list, name) => list.find((a) => a.id === ids[name]);
ok(l0.length === 15, 'page 0 lists its 15 annotations (no widget, no popup)', `got ${l0.length}: ${l0.map((a) => a.subtype).join(',')}`);
ok(!l0.some((a) => a.subtype === 'Widget' || a.subtype === 'Popup'), 'widgets and popups are left out');
ok(nearBox(by(l0, 'hl').box, { x: 100, y: 152, w: 200, h: 40 }), 'highlight box, normal page', fmt(by(l0, 'hl').box));
ok(by(l0, 'hl').contents === 'Highlighted note' && by(l0, 'hl').author === 'Alice', 'comment text and author');
ok(by(l0, 'hl').color === '#ffff00', 'colour as #rrggbb');
ok(by(l0, 'note').popup === ids.pop && by(l0, 'reply').replyTo === ids.note, 'popup and reply links');
ok(by(l0, 'sq').stroke === 3, 'border width');
ok(by(l0, 'url').url === 'https://example.com/a' && by(l0, 'dest').destPage === 2, 'link URL and destination page');
ok(nearAll(by(l0, 'ar').line, [300, 392, 400, 332]) && by(l0, 'ar').ends[1] === 'OpenArrow', 'line coordinates and endings');
ok(by(l0, 'ink').ink.length === 2 && nearAll(by(l0, 'ink').ink[0], [60, 532, 100, 492, 140, 532]), 'ink paths');
ok(by(l0, 'ft').fontSize === 14 && by(l0, 'ft').textColor === '#0000ff' && by(l0, 'ft').font === 'Helvetica', 'free text font');

const l1 = await A.pageAnnots(P1);
// /Rotate 90 (612x792 shown 792 wide): x' = y, y' = x
ok(nearBox(by(l1, 'r_sq').box, { x: 100, y: 100, w: 50, h: 100 }), 'square box, rotated page', fmt(by(l1, 'r_sq').box));
ok(nearAll(by(l1, 'r_ln').line, [300, 100, 400, 200]), 'line, rotated page', JSON.stringify(by(l1, 'r_ln').line));
ok(nearAll(by(l1, 'r_hl').quads[0], [620, 100, 620, 300, 600, 100, 600, 300]), 'quad points, rotated page', JSON.stringify(by(l1, 'r_hl').quads[0]));
const l2 = await A.pageAnnots(P2);
// /CropBox [100 100 500 700]
ok(nearBox(by(l2, 'c_sq').box, { x: 50, y: 500, w: 100, h: 50 }), 'square box, cropped page', fmt(by(l2, 'c_sq').box));
ok(nearAll(by(l2, 'c_ink').ink[0], [50, 400, 150, 350]), 'ink, cropped page');

// user rotation + crop + skew on page 0
const R = { id: 'pr', src: S, index: 0, rot: 90, crop: { x: 10, y: 20, w: 700, h: 500 } };
const lr = await A.pageAnnots(R);
ok(nearBox(by(lr, 'hl').box, { x: 590, y: 80, w: 40, h: 200 }), 'highlight box, user rotation 90 + crop', fmt(by(lr, 'hl').box));
const K = { id: 'pk', src: S, index: 0, rot: 0, crop: null, skew: 5 };
const lk = await A.pageAnnots(K);
{
  const k = rotAbout(5, 306, 396), [cx, cy] = apply(k, 200, 172);
  ok(nearBox(by(lk, 'hl').box, { x: cx - 100, y: cy - 20, w: 200, h: 40 }), 'highlight box, deskewed page: upright, centre moved (as widgetRect)', fmt(by(lk, 'hl').box));
  const [x1, y1] = apply(k, 300, 392), [x2, y2] = apply(k, 400, 332);
  ok(nearAll(by(lk, 'ar').line, [x1, y1, x2, y2]), 'line on a deskewed page turns with the content');
}
ok(A.annotAt(l0, undefined, 150, 160)?.id === ids.hl, 'annotAt finds the highlight');
ok(A.annotAt(l0, { [key(P0, 'hl')]: { deleted: true } }, 150, 160) === null, 'annotAt skips a deleted one');
ok(A.annotAt(l0, { [key(P0, 'note')]: { deleted: true } }, 510, 85) === null, 'annotAt skips the reply of a deleted note');
ok(A.annotAt(l0, undefined, 10, 10) === null, 'annotAt: nothing on empty page');

// ---- conversion ---------------------------------------------------------------------------------------
const pageNum = (i) => A.pageNumIn([P0, P1, P2], S, i);
const conv = (a, opts = {}) => A.annotToObjs(a, 'p0', { pageNum, ...opts });
{
  const o = conv(by(l0, 'hl'));
  ok(o.length === 2 && o.every((x) => x.type === 'highlight' && x.color === '#ffff00'), 'highlight: one object per quad, its colour');
  ok(nearBox(o[0], { x: 100, y: 152, w: 200, h: 15 }) && nearBox(o[1], { x: 100, y: 172, w: 100, h: 20 }), 'highlight boxes', fmt(o[0]) + fmt(o[1]));
  const u = conv(by(l0, 'ul'))[0], s = conv(by(l0, 'so'))[0];
  ok(u.type === 'underline' && u.color === '#0000ff' && u.stroke === 1 && nearBox(u, { x: 100, y: 212, w: 150, h: 20 }), 'underline');
  ok(s.type === 'strike' && s.color === '#ff0000' && nearBox(s, { x: 300, y: 212, w: 100, h: 20 }), 'strikeout');
  const r = conv(by(l0, 'sq'), { extras: { fill: '#ffff80' } })[0];
  ok(r.type === 'rect' && r.color === '#008000' && r.stroke === 3 && r.fill === '#ffff80' && nearBox(r, { x: 50, y: 332, w: 100, h: 60 }), 'square -> rect with stroke, colour, fill', JSON.stringify(r));
  const e = conv(by(l0, 'ci'))[0];
  ok(e.type === 'ellipse' && e.color === '#0000ff' && e.stroke === 2 && e.fill === '' && nearBox(e, { x: 200, y: 332, w: 80, h: 60 }), 'circle -> ellipse');
  const a1 = conv(by(l0, 'ar'))[0], a2 = conv(by(l0, 'ar2'))[0], ln = conv(by(l0, 'ln'))[0];
  ok(a1.type === 'arrow' && nearAll(a1.pts, [300, 392, 400, 332]) && a1.stroke === 2 && a1.color === '#ff0000', 'line with end arrow -> arrow');
  ok(a2.type === 'arrow' && nearAll(a2.pts, [400, 432, 300, 492]), 'line with start arrow -> arrow pointing the other way');
  ok(ln.type === 'line' && nearAll(ln.pts, [450, 392, 550, 332]) && ln.stroke === 1 && ln.color === '#000000', 'plain line -> line');
  ok(nearBox(a1, { x: 300, y: 332, w: 100, h: 60 }), 'arrow bbox derived from pts');
  const f = conv(by(l0, 'ink'));
  ok(f.length === 2 && f.every((x) => x.type === 'freehand' && x.stroke === 3 && x.color === '#800080') && nearAll(f[1].pts, [150, 452, 190, 492]), 'ink -> one freehand per path');
  const t = conv(by(l0, 'ft'))[0];
  ok(t.type === 'text' && t.text === 'Free text\nsecond line' && t.size === 14 && t.color === '#0000ff' && t.font === 'Helvetica' && t.rot === 0 && nearBox(t, { x: 300, y: 542, w: 200, h: 50 }), 'free text -> text', JSON.stringify(t));
  const n = conv(by(l0, 'note'), { replies: [by(l0, 'reply')] })[0];
  const nb = by(l0, 'note').box;
  ok(n.type === 'note' && n.color === '#ffcc00' && n.text === 'Sticky comment\n\nCarol: A reply' && n.w === NOTE_SIZE
    && near(n.x + n.w / 2, nb.x + nb.w / 2) && near(n.y + n.h / 2, nb.y + nb.h / 2), 'sticky note -> note, replies taken along', JSON.stringify(n.text));
  const lu = conv(by(l0, 'url'))[0], ld = conv(by(l0, 'dest'))[0];
  ok(lu.type === 'link' && lu.text === 'https://example.com/a' && nearBox(lu, { x: 50, y: 622, w: 100, h: 20 }), 'URL link -> link');
  ok(ld.type === 'link' && ld.text === '3', 'page link -> link to its page number in the document');
  ok(A.convertKind(by(l0, 'dest'), (i) => A.pageNumIn([P0, P1], S, i)) === null, 'page link to a page not in the document: delete only');
  ok(A.convertKind(by(l0, 'stamp')) === null && conv(by(l0, 'stamp')).length === 0, 'stamp: delete only');
  const rl = A.annotToObjs(by(l1, 'r_ln'), 'p1')[0];
  ok(rl.type === 'arrow' && nearAll(rl.pts, [300, 100, 400, 200]) && rl.stroke === 4, 'line on rotated page -> arrow in display space');
  const rn = A.annotToObjs(by(l1, 'r_note'), 'p1')[0];
  ok(rn.type === 'note' && rn.text === 'Rotated note' && rn.color === '#0000ff', 'note on rotated page');
  const ids2 = new Set([...conv(by(l0, 'hl')), ...conv(by(l0, 'hl'))].map((x) => x.id));
  ok(ids2.size === 4, 'fresh object ids');
}

// ---- pdf.js hides deleted annotations --------------------------------------------------------------------
async function drawnIds(rec, mode = pdfjs.AnnotationMode.ENABLE_FORMS) {
  await A.prepareRender(rec);
  const page = await pdf.getPage(rec);
  const ol = await A.renderWith(rec, page, () => page.getOperatorList({ annotationMode: mode }));
  const out = [];
  ol.fnArray.forEach((fn, i) => { if (fn === pdfjs.OPS.beginAnnotation) out.push(ol.argsArray[i][0]); });
  return out;
}
const before = await drawnIds(P0);
const all0Count = (await (await pdf.getPage(P0)).getOperatorList()).fnArray.filter((f) => f === pdfjs.OPS.beginAnnotation).length;
ok(before.includes(ids.hl) && before.includes(ids.note) && before.includes(ids.reply) && before.includes(ids.stamp), 'pdf.js draws them all at first', before.join(','));
A.deleteAnnot(key(P0, 'hl'));
A.deleteAnnot(key(P0, 'note'));
ok(store.getState().doc.annots?.[key(P0, 'hl')]?.deleted === true, 'deleteAnnot marks the key');
const after = await drawnIds(P0);
ok(!after.includes(ids.hl) && !after.includes(ids.note) && !after.includes(ids.reply), 'deleted ones (and the reply) are not drawn', after.join(','));
ok(after.length === before.length - 3 && after.includes(ids.stamp) && after.includes(ids.ink), 'the others still are');
const thumbs = await drawnIds(P0, pdfjs.AnnotationMode.ENABLE);
ok(!thumbs.includes(ids.hl) && thumbs.includes(ids.stamp), 'also in the thumbnails\' annotation mode');
ok((await drawnIds(P1)).includes(ids.r_sq), 'other pages are untouched');
ok(A.annotSig(store.getState().doc.annots, 'p0') === [key(P0, 'hl'), key(P0, 'note')].sort().join(','), 'per-page signature for re-render');
ok(A.annotSig(store.getState().doc.annots, 'p1') === '', 'empty signature on another page');
store.undo();
const undone = await drawnIds(P0);
ok(!store.getState().doc.annots?.[key(P0, 'note')] && store.getState().doc.annots?.[key(P0, 'hl')] && undone.includes(ids.note) && !undone.includes(ids.hl), 'undo brings back the last one');
store.undo();
ok(!Object.keys(store.getState().doc.annots ?? {}).length && (await drawnIds(P0)).length === before.length, 'undo again: everything drawn');
store.redo();
ok(!(await drawnIds(P0)).includes(ids.hl), 'redo hides it again');
store.undo();

// ---- UI state -----------------------------------------------------------------------------------------
{
  const a = await A.selectAnnotAt(P0, 150, 160);
  ok(a?.id === ids.hl && store.getState().ui.annot === key(P0, 'hl') && store.getState().ui.sel === null, 'a click selects the annotation');
  store.setUI({ sel: 'x' });
  ok(store.getState().ui.annot === null, 'selecting an object clears it');
  await A.selectAnnotAt(P0, 150, 160);
  store.setUI({ tool: 'rect' });
  ok(store.getState().ui.annot === null, 'changing the tool clears it');
  store.setUI({ tool: 'select' });
  await A.selectAnnotAt(P0, 150, 160);
  store.setUI({ zoom: 2 });
  ok(store.getState().ui.annot === key(P0, 'hl'), 'other UI changes keep it');
  store.setDoc((d) => ({ ...d, objs: [...d.objs] }));
  ok(store.getState().ui.annot === key(P0, 'hl'), 'document changes that keep the pages keep it');
  store.setDoc((d) => ({ ...d, pages: [...d.pages] }));
  ok(store.getState().ui.annot === null, 'a change of the page set clears it');
  await A.selectAnnotAt(P0, 150, 160);
  await A.selectAnnotAt(P0, 10, 10);
  ok(store.getState().ui.annot === null, 'a click on empty page clears it');
  await A.selectAnnotAt(P0, 150, 160);
  ok(A.deleteSelectedAnnot() && store.getState().doc.annots[key(P0, 'hl')]?.deleted && store.getState().ui.annot === null, 'Delete key deletes the selected one and deselects');
  store.undo();
  ok(store.getState().ui.annot === null && !store.getState().doc.annots?.[key(P0, 'hl')], 'undo of the delete');
}

// ---- convertAnnot (the action) -------------------------------------------------------------------------
{
  const n0 = store.getState().doc.objs.length;
  const made = await A.convertAnnot(P0, key(P0, 'sq'));
  const st = store.getState();
  const r = st.doc.objs.find((o) => o.id === made[0]);
  ok(made.length === 1 && r?.type === 'rect' && r.fill === '#ffff80' && r.page === 'p0', 'convertAnnot reads the fill (/IC) from the file', JSON.stringify(r));
  ok(st.doc.annots[key(P0, 'sq')]?.deleted && st.ui.sel === made[0], 'the source annotation is deleted and the new object selected');
  ok(!(await drawnIds(P0)).includes(ids.sq), 'and no longer drawn by pdf.js');
  store.undo();
  ok(store.getState().doc.objs.length === n0 && !store.getState().doc.annots?.[key(P0, 'sq')], 'one undo step takes both back');
  const hl = await A.convertAnnot(P0, key(P0, 'hl'));
  ok(hl.length === 2 && store.getState().ui.sels.length === 2, 'two quads: two objects, both selected');
  store.undo();
  ok((await A.convertAnnot(P0, key(P0, 'stamp'))).length === 0 && !store.getState().doc.annots?.[key(P0, 'stamp')], 'a stamp is not converted');
  // /RD: the drawn square sits inside /Rect
  const d = await PDFDocument.load(bytes);
  const sqDict = d.context.lookup(PDFRef.of(Number(ids.sq.slice(0, -1)), 0));
  sqDict.set(PDFName.of('RD'), d.context.obj([5, 5, 5, 5]));
  const S2 = await addSource(await d.save(), 'rd.pdf');
  const Q = { id: 'q0', src: S2, index: 0, rot: 0, crop: null };
  store.resetDoc({ pages: [Q], objs: [], forms: {} }, 'rd.pdf');
  const m = await A.convertAnnot(Q, A.annotKey('q0', ids.sq));
  const q = store.getState().doc.objs.find((o) => o.id === m[0]);
  ok(nearBox(q, { x: 55, y: 337, w: 90, h: 50 }), 'a square with /RD: the rect is the drawn one', fmt(q));
}

// ---- export ------------------------------------------------------------------------------------------
async function annotsOf(out) {
  const doc = await pdfjs.getDocument({ data: out.slice() }).promise;
  const r = [];
  for (let i = 1; i <= doc.numPages; i++) r.push(await (await doc.getPage(i)).getAnnotations());
  return r;
}
const libSrc = await PDFDocument.load(bytes);
const srcDict = (name) => libSrc.context.lookup(PDFRef.of(Number(ids[name].slice(0, -1)), 0));
const dictStr = (d) => { const c = d.clone(); return c.toString(); };
{
  store.resetDoc({ pages: [P0, P1, P2], objs: [], forms: {} }, 'annots.pdf');
  store.checkpoint();
  store.setDoc((d) => ({ ...d, annots: { [key(P0, 'note')]: { deleted: true }, [key(P0, 'hl')]: { deleted: true }, [key(P1, 'r_sq')]: { deleted: true } } }));
  const out = await buildPdf();
  const pages = await annotsOf(out);
  const sub0 = pages[0].map((a) => a.subtype);
  ok(!pages[0].some((a) => a.contentsObj?.str === 'Sticky comment' || a.contentsObj?.str === 'A reply' || a.subtype === 'Popup'), 'export: the deleted note, its popup and its reply are gone', sub0.join(','));
  ok(!sub0.includes('Highlight') && sub0.includes('Stamp') && sub0.includes('Widget') && sub0.filter((s) => s === 'Line').length === 3, 'export: the deleted highlight is gone, the rest is there', sub0.join(','));
  ok(pages[0].length === 13, 'export: 17 - 4 annotations on page 1', String(pages[0].length));
  ok(!pages[1].some((a) => a.subtype === 'Square') && pages[1].length === 3, 'export: rotated page lost its square only');
  ok(pages[2].length === 2, 'export: cropped page untouched');
  // the survivors are the same objects, unchanged (identity export keeps the base's object numbers)
  const lib = await PDFDocument.load(out);
  const annRefs = lib.getPages()[0].node.Annots().asArray();
  const same = ['ul', 'so', 'sq', 'ci', 'ar', 'ar2', 'ln', 'ink', 'ft', 'url', 'dest', 'stamp'].every((name) => {
    const ref = annRefs.find((r) => A.refId(r) === ids[name]);
    if (!ref) return false;
    const a = lib.context.lookup(ref), b = srcDict(name);
    // /P (page) refs and /Popup are the only references; compare the rest of the dictionary text
    return dictStr(a) === dictStr(b);
  });
  ok(same, 'export: surviving annotation dictionaries are byte-identical to the source');
  ok(srcDict('ink').toString() === lib.context.lookup(annRefs.find((r) => A.refId(r) === ids.ink)).toString(), 'export: ink dictionary unchanged');
  // a rearranged export copies pages (new object numbers): the right ones still go
  const outB = await buildPdf({ only: ['p1', 'p0'] }); // (in document order: p0, p1)
  const pb = await annotsOf(outB);
  // (the link to page 3, which is not exported, goes too: prepareLinks)
  ok(pb.length === 2 && pb[0].length === 12 && pb[1].length === 3 && !pb[0].some((a) => a.subtype === 'Highlight'), 'partial export (Print / Extract path): deleted ones gone', pb.map((p) => p.length).join(','));
  store.setDoc((d) => ({ ...d, pages: [P1, P0, P2] }));
  const outC = await buildPdf();
  const pc = await annotsOf(outC);
  ok(pc[1].length === 13 && !pc[1].some((a) => a.subtype === 'Highlight') && pc[0].length === 3, 'reordered export: deleted ones gone from the copied page');
  ok(pc[1].find((a) => a.subtype === 'FreeText')?.contentsObj?.str === 'Free text\nsecond line', 'reordered export: others intact');
  store.undo();
  ok((await annotsOf(await buildPdf()))[0].some((a) => a.subtype === 'Highlight'), 'export after undo: everything is back');
}

// ---- object numbers survive a pdf-lib save (rewrite / OCR copies) --------------------------------------
{
  const idsOf = async (b) => (await annotsOf(b)).map((p) => p.map((a) => a.id).join(','));
  const lib = await PDFDocument.load(bytes, { updateMetadata: false });
  lib.getPages()[0].drawText('OCR layer', { x: 10, y: 10, size: 8 }); // a change like the OCR text layer
  const saved = await lib.save({ updateFieldAppearances: false });
  ok(JSON.stringify(await idsOf(saved)) === JSON.stringify(await idsOf(bytes)), 'annotation ids survive a pdf-lib load + change + save');
  const lib2 = await PDFDocument.load(bytes, { updateMetadata: false });
  const saved2 = await lib2.save({ useObjectStreams: false });
  ok(JSON.stringify(await idsOf(saved2)) === JSON.stringify(await idsOf(bytes)), '... also without object streams');
  const marks = { [`o0:${ids.hl}`]: { deleted: true } };
  ok(A.moveAnnotKeys(marks, S, 7) === marks && A.moveAnnotKeys(undefined, 1, 2) === undefined, 'moveAnnotKeys: page keys do not move with the source');
  // the page repointed to the saved copy keeps its marks, and they hide the same annotation
  const S3 = await addSource(saved, 'ocr.pdf');
  store.resetDoc({ pages: [{ id: 'o0', src: S3, index: 0, rot: 0, crop: null }], objs: [], forms: {}, annots: marks }, 'ocr.pdf');
  const drawn = await drawnIds({ id: 'o0', src: S3, index: 0 });
  ok(!drawn.includes(ids.hl) && drawn.includes(ids.ul), 'the marks still hide the same annotation in the copy');
  const outO = await annotsOf(await buildPdf());
  ok(!outO[0].some((a) => a.subtype === 'Highlight') && outO[0].length === 15, 'and the copy exports without it (and without the link to a page left out)', outO[0].map((a) => a.subtype).join(','));
}

// ---- autosave -----------------------------------------------------------------------------------------
{
  // page keys name no source
  const doc = { pages: [{ id: 'a', src: 4, index: 0, rot: 0, crop: null }], objs: [], forms: {}, annots: { 'a:11R': { deleted: true }, 'gone:3R': { deleted: true } } };
  ok(JSON.stringify(usedSources(doc)) === '[4]', 'usedSources: page keys add no source');
  const m = remapSources(doc, new Map([[4, 0]]));
  ok(m.annots === doc.annots && m.pages[0].src === 0, 'remapSources leaves page keys as they are');
  // a recovery copy written with the old keys (`${src}:${index}:${id}`): every page showing that source page gets it
  const old = {
    pages: [{ id: 'a', src: 4, index: 0, rot: 0, crop: null }, { id: 'b', src: 6, index: 2, rot: 0, crop: null }, { id: 'c', src: 4, index: 0, rot: 90, crop: null }],
    objs: [], forms: {},
    annots: { '4:0:11R': { deleted: true }, '6:2:3R': { contents: 'x', replies: [{ id: 'r', text: 't', author: 'A', at: 1 }] }, '6:5:9R': { deleted: true }, 'c:11R': { contents: 'mine' } },
  };
  ok(JSON.stringify(usedSources(old)) === '[4,6]', 'usedSources counts old keys');
  const mo = remapSources(old, new Map([[4, 0], [6, 1]]));
  ok(JSON.stringify(Object.keys(mo.annots).sort()) === JSON.stringify(['a:11R', 'b:3R', 'c:11R']), 'old keys become page keys (both copies; one no page shows is dropped)', JSON.stringify(mo.annots));
  ok(mo.annots['a:11R'].deleted && mo.annots['b:3R'].replies[0].text === 't' && mo.annots['c:11R'].contents === 'mine' && !mo.annots['c:11R'].deleted, '... with their content; a page key already there wins');
  ok(JSON.stringify(usedSources(mo)) === '[0,1]' && A.migrateAnnotKeys(mo.annots, mo.pages) === mo.annots, 'migrated: nothing left to migrate');
  const { annots: _, ...plain } = doc;
  ok(!('annots' in remapSources(plain, new Map())), 'no annots: none invented');
}

// ---- dropDeletedAnnots directly: popup named only by the parent, reply of a reply ----------------------
{
  const d = await PDFDocument.load(bytes);
  const c = d.context, page = d.getPages()[0];
  const noteRef = PDFRef.of(Number(ids.note.slice(0, -1)), 0), replyRef = PDFRef.of(Number(ids.reply.slice(0, -1)), 0);
  const rr = c.register(c.obj({ Type: 'Annot', Subtype: 'Text', Rect: [0, 0, 10, 10], IRT: replyRef }));
  page.node.addAnnot(rr);
  const before = page.node.Annots().size();
  A.dropDeletedAnnots(d, 5, { [`5:0:${ids.note}`]: { deleted: true } });
  const left = page.node.Annots().asArray().map((r) => A.refId(r));
  ok(left.length === before - 4 && !left.includes(ids.note) && !left.includes(ids.pop) && !left.includes(ids.reply) && !left.includes(A.refId(rr)), 'dropDeletedAnnots: note, popup, reply, reply to the reply', `${before} -> ${left.length}`);
  ok(c.lookup(noteRef) instanceof PDFDict, 'the objects themselves are not touched');
  const d2 = await PDFDocument.load(bytes);
  const arr = d2.getPages()[0].node.Annots();
  A.dropDeletedAnnots(d2, 5, { [`4:0:${ids.note}`]: { deleted: true } });
  ok(d2.getPages()[0].node.Annots() === arr, 'marks of another source: nothing changes');
}

// ---- editing a comment in place ------------------------------------------------------------------------
const { PDFHexString, PDFString } = await import('pdf-lib');
{
  store.resetDoc({ pages: [P0, P1, P2], objs: [], forms: {} }, 'annots.pdf');
  const hl = by(l0, 'hl'), sq = by(l0, 'sq'), ft = by(l0, 'ft'), url = by(l0, 'url');
  ok(A.canEditText(hl) && A.canEditText(sq) && A.canEditText(by(l0, 'note')) && A.canEditText(by(l0, 'stamp')) && A.canEditText(by(l0, 'ink')), 'comment editable on mark-up, shapes, notes, stamps, ink');
  ok(!A.canEditText(ft) && !A.canEditText(url), 'not on FreeText (its text is its look) nor on links');
  ok(A.canReply(hl) && A.canReply(by(l0, 'note')) && !A.canReply(url), 'replies on mark-up, not on links');
  const sigBefore = A.annotSig(store.getState().doc.annots, 'p0');
  ok(!A.setAnnotText(key(P0, 'hl'), 'Highlighted note', hl.contents), 'unchanged text: no edit');
  ok(!store.canUndo(), '... and no undo step');
  ok(A.setAnnotText(key(P0, 'hl'), 'Größe: 5 € ✓', hl.contents) && store.canUndo(), 'an edit is one undo step');
  ok(store.getState().doc.annots[key(P0, 'hl')].contents === 'Größe: 5 € ✓' && !store.getState().doc.annots[key(P0, 'hl')].deleted, 'the edit is in the state');
  ok(A.annotText(store.getState().doc.annots, hl) === 'Größe: 5 € ✓' && A.annotText(store.getState().doc.annots, sq) === '', 'annotText: edited, or as in the file');
  ok(A.annotSig(store.getState().doc.annots, 'p0') === sigBefore, 'an edit does not re-render the page (pdf.js draws it the same)');
  ok(!A.setAnnotText(key(P0, 'hl'), 'Größe: 5 € ✓', hl.contents), 'the same text again: no step');
  A.setAnnotText(key(P0, 'sq'), 'Plain (ascii) \\ text', sq.contents);
  const out = await buildPdf();
  const pa = (await annotsOf(out))[0];
  ok(pa.find((a) => a.id === ids.hl)?.contentsObj?.str === 'Größe: 5 € ✓', 'export: the new non-ASCII comment', pa.find((a) => a.id === ids.hl)?.contentsObj?.str);
  ok(pa.find((a) => a.id === ids.sq)?.contentsObj?.str === 'Plain (ascii) \\ text', 'export: ASCII with brackets and backslash');
  ok(pa.find((a) => a.id === ids.hl)?.titleObj?.str === 'Alice', 'export: the author stays');
  const lib = await PDFDocument.load(out);
  const refs = lib.getPages()[0].node.Annots().asArray();
  const dictOf = (name) => lib.context.lookup(refs.find((r) => A.refId(r) === ids[name]));
  ok(dictOf('hl').get(PDFName.of('M')) instanceof PDFString && String(dictOf('hl').get(PDFName.of('M')).asString()).startsWith('D:' + new Date().getUTCFullYear()), 'export: /M set to now');
  ok(dictOf('hl').get(PDFName.of('Contents')) instanceof PDFHexString, 'export: non-ASCII as a hex (UTF-16) string');
  const same = ['ul', 'so', 'ci', 'ar', 'ar2', 'ln', 'ink', 'ft', 'url', 'dest', 'stamp', 'note', 'reply'].every((name) => dictStr(dictOf(name)) === dictStr(srcDict(name)));
  ok(same, 'export: the other annotations are byte-identical to the source');
  store.undo();
  ok(store.getState().doc.annots[key(P0, 'hl')].contents === 'Größe: 5 € ✓' && !store.getState().doc.annots[key(P0, 'sq')], 'undo takes back one edit');
  A.setAnnotText(key(P0, 'hl'), hl.contents, hl.contents);
  ok(!store.getState().doc.annots?.[key(P0, 'hl')], 'an edit back to the file\'s text drops the mark');
  store.undo(); store.undo();
  ok(!Object.keys(store.getState().doc.annots ?? {}).length, 'undo to the start');
  // /RC (rich text) goes with an edit; the writer directly
  const d = await PDFDocument.load(bytes);
  const hlDict = d.context.lookup(PDFRef.of(Number(ids.hl.slice(0, -1)), 0));
  hlDict.set(PDFName.of('RC'), PDFString.of('<body><p>Highlighted note</p></body>'));
  const ulBefore = d.context.lookup(PDFRef.of(Number(ids.ul.slice(0, -1)), 0)).toString();
  A.writeAnnotEdits(d, 5, { [`5:0:${ids.hl}`]: { contents: 'New' } }, new Date(Date.UTC(2026, 0, 2, 3, 4, 5)));
  ok(!hlDict.get(PDFName.of('RC')) && hlDict.get(PDFName.of('Contents')).asString() === 'New', 'writeAnnotEdits: /Contents set, /RC removed');
  ok(hlDict.get(PDFName.of('M')).asString() === 'D:20260102030405Z', 'writeAnnotEdits: /M', hlDict.get(PDFName.of('M')).asString());
  ok(d.context.lookup(PDFRef.of(Number(ids.ul.slice(0, -1)), 0)).toString() === ulBefore, 'writeAnnotEdits: others untouched');
  const d2 = await PDFDocument.load(bytes); const arr = d2.getPages()[0].node.Annots();
  A.writeAnnotEdits(d2, 5, { [`5:0:${ids.hl}`]: { deleted: true, contents: 'x' }, [`4:0:${ids.sq}`]: { contents: 'y' } });
  ok(d2.getPages()[0].node.Annots() === arr && !d2.context.lookup(PDFRef.of(Number(ids.hl.slice(0, -1)), 0)).get(PDFName.of('M')), 'writeAnnotEdits: deleted or other source: nothing');
}

// ---- replies ----------------------------------------------------------------------------------------------
{
  store.resetDoc({ pages: [P0, P1, P2], objs: [], forms: {} }, 'annots.pdf');
  const nk = key(P0, 'note'), rk = key(P0, 'reply');
  const r1 = A.addReply(nk, 'Agreed — ça marche', 'Dana');
  ok(!!r1 && store.canUndo(), 'addReply: one undo step');
  ok(A.addReply(nk, '   ') === null, 'an empty reply is not added');
  const r2 = A.addReply(nk, 'Second');
  const st = store.getState().doc.annots[nk];
  ok(st.replies.length === 2 && st.replies[0].text === 'Agreed — ça marche' && st.replies[0].author === 'Dana' && st.replies[1].author === 'Me' && st.replies[0].at > 0 && !st.deleted, 'replies in the state; default author "Me"', JSON.stringify(st));
  ok(!A.editReply(nk, r2, 'Second'), 'editReply unchanged: no step');
  A.editReply(nk, r2, 'Second, edited');
  ok(store.getState().doc.annots[nk].replies[1].text === 'Second, edited', 'editReply');
  store.undo();
  ok(store.getState().doc.annots[nk].replies[1].text === 'Second', 'undo of the reply edit');
  store.redo();
  const r3 = A.addReply(rk, 'On the reply');
  // export
  const out = await buildPdf();
  const pa = (await annotsOf(out))[0];
  const mine = pa.filter((a) => a.subtype === 'Text' && !Object.values(ids).includes(a.id));
  ok(mine.length === 3, 'export: three reply annotations', String(mine.length));
  const rDana = mine.find((a) => a.titleObj?.str === 'Dana');
  ok(rDana?.contentsObj?.str === 'Agreed — ça marche' && rDana.inReplyTo === ids.note, 'export: reply with /IRT -> the note, /T, /Contents', JSON.stringify(rDana && { irt: rDana.inReplyTo, c: rDana.contentsObj?.str }));
  ok(mine.find((a) => a.contentsObj?.str === 'Second, edited')?.titleObj?.str === 'Me', 'export: default author');
  ok(mine.find((a) => a.contentsObj?.str === 'On the reply')?.inReplyTo === ids.reply, 'export: a reply to the file\'s reply');
  const lib = await PDFDocument.load(out);
  const rd = lib.getPages()[0].node.Annots().asArray().map((r) => lib.context.lookup(r)).find((x) => x.get(PDFName.of('T'))?.decodeText?.() === 'Dana');
  ok(rd?.get(PDFName.of('M'))?.asString().startsWith('D:') && rd.get(PDFName.of('Subtype')) === PDFName.of('Text'), 'export: /M on the reply');
  ok(rd.get(PDFName.of('Rect')).toString() === srcDict('note').get(PDFName.of('Rect')).toString(), 'export: the parent\'s /Rect', rd.get(PDFName.of('Rect')).toString());
  ok(dictStr(lib.context.lookup(lib.getPages()[0].node.Annots().asArray().find((r) => A.refId(r) === ids.note))) === dictStr(srcDict('note')), 'export: the parent itself is unchanged');
  // rearranged export (copied pages): /IRT still points at the copied parent
  store.setDoc((d) => ({ ...d, pages: [P1, P0, P2] }));
  const pc = (await annotsOf(await buildPdf()))[1];
  const noteC = pc.find((a) => a.contentsObj?.str === 'Sticky comment'), danaC = pc.find((a) => a.titleObj?.str === 'Dana');
  ok(noteC && danaC?.inReplyTo === noteC.id, 'reordered export: /IRT follows the copied parent', `${danaC?.inReplyTo} vs ${noteC?.id}`);
  store.setDoc((d) => ({ ...d, pages: [P0, P1, P2] }));
  // deleting the parent removes its replies (and those to its file replies) in the same undo step
  await A.pageAnnots(P0);
  A.deleteAnnot(nk);
  const after = store.getState().doc.annots;
  ok(JSON.stringify(after[nk]) === '{"deleted":true}' && !after[rk], 'deleting the note drops its replies and those of its file reply', JSON.stringify(after));
  const pd = (await annotsOf(await buildPdf()))[0];
  ok(!pd.some((a) => a.subtype === 'Text' && a.subtype !== 'Popup'), 'export: no reply of a deleted parent', pd.map((a) => a.subtype).join(','));
  store.undo();
  ok(store.getState().doc.annots[nk].replies.length === 2 && store.getState().doc.annots[rk].replies.length === 1, 'one undo brings the note and its replies back');
  // a reply to a parent deleted otherwise (marks set directly): not exported
  const w = await PDFDocument.load(bytes);
  A.dropDeletedAnnots(w, 5, { [`5:0:${ids.note}`]: { deleted: true } });
  const n0 = w.getPages()[0].node.Annots().size();
  A.writeAnnotEdits(w, 5, { [`5:0:${ids.note}`]: { deleted: true, replies: [{ id: 'x', text: 'a', author: 'b', at: 1 }] }, [`5:0:${ids.reply}`]: { replies: [{ id: 'y', text: 'a', author: 'b', at: 1 }] } });
  ok(w.getPages()[0].node.Annots().size() === n0, 'writeAnnotEdits: no reply to a parent that is gone');
  A.deleteReply(nk, r1);
  ok(store.getState().doc.annots[nk].replies.length === 1, 'deleteReply');
  store.undo();
  ok(store.getState().doc.annots[nk].replies.length === 2, 'undo of deleteReply');
  void r3;
  // convertAnnot: the note takes the Inkvero replies along
  const made = await A.convertAnnot(P0, nk);
  const note = store.getState().doc.objs.find((o) => o.id === made[0]);
  ok(note?.text === 'Sticky comment\n\nCarol: A reply\n\nDana: Agreed — ça marche\n\nMe: Second, edited', 'Make editable: the note takes Inkvero\'s replies too', JSON.stringify(note?.text));
  ok(!store.getState().doc.annots[nk].replies && !store.getState().doc.annots[rk], '... and they go from the marks');
  store.undo();
  // source moves and autosave
  const marks = store.getState().doc.annots;
  const doc = { pages: [{ id: 'p0', src: S, index: 0, rot: 0, crop: null }], objs: [], forms: {}, annots: marks };
  const m = remapSources(doc, new Map([[S, 0]]));
  ok(m.annots[nk]?.replies?.[0]?.text === 'Agreed — ça marche' && m.annots[rk]?.replies?.length === 1, 'autosave remapSources carries the replies');
  ok(JSON.stringify(usedSources(doc)) === JSON.stringify([S]), 'usedSources with reply marks');
  // the moved replies export from the saved copy
  const S4 = await addSource(await (await PDFDocument.load(bytes, { updateMetadata: false })).save(), 'copy.pdf');
  store.resetDoc({ pages: [{ id: 'p0', src: S4, index: 0, rot: 0, crop: null }], objs: [], forms: {}, annots: marks }, 'copy.pdf');
  const pm = (await annotsOf(await buildPdf()))[0];
  ok(pm.find((a) => a.titleObj?.str === 'Dana')?.inReplyTo === ids.note, 'replies moved to a rewritten copy still export');
}

// ---- one source page shown twice: marks belong to the working page ---------------------------------------
{
  const { deletePage } = await import('../packages/pdf-editor/src/ops.ts');
  const { buildComments } = await import('../packages/pdf-editor/src/comments.ts');
  const blank = await PDFDocument.create(); blank.addPage([300, 300]);
  const X = await addSource(await blank.save(), 'blank.pdf');
  const DA = { id: 'da', src: S, index: 0, rot: 0, crop: null }, DB = { id: 'db', src: S, index: 0, rot: 0, crop: null };
  const PX = { id: 'px', src: X, index: 0, rot: 0, crop: null };
  store.resetDoc({ pages: [DA, DB, P1], objs: [], forms: {} }, 'annots.pdf');
  const all = await drawnIds(DA);
  A.deleteAnnot(key(DA, 'hl'));
  A.deleteAnnot(key(DA, 'note'));
  const [a1, b1] = [await drawnIds(DA), await drawnIds(DB)];
  ok(!a1.includes(ids.hl) && !a1.includes(ids.note) && !a1.includes(ids.reply) && a1.length === all.length - 3, 'copy A: its deleted ones (and the reply) are not drawn', a1.join(','));
  ok(b1.length === all.length && b1.includes(ids.hl), 'copy B of the same source page: everything drawn', b1.join(','));
  // the same page proxy, the two renders started back to back in one tick, and outside renderWith
  {
    const page = await pdf.getPage(DA), mode = pdfjs.AnnotationMode.ENABLE;
    const pa = A.renderWith(DA, page, () => page.getOperatorList({ annotationMode: mode }));
    const pb = A.renderWith(DB, page, () => page.getOperatorList({ annotationMode: mode }));
    const pc = page.getOperatorList({ annotationMode: mode });
    const pa2 = A.renderWith(DA, page, () => page.getOperatorList({ annotationMode: mode }));
    const idsIn = (ol) => ol.fnArray.flatMap((fn, i) => (fn === pdfjs.OPS.beginAnnotation ? [ol.argsArray[i][0]] : []));
    const [la, lb, lc, la2] = (await Promise.all([pa, pb, pc, pa2])).map(idsIn);
    ok(!la.includes(ids.hl) && lb.includes(ids.hl) && lc.includes(ids.hl) && la.length === lb.length - 3, 'interleaved on one page proxy: each copy gets its own operator list', `${la.length} ${lb.length} ${lc.length}`);
    ok(la2.join() === la.join(), 'and the same hidden set again gives the same list');
  }
  ok(A.annotSig(store.getState().doc.annots, 'da') !== '' && A.annotSig(store.getState().doc.annots, 'db') === '', 'signatures per working page');
  // the comments panel lists per working page
  const lists = new Map([[DA, await A.pageAnnots(DA)], [DB, await A.pageAnnots(DB)], [P1, await A.pageAnnots(P1)]]);
  const cl = buildComments(store.getState().doc.pages, [], store.getState().doc.annots, (r) => lists.get(r));
  const rowsOf = (pid) => cl.groups.find((g) => g.page === pid)?.rows ?? [];
  ok(!rowsOf('da').some((r) => r.type === 'Highlight' || r.text === 'Sticky comment') && rowsOf('db').some((r) => r.type === 'Highlight') && rowsOf('db').some((r) => r.text === 'Sticky comment'), 'comments: the deletions on A only hide A\'s rows');
  ok(rowsOf('db').every((r) => r.ref.startsWith('db:')) && rowsOf('da').every((r) => r.ref.startsWith('da:')), 'comments: each row names its own page\'s key');
  // edit and reply on B only
  A.setAnnotText(key(DB, 'sq'), 'Only on B', '');
  A.addReply(key(DB, 'note'), 'Reply on B', 'Erin');
  const sqText = (list) => list.find((a) => a.subtype === 'Square')?.contentsObj?.str ?? '';
  const check = async (label, pageIds, want) => {
    const out = await annotsOf(await buildPdf(pageIds ? { only: pageIds } : undefined));
    want.forEach((w, i) => {
      const l = out[i] ?? [];
      const hl = l.some((a) => a.subtype === 'Highlight'), note = l.find((a) => a.contentsObj?.str === 'Sticky comment');
      const reply = l.find((a) => a.titleObj?.str === 'Erin');
      const got = { hl, note: !!note, sq: sqText(l), reply: !!reply && reply.inReplyTo === note?.id };
      ok(JSON.stringify(got) === JSON.stringify(w), `${label}: page ${i + 1}`, JSON.stringify(got));
    });
    return out;
  };
  const A0 = { hl: false, note: false, sq: '', reply: false }, B0 = { hl: true, note: true, sq: 'Only on B', reply: true };
  await check('export A, B', null, [A0, B0]);
  store.undo();
  await check('export after undoing the reply', null, [A0, { ...B0, reply: false }]);
  store.redo();
  store.setDoc((d) => ({ ...d, pages: [DB, DA, P1] }));
  await check('export reordered (B, A)', null, [B0, A0]);
  store.setDoc((d) => ({ ...d, pages: [DA, DB, P1] }));
  await check('Extract copy A', ['da'], [A0]);
  await check('Extract copy B', ['db'], [B0]);
  // copies made in one copyPages call share their annotation objects: a page from another source first
  store.setDoc((d) => ({ ...d, pages: [PX, DA, DB] }));
  const shared = await check('export with both copies copied in', null, [{ hl: false, note: false, sq: '', reply: false }, A0, B0]);
  ok(shared[2].find((a) => a.subtype === 'Square')?.id !== shared[1].find((a) => a.subtype === 'Square')?.id, 'copied in: B got its own copy of the edited square');
  store.setDoc((d) => ({ ...d, pages: [PX, DA, DB].map((p, i) => ({ ...p, skew: [0, 4, -3][i] })) }));
  await check('export with both copies straightened', null, [{ hl: false, note: false, sq: '', reply: false }, A0, B0]);
  store.setDoc((d) => ({ ...d, pages: [DA, DB, P1] }));
  // deleting copy A: B keeps its marks; undo brings A back as it was
  deletePage('da');
  ok(store.getState().doc.pages.length === 2, 'copy A deleted');
  await check('export after deleting copy A', null, [B0]);
  ok(!(await drawnIds(DB)).length === false && (await drawnIds(DB)).includes(ids.hl), 'B still draws everything');
  store.undo();
  await check('export after undoing the page deletion', null, [A0, B0]);
  // a copy of a page starts out with the original's marks
  const cp = A.copyAnnotMarks(store.getState().doc.annots, 'db', 'dc');
  ok(cp['dc:' + ids.sq]?.contents === 'Only on B' && cp['dc:' + ids.note]?.replies?.[0]?.text === 'Reply on B' && cp['db:' + ids.sq] && cp['da:' + ids.hl], 'copyAnnotMarks: the copy gets the marks, the others stay');
  ok(cp['dc:' + ids.note].replies !== cp['db:' + ids.note].replies, '... as copies');
  // a recovery copy with the old keys: both copies of the page get the deletion
  const { remapSources } = await import('../packages/pdf-editor/src/autosave.ts');
  const migrated = remapSources({ pages: [DA, DB], objs: [], forms: {}, annots: { [`${S}:0:${ids.hl}`]: { deleted: true } } }, new Map());
  store.resetDoc(migrated, 'annots.pdf');
  ok(!(await drawnIds(DA)).includes(ids.hl) && !(await drawnIds(DB)).includes(ids.hl), 'old-key recovery document: hidden on both copies');
  await check('old-key recovery document export', null, [{ hl: false, note: true, sq: '', reply: false }, { hl: false, note: true, sq: '', reply: false }]);
}

// ---- hiding fails safe when pdf.js internals change -----------------------------------------------------------
{
  const S5 = await addSource(bytes, 'broken.pdf');
  const t = pdf.sources[S5].pdf._transport;
  t.getRenderingIntentRenamed = t.getRenderingIntent;
  t.getRenderingIntent = undefined; // as if a pdf.js release renamed it
  const B = { id: 'bk', src: S5, index: 0, rot: 0, crop: null };
  store.resetDoc({ pages: [B], objs: [], forms: {}, annots: { [`bk:${ids.hl}`]: { deleted: true } } }, 'broken.pdf');
  const errors = [];
  const err = console.error;
  console.error = (...a) => errors.push(a.join(' '));
  let threw = null, drawn = [];
  try {
    const page = await pdf.getPage(B);
    t.getRenderingIntent = t.getRenderingIntentRenamed; // the render itself still works, the check saw it missing
    const saved = t.getRenderingIntent;
    t.getRenderingIntent = undefined;
    drawn = A.renderWith(B, page, () => 'started');
    t.getRenderingIntent = saved;
  } catch (e) { threw = e; }
  await new Promise((r) => setTimeout(r, 50));
  console.error = err;
  ok(!threw && drawn === 'started', 'a broken pdf.js: the render still starts (deleted ones would be drawn)', String(threw));
  ok(errors.length === 1 && errors[0].includes(pdfjs.version) && errors[0].includes('getRenderingIntent'), 'one console error naming the pdf.js version', JSON.stringify(errors));
  const page = await pdf.getPage(B);
  const l = await A.renderWith(B, page, () => page.getOperatorList());
  ok(l.fnArray.filter((f) => f === pdfjs.OPS.beginAnnotation).length === all0Count, 'fail safe: everything is drawn, no error');
}

// ---- the selection frame on a deskewed page ----------------------------------------------------------------
{
  const page = await pdf.getPage(K), m = pdf.pageMatrix(page, K, 1);
  const a = by(lk, 'hl'), f = A.annotFrame(a, K);
  ok(f.rot === 5 && A.annotFrame(by(l0, 'hl'), P0).rot === 0, 'the frame turns by the page skew (not on a straight page)');
  const { x, y, w, h } = f.box, cx = x + w / 2, cy = y + h / 2, t = (f.rot * Math.PI) / 180;
  const turned = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]].map(([px, py]) => [cx + (px - cx) * Math.cos(t) - (py - cy) * Math.sin(t), cy + (px - cx) * Math.sin(t) + (py - cy) * Math.cos(t)]);
  const drawn = [[100, 640], [300, 640], [300, 600], [100, 600]].map(([px, py]) => apply(m, px, py));
  ok(turned.every((p, i) => near(p[0], drawn[i][0], 0.05) && near(p[1], drawn[i][1], 0.05)), 'the turned frame lies on the drawn (turned) /Rect', JSON.stringify(turned.map((p) => p.map((v) => +v.toFixed(2)))) + ' vs ' + JSON.stringify(drawn.map((p) => p.map((v) => +v.toFixed(2)))));
  const b = A.frameBounds(f), xs = drawn.map((p) => p[0]), ys = drawn.map((p) => p[1]);
  ok(nearBox(b, { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) }, 0.05), 'frameBounds encloses what is drawn', fmt(b));
}

console.log(failures ? `${failures} FAILED, ${passes} passed` : `all passed (${passes})`);
process.exit(failures ? 1 : 0);

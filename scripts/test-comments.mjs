// Checks of packages/pdf-editor/src/comments.ts (the list behind the Comments panel) in Node:  node scripts/test-comments.mjs
// Loads the real packages/pdf-editor/src/*.ts modules (Node type stripping) with the resolve hook of test-annots.mjs and uses its
// fixture (scripts/annots-fixture.mjs).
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
for (const k of ['log', 'warn']) {
  const f = console[k];
  console[k] = (...a) => { if (typeof a[0] === 'string' && a[0].startsWith('Warning:')) return; f(...a); };
}

const pdf = await import('../packages/pdf-editor/src/pdf.ts');
const A = await import('../packages/pdf-editor/src/annots.ts');
const C = await import('../packages/pdf-editor/src/comments.ts');
const { buildFixture } = await import('./annots-fixture.mjs');
const pdfjs = await import(legacy);

let failures = 0, passes = 0;
const ok = (cond, msg, extra = '') => {
  if (cond) passes++; else { failures++; console.log(`FAIL  ${msg}${extra ? '  ' + extra : ''}`); }
};
const eq = (got, want, msg) => ok(JSON.stringify(got) === JSON.stringify(want), msg, `got ${JSON.stringify(got)}`);

const { bytes, ids } = await buildFixture();
const doc = await pdfjs.getDocument({ data: bytes.slice(), standardFontDataUrl: pdfAssets + 'standard_fonts/' }).promise;
const sizes = [];
for (let i = 1; i <= doc.numPages; i++) {
  const p = await doc.getPage(i), vp = p.getViewport({ scale: 1 });
  sizes.push({ w: vp.width, h: vp.height, rotate: p.rotate });
}
pdf.sources.push({ name: 'annots.pdf', bytes, pdf: doc, pages: sizes });
const S = pdf.sources.length - 1;
const P0 = { id: 'p0', src: S, index: 0, rot: 0, crop: null };
const P1 = { id: 'p1', src: S, index: 1, rot: 0, crop: null };
const P2 = { id: 'p2', src: S, index: 2, rot: 0, crop: null };
const PAGES = [P2, P0]; // reordered; source page 1 is not in the document
const key = (rec, name) => A.annotKey(rec.id, ids[name]);
const nameOf = Object.fromEntries(Object.entries(ids).map(([n, id]) => [id, n]));
const names = (rows) => rows.map((r) => (r.kind === 'obj' ? r.ref : nameOf[A.parseKey(r.ref).id]));
const rowsOf = (l) => l.groups.flatMap((g) => g.rows);

const obj = (id, type, page, x, y, w, h, extra = {}) => ({
  id, type, page, x, y, w, h, rot: 0, color: '#112233', fill: '', stroke: 1, font: 'Helvetica', size: 12, bold: false, italic: false, ...extra,
});
const OBJS = [
  obj('oRect', 'rect', 'p0', 10, 300, 40, 40, { stroke: 0, fill: '#abcdef' }),
  obj('oNote', 'note', 'p0', 10, 10, 22, 22, { text: 'My own note\nsecond line' }),
  obj('oMark', 'highlight', 'p0', 38, 30, 41, 16),
  obj('oText', 'text', 'p0', 10, 700, 100, 20, { text: 'Typed box' }),
  obj('oWhite', 'whiteout', 'p0', 10, 100, 40, 40),
  obj('oLink', 'link', 'p0', 10, 150, 40, 10, { text: 'https://x.test' }),
  obj('oRedact', 'redact', 'p0', 10, 160, 40, 10),
  obj('oStrike', 'strike', 'p2', 20, 20, 60, 10),
  obj('oGone', 'note', 'p1', 10, 10, 22, 22, { text: 'on a page that is not there' }),
];

// ---- nothing loaded yet -------------------------------------------------------------------------------
{
  const l = C.buildComments(PAGES, OBJS, undefined, C.cachedAnnots);
  eq(names(rowsOf(l)), ['oStrike', 'oNote', 'oMark'], 'before loading: the objects only');
  eq([l.count, l.total, l.pages], [3, 3, 2], 'before loading: counts');
  const none = C.buildComments(PAGES, [], undefined, C.cachedAnnots);
  eq([none.groups.length, none.count, none.total, none.pages], [0, 0, 0, 0], 'empty document list');
}

// ---- loading --------------------------------------------------------------------------------------------
{
  let calls = 0;
  const before = C.commentsRevision();
  await C.loadAnnots(PAGES, () => calls++, () => true);
  ok(!C.cachedAnnots(P2) && calls === 0, 'a stale run loads and reports nothing');
  await C.loadAnnots(PAGES, () => calls++);
  ok(!!C.cachedAnnots(P0) && !!C.cachedAnnots(P2) && !C.cachedAnnots(P1), 'loads the pages asked for');
  ok(calls >= 1 && C.commentsRevision() > before, 'reports progress and grows the revision');
  const was = C.cachedAnnots(P0), rev = C.commentsRevision();
  await C.loadAnnots(PAGES, () => {});
  ok(C.cachedAnnots(P0) === was && C.commentsRevision() === rev, 'loaded pages are not read again');
}

// ---- order, nesting, kinds ---------------------------------------------------------------------------
const build = (marks, opts = {}, pages = PAGES, objs = OBJS) => C.buildComments(pages, objs, marks, C.cachedAnnots, opts);
{
  const l = build(undefined);
  eq(l.groups.map((g) => [g.page, g.num]), [['p2', 1], ['p0', 2]], 'groups follow the document order of the pages');
  eq(names(l.groups[0].rows), ['oStrike', 'c_ink', 'c_sq'], 'cropped page: top to bottom');
  eq(names(l.groups[1].rows),
    ['oNote', 'oMark', 'note', 'reply', 'hl', 'ul', 'so', 'ar', 'ln', 'sq', 'ci', 'ar2', 'ink', 'ft', 'stamp'],
    'page: annotations and objects mixed, top to bottom then left to right, reply under its note');
  const r = Object.fromEntries(rowsOf(l).map((x) => [names([x])[0], x]));
  ok(r.reply.depth === 1 && r.reply.label === 'Reply' && r.note.depth === 0, 'reply is indented');
  ok(r.note.author === 'Bob' && r.note.text === 'Sticky comment' && r.note.label === 'Comment' && r.note.color === '#ffcc00', 'note row', JSON.stringify(r.note));
  ok(r.reply.author === 'Carol' && r.reply.text === 'A reply' && r.reply.num === 2, 'reply row');
  ok(r.ft.text === 'Free text\nsecond line' && r.ft.label === 'Text box', 'free text row');
  ok(!('url' in r) && !('dest' in r) && !('pop' in r), 'links and popups are not comments');
  ok(r.oNote.text === 'My own note\nsecond line' && r.oNote.label === 'Comment' && r.oNote.kind === 'obj' && r.oStrike.label === 'Strikeout', 'object rows');
  eq([l.count, l.total, l.pages], [18, 18, 2], 'counts include replies');
  eq(C.countLabel(l, false), '18 comments on 2 pages', 'count label');
  ok(new Set(rowsOf(l).map((x) => x.id)).size === 18, 'row ids are unique');
}
{
  const l = build(undefined, { drawings: true });
  eq(names(l.groups[1].rows).filter((n) => n.startsWith('o')), ['oNote', 'oMark', 'oRect', 'oText'], 'drawings and text boxes join; whiteout, link, redaction mark never');
  const r = rowsOf(l);
  ok(r.find((x) => x.ref === 'oRect').color === '#abcdef', 'a shape without outline takes its fill colour');
  ok(r.find((x) => x.ref === 'oText').text === 'Typed box', 'text box row carries its text');
  ok(l.count === 20, 'count with drawings');
}

// ---- deleted ---------------------------------------------------------------------------------------------
{
  const l = build({ [key(P0, 'hl')]: { deleted: true }, [key(P0, 'note')]: { deleted: true }, [key(P2, 'c_sq')]: { deleted: true } });
  const n = names(rowsOf(l));
  ok(!n.includes('hl') && !n.includes('c_sq'), 'deleted annotations are skipped');
  ok(!n.includes('note') && !n.includes('reply'), 'the reply of a deleted note goes with it');
  eq([l.count, l.pages], [14, 2], 'counts after deleting');
  const only = build({ [key(P0, 'reply')]: { deleted: true } });
  ok(names(rowsOf(only)).includes('note') && !names(rowsOf(only)).includes('reply'), 'deleting a reply keeps the note');
  const marks = Object.fromEntries(['c_sq', 'c_ink'].map((k) => [key(P2, k), { deleted: true }]));
  eq(build(marks, {}, PAGES, []).groups.map((g) => g.page), ['p0'], 'a page with nothing left has no group');
}

// ---- search ----------------------------------------------------------------------------------------------
{
  const l = build(undefined, { query: '  STICKY ' });
  eq(names(rowsOf(l)), ['note'], 'search is case-insensitive and trimmed; replies that do not match are left out');
  eq([l.count, l.total, l.pages], [1, 18, 1], 'search counts');
  eq(C.countLabel(l, true), '1 of 18 comments on 1 page', 'search count label');
  const c = build(undefined, { query: 'carol' });
  eq(rowsOf(c).map((r) => [names([r])[0], r.match]), [['note', false], ['reply', true]], 'a matching reply brings its note as context');
  eq([c.count, c.pages], [1, 1], 'context rows are not counted');
  eq(names(rowsOf(build(undefined, { query: 'alice' }))), ['hl'], 'search finds the author');
  eq(names(rowsOf(build(undefined, { query: 'note second' }))), ['oNote'], 'search spans line breaks');
  eq(names(rowsOf(build(undefined, { query: 'typed' }))), [], 'hidden text boxes are not searched');
  eq(names(rowsOf(build(undefined, { query: 'typed', drawings: true }))), ['oText'], 'shown text boxes are');
  const z = build(undefined, { query: 'zzz' });
  ok(!z.groups.length && C.countLabel(z, true) === '0 of 18 comments', 'no match', C.countLabel(z, true));
  eq(C.countLabel({ count: 1, total: 1, pages: 1, groups: [] }, false), '1 comment on 1 page', 'singular label');
}

// ---- reply chains (synthetic) -----------------------------------------------------------------------------
{
  const mk = (id, y, replyTo, contents = id) => ({
    key: `${P0.id}:${id}`, id, subtype: 'Text', box: { x: 0, y, w: 10, h: 10 }, contents, author: '', color: '', stroke: 1, ...(replyTo && { replyTo }),
  });
  const list = [mk('a', 50), mk('b', 50, 'a'), mk('c', 50, 'b', 'needle'), mk('d', 50, 'a'), mk('e', 5), mk('f', 90, 'missing'), mk('g', 70, 'h'), mk('h', 70, 'g')];
  const go = (marks, opts) => rowsOf(C.buildComments([P0], [], marks, () => list, opts));
  const ids2 = (rows) => rows.map((r) => `${A.parseKey(r.ref).id}${r.depth}`);
  eq(ids2(go()), ['e0', 'a0', 'b1', 'c2', 'd1', 'g0', 'h1', 'f0'], 'nested replies in order; orphans stand alone; a circle of replies is listed once');
  eq(ids2(go({ [`${P0.id}:b`]: { deleted: true } })).slice(0, 3), ['e0', 'a0', 'd1'], 'deleting a reply takes the replies to it');
  eq(ids2(go(undefined, { query: 'needle' })), ['a0', 'b1', 'c2'], 'search keeps the whole chain above a match');
  const twice = C.buildComments([P0, { ...P0, id: 'dup' }], [], undefined, () => [list[0]]);
  ok(twice.count === 2 && rowsOf(twice)[0].id !== rowsOf(twice)[1].id, 'a source page shown twice lists its comments under both pages');
}

// ---- marked text ------------------------------------------------------------------------------------------
{
  const flat = obj('oFlat', 'underline', 'p0', 38, 43, 100, 3);
  const rot = obj('oRot', 'highlight', 'p1', 744, 38, 18, 90);
  const objs = [OBJS[2], flat, rot];
  await C.loadObjMarked([P0, P1], objs, () => {});
  eq(C.cachedMarked(OBJS[2], P0), 'Normal', 'highlight object: the characters under it');
  eq(C.cachedMarked(flat, P0), 'Normal page', 'flat underline reaches up to its text');
  eq(C.cachedMarked(rot, P1), 'Rotated page', 'rotated page');
  ok(C.cachedMarked(OBJS[2], { ...P0 }) === undefined, 'a changed page record forgets the text');
  const l = build(undefined, { markedOf: C.cachedMarked, query: 'normal' }, PAGES, objs);
  eq(names(rowsOf(l)), ['oMark', 'oFlat'], 'marked text shows on the row and is searched');
  ok(rowsOf(l)[0].marked === 'Normal' && rowsOf(l)[0].text === '', 'marked text row');
  const own = build(undefined, { markedOf: () => 'under' });
  const r = Object.fromEntries(rowsOf(own).map((x) => [names([x])[0], x]));
  ok(r.ul.marked === 'under' && r.so.marked === 'under' && r.hl.marked === '' && r.sq.marked === '', 'only uncommented text mark-up takes marked text');
  const chunks = [
    { str: 'two', transform: [10, 0, 0, 10, 0, 100], width: 30, height: 10, hasEOL: true },
    { str: 'li', transform: [10, 0, 0, 10, 0, 80], width: 20, height: 10 },
    { str: 'nes', transform: [10, 0, 0, 10, 20, 80], width: 30, height: 10 },
  ];
  const pts = C.charPoints(chunks, [1, 0, 0, -1, 0, 200]);
  eq(C.textInAreas(pts, [{ x: 0, y: 85, w: 60, h: 40 }]), 'two lines', 'words across lines and split items');
  eq(C.textInAreas(pts, [{ x: 0, y: 90, w: 9, h: 10 }, { x: 20, y: 90, w: 10, h: 10 }]), 't o', 'a gap inside a line becomes a space');
  ok(C.textInAreas(pts, [{ x: 500, y: 0, w: 5, h: 5 }]) === '', 'nothing under the area');
}

// ---- a changed page is placed again ------------------------------------------------------------------------
{
  const turned = { ...P2, rot: 90 };
  ok(C.cachedAnnots(turned) === undefined, 'a rotated page is not in the cache');
  await C.loadAnnots([turned, P0], () => {});
  const l = build(undefined, {}, [turned], []);
  eq(names(rowsOf(l)), ['c_ink', 'c_sq'], 'order on the turned page');
  eq(rowsOf(l).find((r) => r.type === 'Square').box, { x: 50, y: 50, w: 50, h: 100 }, 'boxes follow the page as shown');
}

// ---- edited comments and Inkvero replies ---------------------------------------------------------------
{
  const nk = key(P0, 'note'), rk = key(P0, 'reply'), hk = key(P0, 'hl');
  const marks = {
    [hk]: { contents: 'Edited highlight' },
    [nk]: { replies: [{ id: 'r1', text: 'First answer', author: 'Dana', at: 1 }, { id: 'r2', text: 'Second answer', author: 'Me', at: 2 }] },
    [rk]: { replies: [{ id: 'r3', text: 'On the file reply', author: 'Eve', at: 3 }] },
  };
  const rows = rowsOf(build(marks)).filter((r) => r.page === 'p0');
  const hl = rows.find((r) => r.ref === hk);
  eq([hl.text, hl.orig, hl.kind], ['Edited highlight', 'Highlighted note', 'annot'], 'an edited comment shows the new text (orig kept)');
  const i = rows.findIndex((r) => r.ref === nk && r.kind === 'annot');
  eq(rows.slice(i, i + 5).map((r) => [r.kind, r.text, r.depth, r.author]), [
    ['annot', 'Sticky comment', 0, 'Bob'],
    ['annot', 'A reply', 1, 'Carol'],
    ['reply', 'On the file reply', 2, 'Eve'],
    ['reply', 'First answer', 1, 'Dana'],
    ['reply', 'Second answer', 1, 'Me'],
  ], 'replies nest: the file\'s first, then Inkvero\'s in order; a reply to a reply one deeper');
  const r1 = rows.find((r) => r.reply === 'r1');
  eq([r1.ref, r1.label, r1.type, r1.id], [nk, 'Reply', 'Text', 'r:r1@p0'], 'a reply row: answers the note, its own id');
  const plain = build(undefined), withR = build(marks);
  eq(withR.total - plain.total, 3, 'replies count as comments');
  const found = rowsOf(build(marks, { query: 'second answer' }));
  eq(found.map((r) => [r.kind, r.match]), [['annot', false], ['reply', true]], 'search finds a reply and shows what it answers');
  eq(rowsOf(build(marks, { query: 'dana' })).filter((r) => r.match).map((r) => r.reply), ['r1'], 'search by reply author');
  eq(rowsOf(build(marks, { query: 'edited highlight' })).map((r) => r.ref), [hk], 'search sees the edited text');
  eq(rowsOf(build(marks, { query: 'highlighted note' })).length, 0, '... not the old one');
  const gone = rowsOf(build({ ...marks, [nk]: { deleted: true } }));
  ok(!gone.some((r) => r.ref === nk || r.ref === rk), 'a deleted parent: no replies listed');
  const twice = rowsOf(C.buildComments([P0, { ...P0, id: 'dup' }], [], marks, (r) => C.cachedAnnots(P0) && (r.id === 'dup' || r === P0) ? C.cachedAnnots(P0) : undefined));
  eq(twice.filter((r) => r.reply === 'r1').map((r) => r.id), ['r:r1@p0', 'r:r1@dup'], 'a page shown twice: unique reply row ids');
}

console.log(failures ? `${failures} FAILED, ${passes} passed` : `all passed (${passes})`);
process.exit(failures ? 1 : 0);

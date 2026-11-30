// Check of packages/pdf-editor/src/formsearch.ts in Node:  node scripts/test-formsearch.mjs
// The pure matching / planning part, then the document part against a real PDF through pdf.js
// (same resolve hook as test-export.mjs: extensionless .ts imports, legacy pdf.js build, `?url`).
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

const fs = await import('../packages/pdf-editor/src/formsearch.ts');
const pdf = await import('../packages/pdf-editor/src/pdf.ts');
const store = await import('../packages/pdf-editor/src/store.ts');
const { PDFDocument, degrees } = await import('pdf-lib');
const pdfjs = await import(legacy);

let failures = 0;
const ok = (cond, msg, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}${extra ? '  ' + extra : ''}`); if (!cond) failures++; };
const J = JSON.stringify;
const near = (a, b, eps = 1e-6) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= eps);

// ---- pure part -----------------------------------------------------------------------------------
console.log('-- matching');
{
  const re = fs.fieldRegex('cat');
  ok(fs.countIn('Cat cat CAT concat', re) === 4, 'case-insensitive by default, inside words too');
  ok(fs.countIn('Cat cat CAT concat', fs.fieldRegex('cat', { matchCase: true })) === 2, 'match case');
  ok(fs.countIn('Cat cat CAT concat cat_x', fs.fieldRegex('cat', { wholeWord: true })) === 3, 'whole word (letters, digits and _ are word characters)');
  ok(fs.countIn('a.b a+b (a.b)', fs.fieldRegex('a.b')) === 2 && fs.countIn('x$&y', fs.fieldRegex('$&')) === 1, 'query is literal (regex characters escaped)');
  ok(fs.replaceIn('one cat, two cats', re, '$&-dog') === 'one $&-dog, two $&-dogs', 'replacement is literal');
  ok(fs.countIn('line one\nline two', fs.fieldRegex('line')) === 2 && fs.replaceIn('line one\nline two', fs.fieldRegex('one'), '1') === 'line 1\nline two', 'multiline values');
  ok(fs.countIn('', re) === 0, 'empty value');
  ok(fs.fieldText('stored', undefined) === 'stored' && fs.fieldText('stored', 'typed') === 'typed' && fs.fieldText('stored', '') === '' && fs.fieldText(undefined, true) === '' && fs.fieldText(['x'], undefined) === '',
    'value: typed (even empty) wins over the file, non-strings ignored');
  const w = (o) => ({ subtype: 'Widget', fieldType: 'Tx', rect: [0, 0, 10, 10], ...o });
  const widgets = [
    w({ fieldName: 't', fieldValue: 'a cat' }),
    w({ fieldName: 't', fieldValue: 'a cat' }),             // second widget of the same field
    w({ fieldName: 'ro', fieldValue: 'cat cat', readOnly: true }),
    w({ fieldName: 'pw', fieldValue: 'cat', password: true }),
    w({ fieldName: 'hid', fieldValue: 'cat', hidden: true }),
    w({ fieldName: 'max', fieldValue: 'cat', maxLen: 4 }),
    w({ fieldName: 'typed', fieldValue: 'nothing here' }),
    { subtype: 'Widget', fieldType: 'Ch', fieldName: 'dd', fieldValue: ['cat'], rect: [0, 0, 1, 1] },
    { subtype: 'Widget', fieldType: 'Btn', fieldName: 'cb', fieldValue: 'cat', rect: [0, 0, 1, 1] },
  ];
  const ms = fs.matchWidgets(widgets, 3, { '3:typed': 'my cat', '3:t': 'a cat' }, re);
  ok(J(ms.map((m) => [m.key, m.n])) === J([['3:t', 1], ['3:t', 1], ['3:ro', 2], ['3:max', 1], ['3:typed', 1]]), 'text widgets only (no password, hidden, choice or button), typed value used', J(ms.map((m) => [m.key, m.n])));
  const plan = fs.planFields(ms, re, 'dog');
  ok(J(plan.values) === J({ '3:t': 'a dog', '3:max': 'dog', '3:typed': 'my dog' }) && plan.replaced === 3, 'plan: one value per field (two widgets count once); within MaxLen is fine', J(plan));
  ok(plan.readOnly === 2 && plan.tooLong === 0, 'plan: read-only matches skipped');
  const long = fs.planFields(ms, re, 'kitty');
  ok(long.tooLong === 1 && !('3:max' in long.values), 'plan: a value that would exceed MaxLen is skipped', J(long));
}

// ---- document part -------------------------------------------------------------------------------
console.log('\n-- document');
async function fixture() {
  const d = await PDFDocument.create();
  const p1 = d.addPage([400, 300]), p2 = d.addPage([400, 300]);
  p2.setRotation(degrees(90));
  const f = d.getForm();
  const t = f.createTextField('name'); t.addToPage(p1, { x: 50, y: 200, width: 150, height: 20, borderWidth: 0 }); t.setText('Hello cat');
  const m = f.createTextField('notes'); m.enableMultiline(); m.addToPage(p1, { x: 50, y: 50, width: 200, height: 100, borderWidth: 0 }); m.setText('cat\nanother cat');
  const ro = f.createTextField('fixed'); ro.addToPage(p2, { x: 100, y: 100, width: 120, height: 30, borderWidth: 0 }); ro.setText('cat'); ro.enableReadOnly();
  const two = f.createTextField('both'); two.addToPage(p1, { x: 250, y: 200, width: 100, height: 20, borderWidth: 0 }); two.addToPage(p2, { x: 250, y: 200, width: 100, height: 20, borderWidth: 0 }); two.setText('cat');
  const dd = f.createDropdown('dd'); dd.addOptions(['cat', 'dog']); dd.select('cat'); dd.addToPage(p1, { x: 50, y: 250, width: 100, height: 20 });
  f.createCheckBox('cb').addToPage(p1, { x: 300, y: 250, width: 14, height: 14 });
  return d.save();
}
const bytes = await fixture();
const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
const pages = [];
for (let i = 1; i <= doc.numPages; i++) { const p = await doc.getPage(i); const vp = p.getViewport({ scale: 1 }); pages.push({ w: vp.width, h: vp.height, rotate: p.rotate }); }
pdf.sources.push({ name: 'f.pdf', bytes, pdf: doc, pages });
const S = pdf.sources.length - 1;

const recs = [
  { id: 'p1', src: S, index: 0, rot: 0, crop: null },
  { id: 'p2', src: S, index: 1, rot: 90, crop: { x: 10, y: 20, w: 250, h: 300 }, skew: 3 }, // /Rotate 90 + rot 90 + crop + skew
];
store.resetDoc({ pages: recs, objs: [], forms: { [`${S}:name`]: 'Hello cat and cat' } }, 'f.pdf');
{
  const r = await fs.findFieldMatches('cat');
  // name: 2 (typed value), notes: 2, fixed: 1 (read-only still found), both: 1 (field counted once, shown on both widgets)
  ok(r.count === 6, 'count per field: typed value, multiline, read-only, two-widget field once', String(r.count));
  ok(r.hits.length === 7 && J(r.hits.map((h) => h.page)) === J(['p1', 'p1', 'p1', 'p1', 'p1', 'p2', 'p2']), 'hits: one per match on every widget, in page order', J(r.hits.map((h) => h.page)));
  ok(r.hits[0].x === r.hits[1].x && near([r.hits[0].x, r.hits[0].y, r.hits[0].w, r.hits[0].h], [50, 80, 150, 20]), 'hit = widget box in display space', J(r.hits[0]));
  ok((await fs.findFieldMatches('cat', { page: 'p2' })).hits.every((h) => h.page === 'p2'), 'page scope');
  ok((await fs.findFieldMatches('dog')).count === 0, 'dropdown and checkbox values are not searched');
  // geometry on the rotated, cropped, deskewed page: centre where the page matrix puts the widget's centre, upright size
  const p = await pdf.getPage(recs[1]);
  const M = pdf.pageMatrix(p, recs[1], 1);
  const anns = await p.getAnnotations();
  const fixed = anns.find((a) => a.fieldName === 'fixed');
  const cx = (fixed.rect[0] + fixed.rect[2]) / 2, cy = (fixed.rect[1] + fixed.rect[3]) / 2;
  const want = [M[0] * cx + M[2] * cy + M[4], M[1] * cx + M[3] * cy + M[5]];
  // /Rotate 90 + rot 90 = 180: the 120x30 box stays 120 wide; size kept upright
  const hb = r.hits.filter((x) => x.page === 'p2').find((x) => Math.abs(x.w - 120) < 1e-6 && Math.abs(x.h - 30) < 1e-6);
  ok(!!hb && near([hb.x + hb.w / 2, hb.y + hb.h / 2], want, 1e-6), 'rotated + cropped + deskewed page: hit centred where the page shows the widget, upright size', J([hb, want]));
  const vp = pdf.makeViewport(p, recs[1], 1);
  ok(!!hb && J(pdf.widgetRect(vp, pdf.skewTransform(recs[1], 1), fixed.rect)) === J({ x: hb.x, y: hb.y, w: hb.w, h: hb.h }), 'hit = widgetRect (the editor\'s widget placement)');
}
{
  const before = store.getState().doc;
  const plan = await fs.planFieldReplace('cat', 'dog');
  ok(J(plan.values) === J({ [`${S}:name`]: 'Hello dog and dog', [`${S}:notes`]: 'dog\nanother dog', [`${S}:both`]: 'dog' }) && plan.replaced === 5 && plan.readOnly === 1, 'replace plan', J(plan));
  // page replace found nothing: the field change is the undo step
  const res = fs.commitFieldReplace(plan, before, { replaced: 0, skipped: 0 });
  const after = store.getState().doc;
  ok(res.replaced === 5 && res.skipped === 1 && res.reason === 'Read-only form fields are left as they are.', 'result: replaced and skipped counted, reason', J(res));
  ok(after.forms[`${S}:notes`] === 'dog\nanother dog' && after.forms[`${S}:name`] === 'Hello dog and dog' && after.forms[`${S}:fixed`] === undefined, 'values set in doc.forms');
  store.undo();
  ok(store.getState().doc.forms === before.forms, 'one undo restores the values');
  // page replace changed the document (its own checkpoint) and moved the pages to a new source (rewrite)
  const NEW = S + 7;
  store.checkpoint();
  store.setDoc((d) => ({ ...d, pages: d.pages.map((p) => ({ ...p, src: NEW })), forms: { ...d.forms, [`${NEW}:name`]: d.forms[`${S}:name`] } }));
  const res2 = fs.commitFieldReplace(plan, before, { replaced: 3, skipped: 2, reason: 'Skewed text is left as it is.' });
  const d2 = store.getState().doc;
  ok(d2.forms[`${NEW}:name`] === 'Hello dog and dog' && d2.forms[`${NEW}:both`] === 'dog' && d2.forms[`${S}:both`] === 'dog', 'rewrite: values follow the pages to their new source key');
  ok(res2.replaced === 8 && res2.skipped === 3 && res2.reason === 'Skewed text is left as it is. Read-only form fields are left as they are.', 'combined result and reasons', J(res2));
  store.undo();
  ok(store.getState().doc === before, 'page replace and field values undo as one step');
}

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);

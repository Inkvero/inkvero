// Checks of the form features in Node:  node scripts/test-forms.mjs
// - reading order of form fields (packages/pdf-editor/src/formOrder.ts) and the /Annots order of the export (src/formExport.ts);
// - simple calculated fields (packages/pdf-editor/src/calc.ts, src/calcLive.ts): evaluator, /AA /C, /CO, /V; a source PDF's own scripts:
//   formats (number, percent, date, time, special), AFNumber_Keystroke, AFRange_Validate, wider expressions;
// - merged form PDFs: /CO carried, renamed fields followed in recognised scripts;
// - editor Tab order across pages (packages/pdf-editor/src/formTab.ts nextStop);
// - "Insert here" caret annotations (packages/pdf-editor/src/caret.ts) on normal and rotated pages, and converting a source /Caret.
// Loads the real packages/pdf-editor/src/*.ts modules with the resolve hook of test-export.mjs.
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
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

const { PDFDocument, PDFName, PDFDict, PDFArray, PDFHexString, PDFString, StandardFonts, degrees, decodePDFRawStream } = await import('pdf-lib');
const pdf = await import('../packages/pdf-editor/src/pdf.ts');
const store = await import('../packages/pdf-editor/src/store.ts');
const { readingOrder } = await import('../packages/pdf-editor/src/formOrder.ts');
const C = await import('../packages/pdf-editor/src/calc.ts');
const live = await import('../packages/pdf-editor/src/calcLive.ts');
const { nextStop } = await import('../packages/pdf-editor/src/formTab.ts');
const { annotToObjs, convertKind } = await import('../packages/pdf-editor/src/annots.ts');
const { buildPdf } = await import('../packages/pdf-editor/src/export.ts');
const FS = await import('../packages/pdf-editor/src/formsearch.ts');
const pdfjs = await import(legacy);

let failures = 0, passes = 0;
const ok = (cond, msg, extra = '') => {
  if (cond) passes++; else failures++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}${extra ? '  ' + extra : ''}`);
};
const eq = (a, b, msg) => ok(JSON.stringify(a) === JSON.stringify(b), msg, `got ${JSON.stringify(a)}${JSON.stringify(a) === JSON.stringify(b) ? '' : ' want ' + JSON.stringify(b)}`);
const near = (a, b, eps = 0.05) => Math.abs(a - b) <= eps;

// ---- reading order (pure) -------------------------------------------------------------------
{
  const box = (x, y, w = 50, h = 20, group) => ({ x, y, w, h, group });
  eq(readingOrder([box(300, 100), box(10, 100), box(10, 10)]), [2, 1, 0], 'rows top to bottom, left to right');
  // centres 8 apart, heights 20 and 30: within half the smaller (10) -> one row
  eq(readingOrder([box(200, 100, 50, 20), box(10, 103, 50, 30)]), [1, 0], 'slightly offset fields share a row');
  // 12 apart with height 20 -> two rows
  eq(readingOrder([box(200, 100, 50, 20), box(10, 112, 50, 20)]), [0, 1], 'further apart: two rows');
  // a tall field next to two short ones: the short ones' centres are 30 from the tall one's -> rows of their own
  eq(readingOrder([box(10, 0, 50, 100), box(100, 0, 50, 20), box(100, 60, 50, 20)]), [1, 0, 2], 'tall field: rows by centre');
  // columns (a two-column form): rows still win
  eq(readingOrder([box(10, 10), box(10, 40), box(300, 10), box(300, 40)]), [0, 2, 1, 3], 'two columns: row by row');
  // a radio group (r) spread over rows 1 and 3 stays together at its first member's place
  eq(readingOrder([box(10, 10), box(300, 10, 14, 14, 'r'), box(10, 50), box(300, 90, 14, 14, 'r'), box(10, 90)]), [0, 1, 3, 2, 4], 'radio group kept together');
  eq(readingOrder([]), [], 'no fields');
  eq(readingOrder([box(10, 10), box(10, 10)]), [0, 1], 'identical boxes keep input order');
}

// ---- evaluator (pure) ---------------------------------------------------------------------------
{
  eq(C.calculate('sum', ['1', '2.5', '']), 3.5, 'sum, empty counts 0');
  eq(C.calculate('product', ['2', '3', 'x']), 0, 'product with text counts 0');
  eq(C.calculate('product', ['2', '3', '4']), 24, 'product');
  eq(C.calculate('average', ['1', '2', '']), 1, 'average counts empty fields');
  eq(C.calculate('min', ['5', '-2', '7']), -2, 'minimum');
  eq(C.calculate('max', ['5', '-2', '7']), 7, 'maximum');
  eq(C.calculate('max', ['-5', '']), 0, 'max with an empty field (0)');
  eq(C.calculate('sum', []), 0, 'no fields: 0');
  eq(C.calculate('product', []), 0, 'no fields: 0 for product too (as pdf.js)');
  eq(C.calculate('sum', ['0.1', '0.2']), 0.3, 'rounded to 6 decimals');
  eq(C.calculate('sum', [' 1,5 ', '2']), 3.5, 'comma decimal and spaces (AFMakeNumber)');
  eq(C.formatNumber(3.5), '3.5', 'format: no trailing zeros');
  eq(C.formatNumber(2), '2', 'format: integer');
  eq(C.formatNumber(1 / 3), '0.333333', 'format: 6 decimals');
  eq(C.formatNumber(-0), '0', 'format: -0');
  eq(C.formatNumber(1234567.5), '1234567.5', 'format: large');
  eq(C.calcScript('sum', ['a', 'b "q"']), 'AFSimple_Calculate("SUM", new Array("a", "b \\"q\\""));', 'script, quoted name');
  eq(C.calcScript('average', []), 'AFSimple_Calculate("AVG", new Array());', 'script, no fields');
  const defs = [{ name: 'A', op: 'sum', fields: ['B'] }, { name: 'B', op: 'sum', fields: ['C'] }];
  eq(C.cycleThrough(defs, 'C', ['A']), ['C', 'A', 'B', 'C'], 'cycle C -> A -> B -> C found');
  eq(C.cycleThrough(defs, 'C', ['x']), null, 'no cycle');
  eq(C.cycleThrough(defs, 'A', ['A']), ['A', 'A'], 'self reference is a cycle');
  eq(C.cycleThrough(defs, 'B', ['A']), ['B', 'A', 'B'], 'changing B to read A: cycle');
  const vals = { x: '2', y: '3', t: 'abc' };
  const r = C.evaluate([
    { name: 'tot', op: 'sum', fields: ['x', 'y', 'sub', 'gone'] },
    { name: 'sub', op: 'product', fields: ['x', 'y', 't'] },
    { name: 'avg', op: 'average', fields: ['x', 'y', 'gone'] },
  ], (n) => vals[n]);
  eq([...r.results], [['sub', 0], ['tot', 5], ['avg', 2.5]], 'evaluate: chained, missing names skipped, text 0');
  eq(r.order, ['sub', 'tot', 'avg'], 'evaluate: calculation order puts sources first');
  const cyc = C.evaluate([{ name: 'P', op: 'sum', fields: ['Q'] }, { name: 'Q', op: 'sum', fields: ['P', 'x'] }], (n) => vals[n]);
  ok(!cyc.results.has('P'), 'evaluate: a field in a cycle is left out', JSON.stringify([...cyc.results]));
}

// ---- fixture --------------------------------------------------------------------------------------
async function fixture() {
  const d = await PDFDocument.create();
  const f = await d.embedFont(StandardFonts.Helvetica);
  const p1 = d.addPage([612, 792]), p2 = d.addPage([612, 792]);
  d.addPage([612, 792]);
  p2.setRotation(degrees(90));
  p1.drawText('LABEL-1', { x: 30, y: 30, size: 10, font: f });
  const form = d.getForm();
  // page 1, top-down in display: row 1 = c (left), a (right); row 2 = b; row 3 = d; added in a scrambled order
  form.createTextField('b').addToPage(p1, { x: 50, y: 600, width: 120, height: 20 });
  form.createTextField('a').addToPage(p1, { x: 300, y: 702, width: 120, height: 20 });
  const rg = form.createRadioGroup('rg');
  rg.addOptionToPage('one', p1, { x: 450, y: 700, width: 14, height: 14 }); // row 1, far right
  form.createTextField('d').addToPage(p1, { x: 50, y: 500, width: 120, height: 20 });
  form.createTextField('c').addToPage(p1, { x: 50, y: 700, width: 120, height: 24 });
  rg.addOptionToPage('two', p1, { x: 450, y: 500, width: 14, height: 14 }); // row 3
  form.createTextField('pre').addToPage(p1, { x: 300, y: 400, width: 120, height: 20 });
  // page 2 (/Rotate 90): user-space rows become display columns
  form.createTextField('r1').addToPage(p2, { x: 100, y: 500, width: 100, height: 20 });
  form.createTextField('r2').addToPage(p2, { x: 300, y: 500, width: 100, height: 20 });
  form.createTextField('r3').addToPage(p2, { x: 100, y: 300, width: 100, height: 20 });
  // a sticky note between the widgets of page 1 (its slot must not move)
  const c = d.context;
  const note = c.register(c.obj({ Type: 'Annot', Subtype: 'Text', Rect: [10, 10, 30, 30], Contents: PDFString.of('hi') }));
  const ann = p1.node.Annots();
  ann.insert(2, note);
  // an existing calculated field: pre = a + b, already in /CO
  const pre = form.getTextField('pre');
  pre.acroField.dict.set(PDFName.of('AA'), c.obj({ C: c.obj({ S: 'JavaScript', JS: PDFString.of('AFSimple_Calculate("SUM", new Array("a", "b"));') }) }));
  form.acroForm.dict.set(PDFName.of('CO'), c.obj([pre.ref]));
  form.getTextField('a').setText('2');
  return d.save();
}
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
const S = await addSource(await fixture(), 'forms.pdf');

let n = 0;
const base = { rot: 0, color: '#111111', fill: '', stroke: 2, font: 'Helvetica', size: 14, bold: false, italic: false };
const obj = (page, type, box, extra = {}) => ({ ...base, id: 'o' + n++, page, type, ...box, ...extra });
const pages = [
  { id: 'p1', src: S, index: 0, rot: 0, crop: null },
  { id: 'p2', src: S, index: 1, rot: 0, crop: null },
  { id: 'p3', src: S, index: 2, rot: 90, crop: { x: 20, y: 30, w: 600, h: 500 } },
];
const objs = [
  // Inkvero fields on page 1 (display coords, y down): x left of c's row? no: a row of its own near the bottom
  obj('p1', 'field', { x: 300, y: 300, w: 100, h: 20 }, { kind: 'text', name: 'x' }),
  obj('p1', 'field', { x: 50, y: 300, w: 100, h: 20 }, { kind: 'text', name: 'total', calc: { op: 'sum', fields: ['a', 'b', 'x', 'pre', 'gone'] } }),
  obj('p1', 'field', { x: 50, y: 340, w: 100, h: 20 }, { kind: 'text', name: 'avg', calc: { op: 'average', fields: ['a', 'b', 'gone'] } }),
  obj('p1', 'field', { x: 200, y: 340, w: 100, h: 20 }, { kind: 'text', name: 'twice', calc: { op: 'product', fields: ['total', 'two'] } }),
  obj('p1', 'field', { x: 350, y: 340, w: 60, h: 20 }, { kind: 'text', name: 'two' }),
  obj('p1', 'field', { x: 50, y: 380, w: 100, h: 20 }, { kind: 'text', name: 'lo', calc: { op: 'min', fields: ['a', 'b'] } }),
  obj('p1', 'field', { x: 200, y: 380, w: 100, h: 20 }, { kind: 'text', name: 'hi', calc: { op: 'max', fields: ['a', 'b'] } }),
  obj('p1', 'caret', { x: 100, y: 150, w: 14, h: 12 }, { color: '#1a56db', text: 'insert “word” here' }),
  obj('p3', 'caret', { x: 100, y: 150, w: 14, h: 12 }, { color: '#d92d20', text: 'rotated' }),
  obj('p3', 'field', { x: 300, y: 100, w: 100, h: 20 }, { kind: 'text', name: 'q2' }),
  obj('p3', 'field', { x: 50, y: 100, w: 100, h: 20 }, { kind: 'text', name: 'q1' }),
];
store.resetDoc({ pages, objs, forms: { [`${S}:b`]: '3,5', [`${S}:d`]: 'text' } }, 'forms.pdf');

// ---- editor: live values ---------------------------------------------------------------------------
{
  live.liveResults(); // starts reading the source's fields
  await new Promise((r) => setTimeout(r, 300));
  const r = live.liveResults();
  // a = 2 (file), b = 3.5 (typed, comma), x = '' (Inkvero field), pre = 5.5 (the source's own SUM of a, b), gone skipped
  eq(r.get(`${S}:pre`), 5.5, 'live: the source field pre = a + b (its own AFSimple_Calculate)');
  eq(r.get('total'), 11, 'live: total = a + b + x + pre');
  eq(r.get('avg'), 2.75, 'live: average skips a missing name');
  eq(r.get('twice'), 0, 'live: product of a calculated field and an empty one');
  eq([r.get('lo'), r.get('hi')], [2, 3.5], 'live: min and max');
  const doc = store.getState().doc;
  const names = live.textFieldNames(doc);
  ok(['a', 'b', 'c', 'd', 'pre', 'r1', 'x', 'total', 'q1'].every((k) => names.includes(k)) && !names.includes('rg'), 'text field names: source + Inkvero, no radio', JSON.stringify(names));
  eq([live.fieldExists(doc, 'a'), live.fieldExists(doc, 'x'), live.fieldExists(doc, 'gone')], [true, true, false], 'field exists');
}

// ---- editor: Tab order ------------------------------------------------------------------------------
{
  const ids = new Map();
  for (const rec of pages) {
    const p = await pdf.getPage(rec);
    for (const a of await p.getAnnotations()) if (a.fieldName) ids.set(a.id, `${a.fieldName}`);
  }
  const idOf = (name) => [...ids].find(([, v]) => v === name)[0];
  const walk = async (from, dir, steps) => {
    const out = []; let cur = from;
    for (let i = 0; i < steps; i++) { const s = await nextStop(cur[0], cur[1], dir); if (!s) break; out.push(ids.get(s[1])); cur = s; }
    return out;
  };
  // page 1: c a rg(one) b d pre ; page 2 (rotated): r3 r1 r2 ; page 3 has none (Inkvero fields are not live)
  eq(await walk(['p1', idOf('c')], 1, 9), ['a', 'rg', 'b', 'd', 'pre', 'r3', 'r1', 'r2', 'c'], 'Tab: reading order across pages, radio group once, wraps');
  eq(await walk(['p1', idOf('c')], -1, 4), ['r2', 'r1', 'r3', 'pre'], 'Shift+Tab: backwards, wraps to the last page with fields');
}

// ---- export ------------------------------------------------------------------------------------------
const bytes = await buildPdf();
mkdirSync(path.join(root, 'node_modules/.tmp'), { recursive: true });
writeFileSync(path.join(root, 'node_modules/.tmp/test-forms-out.pdf'), bytes);
const out = await PDFDocument.load(bytes);
const ctx = out.context;
const nameOf = (d) => {
  const t = d.lookupMaybe(PDFName.of('T'), PDFString, PDFHexString) ?? d.lookupMaybe(PDFName.of('Parent'), PDFDict)?.lookupMaybe(PDFName.of('T'), PDFString, PDFHexString);
  return t ? t.decodeText() : 'annot:' + d.get(PDFName.of('Subtype'))?.decodeText();
};
const isWidget = (d) => d.get(PDFName.of('Subtype'))?.decodeText() === 'Widget';
const annotNames = (i) => out.getPages()[i].node.Annots().asArray().map((r) => ctx.lookup(r, PDFDict)).map((d) => (isWidget(d) ? nameOf(d) : 'annot:' + d.get(PDFName.of('Subtype')).decodeText()));
{
  // page 1: rows c a rg(one+two) / b / d / pre / total x / avg twice two / lo hi; the note keeps slot 2; the caret
  // was added after the fields
  const p1 = annotNames(0);
  const widgets = p1.filter((s) => !s.startsWith('annot:'));
  eq(widgets.length, 14, 'page 1 widget count');
  eq(p1.indexOf('annot:Text'), 2, 'the sticky note keeps its slot in /Annots');
  // display y of the Inkvero fields: 300..400 (user y 392..492): between pre (y 400..420 -> display 372..392)? compute from the rects instead
  const rects = out.getPages()[0].node.Annots().asArray().map((r) => ctx.lookup(r, PDFDict))
    .filter((d) => d.get(PDFName.of('Subtype'))?.decodeText() === 'Widget')
    .map((d) => { const a = d.lookup(PDFName.of('Rect'), PDFArray).asArray().map((v) => v.asNumber()); return { x: Math.min(a[0], a[2]), y: 792 - Math.max(a[1], a[3]), w: Math.abs(a[2] - a[0]), h: Math.abs(a[3] - a[1]), group: nameOf(d) === 'rg' ? 'rg' : undefined }; });
  eq(readingOrder(rects), rects.map((_, i) => i), 'page 1 widgets are in reading order in /Annots');
  eq(widgets.slice(0, 4), ['c', 'a', 'rg', 'rg'], 'page 1 starts c, a, radio group');
  eq(annotNames(1), ['r3', 'r1', 'r2'], 'rotated page: display reading order');
  const p3 = annotNames(2).filter((s) => !s.startsWith('annot:'));
  eq(p3, ['q1', 'q2'], 'user-rotated cropped page: Inkvero fields in reading order');
  ok(!out.getPages()[0].node.has(PDFName.of('Tabs')), 'no /Tabs written');
}
{
  const form = out.getForm();
  const tf = (k) => form.getTextField(k);
  eq([tf('total').getText(), tf('avg').getText(), tf('twice').getText(), tf('lo').getText(), tf('hi').getText()], ['11', '2.75', '0', '2', '3.5'], 'exported /V of calculated fields');
  eq(tf('pre').getText(), '5.5', 'exported /V of the source\'s own calculated field');
  const js = (k) => {
    const aa = tf(k).acroField.dict.lookup(PDFName.of('AA'), PDFDict);
    const c = aa.lookup(PDFName.of('C'), PDFDict);
    return [c.get(PDFName.of('S')).decodeText(), c.lookup(PDFName.of('JS')).decodeText()];
  };
  eq(js('total'), ['JavaScript', 'AFSimple_Calculate("SUM", new Array("a", "b", "x", "pre"));'], '/AA /C of total (missing name dropped)');
  eq(js('avg')[1], 'AFSimple_Calculate("AVG", new Array("a", "b"));', '/AA /C of avg');
  eq(js('twice')[1], 'AFSimple_Calculate("PRD", new Array("total", "two"));', '/AA /C of twice');
  ok(js('lo')[1].startsWith('AFSimple_Calculate("MIN"') && js('hi')[1].startsWith('AFSimple_Calculate("MAX"'), 'min / max function names');
  const co = form.acroForm.dict.lookup(PDFName.of('CO'), PDFArray).asArray().map((r) => nameOf(ctx.lookup(r, PDFDict)));
  eq(co, ['pre', 'total', 'avg', 'twice', 'lo', 'hi'], '/CO keeps the existing entry, then ours with total before twice');
  ok(!tf('total').isReadOnly(), 'calculated field not forced read-only');
  ok(!!tf('pre').acroField.dict.lookup(PDFName.of('AA')), 'existing calculation kept');
}
{
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const fo = Object.fromEntries(await doc.getFieldObjects());
  eq(fo.total?.find((f) => f.type)?.value, '11', 'pdf.js reads the value of total');
  const calcJs = fo.total?.map((f) => f.actions?.get?.('Calculate')?.[0]).find(Boolean);
  ok(!!calcJs?.includes('AFSimple_Calculate("SUM"'), 'pdf.js sees the calculate action', calcJs);
  const order = await doc.getCalculationOrderIds();
  const idName = new Map(Object.entries(fo).map(([k, v]) => [v[0].id, k]));
  eq(order?.map((id) => idName.get(id)), ['pre', 'total', 'avg', 'twice', 'lo', 'hi'], 'pdf.js calculation order');

  // carets
  const pg = [await doc.getPage(1), await doc.getPage(3)];
  const carets = await Promise.all(pg.map(async (p) => (await p.getAnnotations()).filter((a) => a.subtype === 'Caret')));
  eq(carets.map((l) => l.length), [1, 1], 'pdf.js sees one caret on each page');
  const c1 = carets[0][0];
  ok(c1.rect.every((v, i) => near(v, [100, 792 - 162, 114, 792 - 150][i])), 'caret rect, normal page', JSON.stringify(c1.rect));
  eq(c1.contentsObj?.str, 'insert “word” here', 'caret contents');
  // page 3: user rot 90 + crop; the rect maps back onto the display box through the viewport
  const vp = pdf.makeViewport(await pdf.getPage(pages[2]), pages[2], 1); // the source page: same user space
  const r3 = carets[1][0].rect;
  const corners = [[r3[0], r3[1]], [r3[2], r3[3]]].map(([x, y]) => vp.convertToViewportPoint(x, y));
  const dx = Math.min(corners[0][0], corners[1][0]), dy = Math.min(corners[0][1], corners[1][1]);
  const dw = Math.abs(corners[0][0] - corners[1][0]), dh = Math.abs(corners[0][1] - corners[1][1]);
  ok(near(dx, 100) && near(dy, 150) && near(dw, 14) && near(dh, 12), 'caret rect, rotated cropped page', JSON.stringify([dx, dy, dw, dh]));
  const caretDicts = [0, 2].map((i) => out.getPages()[i].node.Annots().asArray().map((r) => ctx.lookup(r, PDFDict)).find((d) => d.get(PDFName.of('Subtype'))?.decodeText() === 'Caret'));
  for (const [i, d] of caretDicts.entries()) {
    const ap = d.lookup(PDFName.of('AP'), PDFDict).lookup(PDFName.of('N'));
    ok(!!ap && /\sc\s/.test(new TextDecoder().decode(decodePDFRawStream(ap).decode())), `caret ${i + 1}: appearance stream draws curves`);
    eq(d.lookup(PDFName.of('RD'), PDFArray).asArray().map((v) => v.asNumber()), [0, 0, 0, 0], `caret ${i + 1}: /RD`);
    eq(d.lookup(PDFName.of('F')).asNumber(), 4, `caret ${i + 1}: print flag`);
  }
  eq(caretDicts[1].lookup(PDFName.of('C'), PDFArray).asArray().map((v) => +v.asNumber().toFixed(3)), [0.851, 0.176, 0.125], 'caret colour');
  // the appearance is upright on the rotated page: its BBox is the rect, the matrix maps display to user space
  ok(carets[1][0].hasAppearance !== false, 'pdf.js: caret on the rotated page has an appearance');
}

// ---- converting a source /Caret ---------------------------------------------------------------------------
{
  const a = { subtype: 'Caret', id: '9R', key: 'k', box: { x: 10, y: 20, w: 14, h: 12 }, contents: 'add a comma', color: '#ff0000', stroke: 1, author: 'Ann' };
  eq(convertKind(a), 'caret', 'a source /Caret converts to a caret object');
  const [o] = annotToObjs(a, 'p1', { replies: [{ ...a, contents: 'agreed', author: 'Bob' }] });
  eq([o.type, o.x, o.y, o.w, o.h, o.color, o.text], ['caret', 10, 20, 14, 12, '#ff0000', 'add a comma\n\nBob: agreed'], 'converted caret: box, colour, text with replies');
}

// ---- a source PDF's own calculations (calc.ts parse / format, calcLive.ts sourceCalcs) ----------------------------
{
  const P = C.parseCalcScript;
  eq(P('AFSimple_Calculate("SUM", new Array("a", "b"));'), { op: 'sum', fields: ['a', 'b'], text: 'sum of a, b' }, 'parse: SUM new Array');
  eq(P(" AFSimple_Calculate( 'PRD' , [ 'q', 'p.x' ] ) ").fields, ['q', 'p.x'], 'parse: array literal, single quotes, no semicolon');
  eq(P('AFSimple_Calculate("AVG", "a, b,c")')?.fields, ['a', 'b', 'c'], 'parse: comma list string (AFMakeArrayFromList)');
  eq(P('AFSimple_Calculate("MAX", new Array());')?.fields, [], 'parse: empty list');
  eq(P('AFSimple_Calculate("MEDIAN", new Array("a"));'), null, 'parse: unknown function name');
  eq(P('AFSimple_Calculate("SUM", new Array("a")); app.alert("x");'), null, 'parse: a second statement');
  eq(P('AFPercent_Calculate("SUM", new Array("a"));'), null, 'parse: other AF function');
  eq(P('var x = this.getField("a").value; event.value = x * 2;'), null, 'parse: custom script');
  const e = P('event.value = this.getField("qty").value * getField("price").value + 2;');
  eq([e?.fields, e?.text], [['qty', 'price'], 'qty * price + 2'], 'parse: expression with getField');
  eq(C.evalExpr(e.expr, ['3', '1,5']), 6.5, 'expression value (comma decimal)');
  const e2 = P('event.value = (getField("a").value - getField("b").value) / -2;');
  eq([e2?.text, C.evalExpr(e2.expr, ['1', '5'])], ['(a - b) / -2', 2], 'expression: parentheses, unary minus');
  eq(C.evalExpr(P('event.value = getField("a").value / getField("b").value').expr, ['1', '']), null, 'expression: division by zero gives no result');
  eq(P('event.value = getField("a").value + ;'), null, 'parse: broken expression');
  eq(P('event.value = getField("a").valueOf();'), null, 'parse: method call is not recognised');
  const F = C.parseNumberFormat;
  eq(F('AFNumber_Format(2, 0, 0, 0, "$", true);'), { dec: 2, sep: 0, neg: 0, currency: '$', prepend: true }, 'parse format');
  eq(F('AFNumber_Format(2, 0, 0, 0, "", true); app.beep();'), null, 'format: a second statement');
  eq(F('AFDate_FormatEx("dd/mm/yy");'), null, 'format: a date format is not recognised');
  const fmt = (n, ...a) => C.formatAF(n, F(`AFNumber_Format(${a.join(', ')});`));
  eq(fmt(1234567.456, 2, 0, 0, 0, '""', 'true'), '1,234,567.46', 'format: 2 decimals, style 0');
  eq(fmt(1234567.456, 2, 1, 0, 0, '""', 'true'), '1234567.46', 'format: style 1, no thousands');
  eq(fmt(1234567.456, 2, 2, 0, 0, '" €"', 'false'), '1.234.567,46 €', 'format: style 2, currency after');
  eq(fmt(1234.5, 1, 3, 0, 0, '""', 'true'), '1234,5', 'format: style 3');
  eq(fmt(1234.5, 0, 4, 0, 0, '""', 'true'), "1'235", 'format: style 4, no decimals');
  eq(fmt(-1234.5, 2, 0, 0, 0, '"$"', 'true'), '-$1,234.50', 'format: minus before the currency');
  eq(fmt(-1234.5, 2, 0, 0, 0, '" kr"', 'false'), '-1,234.50 kr', 'format: minus, currency after');
  eq(fmt(-1234.5, 2, 0, 2, 0, '"$"', 'true'), '($1,234.50)', 'format: negative in parentheses');
  eq(fmt(-5, 2, 0, 1, 0, '""', 'true'), '5.00', 'format: red style (colour not kept, no sign)');
  eq(fmt(-0.001, 2, 0, 2, 0, '""', 'true'), '0.00', 'format: rounds to zero without a sign');
}

async function invoice() {
  const d = await PDFDocument.create();
  const p = d.addPage([612, 792]);
  const form = d.getForm(), c = d.context;
  let y = 740;
  const text = (name, value) => {
    const t = form.createTextField(name); t.addToPage(p, { x: 300, y, width: 150, height: 20 });
    p.drawText(name, { x: 200, y: y + 6, size: 10 }); y -= 26;
    if (value !== undefined) t.setText(value);
    return t;
  };
  const js = (s) => c.obj({ S: 'JavaScript', JS: PDFHexString.fromText(s) });
  const calc = (t, script, format) => t.acroField.dict.set(PDFName.of('AA'), c.obj({ C: js(script), ...(format ? { F: js(format) } : {}) }));
  text('qty1', '2'); text('price1', '1500.25'); text('qty2'); text('price2', '10');
  text('items.a', '1'); text('items.b', '2'); text('empty');
  const line1 = text('line1'), line2 = text('line2'), sub = text('sub'), grand = text('grand', '999');
  const diff = text('diff'), avg = text('avg'), custom = text('custom', 'keep'), cy1 = text('cy1'), cy2 = text('cy2'), notco = text('notco');
  calc(line1, "AFSimple_Calculate('PRD', ['qty1', 'price1'])");
  calc(line2, 'event.value = this.getField("qty2").value * this.getField("price2").value;');
  calc(sub, 'AFSimple_Calculate("SUM", new Array("line1", "line2"));', 'AFNumber_Format(2, 0, 0, 0, "", true);');
  calc(grand, 'AFSimple_Calculate("SUM", new Array("sub", "items"));', 'AFNumber_Format(2, 0, 2, 0, "$ ", true);');
  calc(diff, 'event.value = 1000 - this.getField("sub").value;', 'AFNumber_Format(2, 2, 2, 0, " €", false);');
  calc(avg, 'AFSimple_Calculate("AVG", new Array("qty1", "qty2", "empty"));');
  calc(custom, 'var x = this.getField("qty1").value;\nevent.value = x * 2;');
  calc(cy1, 'AFSimple_Calculate("SUM", new Array("cy2"));');
  calc(cy2, 'AFSimple_Calculate("SUM", new Array("cy1", "qty1"));');
  calc(notco, 'AFSimple_Calculate("SUM", new Array("qty1"));');
  form.acroForm.dict.set(PDFName.of('CO'), c.obj([line1, line2, sub, grand, diff, avg, custom, cy1, cy2].map((t) => t.ref)));
  return d.save();
}
{
  const bytesIn = await invoice();
  writeFileSync(path.join(root, 'node_modules/.tmp/calc-invoice.pdf'), bytesIn);
  const SI = await addSource(bytesIn, 'calc-invoice.pdf');
  store.resetDoc({ pages: [{ id: 'i1', src: SI, index: 0, rot: 0, crop: null }], objs: [
    obj('i1', 'field', { x: 20, y: 700, w: 100, h: 20 }, { kind: 'text', name: 'mine', calc: { op: 'sum', fields: ['grand', 'qty1'] } }),
  ], forms: {} }, 'calc-invoice.pdf');
  const k = (n) => `${SI}:${n}`;
  await live.fieldsReady(store.getState().doc);
  const got = () => {
    const m = live.sourceCalcs(store.getState().doc);
    return Object.fromEntries([...m].map(([key, r]) => [key.slice(String(SI).length + 1), r.display]));
  };
  eq(got(), { line1: '3000.5', line2: '0', sub: '3,000.50', grand: '$ 3,003.50', diff: '(2.000,50 €)', avg: '0.666667' },
    'source calcs: PRD line, expression line, SUM, SUM over a parent, formats, AVG with empty fields; custom, cycle and not-in-/CO left out');
  eq(live.sourceCalcs(store.getState().doc).get(k('grand')).text, 'sum of sub, items', 'tooltip text');
  eq(live.liveResults().get('mine'), 3005.5, 'an Inkvero calculation reads the source field\'s calculated value');
  ok(!live.sourceCalcs(store.getState().doc).has(k('custom')), 'unrecognised script: not calculated (field stays typeable)');

  // typing: one checkpoint + setDoc, as FormWidget's setForm does
  ok(!store.canUndo(), 'no undo step before typing');
  store.checkpoint('form:' + k('qty2'));
  store.setDoc((d) => ({ ...d, forms: { ...d.forms, [k('qty2')]: '3', [k('custom')]: 'typed' } }));
  eq([got().line2, got().sub, got().grand, got().diff, got().avg], ['30', '3,030.50', '$ 3,033.50', '(2.030,50 €)', '1.666667'], 'after typing qty2 = 3');
  eq(live.liveResults().get('mine'), 3035.5, 'Inkvero calculation follows');
  const found = await FS.findFieldMatches('3,033');
  eq(found.count, 1, 'find in form values sees the calculated display value');
  const plan = await FS.planFieldReplace('3,033', 'x');
  eq([plan.replaced, plan.readOnly], [0, 1], 'replace leaves the calculated field alone');

  const outBytes = await buildPdf();
  writeFileSync(path.join(root, 'node_modules/.tmp/calc-invoice-out.pdf'), outBytes);
  const o = await PDFDocument.load(outBytes);
  const f = o.getForm();
  const V = (n) => f.getTextField(n).acroField.dict.lookup(PDFName.of('V'))?.decodeText();
  eq(['line1', 'line2', 'sub', 'grand', 'diff', 'avg', 'custom', 'cy1', 'notco'].map(V),
    ['3000.5', '30', '3030.5', '3033.5', '-2030.5', '1.666667', 'typed', undefined, undefined], 'export: /V plain numbers, custom as typed, cycle and not-in-/CO untouched');
  eq(f.acroForm.dict.lookup(PDFName.of('CO'), PDFArray).size(), 10, 'export: /CO kept (plus the Inkvero field mine)');
  ok(f.getTextField('grand').acroField.dict.lookup(PDFName.of('AA'), PDFDict).lookup(PDFName.of('F'), PDFDict).lookup(PDFName.of('JS')).decodeText().startsWith('AFNumber_Format'), 'export: /AA /F kept');
  const pd = await pdfjs.getDocument({ data: outBytes.slice() }).promise;
  const ann = await (await pd.getPage(1)).getAnnotations();
  const shown = (n) => ann.find((a) => a.fieldName === n)?.textContent?.join('');
  eq([shown('grand'), shown('diff'), shown('sub'), shown('line2')], ['$ 3,033.50', '(2.030,50 €)', '3,030.50', '30'], 'export: appearances show the formatted values (pdf.js)');
  eq(o.getForm().getTextField('mine').getText(), '3035.5', 'export: Inkvero field reading a source calculation');

  // undo: the typing was one step and the results follow
  store.undo();
  ok(!store.canUndo(), 'one undo step for the typed value');
  eq(got().grand, '$ 3,003.50', 'after undo the total is back');
}

// ---- more recognised scripts: formats, keystroke, range, wider expressions (calc.ts) -----------------------------
{
  const PF = C.parseFormat, FV = (v, js) => C.formatValue(v, PF(js));
  eq(PF('AFPercent_Format(2, 0);'), { k: 'percent', dec: 2, sep: 0, prepend: false }, 'parse: AFPercent_Format');
  eq(FV('0.125', 'AFPercent_Format(1, 0)'), '12.5%', 'percent: value x 100');
  eq(FV('12.3456', 'AFPercent_Format(2, 0)'), '1,234.56%', 'percent: thousands separator');
  eq(FV('0,5', 'AFPercent_Format(0, 2, true)'), '%50', 'percent: comma decimal, prepended');
  eq(FV('-0.25', 'AFPercent_Format(0, 1)'), '-25%', 'percent: negative');
  eq(FV(0.4, 'AFPercent_Format(0, 0)'), '40%', 'percent: a calculated number');
  eq(FV('abc', 'AFPercent_Format(2, 0)'), null, 'percent: not a number -> as typed');
  eq(FV('', 'AFPercent_Format(2, 0)'), '', 'percent: empty stays empty');
  eq(PF('AFPercent_Format(2, 0, true, 1);'), null, 'percent: too many arguments');
  // dates
  eq(PF('AFDate_FormatEx("dd/mm/yyyy");'), { k: 'date', fmt: 'dd/mm/yyyy' }, 'parse: AFDate_FormatEx');
  eq(PF('AFDate_Format(2)'), { k: 'date', fmt: 'mm/dd/yy' }, 'parse: AFDate_Format preset 2');
  eq(PF('AFTime_Format(1)'), { k: 'date', fmt: 'h:MM tt' }, 'parse: AFTime_Format preset 1');
  eq(PF('AFDate_Format(99)'), null, 'parse: unknown preset');
  eq(PF('AFDate_FormatEx(fmt)'), null, 'parse: a variable argument is not recognised');
  const D = (v, f) => FV(v, `AFDate_FormatEx("${f}")`);
  eq(D('5/3/2026', 'dd/mm/yyyy'), '05/03/2026', 'date: numbers in the format\'s order, padded');
  eq(D('5.3.26', 'dd/mm/yyyy'), '05/03/2026', 'date: two-digit year 20xx, dots');
  eq(D('5/3/75', 'd mmmm yyyy'), '5 March 1975', 'date: 19xx from 50, month name');
  eq(D('March 5, 2026', 'dd/mm/yyyy'), '05/03/2026', 'date: month written as a name');
  eq(D('5 mar 2026', 'mmm d, yyyy'), 'Mar 5, 2026', 'date: short month name');
  eq(D('2026-03-05', 'mm/dd/yy'), '03/05/26', 'date: ISO');
  eq(D('3/5/2026', 'dddd, mmmm d, yyyy'), 'Thursday, March 5, 2026', 'date: weekday (m/d order of the format)');
  eq(D('31/2/2026', 'dd/mm/yyyy'), null, 'date: 31 February -> as typed');
  eq(D('13/13/2026', 'dd/mm/yyyy'), null, 'date: month 13 -> as typed');
  eq(D('tomorrow', 'dd/mm/yyyy'), null, 'date: a word -> as typed');
  eq(D('5/3', 'dd/mm/yyyy'), null, 'date: year missing -> as typed');
  eq(D('5/3/2026/1', 'dd/mm/yyyy'), null, 'date: too many numbers -> as typed');
  eq(FV('3/5/26 2:07 pm', 'AFDate_Format(13)'), '3/5/26 14:07', 'date preset 13 with a time');
  eq(FV('3/5/26', 'AFDate_Format(12)'), '3/5/26 12:00 am', 'date preset 12, time left off');
  // times
  const T = (v, n) => FV(v, `AFTime_Format(${n})`);
  eq(T('14:5', 0), '14:05', 'time 0: HH:MM');
  eq(T('14:05', 1), '2:05 pm', 'time 1: h:MM tt');
  eq(T('2:05 pm', 2), '14:05:00', 'time 2: HH:MM:ss from am/pm');
  eq(T('9:15:30', 3), '9:15:30 am', 'time 3: h:MM:ss tt');
  eq(T('12:00 am', 0), '00:00', 'time: 12 am is midnight');
  eq(T('25:00', 0), null, 'time: hour 25 -> as typed');
  eq(T('13:00 pm', 0), null, 'time: 13 pm -> as typed');
  // special
  const S = (v, n) => FV(v, `AFSpecial_Format(${n})`);
  eq([S('12345', 0), S('1234', 0)], ['12345', null], 'special 0: zip');
  eq([S('123456789', 1), S('12345-6789', 1), S('12345', 1)], ['12345-6789', '12345-6789', null], 'special 1: zip+4');
  eq([S('5551234567', 2), S('555 123 4567', 2), S('1234567', 2), S('12345', 2)], ['(555) 123-4567', '(555) 123-4567', '123-4567', null], 'special 2: phone');
  eq([S('123456789', 3), S('123-45-6789', 3), S('12345678x', 3)], ['123-45-6789', '123-45-6789', null], 'special 3: SSN');
  eq(PF('AFSpecial_Format(4)'), null, 'special: unknown kind');
  // keystroke and range
  ok(C.isNumberKeystroke('AFNumber_Keystroke(2, 0, 0, 0, "", true);') && !C.isNumberKeystroke('AFPercent_Keystroke(2, 0);'), 'AFNumber_Keystroke: a numeric field (only it)');
  const PR = C.parseRange;
  eq(PR('AFRange_Validate(true, 0, true, 100);'), { min: 0, max: 100 }, 'parse: AFRange_Validate both');
  eq(PR('AFRange_Validate(false, 0, true, 10)'), { min: null, max: 10 }, 'parse: AFRange_Validate max only');
  eq(PR('AFRange_Validate(true, -5, false, 0)'), { min: -5, max: null }, 'parse: AFRange_Validate min only (negative)');
  eq(PR('AFRange_Validate(false, 0, false, 0)'), null, 'parse: no bound');
  eq(PR('AFRange_Validate(true, 0, true, 100); app.alert(1)'), null, 'parse: range with a second statement');
  const r = PR('AFRange_Validate(true, 0, true, 100)');
  eq([C.rangeHint('50', r), C.rangeHint('0', r), C.rangeHint('100', r), C.rangeHint('', r), C.rangeHint('abc', r)], [null, null, null, null, null], 'range: inside, bounds inclusive, empty and text not checked');
  eq(C.rangeHint('101', r), 'Out of range: must be from 0 to 100', 'range: above');
  eq(C.rangeHint('-1,5', r), 'Out of range: must be from 0 to 100', 'range: below (comma decimal)');
  eq(C.rangeHint(11, PR('AFRange_Validate(false, 0, true, 10)')), 'Out of range: must be at most 10', 'range: max only hint');
  // wider expressions
  const P = C.parseCalcScript;
  const e = P('event.value = AFMakeNumber(getField("a").value) * AFMakeNumber(getField("b").value);');
  eq([e?.fields, e?.text, C.evalExpr(e.expr, ['2', '3,5'])], [['a', 'b'], 'a * b', 7], 'expr: AFMakeNumber(x)');
  const e2 = P('event.value = Number(this.getField("a").valueAsString) + +this.getField("b").value - Number(2);');
  eq([e2?.text, C.evalExpr(e2.expr, ['1', '5'])], ['a + b - 2', 4], 'expr: Number(x), unary +, valueAsString');
  eq(P('event.value = AFMakeNumber(getField("a").value, 2);'), null, 'expr: AFMakeNumber with two arguments');
  eq(P('var v = getField("a").value; event.value = v;'), null, 'expr: var statement still not recognised');
  eq(P('event.value = Math.round(getField("a").value);'), null, 'expr: Math.round not recognised');
  // renaming field names in recognised scripts
  const ren = new Map([['a', 'a_2'], ['grp', 'grp_2']]);
  eq(C.renameInCalcScript('AFSimple_Calculate("SUM", new Array("a", "b", "grp.x", "ab"));', ren), 'AFSimple_Calculate("SUM", new Array("a_2", "b", "grp_2.x", "ab"));', 'rename: AFSimple_Calculate array, kid of a renamed root');
  eq(C.renameInCalcScript("AFSimple_Calculate('AVG', 'a, b,grp')", ren), 'AFSimple_Calculate(\'AVG\', "a_2, b,grp_2")', 'rename: comma list string');
  eq(C.renameInCalcScript('event.value = AFMakeNumber(this.getField("a").value) * 2;', ren), 'event.value = AFMakeNumber(this.getField("a_2").value) * 2;', 'rename: expression');
  eq(C.renameInCalcScript('AFSimple_Calculate("SUM", new Array("b"));', ren), 'AFSimple_Calculate("SUM", new Array("b"));', 'rename: nothing to rename');
  eq(C.renameInCalcScript('var x = getField("a").value; event.value = x;', ren), null, 'rename: unrecognised script -> null');
  ok(C.mentionsField('var x = getField("a").value;', ['a']) && C.mentionsField("f('grp.x')", ['grp']) && C.mentionsField('AFSimple_Calculate("SUM", "b, a")', ['a']), 'mentionsField: quoted names, kids, comma lists');
  ok(!C.mentionsField('var abc = getField("ab").value; // a', ['a']), 'mentionsField: other names do not count');
}

// ---- typed values in formatted fields, range, numeric, read-only and hidden calculated fields -----------------------
async function formatted() {
  const d = await PDFDocument.create();
  const p = d.addPage([612, 792]);
  const form = d.getForm(), c = d.context;
  let y = 740;
  const js = (s) => c.obj({ S: 'JavaScript', JS: PDFHexString.fromText(s) });
  const text = (name, aa, value) => {
    const t = form.createTextField(name); t.addToPage(p, { x: 300, y, width: 180, height: 20 }); y -= 26;
    if (value !== undefined) t.setText(value);
    if (aa) t.acroField.dict.set(PDFName.of('AA'), c.obj(Object.fromEntries(Object.entries(aa).map(([k, v]) => [k, js(v)]))));
    return t;
  };
  text('date', { F: 'AFDate_FormatEx("dd mmm yyyy");', K: 'AFDate_KeystrokeEx("dd mmm yyyy");' });
  text('pct', { F: 'AFPercent_Format(1, 0);', K: 'AFPercent_Keystroke(1, 0);' });
  text('ssn', { F: 'AFSpecial_Format(3);' }).setMaxLength(9);
  text('time', { F: 'AFTime_Format(1);' });
  text('qty', { K: 'AFNumber_Keystroke(0, 0, 0, 0, "", true);', V: 'AFRange_Validate(true, 1, true, 10);' }, '3');
  text('bad', { F: 'AFDate_FormatEx("dd/mm/yyyy");' });
  const ro = text('ro', { C: 'event.value = AFMakeNumber(getField("qty").value) * 10;', F: 'AFNumber_Format(2, 0, 0, 0, "", true);' }, 'old');
  ro.enableReadOnly();
  const hid = text('hid', { C: 'AFSimple_Calculate("SUM", new Array("qty", "ro"));' });
  hid.acroField.getWidgets()[0].dict.set(PDFName.of('F'), c.obj(2 | 4)); // Hidden + Print
  const nv = text('nv', { C: 'AFSimple_Calculate("SUM", new Array("hid"));', F: 'AFPercent_Format(0, 0)' });
  nv.acroField.getWidgets()[0].dict.set(PDFName.of('F'), c.obj(32 | 4)); // NoView
  form.acroForm.dict.set(PDFName.of('CO'), c.obj([ro.ref, hid.ref, nv.ref]));
  return d.save();
}
{
  const bytesIn = await formatted();
  writeFileSync(path.join(root, 'node_modules/.tmp/calc-formats.pdf'), bytesIn);
  const SF = await addSource(bytesIn, 'calc-formats.pdf');
  const k = (n) => `${SF}:${n}`;
  store.resetDoc({ pages: [{ id: 'f1', src: SF, index: 0, rot: 0, crop: null }], objs: [], forms: {} }, 'calc-formats.pdf');
  await live.fieldsReady(store.getState().doc);
  const doc = () => store.getState().doc;
  const rules = (n) => live.fieldRules(doc(), k(n));
  eq([rules('date')?.format, rules('pct')?.numeric, rules('qty')?.numeric, rules('qty')?.range], [{ k: 'date', fmt: 'dd mmm yyyy' }, false, true, { min: 1, max: 10 }],
    'fieldRules: date format; AFPercent_Keystroke is not numeric; AFNumber_Keystroke is; range');
  eq(rules('ssn')?.format, { k: 'special', n: 3 }, 'fieldRules: special');
  const sc = () => Object.fromEntries([...live.sourceCalcs(doc())].map(([key, r]) => [key.slice(String(SF).length + 1), r.display]));
  eq(sc(), { ro: '30.00', hid: '33', nv: '3,300%' }, 'read-only and hidden / NoView calculated fields are calculated (formats apply)');
  const pd0 = await pdfjs.getDocument({ data: bytesIn.slice() }).promise;
  const a0 = await (await pd0.getPage(1)).getAnnotations();
  const an = (n) => a0.find((a) => a.fieldName === n);
  eq([an('ro').readOnly, an('hid').hidden, an('nv').hidden, an('qty').hidden], [true, true, true, false], 'pdf.js flags: read-only ro (shown live), Hidden and NoView fields hidden (no widget)');
  store.setDoc((d) => ({ ...d, forms: { ...d.forms, [k('date')]: '5/3/2026', [k('pct')]: '0.125', [k('ssn')]: '123456789', [k('time')]: '14:05', [k('qty')]: '12', [k('bad')]: 'soon' } }));
  eq(sc().ro, '120.00', 'read-only calculated field follows typing');
  eq(C.rangeHint(live.fieldValue(doc(), 'qty'), rules('qty').range), 'Out of range: must be from 1 to 10', 'range hint for the typed 12');
  const outBytes = await buildPdf();
  writeFileSync(path.join(root, 'node_modules/.tmp/calc-formats-out.pdf'), outBytes);
  const o = await PDFDocument.load(outBytes);
  const V = (n) => o.getForm().getTextField(n).acroField.dict.lookup(PDFName.of('V'))?.decodeText();
  eq(['date', 'pct', 'ssn', 'time', 'qty', 'bad', 'ro', 'hid', 'nv'].map(V), ['5/3/2026', '0.125', '123456789', '14:05', '12', 'soon', '120', '132', '132'], 'export: /V keeps the raw values');
  eq(o.getForm().getTextField('ssn').getMaxLength(), 9, 'export: MaxLen kept');
  const pd = await pdfjs.getDocument({ data: outBytes.slice() }).promise;
  const ann = await (await pd.getPage(1)).getAnnotations();
  const shown = (n) => ann.find((a) => a.fieldName === n)?.textContent?.join('');
  eq(['date', 'pct', 'ssn', 'time', 'bad', 'ro'].map(shown), ['05 Mar 2026', '12.5%', '123-45-6789', '2:05 pm', 'soon', '120.00'], 'export: appearances show the formatted display (pdf.js)');
}

// ---- merged form PDFs: /CO carried, renamed fields followed in recognised scripts ---------------------------------
async function mergeForm(which) {
  const d = await PDFDocument.create();
  const p = d.addPage([612, 792]);
  const form = d.getForm(), c = d.context;
  let y = 740;
  const js = (s) => c.obj({ S: 'JavaScript', JS: PDFHexString.fromText(s) });
  const text = (name, calcJs) => {
    const t = form.createTextField(name); t.addToPage(p, { x: 300, y, width: 150, height: 20 }); y -= 26;
    if (calcJs) t.acroField.dict.set(PDFName.of('AA'), c.obj({ C: js(calcJs) }));
    return t;
  };
  text('a'); text('b');
  if (which === 'A') {
    const total = text('total', 'AFSimple_Calculate("SUM", new Array("a", "b"));');
    form.acroForm.dict.set(PDFName.of('CO'), c.obj([total.ref]));
  } else {
    text('grp.x'); text('grp.y');
    const total = text('total', 'AFSimple_Calculate("SUM", new Array("a", "b"));');
    const dbl = text('double', 'event.value = AFMakeNumber(this.getField("total").value) * 2;');
    const other = text('other', 'var x = this.getField("a").value;\nevent.value = x;');
    const gsum = text('gsum', 'AFSimple_Calculate("SUM", "grp, b");');
    form.acroForm.dict.set(PDFName.of('CO'), c.obj([total.ref, dbl.ref, other.ref, gsum.ref]));
  }
  // A also has grp (so B's grp is renamed): a plain field
  if (which === 'A') text('grp');
  return d.save();
}
{
  const A = await mergeForm('A'), B = await mergeForm('B');
  writeFileSync(path.join(root, 'node_modules/.tmp/calc-merge-a.pdf'), A);
  writeFileSync(path.join(root, 'node_modules/.tmp/calc-merge-b.pdf'), B);
  const SA = await addSource(A, 'calc-merge-a.pdf'), SB = await addSource(B, 'calc-merge-b.pdf');
  store.resetDoc({ pages: [{ id: 'ma', src: SA, index: 0, rot: 0, crop: null }, { id: 'mb', src: SB, index: 0, rot: 0, crop: null }], objs: [],
    forms: { [`${SA}:a`]: '1', [`${SA}:b`]: '2', [`${SA}:grp`]: '1000', [`${SB}:a`]: '10', [`${SB}:b`]: '20', [`${SB}:grp.x`]: '100', [`${SB}:grp.y`]: '200' } }, 'calc-merge-a.pdf');
  await live.fieldsReady(store.getState().doc);
  const m = live.sourceCalcs(store.getState().doc);
  eq([m.get(`${SA}:total`)?.display, m.get(`${SB}:total`)?.display, m.get(`${SB}:double`)?.display, m.get(`${SB}:gsum`)?.display, m.has(`${SB}:other`)],
    ['3', '30', '60', '320', false], 'live values per source in the merged document (each reads its own a, b, grp)');
  const warns = [];
  const w0 = console.warn;
  console.warn = (...a) => { warns.push(a.map(String).join(' ')); };
  let outBytes;
  try { outBytes = await buildPdf(); } finally { console.warn = w0; }
  writeFileSync(path.join(root, 'node_modules/.tmp/calc-merge-out.pdf'), outBytes);
  ok(warns.some((x) => x.includes('calculations of source') && x.includes('1 script(s)')), 'export warns about the one unrecognised script naming a renamed field', warns.join(' | '));
  const o = await PDFDocument.load(outBytes);
  const f = o.getForm();
  const nameOf = (r) => o.context.lookup(r, PDFDict).lookup(PDFName.of('T'))?.decodeText();
  const co = f.acroForm.dict.lookup(PDFName.of('CO'), PDFArray).asArray();
  eq(co.map(nameOf), ['total', 'total_2', 'double', 'other', 'gsum'], 'export: /CO = base entries, then the merged ones in their order (renamed)');
  const cjs = (n) => f.getTextField(n).acroField.dict.lookup(PDFName.of('AA'), PDFDict).lookup(PDFName.of('C'), PDFDict).lookup(PDFName.of('JS')).decodeText();
  eq(cjs('total'), 'AFSimple_Calculate("SUM", new Array("a", "b"));', 'export: base script untouched');
  eq(cjs('total_2'), 'AFSimple_Calculate("SUM", new Array("a_2", "b_2"));', 'export: merged SUM follows the renamed fields');
  eq(cjs('double'), 'event.value = AFMakeNumber(this.getField("total_2").value) * 2;', 'export: merged expression follows the renamed field');
  eq(cjs('gsum'), 'AFSimple_Calculate("SUM", "grp_2, b_2");', 'export: comma list with a renamed parent');
  eq(cjs('other'), 'var x = this.getField("a").value;\nevent.value = x;', 'export: unrecognised script left unchanged');
  eq(['total', 'total_2', 'double', 'gsum', 'a_2', 'grp_2.x'].map((n) => f.getTextField(n).getText()), ['3', '30', '60', '320', '10', '100'], 'export: values');
  // pdf.js's own scripting metadata of the output
  const pd = await pdfjs.getDocument({ data: outBytes.slice() }).promise;
  const fo = await pd.getFieldObjects();
  const idName = new Map();
  for (const [n, list] of Object.entries(fo ?? {})) for (const x of list) if (x.id) idName.set(x.id, n);
  if (fo instanceof Map) for (const [n, list] of fo) for (const x of list) if (x.id) idName.set(x.id, n);
  eq((await pd.getCalculationOrderIds())?.map((id) => idName.get(id)), ['total', 'total_2', 'double', 'other', 'gsum'], 'pdf.js: calculation order of the merged output');
  const get = (n) => (fo instanceof Map ? fo.get(n) : fo[n]);
  const act = (n) => { const a = get(n)?.map((x) => x.actions).find(Boolean); return (a?.get?.('Calculate') ?? a?.Calculate)?.[0]; };
  ok(act('total_2')?.includes('"a_2", "b_2"') && act('double')?.includes('getField("total_2")'), 'pdf.js: field actions name the renamed fields', `${act('total_2')} | ${act('double')}`);
  // the merged output read back as a source: live values follow its (renamed) scripts
  const SO = await addSource(outBytes, 'calc-merge-out.pdf');
  store.resetDoc({ pages: [{ id: 'o1', src: SO, index: 0, rot: 0, crop: null }, { id: 'o2', src: SO, index: 1, rot: 0, crop: null }], objs: [],
    forms: { [`${SO}:b_2`]: '25' } }, 'calc-merge-out.pdf');
  await live.fieldsReady(store.getState().doc);
  const m2 = live.sourceCalcs(store.getState().doc);
  eq(['total', 'total_2', 'double', 'gsum'].map((n) => m2.get(`${SO}:${n}`)?.display), ['3', '35', '70', '325'], 'reopened merge: totals of each part still follow their own fields');
}

console.log(failures ? `${failures} failed, ${passes} passed` : `all passed (${passes})`);
process.exit(failures ? 1 : 0);

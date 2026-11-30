// Page numbers, headers, footers and watermark (packages/pdf-editor/src/decor.ts, decorActions.ts, decorExport.ts) in Node:
//   node scripts/test-decor.mjs
// Loads the real packages/pdf-editor/src/*.ts modules like test-export.mjs does, exports fixtures with buildPdf() and reads the saved
// PDFs back with pdf.js.
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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

// Canvas stub for the raster fallback (real rendering only happens in the browser): 0.5 em per character.
const PNG1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';
const rasterLog = [];
globalThis.document = {
  createElement: () => ({
    width: 0, height: 0,
    getContext: () => ({
      font: '', scale() {},
      fillText(text, x, y) { rasterLog.push({ text, x, y }); },
      measureText(t) { return { width: Array.from(t).length * 0.5 * Number(/([\d.]+)px/.exec(this.font)?.[1] ?? 10) }; },
    }),
    toDataURL: () => 'data:image/png;base64,' + PNG1,
  }),
};

const { PDFDocument, StandardFonts, degrees, PDFName, PDFDict } = await import('pdf-lib');
const pdf = await import('../packages/pdf-editor/src/pdf.ts');
const store = await import('../packages/pdf-editor/src/store.ts');
const decor = await import('../packages/pdf-editor/src/decor.ts');
const actions = await import('../packages/pdf-editor/src/decorActions.ts');
const { buildPdf } = await import('../packages/pdf-editor/src/export.ts');
const { remapSources } = await import('../packages/pdf-editor/src/autosave.ts');
const { rotAbout, apply } = await import('../packages/pdf-editor/src/geom.ts');
const { TEXT_ASC, TEXT_LINE } = await import('../packages/pdf-editor/src/types.ts');
const measuring = await import('../packages/pdf-editor/src/decorMeasure.ts');
const fonts = await import('../packages/pdf-editor/src/fonts.ts');
fonts.setFontLoader(async (file) => new Uint8Array(readFileSync(path.join(root, 'packages/pdf-editor/fonts', file))));
const pdfjs = await import(legacy);

let pass = 0, fail = 0;
const ok = (cond, msg, extra = '') => { if (cond) pass++; else { fail++; console.log('FAIL', msg, extra); } };
const eq = (a, b, msg) => ok(JSON.stringify(a) === JSON.stringify(b), msg, `${JSON.stringify(a)} != ${JSON.stringify(b)}`);
const near = (a, b, msg, eps = 0.02) => ok(Math.abs(a - b) <= eps, msg, `${a} != ${b}`);
const warnings = [];
const realWarn = console.warn;
console.warn = (...a) => { warnings.push(a.map(String).join(' ')); };

const hf = (over = {}) => ({ ...decor.newHeaderFooter(), ...over });
const wm = (over = {}) => ({ ...decor.newWatermark(), ...over });
const six = { top: ['TL', 'TC', 'TR'], bottom: ['BL', 'BC', 'BR'] };
const CTX = { name: 'Report.PDF', date: new Date(2026, 0, 5, 23, 30) };
const A4 = { w: 595, h: 842 };

// ---- tokens ------------------------------------------------------------------------------
const V = { page: 3, pages: 9, date: '2026-01-05', file: 'Report' };
eq(decor.expandTokens('{page}', V), '3', 'page token');
eq(decor.expandTokens('Page {page} of {pages}', V), 'Page 3 of 9', 'page of pages');
eq(decor.expandTokens('{file} · {date} · {page}/{page}', V), 'Report · 2026-01-05 · 3/3', 'file, date, repeats');
eq(decor.expandTokens('{Page} {nope} { page } {}', V), '{Page} {nope} { page } {}', 'unknown braces stay');
eq(decor.expandTokens('{file}', { ...V, file: 'a {page} $& b' }), 'a {page} $& b', 'values are not expanded again');
eq(decor.localDate(new Date(2026, 0, 5, 23, 59)), '2026-01-05', 'local date, padded');
ok(/^\d{4}-\d\d-\d\d$/.test(decor.today()), 'today format');
eq(decor.decorItems({ hf: hf({ top: ['{file}|{date}', '', ''] }) }, 1, 1, A4, CTX).map((i) => i.text), ['Report|2026-01-05'], 'file without .pdf, local date');
eq(decor.decorItems({ hf: hf({ top: ['{file}', '', ''] }) }, 1, 1, A4, { name: 'v1.2.pdf.bak', date: 'D' })[0].text, 'v1.2.pdf.bak', 'only a final .pdf is cut');

// ---- ranges and numbering ------------------------------------------------------------------
eq(decor.rangePages('', 4), [1, 2, 3, 4], 'empty = all');
eq(decor.rangePages('  ', 2), [1, 2], 'blank = all');
eq(decor.rangePages('2-', 4), [2, 3, 4], 'open end');
eq(decor.rangePages('1,3-4', 5), [1, 3, 4], 'list');
eq(decor.rangePages('2-10', 4), [2, 3, 4], 'past the end after pages were deleted');
eq(decor.rangePages('7', 4), [], 'entirely past the end');
eq(decor.rangePages('6-', 4), [], 'open range past the end');
eq(decor.rangePages('-3', 2), [1, 2], 'open start, short document');
eq(decor.rangePages('abc', 4), [], 'no range');
eq(decor.rangePages('4-2', 4), [], 'backwards');
eq(decor.rangeError('', 4), null, 'panel: empty is fine');
eq(decor.rangeError('2-', 4), null, 'panel: valid');
ok(decor.rangeError('9', 4)?.includes('4 pages'), 'panel: Extract wording past the end');
ok(decor.rangeError('x', 4)?.includes('"x"'), 'panel: Extract wording for junk');

const number = (settings, total) => Array.from({ length: total }, (_, i) =>
  decor.decorItems({ hf: hf({ bottom: ['', '{page}/{pages}', ''], ...settings }) }, i + 1, total, A4, CTX)[0]?.text ?? null);
eq(number({}, 4), ['1/4', '2/4', '3/4', '4/4'], 'default numbering');
eq(number({ start: 5 }, 3), ['5/7', '6/7', '7/7'], 'start number');
eq(number({ range: '2-' }, 4), [null, '1/3', '2/3', '3/3'], 'range: first page of the range gets start');
eq(number({ range: '2,4-5', start: 10 }, 6), [null, '10/12', null, '11/12', '12/12', null], 'gaps count by position in the range');
eq(number({ start: 0 }, 2), ['0/1', '1/1'], 'start 0');
eq(number({ range: '3-5' }, 3), [null, null, '1/1'], 'range cut short by deletion');

// ---- positions -------------------------------------------------------------------------------
const sizes = {
  portrait: { id: 'p', src: 0, index: 0, rot: 0, crop: null },
  landscape: { id: 'l', src: 0, index: 1, rot: 0, crop: null },
  rotated: { id: 'r', src: 0, index: 0, rot: 90, crop: null },
  cropped: { id: 'c', src: 0, index: 0, rot: 0, crop: { x: 50, y: 70, w: 300, h: 400 } },
};
async function fixture() {
  const d = await PDFDocument.create();
  const f = await d.embedFont(StandardFonts.Helvetica);
  for (const [w, h, rot] of [[612, 792, 0], [842, 595, 0], [500, 700, 270]]) {
    const p = d.addPage([w, h]);
    p.drawText('BODY', { x: w / 2, y: h / 2, size: 10, font: f });
    if (rot) p.setRotation(degrees(rot));
  }
  const bytes = await d.save();
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const p = await doc.getPage(i); const vp = p.getViewport({ scale: 1 });
    pages.push({ w: vp.width, h: vp.height, rotate: p.rotate });
  }
  pdf.sources.push({ name: 'f.pdf', bytes, pdf: doc, pages });
}
await fixture();
const expectSize = { portrait: [612, 792], landscape: [842, 595], rotated: [792, 612], cropped: [300, 400] };
for (const [name, rec] of Object.entries(sizes)) {
  const size = pdf.viewSize(rec);
  const [w, h] = expectSize[name];
  eq([size.w, size.h], [w, h], `${name}: visible size`);
  for (const font of ['Helvetica', 'Liberation Serif']) {
    const items = decor.decorItems({ hf: hf({ ...six, size: 12, margin: 30, font }) }, 1, 1, size, CTX);
    eq(items.map((i) => i.text), ['TL', 'TC', 'TR', 'BL', 'BC', 'BR'], `${name}: six items`);
    eq(items.map((i) => i.align), ['left', 'center', 'right', 'left', 'center', 'right'], `${name}: alignment`);
    items.forEach((it, i) => {
      near(it.x, [30, w / 2, w - 30][i % 3], `${name} ${it.text}: x`);
      const asc = TEXT_ASC[font];
      near(it.y, i < 3 ? 30 + asc * 12 : h - 30 - (TEXT_LINE - asc) * 12, `${name} ${it.text}: baseline`);
      eq([it.angle, it.opacity, it.size, it.font], [0, 1, 12, font], `${name} ${it.text}: style`);
    });
  }
}
eq(decor.decorItems({ hf: hf() }, 1, 3, A4, CTX), [], 'empty strings produce nothing');
eq(decor.decorItems({ hf: hf({ top: ['  ', '', ''], bottom: ['', 'x', ''] }) }, 1, 3, A4, CTX).length, 1, 'blank strings produce nothing');
eq(decor.decorItems(undefined, 1, 1, A4, CTX), [], 'no decor');
eq(decor.decorItems({ hf: hf({ top: ['a\nb\tc\u0007', '', ''] }) }, 1, 1, A4, CTX)[0].text, 'a b c', 'one line, no control characters');

// ---- watermark centre and angle ------------------------------------------------------------------
for (const [name, rec] of Object.entries(sizes)) {
  const size = pdf.viewSize(rec);
  for (const angle of [0, 45, 90, -30, 180]) {
    const [it] = decor.decorItems({ wm: wm({ text: 'SECRET', size: 80, angle, opacity: 0.3 }) }, 1, 1, size, CTX);
    eq([it.align, it.angle, it.opacity, it.text], ['center', angle, 0.3, 'SECRET'], `${name} ${angle}: item`);
    // undo the turn about the anchor: the middle of the line box must be the page centre
    const d = (TEXT_ASC.Helvetica - TEXT_LINE / 2) * 80;
    const [cx, cy] = apply(rotAbout(-angle, it.x, it.y), it.x, it.y - d);
    near(cx, size.w / 2, `${name} ${angle}: centred x`);
    near(cy, size.h / 2, `${name} ${angle}: centred y`);
  }
}
eq(decor.newWatermark().angle, 45, 'default angle 45');
eq(decor.decorItems({ wm: wm({ text: '  ' }) }, 1, 1, A4, CTX), [], 'blank watermark');
eq(decor.decorItems({ wm: wm({ opacity: 3 }) }, 1, 1, A4, CTX)[0].opacity, 1, 'opacity clamped');
eq([1, 2, 3].map((n) => decor.decorItems({ wm: wm({ range: '2' }) }, n, 3, A4, CTX).length), [0, 1, 0], 'watermark range');
eq(decor.decorItems({ wm: wm(), hf: hf({ top: ['a', '', ''] }) }, 1, 1, A4, CTX).map((i) => i.text), ['DRAFT', 'a'], 'watermark first');

// ---- document state: preview, apply, remove, undo -----------------------------------------------------
const recs = [sizes.portrait, sizes.landscape, { id: 'r', src: 0, index: 2, rot: 0, crop: null }, sizes.cropped];
const reset = (extra = {}) => store.resetDoc({ pages: recs, objs: [], forms: {}, ...extra }, 'Report.pdf');
const doc = () => store.getState().doc;
reset();
actions.startDecor('hf');
eq(store.getState().ui.decorEdit.draft, decor.newHeaderFooter(), 'new draft');
actions.applyDecor();
ok(!store.canUndo() && !('decor' in doc()) && store.getState().ui.decorEdit === null, 'applying an empty draft changes nothing');
actions.startDecor('hf');
actions.setDecorDraft({ which: 'hf', draft: hf({ bottom: ['', '{page}', ''] }) });
ok(!doc().decor && !store.getState().ui.dirty, 'a draft leaves the document alone');
eq(decor.withDraft(doc().decor, store.getState().ui.decorEdit).hf.bottom[1], '{page}', 'preview shows the draft');
actions.applyDecor();
ok(doc().decor.hf.bottom[1] === '{page}' && store.getState().ui.dirty && store.getState().ui.decorEdit === null, 'apply');
actions.startDecor('wm');
actions.applyDecor();
eq([doc().decor.hf.bottom[1], doc().decor.wm.text], ['{page}', 'DRAFT'], 'second setting keeps the first');
actions.startDecor('wm');
eq(store.getState().ui.decorEdit.draft, doc().decor.wm, 'draft starts from the document');
actions.closeDecor();
actions.startDecor('hf');
actions.removeDecor();
ok(!doc().decor.hf && doc().decor.wm, 'remove one');
actions.startDecor('wm');
actions.setDecorDraft({ which: 'wm', draft: wm({ text: '' }) });
eq(decor.withDraft(doc().decor, store.getState().ui.decorEdit), undefined, 'preview of an emptied draft');
actions.applyDecor();
ok(!('decor' in doc()), 'applying an empty text removes it, and the decor key');
store.undo(); eq(doc().decor.wm?.text, 'DRAFT', 'undo 1');
store.undo(); ok(doc().decor.hf && doc().decor.wm, 'undo 2');
store.undo(); ok(doc().decor.hf && !doc().decor.wm, 'undo 3');
store.undo(); ok(!doc().decor && !store.canUndo(), 'undo 4: one step per apply / remove');
store.redo(); ok(doc().decor.hf, 'redo');
actions.startDecor('hf');
actions.setDecorDraft({ which: 'hf', draft: hf({ top: ['typed', '', ''] }) });
actions.startDecor('hf');
eq(store.getState().ui.decorEdit.draft.top[0], 'typed', 'reopening the open panel keeps its draft');
reset();
ok(store.getState().ui.decorEdit === null, 'a new document closes the panel');
eq(remapSources({ pages: recs, objs: [], forms: {}, decor: { wm: wm() } }, new Map([[0, 3]])).decor, { wm: wm() }, 'recovery copy keeps decor');

// ---- export ----------------------------------------------------------------------------------------
const mulM = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
/** Text items of every page, placed in the page's visible display space: start of the baseline, its direction,
 *  length. */
async function readBack(bytes) {
  const d = await pdfjs.getDocument({ data: bytes.slice(), standardFontDataUrl: pdfAssets + 'standard_fonts/' }).promise;
  const out = [];
  for (let i = 1; i <= d.numPages; i++) {
    const p = await d.getPage(i), vp = p.getViewport({ scale: 1 });
    const tc = await p.getTextContent();
    const items = tc.items.filter((t) => t.str.trim()).map((t) => {
      const m = mulM(vp.transform, t.transform), len = Math.hypot(m[0], m[1]);
      return { str: t.str, x: m[4], y: m[5], dx: m[0] / len, dy: m[1] / len, width: t.width, size: len };
    });
    // the fill opacity in force at each piece of text
    const ol = await p.getOperatorList(), { OPS } = pdfjs;
    let ca = 1; const stack = [], shows = [];
    for (let k = 0; k < ol.fnArray.length; k++) {
      const fn = ol.fnArray[k], a = ol.argsArray[k];
      if (fn === OPS.save) stack.push(ca);
      else if (fn === OPS.restore) ca = stack.pop() ?? 1;
      else if (fn === OPS.setGState) { for (const [key, v] of a[0]) if (key === 'ca') ca = v; }
      else if (fn === OPS.showText) shows.push({ str: a[0].map((g) => g?.unicode ?? '').join(''), ca });
      else if (fn === OPS.paintImageXObject) shows.push({ str: '<image>', ca });
    }
    out.push({ w: vp.width, h: vp.height, items, shows });
  }
  return out;
}
const find = (page, str) => page.items.find((t) => t.str === str);

// Pages: portrait, landscape (user rot 90), intrinsic /Rotate 270 and skewed, cropped.
const epages = [
  sizes.portrait, { ...sizes.landscape, rot: 90 }, { id: 'r', src: 0, index: 2, rot: 0, crop: null, skew: 3 }, sizes.cropped,
];
const settings = {
  hf: hf({ top: ['{file}', 'Center AVATo.', 'WAVA To'], bottom: ['{date}', 'Page {page} of {pages}', 'R{page}'], size: 14, margin: 25, color: '#336699', range: '2-', start: 7 }),
  wm: wm({ text: 'CONFIDENTIAL', size: 40, angle: 45, opacity: 0.25, range: '1-3' }),
};
const user = { id: 'u', page: 'c', type: 'text', rot: 0, color: '#000000', fill: '', stroke: 0, font: 'Helvetica', size: 12, bold: false, italic: false, x: 40, y: 100, w: 60, h: 17, text: 'USEROBJ' };
store.resetDoc({ pages: epages, objs: [user], forms: {}, decor: settings }, 'Report.pdf');
const bytes = await buildPdf();
mkdirSync(path.join(root, 'node_modules/.tmp'), { recursive: true });
writeFileSync(path.join(root, 'node_modules/.tmp/test-decor-out.pdf'), bytes);
const out = await readBack(bytes);
eq(out.length, 4, 'export: four pages');
const today = decor.today();
const strings = (n) => ['Report', 'Center AVATo.', 'WAVA To', today, `Page ${n} of 9`, `R${n}`];
ok(strings(7).every((s) => !find(out[0], s)) && !out[0].items.some((t) => /Page \d/.test(t.str)), 'export: page 1 is outside the range');
for (let i = 0; i < 4; i++) {
  const size = pdf.viewSize(epages[i]), page = out[i];
  eq([page.w, page.h].map(Math.round), [size.w, size.h].map(Math.round), `export p${i + 1}: size`);
  const items = decor.decorItems(settings, i + 1, 4, size, { name: 'Report.pdf', date: new Date() });
  eq(items.filter((t) => t.align === 'center' && t.angle === 0).length, i ? 2 : 0, `export p${i + 1}: which pages`);
  if (i) eq(items.map((t) => t.text).filter((s) => s !== 'CONFIDENTIAL'), strings(6 + i), `export p${i + 1}: numbers`);
  for (const it of items) {
    const got = find(page, it.text);
    ok(!!got, `export p${i + 1}: "${it.text}" present`, JSON.stringify(page.items.map((t) => t.str)));
    if (!got) continue;
    const a = (it.angle * Math.PI) / 180, ux = Math.cos(a), uy = -Math.sin(a);
    near(got.dx, ux, `export p${i + 1} ${it.text}: direction x`, 1e-4);
    near(got.dy, uy, `export p${i + 1} ${it.text}: direction y`, 1e-4);
    near(got.size, it.size, `export p${i + 1} ${it.text}: size`);
    // the start of the baseline lies on the line through the anchor, `before` points back from it
    const before = it.align === 'left' ? 0 : it.align === 'center' ? got.width / 2 : got.width;
    near(got.x, it.x - before * ux, `export p${i + 1} ${it.text}: x`, 0.05);
    near(got.y, it.y - before * uy, `export p${i + 1} ${it.text}: y`, 0.05);
  }
  // right-aligned text ends at the margin; the width is the glyphs' own (no kerning), as the editor shows it
  if (i) near(find(page, 'WAVA To').x + find(page, 'WAVA To').width, size.w - 25, `export p${i + 1}: right edge at the margin`, 0.05);
  const mark = page.shows.find((s) => s.str === 'CONFIDENTIAL');
  if (i < 3) near(mark?.ca ?? -1, 0.25, `export p${i + 1}: watermark opacity`, 1e-6);
  else ok(!mark && !find(page, 'CONFIDENTIAL'), 'export p4: no watermark outside its range');
  ok(page.shows.filter((s) => s.str !== 'CONFIDENTIAL').every((s) => s.ca === 1), `export p${i + 1}: the rest is opaque`);
}
const order = out[3].shows.map((s) => s.str);
ok(order.indexOf('BODY') < order.indexOf('Report') && order.indexOf(`Page 9 of 9`) < order.indexOf('USEROBJ'), 'export: over the content, under the objects', order.join('|'));
const lib = await PDFDocument.load(bytes);
const gs = lib.getPages().map((p) => {
  const d = p.node.Resources()?.lookupMaybe(PDFName.of('ExtGState'), PDFDict);
  return (d?.values() ?? []).map((v) => lib.context.lookup(v).toString()).filter((s) => s.includes('/ca 0.25') && s.includes('/CA 0.25')).length;
});
eq(gs, [1, 1, 1, 0], 'export: one opacity graphics state per watermarked page');

// Extract: numbering stays that of the whole document
store.resetDoc({ pages: epages, objs: [], forms: {}, decor: settings }, 'Report.pdf');
const part = await readBack(await buildPdf({ only: ['r', 'c'] }));
eq(part.map((p) => p.items.find((t) => t.str.startsWith('Page '))?.str), ['Page 8 of 9', 'Page 9 of 9'], 'extract keeps the numbering');

// Reordered pages are numbered by their new position
store.resetDoc({ pages: [...epages].reverse(), objs: [], forms: {}, decor: { hf: hf({ bottom: ['', '#{page}', ''] }) } }, 'Report.pdf');
const rev = await readBack(await buildPdf());
eq(rev.map((p) => p.items.find((t) => t.str.startsWith('#'))?.str), ['#1', '#2', '#3', '#4'], 'numbers follow the order');
eq([Math.round(rev[0].w), Math.round(rev[0].h)], [300, 400], '…the cropped page now first');

// Letters beyond WinAnsi: real text in the embedded face, mixed runs stay together, aligned right
const mixed = { hf: hf({ top: ['', '', 'No. {page} — Привет'], bottom: ['Ω αβγ', '', ''], margin: 20, font: 'Times' }), wm: wm({ text: 'ЧЕРНОВИК', angle: -20, size: 50 }) };
store.resetDoc({ pages: [sizes.portrait], objs: [], forms: {}, decor: mixed }, 'x.pdf');
rasterLog.length = 0;
const cyr = (await readBack(await buildPdf()))[0];
const text = cyr.items.map((t) => t.str).join('');
ok(text.includes('Привет') && text.includes('Ω αβγ') && text.includes('ЧЕРНОВИК') && !rasterLog.length, 'fallback faces: real text', text);
const run = cyr.items.filter((t) => Math.abs(t.y - (20 + TEXT_ASC.Times * 10)) < 0.05);
near(Math.max(...run.map((t) => t.x + t.width)), 612 - 20, 'fallback faces: right edge at the margin', 0.15);
near(cyr.shows.find((s) => s.str === 'ЧЕРНОВИК')?.ca ?? -1, 0.25, 'fallback faces: watermark opacity', 1e-6);

// Letters no face has: a picture (raster fallback), at the opacity, no error
store.resetDoc({ pages: [sizes.portrait], objs: [], forms: {}, decor: { wm: wm({ text: '機密', opacity: 0.5 }), hf: hf({ top: ['', '漢 {page}', ''] }) } }, 'x.pdf');
rasterLog.length = 0; warnings.length = 0;
const cjk = (await readBack(await buildPdf()))[0];
eq(rasterLog.map((r) => r.text).join(''), '機密漢 1', 'raster fallback draws the expanded text');
eq(cjk.shows.filter((s) => s.str === '<image>').map((s) => s.ca), [0.5, 1], 'raster fallback: two pictures, watermark see-through');
ok(!warnings.some((w) => w.includes('watermark')), 'no export warnings', warnings.join('\n'));

// Without decor, and outside every range, a page gets nothing
store.resetDoc({ pages: [sizes.portrait, sizes.landscape], objs: [], forms: {} }, 'x.pdf');
const plain = await readBack(await buildPdf());
store.resetDoc({ pages: [sizes.portrait, sizes.landscape], objs: [], forms: {}, decor: { wm: wm({ range: '2' }) } }, 'x.pdf');
const some = await readBack(await buildPdf());
eq(plain.map((p) => p.items.map((t) => t.str)), [['BODY'], ['BODY']], 'no decor: nothing added');
eq(some.map((p) => p.items.map((t) => t.str)), [['BODY'], ['BODY', 'DRAFT']], 'only the page in the range');

// Two pages of a file sharing one content array each keep their own number
{
  const d = await PDFDocument.create();
  const f = await d.embedFont(StandardFonts.Helvetica);
  const one = d.addPage([612, 792]), two = d.addPage([612, 792]);
  one.drawText('SHARED', { x: 100, y: 400, size: 10, font: f });
  const list = d.context.register(d.context.obj([one.node.get(PDFName.of('Contents'))].flatMap((v) => {
    const c = d.context.lookup(v);
    return c.asArray ? c.asArray() : [v];
  })));
  one.node.set(PDFName.of('Contents'), list);
  two.node.set(PDFName.of('Contents'), list);
  two.node.set(PDFName.of('Resources'), one.node.get(PDFName.of('Resources')));
  const b = await d.save();
  const js = await pdfjs.getDocument({ data: b.slice() }).promise;
  pdf.sources.push({ name: 's.pdf', bytes: b, pdf: js, pages: [{ w: 612, h: 792, rotate: 0 }, { w: 612, h: 792, rotate: 0 }] });
  const src = pdf.sources.length - 1;
  store.resetDoc({ pages: [0, 1].map((index) => ({ id: 's' + index, src, index, rot: 0, crop: null })), objs: [], forms: {},
    decor: { hf: hf({ bottom: ['', '#{page}', ''] }) } }, 's.pdf');
  const shared = await readBack(await buildPdf());
  eq(shared.map((p) => p.items.map((t) => t.str)), [['SHARED', '#1'], ['SHARED', '#2']], 'shared content array');
}

// ---- later additions: bold / italic, mirrored even pages, skipped first page, behind, picture, long texts ----------
const { PDFArray, PDFStream, decodePDFRawStream } = await import('pdf-lib');
const { deflateSync, crc32 } = await import('node:zlib');
/** A plain RGB PNG of w x h pixels. */
function makePng(w, h) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body) >>> 0, body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.alloc(h * (1 + 3 * w), 90);
  for (let y = 0; y < h; y++) rows[y * (1 + 3 * w)] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
const PIC = { src: 'data:image/png;base64,' + makePng(40, 10).toString('base64'), w: 40, h: 10, width: 50 };
/** The name of the font each text of page `n` is shown in. */
async function faceNames(bytes, n = 1) {
  const d = await pdfjs.getDocument({ data: bytes.slice(), standardFontDataUrl: pdfAssets + 'standard_fonts/', fontExtraProperties: true }).promise;
  const p = await d.getPage(n);
  await p.getOperatorList();
  const tc = await p.getTextContent();
  return Object.fromEntries(tc.items.filter((t) => t.str.trim()).map((t) => [t.str, p.commonObjs.get(t.fontName).name.replace(/^[A-Z]{6}\+/, '')]));
}
/** The corners (display space) of every picture painted on each page, with the order and opacity of what is shown. */
async function pictures(bytes) {
  const d = await pdfjs.getDocument({ data: bytes.slice(), standardFontDataUrl: pdfAssets + 'standard_fonts/' }).promise;
  const out = [];
  for (let i = 1; i <= d.numPages; i++) {
    const p = await d.getPage(i), vp = p.getViewport({ scale: 1 }), ol = await p.getOperatorList(), { OPS } = pdfjs;
    let m = vp.transform; const stack = [], found = [];
    for (let k = 0; k < ol.fnArray.length; k++) {
      const fn = ol.fnArray[k], a = ol.argsArray[k];
      if (fn === OPS.save) stack.push(m);
      else if (fn === OPS.restore) m = stack.pop() ?? vp.transform;
      else if (fn === OPS.transform) m = mulM(m, a);
      else if (fn === OPS.paintImageXObject) found.push([[0, 1], [1, 1], [1, 0], [0, 0]].map(([x, y]) => apply(m, x, y)));
    }
    out.push(found);
  }
  return out;
}
const reset2 = (pages, extra) => store.resetDoc({ pages, objs: [], forms: {}, ...extra }, 'Report.pdf');
const strs = (page) => page.items.map((t) => t.str);

// ---- bold and italic -----------------------------------------------------------------------------------------------
{
  const [w0, h0] = decor.decorItems({ wm: wm({ bold: true, italic: true }), hf: hf({ top: ['a', '', ''], italic: true }) }, 1, 1, A4, CTX);
  eq([w0.bold, w0.italic, h0.bold, h0.italic], [true, true, undefined, true], 'items carry bold / italic');
  const plain = decor.decorItems({ wm: wm({ bold: false }), hf: hf({ top: ['a', '', ''] }) }, 1, 1, A4, CTX);
  ok(plain.every((i) => !('bold' in i) && !('italic' in i) && !('behind' in i) && !('image' in i)), 'old shape: no new keys on the items');
}
for (const [font, flags, headFace, markFace] of [
  ['Helvetica', { bold: true }, 'Helvetica-Bold', 'Helvetica-Bold'],
  ['Times', { italic: true }, 'Times-Italic', 'Times-Italic'],
  ['Courier', { bold: true, italic: true }, 'Courier-BoldOblique', 'Courier-BoldOblique'],
  ['Liberation Serif', { bold: true, italic: true }, 'LiberationSerif-BoldItalic', 'LiberationSerif-BoldItalic'],
]) {
  const set = { hf: hf({ top: ['', '', 'Right WAVA'], bottom: ['', 'Привет {page}', ''], font, size: 14, margin: 25, ...flags }), wm: wm({ text: 'MARK', font, ...flags }) };
  reset2([sizes.portrait], { decor: set });
  const b = await buildPdf(), names = await faceNames(b), page = (await readBack(b))[0];
  eq([names['Right WAVA'], names.MARK], [headFace, markFace], `${font} ${JSON.stringify(flags)}: faces`);
  const cyrFace = fonts.isStandard(font) ? fonts.fontFile(fonts.COUNTERPART[font], !!flags.bold, !!flags.italic) : fonts.fontFile(font, !!flags.bold, !!flags.italic);
  eq(names[Object.keys(names).find((k) => k.includes('Привет'))], cyrFace.replace('.ttf', ''), `${font}: fallback letters in the same weight and slant`);
  const r = find(page, 'Right WAVA');
  near(r.x + r.width, 612 - 25, `${font} ${JSON.stringify(flags)}: right edge at the margin`, 0.15);
  const mark = find(page, 'MARK'), a = Math.PI / 4;
  const it = decor.decorItems(set, 1, 1, { w: 612, h: 792 }, CTX)[0];
  near(mark.x, it.x - (mark.width / 2) * Math.cos(a), `${font}: bold watermark centred`, 0.1);
}

// ---- mirrored even pages -------------------------------------------------------------------------------------------
{
  const set = { hf: hf({ top: ['L{page}', 'C', 'R'], bottom: ['only left', '', ''], mirror: true }) };
  const at = (n, s = set) => decor.decorItems(s, n, 4, A4, CTX).map((i) => [i.text, i.align, i.x]);
  eq(at(1), [['L1', 'left', 28], ['C', 'center', A4.w / 2], ['R', 'right', A4.w - 28], ['only left', 'left', 28]], 'odd page as typed');
  eq(at(2), [['R', 'left', 28], ['C', 'center', A4.w / 2], ['L2', 'right', A4.w - 28], ['only left', 'right', A4.w - 28]], 'even page mirrored');
  eq(at(3)[0], ['L3', 'left', 28], 'page 3 as typed');
  // by position in the document, not by the printed number
  eq(at(2, { hf: { ...set.hf, range: '2-', start: 1 } })[3], ['only left', 'right', A4.w - 28], 'parity is the page position');
  eq(at(2, { hf: { ...set.hf, mirror: false } })[0], ['L2', 'left', 28], 'switch off');
  reset2([sizes.portrait, sizes.landscape], { decor: { hf: hf({ top: ['Lft', '', ''], bottom: ['', '', 'No {page}'], mirror: true }) } });
  const o = await readBack(await buildPdf());
  near(find(o[0], 'Lft').x, 28, 'export: odd page left', 0.05);
  near(find(o[1], 'Lft').x + find(o[1], 'Lft').width, 842 - 28, 'export: even page, left text on the right', 0.05);
  near(find(o[1], 'No 2').x, 28, 'export: even page, right text on the left', 0.05);
}

// ---- skipped first page --------------------------------------------------------------------------------------------
{
  const shown = (over, total) => Array.from({ length: total }, (_, i) =>
    decor.decorItems({ hf: hf({ bottom: ['', '{page}/{pages}', ''], skipFirst: true, ...over }) }, i + 1, total, A4, CTX)[0]?.text ?? null);
  eq(shown({}, 3), [null, '2/3', '3/3'], 'first page skipped but counted');
  eq(shown({ range: '3-', start: 0 }, 5), [null, null, null, '1/2', '2/2'], 'first page of the range');
  eq(shown({}, 1), [null], 'single page');
  eq(decor.decorItems({ hf: hf({ top: ['a', '', ''], skipFirst: true }), wm: wm() }, 1, 2, A4, CTX).map((i) => i.text), ['DRAFT'], 'watermark stays');
  reset2([sizes.portrait, sizes.landscape], { decor: { hf: hf({ bottom: ['', '#{page}', ''], skipFirst: true }) } });
  eq((await readBack(await buildPdf())).map(strs), [['BODY'], ['BODY', '#2']], 'export: first page without');
}

// ---- watermark behind the content ----------------------------------------------------------------------------------
{
  const set = { wm: wm({ text: 'UNDER', size: 40, behind: true }), hf: hf({ top: ['', 'HEAD', ''] }) };
  eq(decor.decorItems(set, 1, 1, A4, CTX).map((i) => !!i.behind), [true, false], 'only the watermark is behind');
  const front = decor.decorItems({ wm: wm({ text: 'UNDER', size: 40 }) }, 1, 1, A4, CTX)[0];
  const { behind, ...rest } = decor.decorItems(set, 1, 1, A4, CTX)[0];
  eq([behind, rest], [true, front], 'same place either way');
  // portrait, rotated, deskewed, cropped; an object on top
  reset2(epages, { decor: set, objs: [user] });
  const b = await buildPdf(), o = await readBack(b);
  for (let i = 0; i < 4; i++) {
    const order = o[i].shows.map((s) => s.str);
    eq(order, i === 3 ? ['UNDER', 'BODY', 'HEAD', 'USEROBJ'] : ['UNDER', 'BODY', 'HEAD'], `behind p${i + 1}: order`);
    eq(o[i].shows.map((s) => s.ca), order.map((s) => (s === 'UNDER' ? 0.25 : 1)), `behind p${i + 1}: opacity does not leak`);
    const size = pdf.viewSize(epages[i]), it = decor.decorItems(set, i + 1, 4, size, CTX)[0], got = find(o[i], 'UNDER');
    near(got.dx, Math.SQRT1_2, `behind p${i + 1}: upright, not skewed`, 1e-4);
    near(got.x, it.x - (got.width / 2) * Math.SQRT1_2, `behind p${i + 1}: x`, 0.05);
    near(got.y, it.y + (got.width / 2) * Math.SQRT1_2, `behind p${i + 1}: y`, 0.05);
  }
  // in the file: the first stream of the page is a complete q ... Q of its own
  const doc2 = await PDFDocument.load(b);
  const first = doc2.getPage(0).node.Contents();
  const text = Buffer.from(decodePDFRawStream(doc2.context.lookup(first.get(0), PDFStream)).decode()).toString('latin1').trim();
  ok(first instanceof PDFArray && /^q\s/.test(text) && /\sQ$/.test(text) && text.includes('Tj'), 'behind: own balanced stream at the front', text.slice(0, 80));
  // nothing but a watermark behind, a page with nothing on it, and pages sharing one content array
  const d = await PDFDocument.create();
  const f = await d.embedFont(StandardFonts.Helvetica);
  const one = d.addPage([612, 792]), two = d.addPage([612, 792]);
  d.addPage([612, 792]);
  one.drawText('SHARED', { x: 100, y: 400, size: 10, font: f });
  const list = d.context.register(d.context.obj([one.node.get(PDFName.of('Contents'))].flatMap((v) => {
    const c = d.context.lookup(v);
    return c.asArray ? c.asArray() : [v];
  })));
  one.node.set(PDFName.of('Contents'), list);
  two.node.set(PDFName.of('Contents'), list);
  two.node.set(PDFName.of('Resources'), one.node.get(PDFName.of('Resources')));
  const bytes3 = await d.save();
  const js = await pdfjs.getDocument({ data: bytes3.slice() }).promise;
  pdf.sources.push({ name: 'b.pdf', bytes: bytes3, pdf: js, pages: [0, 1, 2].map(() => ({ w: 612, h: 792, rotate: 0 })) });
  const src = pdf.sources.length - 1;
  reset2([0, 1, 2].map((index) => ({ id: 'b' + index, src, index, rot: 0, crop: null })),
    { decor: { wm: wm({ text: 'BG', behind: true }), hf: hf({ bottom: ['', '#{page}', ''] }) } });
  eq((await readBack(await buildPdf())).map((p) => p.shows.map((s) => s.str)), [['BG', 'SHARED', '#1'], ['BG', 'SHARED', '#2'], ['BG', '#3']], 'behind: shared content array, blank page');
  // a picture of a text (letters no face has) goes behind too
  reset2([sizes.portrait], { decor: { wm: wm({ text: '機密', behind: true }) } });
  eq((await readBack(await buildPdf()))[0].shows.map((s) => s.str), ['<image>', 'BODY'], 'behind: raster fallback');
}

// ---- picture watermark ---------------------------------------------------------------------------------------------
{
  const set = { wm: wm({ text: 'unused', image: PIC, angle: 30, opacity: 0.4 }) };
  const [it, ...more] = decor.decorItems(set, 1, 1, A4, CTX);
  eq([more.length, it.text, it.x, it.y, it.angle, it.opacity], [0, '', A4.w / 2, A4.h / 2, 30, 0.4], 'picture item: centred, no text');
  eq(it.image, { src: PIC.src, w: A4.w / 2, h: A4.w / 8 }, 'picture: share of the page width, proportions kept');
  eq(decor.decorItems({ wm: wm({ image: { ...PIC, width: 20 }, behind: true }) }, 1, 1, { w: 1000, h: 500 }, CTX)[0].image.w, 200, 'picture: 20 %');
  eq([1, 2, 3].map((n) => decor.decorItems({ wm: wm({ image: PIC, range: '2' }) }, n, 3, A4, CTX).length), [0, 1, 0], 'picture: range');
  eq(decor.decorItems({ wm: wm({ text: '', image: PIC }) }, 1, 1, A4, CTX).length, 1, 'picture needs no text');
  eq(decor.fitPixels(4000, 3000), { w: 1600, h: 1200 }, 'downscale landscape');
  eq(decor.fitPixels(1000, 5000), { w: 320, h: 1600 }, 'downscale portrait');
  eq(decor.fitPixels(800, 600), { w: 800, h: 600 }, 'never up');
  eq(decor.fitPixels(100000, 2), { w: 1600, h: 1 }, 'at least one pixel');

  for (const behindIt of [false, true]) {
    const s2 = { wm: { ...set.wm, ...(behindIt && { behind: true }) } };
    reset2(epages, { decor: { ...s2, wm: { ...s2.wm, range: '1-3' } } });
    const b = await buildPdf(), o = await readBack(b), boxes = await pictures(b);
    eq(boxes.map((p) => p.length), [1, 1, 1, 0], 'picture: once per page of the range');
    for (let i = 0; i < 3; i++) {
      eq(o[i].shows.map((s) => [s.str, s.ca]), behindIt ? [['<image>', 0.4], ['BODY', 1]] : [['BODY', 1], ['<image>', 0.4]], `picture p${i + 1}: order, opacity (behind ${behindIt})`);
      const size = pdf.viewSize(epages[i]), w = size.w / 2, h = size.w / 8, cx = size.w / 2, cy = size.h / 2;
      // top left, top right, bottom right, bottom left of the picture as shown
      const want = [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]].map(([x, y]) => apply(rotAbout(-30, cx, cy), cx + x, cy + y));
      boxes[i][0]?.forEach((c, k) => { near(c[0], want[k][0], `picture p${i + 1} corner ${k} x`, 0.05); near(c[1], want[k][1], `picture p${i + 1} corner ${k} y`, 0.05); });
    }
    const lib2 = await PDFDocument.load(b);
    const refs = lib2.getPages().map((p) => (p.node.Resources()?.lookupMaybe(PDFName.of('XObject'), PDFDict)?.values() ?? []).map(String));
    eq(refs.map((r) => r.length), [1, 1, 1, 0], 'picture: one XObject per page resource');
    eq(new Set(refs.flat()).size, 1, 'picture: the same XObject on every page');
    const images = lib2.context.enumerateIndirectObjects().filter(([, v]) => v.dict?.get(PDFName.of('Subtype')) === PDFName.of('Image'));
    eq(images.length, 1, 'picture: embedded once');
  }
  // state: apply, switch back to text, undo; the recovery copy keeps it
  reset2(recs, {});
  actions.startDecor('wm');
  actions.setDecorDraft({ which: 'wm', draft: wm({ text: '', image: PIC }) });
  ok(decor.drawsSomething(wm({ text: '', image: PIC })), 'a picture draws something');
  actions.applyDecor();
  eq(doc().decor?.wm.image, PIC, 'picture applied');
  actions.startDecor('wm');
  actions.setDecorDraft({ which: 'wm', draft: { ...doc().decor.wm, image: { ...PIC, width: 80 } } });
  actions.applyDecor();
  eq(doc().decor.wm.image.width, 80, 'size change is a change');
  actions.startDecor('wm');
  actions.setDecorDraft({ which: 'wm', draft: { ...doc().decor.wm, image: undefined, text: 'T' } });
  actions.applyDecor();
  ok(doc().decor.wm.text === 'T' && !('image' in doc().decor.wm), 'back to text: no image key');
  store.undo(); eq(doc().decor.wm.image.width, 80, 'undo brings the picture back');
  eq(remapSources(doc(), new Map([[0, 2]])).decor, doc().decor, 'recovery copy keeps the picture');

  // picking a file (the browser's decoder and canvas stood in for)
  const drawn = [];
  let natural = [40, 10];
  globalThis.Image = class { async decode() { [this.naturalWidth, this.naturalHeight] = natural; } };
  globalThis.FileReader = class { readAsDataURL(b) { b.arrayBuffer().then((a) => { this.result = `data:${b.type};base64,` + Buffer.from(a).toString('base64'); this.onload(); }); } };
  const stub = globalThis.document;
  globalThis.document = { createElement: () => ({ width: 0, height: 0, getContext() { return { drawImage: (_i, _x, _y, w, h) => drawn.push([w, h]) }; }, toDataURL: (t) => `data:${t};base64,AA==` }) };
  reset2(recs, {});
  actions.startDecor('wm');
  const file = new File([makePng(40, 10)], 'logo.png');
  await actions.pickWatermarkImage(file);
  eq(store.getState().ui.decorEdit.draft.image, PIC, 'picked: own bytes, pixel size, half the page');
  natural = [3200, 800];
  actions.setDecorDraft({ which: 'wm', draft: wm({ image: { ...PIC, width: 20 } }) });
  await actions.pickWatermarkImage(file);
  eq([store.getState().ui.decorEdit.draft.image, drawn], [{ src: 'data:image/png;base64,AA==', w: 1600, h: 400, width: 20 }, [[1600, 400]]], 'picked large: downscaled, size kept');
  const msg = await actions.pickWatermarkImage(new File(['GIF89a'], 'x.gif')).then(() => '', (e) => e.message);
  ok(msg.includes('x.gif') && msg.includes('PNG or JPEG'), 'not a PNG or JPEG: message', msg);
  actions.closeDecor();
  await actions.pickWatermarkImage(file);
  ok(store.getState().ui.decorEdit === null, 'panel closed meanwhile: nothing happens');
  globalThis.document = stub;
}

// ---- long header / footer texts ------------------------------------------------------------------------------------
{
  const half = (t) => Array.from(t).length * 0.5; // 10 pt: 5 pt a character
  const row = (a, b, c, avail = 500) => decor.fitRow([a, b, c], 10, avail, half);
  const x = (n) => 'x'.repeat(n);
  eq(row(x(20), x(20), x(20)).map((f) => [f.text.length, f.size]), [[20, 10], [20, 10], [20, 10]], 'fits: untouched');
  eq(row('', x(100), '')[1], { text: x(100), size: 10 }, 'exactly the width');
  eq(row('', x(125), '')[1], { text: x(125), size: 8 }, 'shrunk to the width');
  const edge = row('', x(166), '')[1];
  ok(edge.text === x(166) && edge.size >= 6 && edge.size < 6.1, 'shrunk to just above 60 %', JSON.stringify(edge));
  eq(row('', x(300), '')[1], { text: x(165) + '…', size: 6 }, 'cut at 60 % with an ellipsis');
  eq(row('', 'word '.repeat(80), '')[1].text.endsWith('d…') || row('', 'word '.repeat(80), '')[1].text.endsWith('r…') || !row('', 'word '.repeat(80), '')[1].text.includes(' …'), true, 'no space before the ellipsis');
  // centre first: 60 characters = 300 pt, leaving (500 - 300) / 2 - 10 = 90 pt on each side
  const r1 = row(x(18), x(60), x(24));
  eq(r1.map((f) => f.size), [10, 10, 7.5], 'sides get what the centre leaves');
  eq(row(x(50), x(60), '')[0], { text: x(29) + '…', size: 6 }, 'long side cut to its room');
  const full = row('left', x(300), 'right');
  eq([full[0], full[2], full[1].size], [null, null, 6], 'a centre text taking the whole width leaves no room');
  // no centre text: half each, or what the other does not need
  eq(row(x(40), '', x(40)).map((f) => f?.size ?? null), [10, null, 10], 'two sides that fit');
  eq(row(x(70), '', x(20)).map((f) => f?.size ?? null), [10, null, 10], 'the long one uses the room of the short one');
  const both = row(x(200), '', x(200));
  eq([both[0], both[2]], [{ text: x(80) + '…', size: 6 }, { text: x(80) + '…', size: 6 }], 'two long ones: half each');
  eq(row(x(500), '', x(10))[2], { text: x(10), size: 10 }, 'short right keeps its size');
  eq(row('', '', x(125))[2], { text: x(125), size: 8 }, 'one side alone: the whole width');
  eq(row(' ', '', '')[0], null, 'blank');
  const fam = '👨‍👩‍👧'.repeat(100);
  ok(row('', fam, '')[1].text.slice(0, -1).length % '👨‍👩‍👧'.length === 0, 'cut between whole characters');
  // never overlapping, never outside the margins
  let bad = '';
  for (let k = 0; k < 3000 && !bad; k++) {
    const n = [0, 1, 2].map((j) => (((k * 2654435761) >>> (j * 7)) % (k % 3 ? 90 : 400)));
    const avail = 40 + ((k * 37) % 560), r = row(x(n[0]), x(n[1]), x(n[2]), avail);
    const w = r.map((f) => (f ? half(f.text) * f.size : 0));
    const spans = r.map((f, i) => f && [[0, w[0]], [(avail - w[1]) / 2, (avail + w[1]) / 2], [avail - w[2], avail]][i]).filter(Boolean);
    if (r.some((f) => f && (f.size < 6 - 1e-9 || f.size > 10)) || spans.some((s, i) => s[0] < -1e-4 || s[1] > avail + 1e-4 || (i && s[0] < spans[i - 1][1] - 1e-4))) bad = JSON.stringify({ n, avail, r: r.map((f) => f && [f.text.length, f.size]) });
  }
  ok(!bad, 'fuzz: inside the width, no overlap', bad);

  const long = 'A very long running title of the document that cannot possibly fit '.repeat(3);
  eq(decor.decorItems({ hf: hf({ top: ['', long, ''] }) }, 1, 1, A4, CTX)[0].text, long, 'without a measure: as typed');
  const m = { ...CTX, measure: half };
  const li = decor.decorItems({ hf: hf({ top: ['', x(120), ''] }) }, 1, 1, A4, m)[0];
  near(li.size, (A4.w - 56) / 60, 'item: shrunk size', 1e-9);
  near(li.y, 28 + TEXT_ASC.Helvetica * 10, 'item: baseline of the nominal size', 1e-9);
  let asked = 0;
  decor.decorItems({ hf: hf({ ...six }) }, 1, 1, A4, { ...CTX, measure: () => { asked++; return 1; } });
  eq(asked, 0, 'short texts are not measured');
  eq(decor.decorItems({ hf: hf({ top: ['', x(200), ''], margin: 400 }) }, 1, 1, A4, m)[0].text, x(200), 'margins leaving no width: left alone');

  // what the editor lays out is what is saved, in every face, and it stays inside the margins
  for (const [font, flags, line] of [
    ['Helvetica', {}, 'WAVA To. '], ['Times', { bold: true }, 'Quarterly report — '], ['Courier', { italic: true }, 'code(); '],
    ['Helvetica', { bold: true }, 'Отчёт за год Ω '], ['Liberation Sans', { italic: true }, 'Résumé Ωμέγα '], ['Helvetica', {}, '漢字のとても長い見出し '],
  ]) {
    const set = { hf: hf({ top: [line.repeat(3), line.repeat(4), 'p {page}'], bottom: [line.repeat(40), '', line], font, size: 12, margin: 30, ...flags }) };
    const editor = await measuring.fittedItems(set, 1, 1, { w: 612, h: 792 }, CTX);
    ok(editor.some((i) => i.text.endsWith('…')) && editor.some((i) => i.size < 12), `${font}: long texts fitted`);
    const { measure, missing } = measuring.createMeasure();
    const again = decor.decorItems(set, 1, 1, { w: 612, h: 792 }, { ...CTX, measure });
    eq([again, missing], [editor, []], `${font}: the same once the fonts are read`);
    reset2([sizes.portrait], { decor: set });
    rasterLog.length = 0;
    const b = await buildPdf(), page = (await readBack(b))[0];
    for (const item of editor) {
      if (line.startsWith('漢') && /[^\x20-\x7e…]/.test(item.text)) { ok(rasterLog.some((r) => item.text.startsWith(r.text) || item.text.includes(r.text)), `${font}: picture of the fitted text`, item.text); continue; }
      const baseline = page.items.filter((t) => Math.abs(t.y - item.y) < 0.05);
      const wid = measure(item.text, { font, ...flags }) * item.size;
      const left = item.x - (item.align === 'left' ? 0 : item.align === 'center' ? wid / 2 : wid);
      const mine = baseline.filter((t) => t.x >= left - 0.2 && t.x < left + wid - 0.2);
      eq(mine.map((t) => t.str).join('').replace(/\s/g, ''), item.text.replace(/\s/g, ''), `${font}: "${item.text.slice(0, 12)}…" saved as laid out`);
      mine.forEach((t) => near(t.size, item.size, `${font}: saved size`, 0.01));
      // pdf.js leaves a trailing space out of a text's width
      const inked = measure(item.text.trimEnd(), { font, ...flags }) * item.size;
      near(Math.max(...mine.map((t) => t.x + t.width)), left + inked, `${font}: saved width = measured width`, 0.3);
    }
    if (!line.startsWith('漢')) ok(page.items.filter((t) => t.str !== 'BODY').every((t) => t.x >= 30 - 0.3 && t.x + t.width <= 582 + 0.3), `${font}: inside the margins`);
  }
}

// ---- documents from before: nothing changes -----------------------------------------------------------------------
{
  eq(Object.keys(decor.newHeaderFooter()).concat(Object.keys(decor.newWatermark())).filter((k) => ['bold', 'italic', 'mirror', 'skipFirst', 'behind', 'image'].includes(k)), [], 'new drafts have the old shape');
  const off = { bold: false, italic: false };
  const next = decor.setDecorPart(undefined, 'hf', hf({ top: ['a', '', ''], ...off, mirror: false, skipFirst: false }));
  eq(Object.keys(next.hf), Object.keys(decor.newHeaderFooter()), 'switched-off options are not stored');
  ok(decor.sameSetting(wm(), { ...wm(), image: undefined }) && !decor.sameSetting(wm(), wm({ bold: true })) && !decor.sameSetting(wm(), undefined), 'sameSetting');
  reset2(recs, { decor: { wm: wm() } });
  actions.startDecor('wm');
  actions.setDecorDraft({ which: 'wm', draft: wm({ bold: false, behind: false }) });
  actions.applyDecor();
  ok(!store.canUndo(), 'on and off again is no change');
  const old = { hf: hf({ ...six, font: 'Times' }), wm: wm() };
  const build = async (set) => { reset2(epages, { decor: set }); return Buffer.from(await buildPdf()); };
  const a = await build(old), b = await build(old);
  const c = await build({ hf: { ...old.hf, ...off, mirror: false, skipFirst: false }, wm: { ...old.wm, ...off, behind: false } });
  const strip = (buf) => buf.toString('latin1').replace(/\/(ModDate|CreationDate) \([^)]*\)/g, '');
  ok(strip(a) === strip(b) && strip(a) === strip(c), 'old shape and all-off export the same bytes');
}

console.warn = realWarn;
if (fail) { console.log(`${fail} failed, ${pass} passed`); process.exit(1); }
console.log(`all passed (${pass})`);
process.exit(0);

// Standalone check of packages/pdf-editor/src/export.ts in Node:  node scripts/test-export.mjs
// Loads the real packages/pdf-editor/src/*.ts modules (Node type stripping) with a resolve hook that stands in for Vite:
// extensionless relative imports -> .ts, `pdfjs-dist` -> legacy Node build, `?url` -> file URL.
// Builds fixture PDFs, runs buildPdf() and inspects the result with pdf.js and pdf-lib.
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { writeFileSync, existsSync, readFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { committed } from './lib/git.mjs';
import { bashDoc, needs } from './lib/tools.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// The committed export.ts (git show HEAD:packages/pdf-editor/src/export.ts), to check that text needing no fallback and
// no lineGap exports byte for byte as before. It imports the live modules next to the live export.ts. In a repository
// without commits these comparisons are skipped.
mkdirSync(path.join(root, 'node_modules/.tmp'), { recursive: true });
const headExport = path.join(root, 'node_modules/.tmp/export-head.ts');
const headSrc = committed(root, 'packages/pdf-editor/src/export.ts');
if (headSrc) writeFileSync(headExport, headSrc);
else console.log('SKIP  comparisons with the committed export.ts (no commit in this repository yet)');
const headUrl = pathToFileURL(headExport).href;
const pdfAssets = path.join(root, 'node_modules/pdfjs-dist') + '/';
const legacy = pathToFileURL(path.join(root, 'node_modules/pdfjs-dist/legacy/build/pdf.mjs')).href;
const legacyWorker = pathToFileURL(path.join(root, 'node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs')).href;

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.endsWith('?url')) return { url: 'data:text/javascript,export default ' + encodeURIComponent(JSON.stringify(legacyWorker)), shortCircuit: true };
    if (spec === 'pdfjs-dist') return { url: legacy, shortCircuit: true };
    if (spec.startsWith('.') && !path.extname(spec) && ctx.parentURL?.endsWith('.ts')) {
      const dir = ctx.parentURL === headUrl ? path.join(root, 'packages/pdf-editor/src') : path.dirname(fileURLToPath(ctx.parentURL));
      const f = path.resolve(dir, spec + '.ts');
      if (existsSync(f)) return { url: pathToFileURL(f).href, shortCircuit: true };
    }
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    // Node does not strip types under node_modules: do it for the committed copy
    if (url === headUrl) return { format: 'module', source: stripTypeScriptTypes(readFileSync(headExport, 'utf8')), shortCircuit: true };
    const r = next(url, ctx);
    // host.ts holds the asset folders a page would serve; point pdf.js at its files on disk instead
    if (url.endsWith('/src/host.ts')) return { ...r, source: String(r.source).replace('resolveAssets();', `resolveAssets(${JSON.stringify({ pdfjs: pdfAssets, pdfjsWorker: legacyWorker })});`) };
    return r;
  },
});

// Canvas stub for the non-WinAnsi raster fallback (real rendering only happens in the browser).
const PNG1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';
let rasterCalls = 0, rasterPictures = 0;
/** Every fillText of the raster fallback: { text, x, y, font }. measureText: 0.5 em per character. */
const rasterLog = [];
globalThis.document = {
  createElement: () => ({
    width: 0, height: 0,
    getContext: () => ({
      font: '', scale() {},
      fillText(text, x, y) { rasterCalls++; rasterLog.push({ text, x, y, font: this.font }); },
      measureText(t) { return { width: Array.from(t).length * 0.5 * Number(/([\d.]+)px/.exec(this.font)?.[1] ?? 10) }; },
    }),
    toDataURL: () => { rasterPictures++; return 'data:image/png;base64,' + PNG1; },
  }),
};

const { PDFDocument, StandardFonts, degrees, PDFName, PDFTextField, PDFCheckBox, PDFRadioGroup, PDFDropdown } = await import('pdf-lib');
const pdf = await import('../packages/pdf-editor/src/pdf.ts');
const store = await import('../packages/pdf-editor/src/store.ts');
const { buildPdf } = await import('../packages/pdf-editor/src/export.ts');
const { TEXT_PAD, TEXT_ASC, TEXT_LINE } = await import('../packages/pdf-editor/src/types.ts');
const fonts = await import('../packages/pdf-editor/src/fonts.ts');
// The editor fetches the shipped fonts from its font folder (packages/pdf-editor/fonts, copied by inkvero-copy-assets); here they are read from disk.
fonts.setFontLoader(async (file) => new Uint8Array(readFileSync(path.join(root, 'packages/pdf-editor/fonts', file))));
const pdfjs = await import(legacy);

let failures = 0;
const ok = (cond, msg, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}${extra ? '  ' + extra : ''}`); if (!cond) failures++; };
const near = (a, b, eps = 0.01) => Math.abs(a - b) <= eps;
const nearAll = (a, b, eps = 0.01) => a.length === b.length && a.every((v, i) => near(v, b[i], eps));

// ---- fixtures --------------------------------------------------------------------------
async function fixtureA() {
  const d = await PDFDocument.create();
  const f = await d.embedFont(StandardFonts.Helvetica);
  const form = d.getForm();
  for (let i = 0; i < 3; i++) {
    const p = d.addPage([612, 792]);
    p.drawText(`LABEL-A${i + 1}`, { x: 40, y: 40, size: 12, font: f });
    if (i === 1) p.setRotation(degrees(90));
  }
  const pages = d.getPages();
  form.createTextField('name').addToPage(pages[0], { x: 300, y: 600, width: 200, height: 24 });
  form.createCheckBox('agree').addToPage(pages[0], { x: 300, y: 560, width: 16, height: 16 });
  form.createTextField('gone').addToPage(pages[2], { x: 300, y: 600, width: 200, height: 24 });
  return d.save();
}
async function fixtureB() {
  const d = await PDFDocument.create();
  const f = await d.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < 2; i++) d.addPage([400, 300]).drawText(`LABEL-B${i + 1}`, { x: 30, y: 30, size: 12, font: f });
  d.getForm().createTextField('bfield').addToPage(d.getPages()[0], { x: 100, y: 100, width: 150, height: 20 });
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

const A = await addSource(await fixtureA(), 'a.pdf');
const B = await addSource(await fixtureB(), 'b.pdf');

let n = 0;
const base = { rot: 0, color: '#111111', fill: '', stroke: 2, font: 'Helvetica', size: 14, bold: false, italic: false };
const obj = (page, type, box, extra = {}) => ({ ...base, id: 'o' + n++, page, type, ...box, ...extra });

// Pages: [A2 (intrinsic /Rotate 90), B1 (user rot 90 + crop), A1, B2]; A3 deleted.
const pages = [
  { id: 'pA2', src: A, index: 1, rot: 0, crop: null },
  { id: 'pB1', src: B, index: 0, rot: 90, crop: { x: 10, y: 20, w: 200, h: 300 } },
  { id: 'pA1', src: A, index: 0, rot: 0, crop: null },
  { id: 'pB2', src: B, index: 1, rot: 0, crop: null },
];
const IMG = 'data:image/png;base64,' + PNG1;
const objs = [
  obj('pA1', 'rect', { x: 50, y: 60, w: 100, h: 40 }, { fill: '#ff0000', stroke: 0 }),
  obj('pA1', 'text', { x: 100, y: 200, w: 80, h: 26 }, { text: 'Hello', size: 20 }),
  obj('pA1', 'text', { x: 100, y: 300, w: 80, h: 26 }, { text: 'Привет мир', size: 20 }),
  obj('pA1', 'text', { x: 300, y: 300, w: 26, h: 80 }, { text: 'Turned', size: 20, rot: 90, bold: true, font: 'Times' }),
  obj('pA1', 'field', { x: 50, y: 400, w: 150, h: 22 }, { kind: 'text', name: 'email' }),
  obj('pA1', 'field', { x: 50, y: 430, w: 14, h: 14 }, { kind: 'checkbox', name: 'agree' }),
  obj('pA1', 'field', { x: 50, y: 450, w: 14, h: 14 }, { kind: 'radio', name: 'r', options: 'yes' }),
  obj('pA1', 'field', { x: 70, y: 450, w: 14, h: 14 }, { kind: 'radio', name: 'r', options: '' }),
  obj('pA1', 'field', { x: 50, y: 470, w: 100, h: 20 }, { kind: 'dropdown', name: 'dd', options: 'a, b ,c' }),
  obj('pA1', 'field', { x: 50, y: 500, w: 100, h: 40 }, { kind: 'multiline', name: 'email' }),
  obj('pA1', 'link', { x: 400, y: 50, w: 80, h: 20 }, { text: '2' }),
  obj('pA1', 'link', { x: 400, y: 80, w: 80, h: 20 }, { text: 'example.com/x' }),
  obj('pA1', 'link', { x: 400, y: 110, w: 80, h: 20 }, { text: '' }),
  obj('pA1', 'note', { x: 500, y: 50, w: 22, h: 22 }, { text: 'Remember ünïcode ✓', color: '#f5b700' }),
  obj('pA1', 'highlight', { x: 20, y: 700, w: 100, h: 14 }, { color: '#ffe100' }),
  obj('pA1', 'ellipse', { x: 200, y: 600, w: 80, h: 40 }, { fill: '#00ff00', stroke: 2 }),
  obj('pA1', 'arrow', { x: 300, y: 600, w: 100, h: 50 }, { pts: [300, 600, 400, 650], stroke: 3 }),
  obj('pA1', 'freehand', { x: 300, y: 680, w: 40, h: 20 }, { pts: [300, 680, 320, 700, 340, 690] }),
  obj('pA1', 'check', { x: 420, y: 600, w: 20, h: 20 }, { glyph: 'check' }),
  obj('pA1', 'check', { x: 450, y: 600, w: 20, h: 20 }, { glyph: 'dot' }),
  obj('pA1', 'underline', { x: 20, y: 730, w: 100, h: 14 }),
  obj('pA1', 'strike', { x: 20, y: 750, w: 100, h: 14 }),
  obj('pA1', 'whiteout', { x: 500, y: 700, w: 40, h: 20 }),
  obj('pA1', 'image', { x: 500, y: 600, w: 30, h: 60 }, { src: IMG, rot: 90 }),
  obj('pA2', 'rect', { x: 50, y: 60, w: 100, h: 40 }, { fill: '#0000ff', stroke: 0 }),
  obj('pA2', 'text', { x: 100, y: 200, w: 80, h: 26 }, { text: 'Rotated page', size: 16 }),
  obj('pA2', 'field', { x: 300, y: 300, w: 150, h: 22 }, { kind: 'text', name: 'rot' }),
  obj('pB1', 'rect', { x: 5, y: 5, w: 50, h: 30 }, { fill: '#00ffff', stroke: 0 }),
  obj('pB1', 'text', { x: 20, y: 100, w: 80, h: 26 }, { text: 'Cropped', size: 12, font: 'Courier', italic: true }),
];
const forms = { [`${A}:name`]: 'Alice', [`${A}:agree`]: true, [`${A}:gone`]: 'x', [`${B}:bfield`]: 'Bob', [`${A}:nonexistent`]: 'z' };
store.resetDoc({ pages, objs, forms }, 'test.pdf');

const bytes = await buildPdf();
const outPath = path.join(root, 'node_modules/.tmp/test-export-out.pdf');
writeFileSync(outPath, bytes);
console.log(`wrote ${outPath} (${bytes.length} bytes)`);

// ---- inspect with pdf.js ---------------------------------------------------------------------
const res = await pdfjs.getDocument({ data: bytes.slice() }).promise;
ok(res.numPages === 4, 'page count 4', `got ${res.numPages}`);
const labels = [], rots = [];
for (let i = 1; i <= res.numPages; i++) {
  const p = await res.getPage(i);
  const tc = await p.getTextContent();
  labels.push(tc.items.map((t) => t.str).find((s) => s.startsWith('LABEL-')));
  rots.push(p.rotate);
}
ok(JSON.stringify(labels) === JSON.stringify(['LABEL-A2', 'LABEL-B1', 'LABEL-A1', 'LABEL-B2']), 'page order', JSON.stringify(labels));
ok(JSON.stringify(rots) === JSON.stringify([90, 90, 0, 0]), 'page rotations', JSON.stringify(rots));

/** User-space bboxes of filled paths on a page (tracks the CTM through the operator list). */
async function filledRects(p) {
  const ol = await p.getOperatorList();
  const { OPS } = pdfjs;
  const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
  let ctm = [1, 0, 0, 1, 0, 0]; const stack = []; const outR = []; let fill = null;
  for (let i = 0; i < ol.fnArray.length; i++) {
    const fn = ol.fnArray[i], a = ol.argsArray[i];
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore) ctm = stack.pop() ?? ctm;
    else if (fn === OPS.transform) ctm = mul(ctm, a);
    else if (fn === OPS.setFillRGBColor) fill = a;
    else if (fn === OPS.constructPath) {
      const mm = a[2]; // [minX, minY, maxX, maxY] of the path in current space
      if (!mm || a[0] !== OPS.fill) continue;
      const pts = [[mm[0], mm[1]], [mm[2], mm[3]]].map(([x, y]) => [ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]]);
      outR.push({ fill, x0: Math.min(pts[0][0], pts[1][0]), y0: Math.min(pts[0][1], pts[1][1]), x1: Math.max(pts[0][0], pts[1][0]), y1: Math.max(pts[0][1], pts[1][1]) });
    }
  }
  return outR;
}
const colorIs = (f, hex) => {
  if (!f) return false;
  if (Array.isArray(f) && typeof f[0] === 'string') f = f[0]; // pdf.js v6: ['#rrggbb']
  if (typeof f === 'string') return f.toLowerCase() === hex;
  const s = '#' + Array.from(f).slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
  return s === hex;
};
async function checkRect(pageNo, hex, disp, expectUser) {
  const p = await res.getPage(pageNo);
  const rs = await filledRects(p);
  const r = rs.find((q) => colorIs(q.fill, hex));
  if (!r) { ok(false, `p${pageNo} rect ${hex} found`, `fills: ${JSON.stringify(rs.map((q) => q.fill))}`); return; }
  if (expectUser) ok(nearAll([r.x0, r.y0, r.x1, r.y1], expectUser), `p${pageNo} rect ${hex} user-space position`, JSON.stringify([r.x0, r.y0, r.x1, r.y1].map((v) => +v.toFixed(3))));
  // Round trip through the OUTPUT page's own viewport (its /Rotate + CropBox): must land where the editor showed it.
  const vp = p.getViewport({ scale: 1 });
  const c = [vp.convertToViewportPoint(r.x0, r.y0), vp.convertToViewportPoint(r.x1, r.y1)];
  const got = [Math.min(c[0][0], c[1][0]), Math.min(c[0][1], c[1][1]), Math.max(c[0][0], c[1][0]), Math.max(c[0][1], c[1][1])];
  ok(nearAll(got, [disp.x, disp.y, disp.x + disp.w, disp.y + disp.h]), `p${pageNo} rect ${hex} display position after export`, JSON.stringify(got.map((v) => +v.toFixed(3))));
}
// Unrotated 612x792: display (50,60,100,40) -> user x 50..150, y 792-100..792-60
await checkRect(3, '#ff0000', { x: 50, y: 60, w: 100, h: 40 }, [50, 692, 150, 732]);
// Intrinsic /Rotate 90 (612x792): display x = user y, display y = user x -> user x 60..100, y 50..150
await checkRect(1, '#0000ff', { x: 50, y: 60, w: 100, h: 40 }, [60, 50, 100, 150]);
// User rot 90 + crop: only the round trip (expected user coords are what the crop/rotation imply)
await checkRect(2, '#00ffff', { x: 5, y: 5, w: 50, h: 30 });

{ // crop box / visible size of the cropped page
  const p = await res.getPage(2); const vp = p.getViewport({ scale: 1 });
  ok(near(vp.width, 200) && near(vp.height, 300), 'cropped page visible size 200x300', `${vp.width}x${vp.height} view=${JSON.stringify(p.view)}`);
  // B1 is 400x300 rotated 90: display (x,y) = user (y,x), so crop x10..210,y20..320 -> user x 20..320, y 10..210
  ok(nearAll(p.view, [20, 10, 320, 210]), 'cropped page CropBox in user space', JSON.stringify(p.view));
}
async function checkText(pageNo, str, disp, font = 'Helvetica', size) {
  const p = await res.getPage(pageNo);
  const it = (await p.getTextContent()).items.find((t) => t.str === str);
  if (!it) { ok(false, `p${pageNo} text "${str}" found`); return; }
  const vp = p.getViewport({ scale: 1 });
  const [x, y] = vp.convertToViewportPoint(it.transform[4], it.transform[5]);
  const ex = [disp.x + TEXT_PAD.x, disp.y + TEXT_PAD.y + TEXT_ASC[font] * size];
  ok(nearAll([x, y], ex), `p${pageNo} text "${str}" baseline at display position`, `${x.toFixed(2)},${y.toFixed(2)} expected ${ex.map((v) => v.toFixed(2))}`);
  // Upright on screen: text direction in display space is +x
  const [dx, dy] = vp.convertToViewportPoint(it.transform[4] + it.transform[0], it.transform[5] + it.transform[1]);
  ok(near(dx - x, size, 0.05) && near(dy - y, 0, 0.05), `p${pageNo} text "${str}" upright, size ${size}`, `dir ${(dx - x).toFixed(2)},${(dy - y).toFixed(2)}`);
}
await checkText(3, 'Hello', { x: 100, y: 200 }, 'Helvetica', 20);
await checkText(1, 'Rotated page', { x: 100, y: 200 }, 'Helvetica', 16);
await checkText(2, 'Cropped', { x: 20, y: 100 }, 'Courier', 12);
// all Cyrillic (the space joins the run): one Liberation Sans run, on the Helvetica baseline (the object's own font sets the line)
await checkText(3, 'Привет мир', { x: 100, y: 300 }, 'Helvetica', 20);
{ // rotated content (rot 90): glyph direction should be +y (down) in display space
  const p = await res.getPage(3); const vp = p.getViewport({ scale: 1 });
  const it = (await p.getTextContent()).items.find((t) => t.str === 'Turned');
  const [x, y] = vp.convertToViewportPoint(it.transform[4], it.transform[5]);
  const [dx, dy] = vp.convertToViewportPoint(it.transform[4] + it.transform[0], it.transform[5] + it.transform[1]);
  // local box 80x26 centred on (313,340), rotated cw: local (2, 1+0.9375*20) -> display (313+ (13-19.75), 340 + (2-40))
  ok(near(dx - x, 0, 0.05) && near(dy - y, 20, 0.05), 'rot-90 text runs downward', `dir ${(dx - x).toFixed(2)},${(dy - y).toFixed(2)}`);
  ok(nearAll([x, y], [313 - (1 + 0.9375 * 20 - 13), 340 + (2 - 40)]), 'rot-90 text origin', `${x.toFixed(2)},${y.toFixed(2)}`);
  // Cyrillic typed in "Helvetica": set in Liberation Sans, embedded (it used to be a picture).
  ok((await p.getTextContent()).items.some((t) => t.str === 'Привет мир'), 'Cyrillic text in Helvetica emitted as real text (Liberation Sans)');
  ok(rasterCalls === 0, 'Cyrillic text no longer goes through the canvas raster fallback', `fillText calls: ${rasterCalls}`);
}

// annotations
{
  const p = await res.getPage(3);
  const ann = await p.getAnnotations();
  const links = ann.filter((a) => a.subtype === 'Link');
  ok(links.length === 2, '2 link annotations (empty target skipped)', `got ${links.length}`);
  const url = links.find((l) => l.url);
  ok(url?.url === 'https://example.com/x', 'URL link gets https://', url?.url);
  const dest = links.find((l) => l.dest);
  if (dest) {
    const idx = await res.getPageIndex(dest.dest[0]);
    ok(idx === 1, 'internal link to page 2', `dest page index ${idx}`);
  } else ok(false, 'internal link has dest');
  const lr = url.rect; // display (400,80,80,20) -> user x 400..480, y 792-100..792-80
  ok(nearAll(lr, [400, 692, 480, 712]), 'link rect', JSON.stringify(lr));
  const note = ann.find((a) => a.subtype === 'Text');
  ok(note?.contentsObj?.str === 'Remember ünïcode ✓', 'note annotation contents', note?.contentsObj?.str);
  ok(note && nearAll(note.rect, [500, 720, 522, 742]), 'note rect', JSON.stringify(note?.rect));
}

// forms (pdf.js view)
const foMap = (await res.getFieldObjects()) ?? new Map(); // pdf.js v6 returns a Map
const fo = Object.fromEntries(foMap instanceof Map ? foMap : Object.entries(foMap));
const names = Object.keys(fo).sort();
console.log('      pdf.js field names:', names.join(', '));
const nameVal = fo.name?.find((e) => e.type === 'text')?.value;
ok(nameVal === 'Alice', 'existing text field keeps filled value (pdf.js)', JSON.stringify(nameVal));
ok(!fo.gone, 'field on deleted page removed');
{ // a field of another source is carried over as a live field, on its page
  const bf = fo.bfield?.find((e) => e.type === 'text');
  ok(bf?.value === 'Bob' && bf.page === 1 && bf.editable !== false, 'non-base source field is a live field with its value, on its page (pdf.js)', JSON.stringify(bf && { v: bf.value, page: bf.page }));
}

// forms (pdf-lib view)
const back = await PDFDocument.load(bytes);
const form = back.getForm();
const fields = Object.fromEntries(form.getFields().map((f) => [f.getName(), f]));
ok(fields.name instanceof PDFTextField && fields.name.getText() === 'Alice', 'existing "name" is still a text field with value Alice');
ok(fields.bfield instanceof PDFTextField && fields.bfield.getText() === 'Bob' && fields.bfield.acroField.getWidgets()[0].P() === back.getPages()[1].ref, 'carried "bfield": text field, value Bob, widget /P = page 2');
ok(fields.agree instanceof PDFCheckBox && fields.agree.isChecked(), 'existing checkbox "agree" checked');
ok(fields.email instanceof PDFTextField, 'created text field "email"');
ok(fields.email_2 instanceof PDFTextField && fields.email_2.isMultiline(), 'duplicate name -> "email_2", multiline');
ok(/\s12 Tf/.test(fields.email_2.acroField.getDefaultAppearance() ?? ''), 'created multiline field gets a 12 pt default size, not a box-filling one', JSON.stringify(fields.email_2.acroField.getDefaultAppearance()));
ok(fields.agree_2 instanceof PDFCheckBox, 'created checkbox renamed to "agree_2" (collision with existing)');
ok(fields.r instanceof PDFRadioGroup && JSON.stringify(fields.r.getOptions()) === JSON.stringify(['yes', 'option 2']), 'radio group "r" with 2 options', JSON.stringify(fields.r?.getOptions()));
ok(fields.dd instanceof PDFDropdown && JSON.stringify(fields.dd.getOptions()) === JSON.stringify(['a', 'b', 'c']), 'dropdown options', JSON.stringify(fields.dd?.getOptions()));
{
  const w = fields.email.acroField.getWidgets()[0];
  const r = w.getRectangle(); // display (50,400,150,22) -> user x 50..200, y 792-422..792-400
  ok(nearAll([r.x, r.y, r.width, r.height], [50, 370, 150, 22]), 'created field rect', JSON.stringify(r));
  const pageRefs = back.getPages().map((p) => p.ref);
  ok(w.P() === pageRefs[2], 'created field widget /P is its page');
  const rw = fields.rot?.acroField.getWidgets()[0];
  const mk = rw?.getAppearanceCharacteristics();
  ok(mk?.getRotation() === 90, 'field on /Rotate 90 page has MK/R 90 (upright)', String(mk?.getRotation()));
  const rr = rw.getRectangle(); // display (300,300,150,22) on rotate-90 page -> user x 300..322, y 300..450
  ok(nearAll([rr.x, rr.y, rr.width, rr.height], [300, 300, 22, 150]), 'field rect on rotated page', JSON.stringify(rr));
}
ok(back.getPages().every((p) => p.node.Parent()), 'every page has a parent');
ok(back.catalog.Pages().Count().asNumber() === 4, 'page tree /Count 4');

// ---- identity arrangement: tree left alone ------------------------------------------------------
store.resetDoc({
  pages: [0, 1, 2].map((i) => ({ id: 'q' + i, src: A, index: i, rot: 0, crop: null })),
  objs: [obj('q0', 'rect', { x: 10, y: 10, w: 10, h: 10 }, { fill: '#123456', stroke: 0 })],
  forms: { [`${A}:name`]: 'Zoë' },
}, 'same.pdf');
const b2 = await buildPdf();
const d2 = await PDFDocument.load(b2);
ok(d2.getPageCount() === 3, 'identity: 3 pages');
const f2 = d2.getForm();
ok(f2.getTextField('name').getText() === 'Zoë', 'identity: field value');
ok(!!f2.getFieldMaybe('gone'), 'identity: field on kept page 3 kept');
ok(d2.getPages()[1].getRotation().angle === 90, 'identity: intrinsic rotation preserved');
await checkRectIn(b2, 1, '#123456', { x: 10, y: 10, w: 10, h: 10 });
async function checkRectIn(b, pageNo, hex, disp) {
  const doc = await pdfjs.getDocument({ data: b.slice() }).promise;
  const p = await doc.getPage(pageNo);
  const r = (await filledRects(p)).find((q) => colorIs(q.fill, hex));
  const vp = p.getViewport({ scale: 1 });
  const c = r && [vp.convertToViewportPoint(r.x0, r.y0), vp.convertToViewportPoint(r.x1, r.y1)];
  ok(!!c && nearAll([Math.min(c[0][0], c[1][0]), Math.min(c[0][1], c[1][1])], [disp.x, disp.y]), `rect ${hex} position`);
}

// ---- duplicated base page + non-WinAnsi value in an existing field -----------------------------
store.resetDoc({
  pages: [{ id: 'd0', src: A, index: 0, rot: 0, crop: null }, { id: 'd1', src: A, index: 0, rot: 180, crop: null }],
  objs: [obj('d1', 'rect', { x: 10, y: 20, w: 30, h: 40 }, { fill: '#654321', stroke: 0 })],
  forms: { [`${A}:name`]: 'Иван' },
}, 'dup.pdf');
const b3 = await buildPdf();
writeFileSync(path.join(root, 'node_modules/.tmp/test-export-dup.pdf'), b3);
const d3 = await PDFDocument.load(b3);
ok(d3.getPageCount() === 2, 'duplicate base page: 2 pages');
ok(d3.getPages()[1].getRotation().angle === 180 && d3.getPages()[0].getRotation().angle === 0, 'duplicate has its own rotation');
ok(d3.getForm().acroForm.dict.get(PDFName.of('NeedAppearances')) !== undefined, 'non-WinAnsi field value: saved with NeedAppearances');
await checkRectIn(b3, 2, '#654321', { x: 10, y: 20, w: 30, h: 40 });

// ---- deskew (PageRec.skew): content wrapped in q U cm ... Q, objects/annotations upright ---------------
console.log('\n-- deskew');
async function fixtureC() {
  const d = await PDFDocument.create();
  const f = await d.embedFont(StandardFonts.Helvetica);
  const p = d.addPage([612, 792]);
  p.drawText('SKEW-TEXT', { x: 100, y: 500, size: 14, font: f });
  p.drawRectangle({ x: 200, y: 300, width: 80, height: 40, color: rgb(0, 0.4, 0.8) }); // source content, #0066cc
  d.getForm().createTextField('cname').addToPage(p, { x: 300, y: 600, width: 200, height: 24 });
  const c = d.context;
  p.node.addAnnot(c.register(c.obj({
    Type: 'Annot', Subtype: 'Link', Rect: [100, 100, 200, 120], QuadPoints: [100, 120, 200, 120, 100, 100, 200, 100],
    Border: [0, 0, 0], A: { S: 'URI', URI: PDFString.of('https://x.test') },
  })));
  const inkAP = c.register(c.formXObject([], { BBox: [300, 100, 400, 150] })); // has /AP: Rect keeps its size
  p.node.addAnnot(c.register(c.obj({ Type: 'Annot', Subtype: 'Ink', Rect: [300, 100, 400, 150], InkList: [[300, 100, 350, 150, 400, 120]], AP: { N: inkAP } })));
  d.addPage([612, 792]); // no /Contents at all
  return d.save();
}
const { rgb, PDFString, PDFArray, decodePDFRawStream } = await import('pdf-lib');
const C = await addSource(await fixtureC(), 'c.pdf');
ok(!(await PDFDocument.load(pdf.sources[C].bytes)).getPages()[1].node.get(PDFName.of('Contents')), 'fixture: page C2 has no /Contents');

const skewDoc = (skews) => ({
  pages: [
    { id: 'sC1', src: C, index: 0, rot: 0, crop: null, skew: skews[0] },
    { id: 'sA2', src: A, index: 1, rot: 0, crop: null, skew: skews[1] },                                   // /Rotate 90
    { id: 'sB1', src: B, index: 0, rot: 90, crop: { x: 10, y: 20, w: 200, h: 300 }, skew: skews[2] },     // rotated + cropped
    { id: 'sC2', src: C, index: 1, rot: 0, crop: null, skew: skews[3] },                                   // no Contents
  ],
  objs: [
    obj('sC1', 'rect', { x: 50, y: 60, w: 100, h: 40 }, { fill: '#ff0000', stroke: 0 }),
    obj('sC1', 'link', { x: 400, y: 80, w: 80, h: 20 }, { text: 'example.com/s' }),
    obj('sA2', 'rect', { x: 50, y: 60, w: 100, h: 40 }, { fill: '#ff0000', stroke: 0 }),
    obj('sB1', 'rect', { x: 5, y: 5, w: 50, h: 30 }, { fill: '#ff0000', stroke: 0 }),
    obj('sC2', 'rect', { x: 50, y: 60, w: 100, h: 40 }, { fill: '#ff0000', stroke: 0 }),
  ],
  forms: { [`${C}:cname`]: 'Skewed' },
});
const SK = [3, -2.5, 4, 3];
const exportDoc = async (doc) => { store.resetDoc(doc, 'skew.pdf'); return buildPdf(); };
const s0 = await exportDoc(skewDoc([0, 0, 0, 0]));
const sU = await exportDoc(skewDoc([undefined, undefined, undefined, undefined]));
const s3 = await exportDoc(skewDoc(SK));
writeFileSync(path.join(root, 'node_modules/.tmp/test-export-skew.pdf'), s3);
const Us = await Promise.all(skewDoc(SK).pages.map(async (r) => pdf.userSkew(await pdf.getPage(r), r)));
const ap = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

// skew 0 is exactly the old export (no wrap)
ok(s0.length === sU.length && s0.every((v, i) => v === sU[i]), 'skew 0 export is byte-identical to an export without skew');
const j0 = await pdfjs.getDocument({ data: s0.slice() }).promise, j3 = await pdfjs.getDocument({ data: s3.slice() }).promise;
const l0 = await PDFDocument.load(s0), l3 = await PDFDocument.load(s3);
const streamTexts = (lib, i) => {
  const cs = lib.getPages()[i].node.Contents();
  const refs = cs instanceof PDFArray ? cs.asArray() : cs ? [lib.getPages()[i].node.get(PDFName.of('Contents'))] : [];
  return refs.map((r) => Buffer.from(decodePDFRawStream(lib.context.lookup(r)).decode()).toString('latin1'));
};
const CM = /^\s*q\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+cm\s*$/;
ok([0, 1, 2, 3].every((i) => !CM.test(streamTexts(l0, i)[0] ?? '')), 'skew 0: no q U cm stream on any page');

for (const [i, tag] of [[0, 'unrotated'], [1, '/Rotate 90'], [2, 'rot 90 + crop'], [3, 'no Contents']].map(([i, t]) => [i, t])) {
  const U = Us[i];
  const t = `skew ${SK[i]} ${tag}:`;
  // page box, rotation, identity
  const a = l0.getPages()[i], b = l3.getPages()[i];
  const box = (p) => JSON.stringify([p.getMediaBox(), p.getCropBox(), p.getRotation().angle]);
  ok(box(a) === box(b), `${t} MediaBox, CropBox and /Rotate unchanged`, box(b));
  // wrap order
  const st = streamTexts(l3, i);
  if (i === 3) {
    ok(st.length === 1 && !CM.test(st[0]), `${t} no wrap, only the user-object stream`, `${st.length} streams`);
  } else {
    const m = CM.exec(st[0]);
    ok(!!m && nearAll(m.slice(1).map(Number), U, 1e-4), `${t} first content stream is q U cm`, m ? m.slice(1).join(' ') : JSON.stringify(st[0].slice(0, 40)));
    const endIdx = st.findLastIndex((s) => s.trim() === 'Q');
    const userIdx = st.findIndex((s) => /\b1 0 0 rg\b/.test(s));
    ok(endIdx > 0 && userIdx > endIdx, `${t} user-object stream comes after the closing Q`, `end ${endIdx} user ${userIdx} of ${st.length}`);
    const count = (re) => st.slice(0, endIdx + 1).join('\n').match(re)?.length ?? 0;
    ok(count(/(^|\s)q(?=\s)/g) === count(/(^|\s)Q(?=\s|$)/g), `${t} q/Q balanced up to the closing Q`);
  }
  // the user rect lands where it does at skew 0
  const p0 = await j0.getPage(i + 1), p3 = await j3.getPage(i + 1);
  const r0 = (await filledRects(p0)).find((q) => colorIs(q.fill, '#ff0000')), r3 = (await filledRects(p3)).find((q) => colorIs(q.fill, '#ff0000'));
  ok(!!r0 && !!r3 && nearAll([r3.x0, r3.y0, r3.x1, r3.y1], [r0.x0, r0.y0, r0.x1, r0.y1], 1e-3), `${t} rect object on the same user coordinates as skew 0`, r3 && JSON.stringify([r3.x0, r3.y0, r3.x1, r3.y1].map((v) => +v.toFixed(3))));
  // source text: origin at U·p, direction turned by the angle on screen
  const label = ['SKEW-TEXT', 'LABEL-A2', 'LABEL-B1'][i];
  if (label) {
    const t0 = (await p0.getTextContent()).items.find((x) => x.str === label), t3 = (await p3.getTextContent()).items.find((x) => x.str === label);
    ok(!!t0 && !!t3 && nearAll([t3.transform[4], t3.transform[5]], ap(U, t0.transform[4], t0.transform[5]), 1e-3), `${t} text origin at U·p`,
      t3 && `${t3.transform[4].toFixed(3)},${t3.transform[5].toFixed(3)}`);
    const ang = (p, it) => {
      const vp = p.getViewport({ scale: 1 });
      const [x, y] = vp.convertToViewportPoint(it.transform[4], it.transform[5]);
      const [x2, y2] = vp.convertToViewportPoint(it.transform[4] + it.transform[0], it.transform[5] + it.transform[1]);
      return Math.atan2(y2 - y, x2 - x) * 180 / Math.PI;
    };
    ok(t0 && t3 && near(ang(p3, t3) - ang(p0, t0), SK[i], 1e-4), `${t} text turned by ${SK[i]} deg clockwise on screen`, t3 && (ang(p3, t3) - ang(p0, t0)).toFixed(4));
  }
}
{ // source content rect (#0066cc) on C1 goes through U
  const U = Us[0];
  const r = (await filledRects(await j3.getPage(1))).find((q) => colorIs(q.fill, '#0066cc'));
  const [a, b] = [ap(U, 200, 300), ap(U, 280, 340)];
  ok(!!r && nearAll([r.x0, r.y0, r.x1, r.y1], [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])], 1e-3), 'skew: source content rect mapped through U');
}
// annotations on the skewed page
{
  const U = Us[0];
  const an0 = await (await j0.getPage(1)).getAnnotations(), an3 = await (await j3.getPage(1)).getAnnotations();
  const centreAndSize = (r) => [(r[0] + r[2]) / 2, (r[1] + r[3]) / 2, r[2] - r[0], r[3] - r[1]];
  const moved = (pick, name) => {
    const a = an0.find(pick), b = an3.find(pick);
    if (!a || !b) { ok(false, `skew: ${name} annotation found`); return; }
    const [cx, cy, w, h] = centreAndSize(a.rect), [cx3, cy3, w3, h3] = centreAndSize(b.rect);
    ok(nearAll([cx3, cy3], ap(U, cx, cy), 1e-3) && nearAll([w3, h3], [w, h], 1e-3), `skew: ${name} Rect centre = U·centre, size kept`, JSON.stringify(b.rect.map((v) => +v.toFixed(2))));
    return [a, b];
  };
  moved((a) => a.fieldName === 'cname', 'widget');
  { // ink with /AP turns with the content: Rect = bbox of the turned appearance box (BBox = Rect here)
    const b = an3.find((a) => a.subtype === 'Ink');
    const ps = [[300, 100], [400, 100], [300, 150], [400, 150]].map(([x, y]) => ap(U, x, y));
    const want = [Math.min(...ps.map((p) => p[0])), Math.min(...ps.map((p) => p[1])), Math.max(...ps.map((p) => p[0])), Math.max(...ps.map((p) => p[1]))];
    ok(!!b && nearAll(b.rect, want, 1e-3), 'skew: ink (with /AP) Rect = bbox of its appearance turned by U', b && JSON.stringify(b.rect.map((v) => +v.toFixed(2))));
  }
  { // link without /AP: QuadPoints mapped, Rect = moved rect grown just enough to hold them (pdf.js and the
    // PDF spec ignore a Link's QuadPoints if any lies outside Rect)
    const la = an0.find((a) => a.subtype === 'Link' && a.url === 'https://x.test/'), lb = an3.find((a) => a.subtype === 'Link' && a.url === 'https://x.test/');
    const exp = Array.from(la.quadPoints).flatMap((_, k, arr) => (k % 2 ? [] : ap(U, arr[k], arr[k + 1])));
    const raw = l3.getPages()[0].node.Annots().asArray().map((r) => l3.context.lookup(r))
      .find((d) => d.get(PDFName.of('QuadPoints')))?.lookup(PDFName.of('QuadPoints'))?.asArray().map((v) => v.asNumber());
    ok(!!raw && nearAll(raw, exp, 1e-6), 'skew: link QuadPoints (in the file) mapped through U');
    const xs = exp.filter((_, k) => k % 2 === 0), ys = exp.filter((_, k) => k % 2);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    // pdf.js keeps them only if they lie inside Rect, and hands them out axis-aligned
    ok(!!lb.quadPoints && nearAll(Array.from(lb.quadPoints), [x0, y1, x1, y1, x0, y0, x1, y0], 1e-3), 'skew: link QuadPoints accepted by pdf.js');
    const [cx, cy] = ap(U, 150, 110);
    const want = [Math.min(cx - 50, ...xs), Math.min(cy - 10, ...ys), Math.max(cx + 50, ...xs), Math.max(cy + 10, ...ys)];
    ok(nearAll(lb.rect, want, 1e-2), 'skew: link Rect = upright moved rect grown to hold its QuadPoints', JSON.stringify(lb.rect.map((v) => +v.toFixed(2))));
  }
  const ink0 = an0.find((a) => a.subtype === 'Ink').inkLists[0], ink3 = an3.find((a) => a.subtype === 'Ink').inkLists[0];
  ok(nearAll(Array.from(ink3), Array.from(ink0).flatMap((_, k, arr) => (k % 2 ? [] : ap(U, arr[k], arr[k + 1]))), 1e-2), 'skew: InkList mapped through U');
  // the link object created by the export is computed in the final space: identical to skew 0
  const e0 = an0.find((a) => a.url === 'https://example.com/s'), e3 = an3.find((a) => a.url === 'https://example.com/s');
  ok(!!e0 && !!e3 && nearAll(e3.rect, e0.rect, 1e-6), 'skew: exported link object rect unchanged by skew', e3 && JSON.stringify(e3.rect));
  // field value still set and still an editable field
  const fo3 = await j3.getFieldObjects();
  const ce = (fo3 instanceof Map ? fo3.get('cname') : fo3?.cname)?.find((e) => e.type === 'text');
  ok(ce?.value === 'Skewed' && !ce.readOnly && ce.editable !== false, 'skew: field value kept, field editable (pdf.js)', JSON.stringify(ce && { v: ce.value, ro: ce.readOnly, ed: ce.editable }));
  const tf = l3.getForm().getTextField('cname');
  ok(tf.getText() === 'Skewed' && !tf.isReadOnly(), 'skew: field value kept, not read-only (pdf-lib)');
  tf.setText('changed'); ok(tf.getText() === 'changed', 'skew: field can still be filled');
}
// duplicated page: each copy moved by its own skew, never twice
{
  const dup = await exportDoc({
    pages: [
      { id: 'u0', src: C, index: 0, rot: 0, crop: null },
      { id: 'u1', src: C, index: 0, rot: 0, crop: null, skew: 3 },
      { id: 'u2', src: C, index: 0, rot: 0, crop: null, skew: -5 },
      { id: 'u3', src: C, index: 0, rot: 0, crop: null, skew: 0 },
    ], objs: [], forms: {},
  });
  const jd = await pdfjs.getDocument({ data: dup.slice() }).promise;
  const ink = async (n) => (await (await jd.getPage(n)).getAnnotations()).find((a) => a.subtype === 'Ink').rect;
  // the ink has an /AP, so it turns: Rect = bbox of the turned appearance box (here BBox = Rect, fit 1:1)
  const want = async (n, skew) => {
    const r = { id: 'x', src: C, index: 0, rot: 0, crop: null, skew };
    const U = pdf.userSkew(await pdf.getPage(r), r);
    const ps = [[300, 100], [400, 100], [300, 150], [400, 150]].map(([x, y]) => ap(U, x, y));
    return [Math.min(...ps.map((p) => p[0])), Math.min(...ps.map((p) => p[1])), Math.max(...ps.map((p) => p[0])), Math.max(...ps.map((p) => p[1]))];
  };
  ok(nearAll(await ink(1), [300, 100, 400, 150], 1e-6), 'duplicated page: unskewed original keeps its annotation Rect');
  ok(nearAll(await ink(2), await want(2, 3), 1e-3), 'duplicated page: copy with skew 3 turned by 3', JSON.stringify(await ink(2)));
  ok(nearAll(await ink(3), await want(3, -5), 1e-3), 'duplicated page: copy with skew -5 turned by -5 (own annotation copy)', JSON.stringify(await ink(3)));
  ok(nearAll(await ink(4), [300, 100, 400, 150], 1e-6), 'duplicated page: unskewed copy sharing those annotations not moved');
}

// ---- deskew with a grown page (PageRec.grow): MediaBox/CropBox enlarged, objects on the same display spot ----------
console.log('\n-- deskew: grown pages');
{
  const recs = [
    { id: 'g1', src: C, index: 0, rot: 0, crop: null, skew: 5, grow: true },
    { id: 'g2', src: A, index: 1, rot: 0, crop: null, skew: -4, grow: true },                               // /Rotate 90
    { id: 'g3', src: B, index: 0, rot: 90, crop: { x: 10, y: 20, w: 200, h: 300 }, skew: 4, grow: true },  // rotated + cropped
    { id: 'g4', src: C, index: 0, rot: 270, crop: null, skew: -7, grow: true },                             // user-rotated
    { id: 'g5', src: C, index: 0, rot: 0, crop: null, skew: 5 },                                            // same, clipped
  ];
  const box = { x: 30, y: 40, w: 60, h: 30 };
  const gb = await exportDoc({ pages: recs, objs: recs.map((r) => obj(r.id, 'rect', box, { fill: '#ff0000', stroke: 0 })), forms: {} });
  writeFileSync(path.join(root, 'node_modules/.tmp/test-export-grow.pdf'), gb);
  const jg = await pdfjs.getDocument({ data: gb.slice() }).promise, lg = await PDFDocument.load(gb);
  for (const [i, r] of recs.entries()) {
    const t = `grow ${r.id}:`;
    const pg = await jg.getPage(i + 1), vp = pg.getViewport({ scale: 1 });
    const want = pdf.viewSize(r);
    ok(near(vp.width, want.w, 1e-3) && near(vp.height, want.h, 1e-3), `${t} reopened page is the visible size`, `${vp.width}x${vp.height} want ${want.w}x${want.h}`);
    const lp = lg.getPages()[i], mb = lp.getMediaBox(), cb = lp.getCropBox();
    ok(cb.x >= mb.x - 1e-6 && cb.y >= mb.y - 1e-6 && cb.x + cb.width <= mb.x + mb.width + 1e-6 && cb.y + cb.height <= mb.y + mb.height + 1e-6, `${t} CropBox inside MediaBox`);
    const red = (await filledRects(pg)).find((q) => colorIs(q.fill, '#ff0000'));
    const a = red && vp.convertToViewportPoint(red.x0, red.y0), b = red && vp.convertToViewportPoint(red.x1, red.y1);
    ok(!!red && nearAll([Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])], [box.x, box.y, box.x + box.w, box.y + box.h], 1e-3), `${t} object on the same display spot`, red && JSON.stringify([a, b]));
  }
  // grown vs clipped: same content transform (U), the grown page is larger by the bounding box of the turned page
  const p1 = lg.getPages()[0].getCropBox(), p5 = lg.getPages()[4].getCropBox();
  const th = 5 * Math.PI / 180;
  ok(near(p1.width, 612 * Math.cos(th) + 792 * Math.sin(th), 1e-3) && near(p1.height, 612 * Math.sin(th) + 792 * Math.cos(th), 1e-3), 'grow: box = bounding box of the turned page', JSON.stringify(p1));
  ok(near(p1.x + p1.width / 2, 306, 1e-3) && near(p1.y + p1.height / 2, 396, 1e-3), 'grow: source page centred in the grown box');
  ok(near(p5.width, 612) && near(p5.height, 792), 'grow: the clipped copy keeps the page size');
  const cm = (i) => CM.exec(streamTexts(lg, i)[0])?.slice(1).map(Number);
  ok(!!cm(0) && nearAll(cm(0), cm(4), 1e-6), 'grow: same q U cm as the clipped page');
  const blue = async (n) => (await filledRects(await jg.getPage(n))).find((q) => colorIs(q.fill, '#0066cc'));
  const b1 = await blue(1), b5 = await blue(5);
  ok(!!b1 && !!b5 && nearAll([b1.x0, b1.y0, b1.x1, b1.y1], [b5.x0, b5.y0, b5.x1, b5.y1], 1e-3), 'grow: source content on the same user coordinates');
}

// ---- deskew: Square / Circle without an appearance get pdf.js's one, so they turn with the page --------------
{
  const d = await PDFDocument.create();
  const p = d.addPage([400, 400]), c = d.context;
  const add = (o) => { const r = c.register(c.obj({ Type: 'Annot', ...o })); p.node.addAnnot(r); return r; };
  add({ Subtype: 'Square', NM: PDFString.of('sq'), Rect: [100, 100, 200, 160], C: [1, 0, 0], IC: [0, 0, 1], BS: { W: 4 }, CA: 0.5 });
  add({ Subtype: 'Circle', NM: PDFString.of('ci'), Rect: [250, 250, 350, 330], C: [0, 0.6, 0], Border: [0, 0, 6] });
  add({ Subtype: 'Square', NM: PDFString.of('none'), Rect: [20, 300, 60, 340] });                  // no border entries, no fill: pdf.js draws nothing
  add({ Subtype: 'Circle', NM: PDFString.of('cmyk'), Rect: [20, 20, 80, 60], C: [0, 0, 0, 1], IC: [0, 1, 1, 0], BS: { W: 2 } });
  add({ Subtype: 'FreeText', NM: PDFString.of('ft'), Rect: [100, 300, 200, 320], DA: PDFString.of('/Helv 10 Tf 0 g'), Contents: PDFString.of('hi') });
  const E = await addSource(await d.save(), 'e.pdf');
  const pagesOf = (skew) => ({ pages: [{ id: 'e1', src: E, index: 0, rot: 0, crop: null, skew }], objs: [], forms: {} });
  const e0 = await exportDoc(pagesOf(0)), e3 = await exportDoc(pagesOf(4));
  const annotsOf = async (b) => { const l = await PDFDocument.load(b); return new Map(l.getPages()[0].node.Annots().asArray().map((r) => { const x = l.context.lookup(r); return [x.lookup(PDFName.of('NM')).decodeText(), x]; })); };
  const a0 = await annotsOf(e0), a3 = await annotsOf(e3);
  ok([...a0.values()].every((x) => !x.get(PDFName.of('AP'))), 'shape appearance: not added on an unskewed page');
  const U = pdf.userSkew(await pdf.getPage({ id: 'e', src: E, index: 0, rot: 0, crop: null, skew: 4 }), { id: 'e', src: E, index: 0, rot: 0, crop: null, skew: 4 });
  const turnedBox = (r) => { const ps = [[r[0], r[1]], [r[2], r[1]], [r[0], r[3]], [r[2], r[3]]].map(([x, y]) => ap(U, x, y)); return [Math.min(...ps.map((q) => q[0])), Math.min(...ps.map((q) => q[1])), Math.max(...ps.map((q) => q[0])), Math.max(...ps.map((q) => q[1]))]; };
  const rectOf = (x) => x.lookup(PDFName.of('Rect')).asArray().map((v) => v.asNumber());
  const lib3 = await PDFDocument.load(e3);
  const apText = (x) => { const st = lib3.context.lookup(x.lookup(PDFName.of('AP')).get(PDFName.of('N'))); return new TextDecoder().decode(decodePDFRawStream(st).decode()); };
  for (const [nm, r] of [['sq', [100, 100, 200, 160]], ['ci', [250, 250, 350, 330]], ['cmyk', [20, 20, 80, 60]]]) {
    const x = a3.get(nm);
    ok(!!x.get(PDFName.of('AP')) && nearAll(rectOf(x), turnedBox(r), 1e-3), `shape appearance: ${nm} gets an /AP and turns (Rect = turned box)`, JSON.stringify(rectOf(x).map((v) => +v.toFixed(2))));
  }
  const sq = apText(a3.get('sq')), ci = apText(a3.get('ci')), cm = apText(a3.get('cmyk'));
  ok(/4 w/.test(sq) && /1 0 0 RG/.test(sq) && /0 0 1 rg/.test(sq) && /102 102 96 56 re/.test(sq) && /\bB\b/.test(sq) && /GS0 gs/.test(sq), 'shape appearance: square as pdf.js draws it (width from /BS, inset by half of it, stroke + fill, /CA)', sq);
  ok(/6 w/.test(ci) && /0 0\.6 0 RG/.test(ci) && /\bS\b/.test(ci) && (ci.match(/ c\b/g) ?? []).length === 4 && !/ rg/.test(ci), 'shape appearance: circle (width from /Border, four curves, stroke only)', ci);
  ok(/0 0 0 1 K/.test(cm) && /0 1 1 0 k/.test(cm), 'shape appearance: CMYK colours kept in CMYK', cm);
  const gs = lib3.context.lookup(a3.get('sq').lookup(PDFName.of('AP')).get(PDFName.of('N'))).dict.lookup(PDFName.of('Resources')).lookup(PDFName.of('ExtGState')).lookup(PDFName.of('GS0'));
  ok(gs.lookup(PDFName.of('CA')).asNumber() === 0.5 && gs.lookup(PDFName.of('ca')).asNumber() === 0.5, 'shape appearance: /CA as stroke and fill opacity');
  ok(!a3.get('none').get(PDFName.of('AP')) && !!a3.get('ft').get(PDFName.of('AP')), 'shape appearance: nothing for an invisible square (a FreeText gets one: below)');
  const j = await (await (await pdfjs.getDocument({ data: e3.slice() }).promise).getPage(1)).getAnnotations();
  ok(j.filter((a) => a.subtype === 'Square' || a.subtype === 'Circle').length === 4, 'shape appearance: pdf.js still reads the annotations');
  try {
    const f = path.join(root, 'node_modules/.tmp/test-export-shapes.pdf');
    writeFileSync(f, e3);
    execFileSync('pdftoppm', ['-r', '72', '-singlefile', f, f.replace(/\.pdf$/, '')]);
    const b = readFileSync(f.replace(/\.pdf$/, '.ppm')), m = /^P6\s+(\d+)\s+(\d+)\s+255\s/.exec(b.subarray(0, 40).toString('latin1'));
    const W = +m[1], data = b.subarray(m[0].length), at = (x, y) => { const i = (Math.round(400 - y) * W + Math.round(x)) * 3; return [data[i], data[i + 1], data[i + 2]]; };
    const [cx, cy] = ap(U, 150, 130), [ex, ey] = ap(U, 102, 130); // centre (fill) and the middle of the left border
    const fillPx = at(cx, cy), edgePx = at(ex, ey);
    ok(fillPx[2] > 200 && fillPx[0] < 200 && edgePx[0] > 200 && edgePx[2] < 200, 'shape appearance: Poppler draws the turned square (blue fill, red border where U puts them)', JSON.stringify([fillPx, edgePx]));
  } catch (e) { if (e.code === 'ENOENT') console.log('SKIP  pdftoppm check (missing: pdftoppm)'); else ok(false, 'pdftoppm check', String(e.message).split('\n')[0]); }
}

// ---- deskew: FreeText without an appearance gets one laid out here, so it turns with the page --------------------
{
  const { PDFHexString: Hex, StandardFonts: SF } = await import('pdf-lib');
  const d = await PDFDocument.create();
  const p = d.addPage([400, 400]), c = d.context;
  const add = (o) => { const r = c.register(c.obj({ Type: 'Annot', Subtype: 'FreeText', ...o })); p.node.addAnnot(r); return r; };
  const long = 'The quick brown fox jumps over the lazy dog, again and again';
  add({ NM: PDFString.of('wrap'), Rect: [50, 250, 250, 330], DA: PDFString.of('/Helv 12 Tf 0 0 1 rg 1 0 0 RG'), Contents: PDFString.of(long), Q: 1, C: [1, 1, 0.8], BS: { W: 2 }, RD: [3, 3, 3, 3], CA: 0.8 });
  add({ NM: PDFString.of('rc'), Rect: [50, 100, 200, 140], DA: PDFString.of('/Cour 9 Tf 1 0 0 rg'), RC: PDFString.of('<body><p>Rich &amp; plain</p><p>two</p></body>') });
  add({ NM: PDFString.of('uni'), Rect: [250, 100, 380, 140], DA: PDFString.of('/Helv 10 Tf 0 g'), Contents: Hex.fromText('Größe ✓ 日本') });
  add({ NM: PDFString.of('tb'), Rect: [250, 180, 380, 220], DA: PDFString.of('/TiBo 0 Tf 0 g'), Contents: PDFString.of('Bold Times'), Q: 2 });
  const apStream = c.register(c.formXObject([], { BBox: [0, 0, 100, 20], Resources: {} }));
  c.lookup(apStream).contents = new TextEncoder().encode('0 0 1 rg 0 0 100 20 re f');
  add({ NM: PDFString.of('hasap'), Rect: [250, 300, 350, 320], DA: PDFString.of('/Helv 10 Tf 0 g'), Contents: PDFString.of('own look'), AP: { N: apStream } });
  const F = await addSource(await d.save(), 'ft.pdf');
  const pagesOf = (skew) => ({ pages: [{ id: 'f1', src: F, index: 0, rot: 0, crop: null, skew }], objs: [], forms: {} });
  const f0 = await exportDoc(pagesOf(0)), f4 = await exportDoc(pagesOf(4));
  const load = async (b) => { const l = await PDFDocument.load(b); return { l, m: new Map(l.getPages()[0].node.Annots().asArray().map((r) => { const x = l.context.lookup(r); return [x.lookup(PDFName.of('NM')).decodeText(), x]; })) }; };
  const { m: m0 } = await load(f0), { l: l4, m: m4 } = await load(f4);
  ok(['wrap', 'rc', 'uni', 'tb'].every((k) => !m0.get(k).get(PDFName.of('AP'))), 'FreeText appearance: not added on an unskewed page');
  const U = pdf.userSkew(await pdf.getPage({ id: 'f', src: F, index: 0, rot: 0, crop: null, skew: 4 }), { id: 'f', src: F, index: 0, rot: 0, crop: null, skew: 4 });
  const turnedBox = (r) => { const ps = [[r[0], r[1]], [r[2], r[1]], [r[0], r[3]], [r[2], r[3]]].map(([x, y]) => ap(U, x, y)); return [Math.min(...ps.map((q) => q[0])), Math.min(...ps.map((q) => q[1])), Math.max(...ps.map((q) => q[0])), Math.max(...ps.map((q) => q[1]))]; };
  const rectOf = (x) => x.lookup(PDFName.of('Rect')).asArray().map((v) => v.asNumber());
  const stOf = (x) => l4.context.lookup(x.lookup(PDFName.of('AP')).get(PDFName.of('N')));
  const textOf = (x) => new TextDecoder('latin1').decode(decodePDFRawStream(stOf(x)).decode());
  const wrap = m4.get('wrap');
  ok(!!wrap.get(PDFName.of('AP')) && nearAll(rectOf(wrap), turnedBox([50, 250, 250, 330]), 1e-3), 'FreeText appearance: made, and turned with the page (Rect = turned box)', JSON.stringify(rectOf(wrap).map((v) => +v.toFixed(2))));
  const mx = stOf(wrap).dict.lookup(PDFName.of('Matrix')).asArray().map((v) => v.asNumber());
  ok(nearAll(mx.slice(0, 4), U.slice(0, 4), 1e-6), 'FreeText appearance: its Matrix turns it by the page skew', JSON.stringify(mx));
  const wt = textOf(wrap);
  ok(/\/F0 12 Tf/.test(wt) && /0 0 1 rg/.test(wt) && /1 1 0\.8 rg/.test(wt) && /2 w/.test(wt) && /1 0 0 RG/.test(wt) && /GS0 gs/.test(wt), 'FreeText appearance: size and text colour from /DA, background /C, border /BS in the /DA stroke colour, /CA', wt);
  // the lines: decode, check each fits the width inside /RD and the border, and that they hold the whole text
  const helv = await (await PDFDocument.create()).embedFont(SF.Helvetica);
  const shown = [...wt.matchAll(/1 0 0 1 ([-\d.]+) ([-\d.]+) Tm\n<([0-9A-F]*)> Tj/g)].map((g) => ({ x: +g[1], y: +g[2], s: Buffer.from(g[3], 'hex').toString('latin1') }));
  const inner = 200 - 6 - 4;
  ok(shown.length >= 2 && shown.every((l) => helv.widthOfTextAtSize(l.s, 12) <= inner + 1e-6), 'FreeText appearance: wraps at the box width (inside /RD and the border)', JSON.stringify(shown.map((l) => l.s)));
  ok(shown.map((l) => l.s).join(' ') === long, 'FreeText appearance: all the text, in order');
  ok(shown.every((l, i) => near(l.y, 80 - 3 - 2 - 12 - i * 1.35 * 12, 1e-3)), 'FreeText appearance: first baseline one size below the top, line height 1.35 x size (pdf.js)', JSON.stringify(shown.map((l) => l.y)));
  ok(shown.every((l) => near(l.x + helv.widthOfTextAtSize(l.s, 12) / 2, 100, 1e-3)), 'FreeText appearance: centred (/Q 1)');
  const fontOf = (x) => l4.context.lookup(stOf(x).dict.lookup(PDFName.of('Resources')).lookup(PDFName.of('Font')).get(PDFName.of('F0'))).lookup(PDFName.of('BaseFont')).decodeText();
  ok(fontOf(wrap) === 'Helvetica', 'FreeText appearance: /Helv -> Helvetica');
  const rt = textOf(m4.get('rc'));
  ok(fontOf(m4.get('rc')) === 'Courier' && /\/F0 9 Tf/.test(rt) && /1 0 0 rg/.test(rt) && rt.includes(`<${Buffer.from('Rich & plain', 'latin1').toString('hex').toUpperCase()}>`) && rt.includes(`<${Buffer.from('two', 'latin1').toString('hex').toUpperCase()}>`), 'FreeText appearance: text from /RC when there is no /Contents, Courier, red', rt);
  const tb = m4.get('tb'), tt = textOf(tb);
  ok(fontOf(tb) === 'Times-Bold' && /\/F0 10 Tf/.test(tt), 'FreeText appearance: /TiBo -> Times-Bold, size 0 -> 10 (pdf.js)', tt);
  const tl = [...tt.matchAll(/1 0 0 1 ([-\d.]+) ([-\d.]+) Tm/g)][0];
  const tbw = (await (await PDFDocument.create()).embedFont(SF.TimesRomanBold)).widthOfTextAtSize('Bold Times', 10);
  ok(!!tl && near(+tl[1] + tbw, 130, 1e-3), 'FreeText appearance: right-aligned (/Q 2)');
  ok(!m4.get('uni').get(PDFName.of('AP')), 'FreeText appearance: text outside WinAnsi is left as it was (no appearance)');
  // one with an appearance: exactly what the committed export makes of it
  if (headSrc) {
    const HEADF = await import(headUrl);
    store.resetDoc(pagesOf(4), 'ft.pdf');
    const { l: lh, m: mh } = await load(await HEADF.buildPdf());
    const sameDict = (x) => { const k = x.clone(); k.delete(PDFName.of('AP')); return k.toString(); };
    const apBytes = (x, l) => Buffer.from(l.context.lookup(x.lookup(PDFName.of('AP')).get(PDFName.of('N'))).getContents()).toString('hex');
    ok(sameDict(m4.get('hasap')) === sameDict(mh.get('hasap')) && apBytes(m4.get('hasap'), l4) === apBytes(mh.get('hasap'), lh)
      && l4.context.lookup(m4.get('hasap').lookup(PDFName.of('AP')).get(PDFName.of('N'))).dict.toString() === lh.context.lookup(mh.get('hasap').lookup(PDFName.of('AP')).get(PDFName.of('N'))).dict.toString(),
    'FreeText with its own /AP: byte-identical to the committed export');
  }
  const j = await (await (await pdfjs.getDocument({ data: f4.slice() }).promise).getPage(1)).getAnnotations();
  ok(j.filter((a) => a.subtype === 'FreeText').length === 5, 'FreeText appearance: pdf.js still reads them');
  try {
    const f = path.join(root, 'node_modules/.tmp/test-export-freetext.pdf');
    writeFileSync(f, f4);
    const txt = execFileSync('pdftotext', ['-raw', f, '-']).toString();
    ok(txt.includes('quick brown') && txt.includes('Rich & plain'), 'FreeText appearance: Poppler reads the text', JSON.stringify(txt.slice(0, 200)));
  } catch (e) { if (e.code === 'ENOENT') console.log('SKIP  pdftotext check (missing: pdftotext)'); else ok(false, 'pdftotext check', String(e.message).split('\n')[0]); }
}

// ---- deskew: annotations WITHOUT an appearance follow the turned page (geometry mapped; text markup gets an /AP) ----
console.log('\n-- deskew: annotations without an appearance');
{
  const d = await PDFDocument.create();
  const p = d.addPage([612, 792]), p2 = d.addPage([612, 792]), c = d.context;
  const add = (pg, nm, o) => { const r = c.register(c.obj({ Type: 'Annot', NM: PDFString.of(nm), ...o })); pg.node.addAnnot(r); return r; };
  const SRC = {
    hl: { Subtype: 'Highlight', Rect: [100, 600, 300, 640], C: [1, 1, 0], QuadPoints: [100, 640, 300, 640, 100, 625, 300, 625, 100, 620, 200, 620, 100, 600, 200, 600] },
    hl2: { Subtype: 'Highlight', Rect: [350, 600, 450, 620], C: [], CA: 0.5, QuadPoints: [350, 620, 450, 620, 350, 600, 450, 600] },
    ul: { Subtype: 'Underline', Rect: [100, 560, 250, 580], C: [0, 0, 1], QuadPoints: [100, 580, 250, 580, 100, 560, 250, 560] },
    so: { Subtype: 'StrikeOut', Rect: [300, 560, 400, 580], C: [1, 0, 0], CA: 0.8, QuadPoints: [300, 580, 400, 580, 300, 560, 400, 560] },
    sg: { Subtype: 'Squiggly', Rect: [100, 520, 250, 540], C: [0, 0.6, 0], QuadPoints: [100, 540, 250, 540, 100, 520, 250, 520] },
    ln: { Subtype: 'Line', Rect: [295, 395, 405, 465], L: [300, 400, 400, 460], LE: [PDFName.of('None'), PDFName.of('OpenArrow')], C: [1, 0, 0], BS: { W: 2 } },
    ink: { Subtype: 'Ink', Rect: [50, 250, 200, 350], C: [0.5, 0, 0.5], BS: { W: 3 }, InkList: [[60, 260, 100, 300, 140, 260], [150, 340, 190, 300]] },
    pg: { Subtype: 'Polygon', Rect: [400, 250, 520, 350], C: [0, 0, 1], Vertices: [410, 260, 510, 260, 460, 340] },
    pl: { Subtype: 'PolyLine', Rect: [250, 250, 370, 350], C: [0, 0, 0], Vertices: [260, 260, 300, 340, 360, 270] },
    caret: { Subtype: 'Caret', Rect: [450, 680, 470, 700], C: [0, 0, 1] },
    stamp: { Subtype: 'Stamp', Rect: [400, 100, 480, 130], Name: PDFName.of('Approved') },
    note: { Subtype: 'Text', Rect: [500, 700, 520, 720], Contents: PDFString.of('n') },
    note2: { Subtype: 'Text', Rect: [500, 640, 540, 680], Contents: PDFString.of('n2') },
    link: { Subtype: 'Link', Rect: [50, 150, 150, 170], Border: [0, 0, 0], QuadPoints: [50, 170, 150, 170, 50, 150, 150, 150], A: { S: 'URI', URI: PDFString.of('https://nap.test/') } },
  };
  for (const [nm, o] of Object.entries(SRC)) add(p, nm, o);
  const hlAP = c.register(c.stream('1 1 0 rg 100 700 100 20 re f', { Type: 'XObject', Subtype: 'Form', BBox: [100, 700, 200, 720] }));
  add(p, 'hlap', { Subtype: 'Highlight', Rect: [100, 700, 200, 720], C: [1, 1, 0], QuadPoints: [100, 720, 200, 720, 100, 700, 200, 700], AP: { N: hlAP } });
  add(p2, 'other', { Subtype: 'Highlight', Rect: [100, 100, 200, 120], C: [0, 1, 0], QuadPoints: [100, 120, 200, 120, 100, 100, 200, 100] });
  const N = await addSource(await d.save(), 'noap.pdf');
  const rec = (id, index, skew, extra) => ({ id, src: N, index, rot: 0, crop: null, skew, ...extra });
  const exportPages = async (pages, only) => { store.resetDoc({ pages, objs: [], forms: {} }, 'noap.pdf'); return buildPdf(only ? { only } : undefined); };
  const annots = (l, i) => new Map(l.getPages()[i].node.Annots().asArray().map((r) => { const x = l.context.lookup(r); return [x.lookup(PDFName.of('NM')).decodeText(), x]; }));
  const arr = (x, k) => x.lookup(PDFName.of(k))?.asArray().map((v) => v.asNumber());
  const mapP = (U, a) => a.flatMap((_, k) => (k % 2 ? [] : ap(U, a[k], a[k + 1])));
  const bboxOf = (a) => { const xs = a.filter((_, k) => k % 2 === 0), ys = a.filter((_, k) => k % 2); return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]; };
  const turnedBox = (U, r) => bboxOf(mapP(U, [r[0], r[1], r[2], r[1], r[0], r[3], r[2], r[3]]));
  const markBox = { hl: [100, 600, 300, 640], hl2: [350, 600, 450, 620], ul: [100, 560, 250, 580], so: [300, 560, 400, 580], sg: [100, 520 - 20 / 6 * 2, 250, 540] };
  const pointKey = { ln: 'L', pg: 'Vertices', pl: 'Vertices' };
  const check = (l, pi, U, t) => {
    const m = annots(l, pi);
    for (const nm of ['hl', 'hl2', 'ul', 'so', 'sg']) {
      const x = m.get(nm), q = arr(x, 'QuadPoints'), want = mapP(U, SRC[nm].QuadPoints), r = arr(x, 'Rect');
      const apN = l.context.lookup(x.lookup(PDFName.of('AP'))?.get(PDFName.of('N')));
      const mx = apN && arr(apN.dict, 'Matrix');
      const qb = bboxOf(q);
      ok(nearAll(q, want, 0.01) && !!apN && nearAll(r, turnedBox(U, markBox[nm]), 0.01) && !!mx && nearAll(mx, [U[0], U[1], U[2], U[3], 0, 0], 1e-6)
        && r[0] <= qb[0] + 1e-6 && r[1] <= qb[1] + 1e-6 && r[2] >= qb[2] - 1e-6 && r[3] >= qb[3] - 1e-6,
      `${t} ${nm}: QuadPoints = U·source, generated /AP turned by U, Rect = its turned box (holds the quads)`, JSON.stringify(r.map((v) => +v.toFixed(2))));
    }
    for (const nm of ['ln', 'pg', 'pl', 'ink']) {
      const x = m.get(nm), src = nm === 'ink' ? SRC.ink.InkList.flat() : SRC[nm][pointKey[nm]];
      const got = nm === 'ink' ? x.lookup(PDFName.of('InkList')).asArray().flatMap((a) => a.asArray().map((v) => v.asNumber())) : arr(x, pointKey[nm]);
      const mg = { ln: 5, ink: 10, pg: 10, pl: 10 }[nm], b = bboxOf(mapP(U, src));
      ok(nearAll(got, mapP(U, src), 0.01) && !x.get(PDFName.of('AP')) && nearAll(arr(x, 'Rect'), [b[0] - mg, b[1] - mg, b[2] + mg, b[3] + mg], 0.01),
        `${t} ${nm}: points = U·source, no /AP added, Rect = their bbox + the original margin (${mg})`, JSON.stringify(arr(x, 'Rect').map((v) => +v.toFixed(2))));
    }
    for (const nm of ['caret', 'stamp']) {
      const r0 = SRC[nm].Rect, r = arr(m.get(nm), 'Rect');
      ok(nearAll([(r[0] + r[2]) / 2, (r[1] + r[3]) / 2, r[2] - r[0], r[3] - r[1]], [...ap(U, (r0[0] + r0[2]) / 2, (r0[1] + r0[3]) / 2), r0[2] - r0[0], r0[3] - r0[1]], 0.01) && !m.get(nm).get(PDFName.of('AP')),
        `${t} ${nm}: upright, Rect centre = U·centre, size kept`);
    }
    for (const nm of ['note', 'note2']) {
      const r0 = SRC[nm].Rect, r = arr(m.get(nm), 'Rect');
      ok(nearAll([r[0] + 11, r[3] - 11, r[2] - r[0], r[3] - r[1]], [...ap(U, r0[0] + 11, r0[3] - 11), r0[2] - r0[0], r0[3] - r0[1]], 0.01),
        `${t} ${nm}: note icon (22 pt at the top-left of Rect) centred on U·its old centre, size kept`, JSON.stringify(r.map((v) => +v.toFixed(2))));
    }
    const lk = m.get('link'), lq = arr(lk, 'QuadPoints'), lr = arr(lk, 'Rect'), lb = bboxOf(lq);
    ok(nearAll(lq, mapP(U, SRC.link.QuadPoints), 0.01) && lr[0] <= lb[0] && lr[1] <= lb[1] && lr[2] >= lb[2] && lr[3] >= lb[3], `${t} link: QuadPoints = U·source, inside Rect`);
    return m;
  };
  const rSkew = rec('n1', 0, 6), rFlat = rec('n1', 0, 0);
  const U6 = pdf.userSkew(await pdf.getPage(rSkew), rSkew);
  const b6 = await exportPages([rSkew, rec('n2', 1, 0)]);
  const l6 = await PDFDocument.load(b6);
  const m6 = check(l6, 0, U6, 'no-AP skew 6:');
  const st = new TextDecoder();
  const apTxt = (x) => st.decode(decodePDFRawStream(l6.context.lookup(x.lookup(PDFName.of('AP')).get(PDFName.of('N')))).decode());
  ok(/1 1 0 rg/.test(apTxt(m6.get('hl'))) && (apTxt(m6.get('hl')).match(/\bf\b/g) ?? []).length === 2, 'no-AP: highlight appearance fills both quads in /C', apTxt(m6.get('hl')));
  ok(/0 0 1 RG/.test(apTxt(m6.get('ul'))) && /0\.571 w/.test(apTxt(m6.get('ul'))) && /100 561\.3 m/.test(apTxt(m6.get('ul'))), 'no-AP: underline as pdf.js draws it (0.571 w, 1.3 above the bottom)');
  ok(/1 0 0 RG/.test(apTxt(m6.get('so'))) && /300 570 m/.test(apTxt(m6.get('so'))), 'no-AP: strikeout through the middle');
  ok((apTxt(m6.get('sg')).match(/ l\b/g) ?? []).length === 75, 'no-AP: squiggly zigzag every 2 pt');
  const gsOf = (nm) => l6.context.lookup(m6.get(nm).lookup(PDFName.of('AP')).get(PDFName.of('N'))).dict.lookup(PDFName.of('Resources')).lookup(PDFName.of('ExtGState')).lookup(PDFName.of('GS0'));
  ok(gsOf('hl2').get(PDFName.of('BM')) === PDFName.of('Multiply') && gsOf('hl2').lookup(PDFName.of('ca')).asNumber() === 0.5 && /1 1 0 rg/.test(apTxt(m6.get('hl2'))),
    'no-AP: highlight blends with Multiply, /CA as fill opacity, empty /C is yellow');
  ok(gsOf('so').lookup(PDFName.of('CA')).asNumber() === 0.8, 'no-AP: strikeout /CA as stroke opacity');
  // the other page is not skewed: untouched
  ok(arr(annots(l6, 1).get('other'), 'Rect').join() === '100,100,200,120' && !annots(l6, 1).get('other').get(PDFName.of('AP')), 'no-AP: annotation on the unskewed page untouched');
  const jA = await (await (await pdfjs.getDocument({ data: b6.slice() }).promise).getPage(1)).getAnnotations();
  ok(['Highlight', 'Underline', 'StrikeOut', 'Squiggly'].every((s) => jA.filter((a) => a.subtype === s).every((a) => a.hasAppearance && a.quadPoints?.length >= 8)), 'no-AP: pdf.js reads the markup with its appearance and quads');
  // the same as the committed export: an unskewed page (byte for byte), an annotation with its own /AP
  if (headSrc) {
    const HEADN = await import(headUrl);
    store.resetDoc({ pages: [rFlat, rec('n2', 1, 0)], objs: [], forms: {} }, 'noap.pdf');
    const h0 = await HEADN.buildPdf();
    const n0 = await exportPages([rFlat, rec('n2', 1, 0)]);
    ok(h0.length === n0.length && h0.every((v, i) => v === n0[i]), 'no-AP: unskewed page exports byte-identical to the committed export');
    store.resetDoc({ pages: [rSkew, rec('n2', 1, 0)], objs: [], forms: {} }, 'noap.pdf');
    const lh = await PDFDocument.load(await HEADN.buildPdf()), hm = annots(lh, 0);
    const apStream = (l, x) => l.context.lookup(x.lookup(PDFName.of('AP')).get(PDFName.of('N')));
    const strip = (x) => { const k = x.clone(); k.delete(PDFName.of('AP')); return k.toString(); };
    ok(strip(m6.get('hlap')) === strip(hm.get('hlap')) && apStream(l6, m6.get('hlap')).dict.toString() === apStream(lh, hm.get('hlap')).dict.toString()
      && Buffer.from(apStream(l6, m6.get('hlap')).getContents()).equals(Buffer.from(apStream(lh, hm.get('hlap')).getContents())), 'no-AP: a highlight WITH /AP exports exactly as the committed export');
  }
  // rotated + cropped + skewed; reordered and extracted alone
  const rRC = rec('rc', 0, -4, { rot: 90, crop: { x: 20, y: 30, w: 500, h: 400 } });
  const URC = pdf.userSkew(await pdf.getPage(rRC), rRC);
  check(await PDFDocument.load(await exportPages([rRC])), 0, URC, 'no-AP rot 90 + crop + skew -4:');
  const rX = rec('x1', 0, 3);
  const UX = pdf.userSkew(await pdf.getPage(rX), rX);
  const bx = await exportPages([rec('x2', 1, 0), rX], ['x1']);
  const lx = await PDFDocument.load(bx);
  ok(lx.getPageCount() === 1, 'no-AP extract: one page');
  check(lx, 0, UX, 'no-AP reordered + extracted, skew 3:');
  // Poppler: the highlight's ink sits where U puts it
  try {
    const f = path.join(root, 'node_modules/.tmp/test-export-noap.pdf');
    writeFileSync(f, b6);
    execFileSync('pdftoppm', ['-r', '36', '-f', '1', '-l', '1', '-singlefile', f, f.replace(/\.pdf$/, '')]);
    const b = readFileSync(f.replace(/\.pdf$/, '.ppm')), mm = /^P6\s+(\d+)\s+(\d+)\s+255\s/.exec(b.subarray(0, 40).toString('latin1'));
    const W = +mm[1], H = +mm[2], data = b.subarray(mm[0].length), s = 72 / 36;
    // yellow pixels around the highlight (the one with two quads), in points; expected: U·(area centroid of the quads)
    let sx = 0, sy = 0, n = 0;
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const k = (j * W + i) * 3, x = (i + 0.5) * s, y = 792 - (j + 0.5) * s;
      if (x < 60 || x > 330 || y < 590 || y > 680) continue;
      if (data[k] > 200 && data[k + 1] > 200 && data[k + 2] < 120) { sx += x; sy += y; n++; }
    }
    const cA = [200, 632.5], aA = 200 * 15, cB = [150, 610], aB = 100 * 20; // the two quads: centre, area
    const want = ap(U6, (cA[0] * aA + cB[0] * aB) / (aA + aB), (cA[1] * aA + cB[1] * aB) / (aA + aB));
    ok(n > 100 && nearAll([sx / n, sy / n], want, 1), 'no-AP: Poppler draws the highlight turned (ink centroid = U·centroid within 1 pt)', JSON.stringify([sx / n, sy / n, want, n].map((v) => (Array.isArray(v) ? v.map((w) => +w.toFixed(2)) : +v.toFixed(2)))));
  } catch (e) { if (e.code === 'ENOENT') console.log('SKIP  pdftoppm check (missing: pdftoppm)'); else ok(false, 'pdftoppm check', String(e.message).split('\n')[0]); }
}

// ---- deskew: existing annotations turn with the content, widgets stay upright ----------------------------
console.log('\n-- deskew: annotation appearances');
async function fixtureD() {
  const d = await PDFDocument.create();
  const f = await d.embedFont(StandardFonts.Helvetica);
  const c = d.context;
  const p = d.addPage([612, 792]), p2 = d.addPage([612, 792]);
  p.drawText('ANNOT-TEXT', { x: 100, y: 700, size: 14, font: f });
  // asymmetric drawing: red bar on the left, blue wedge bottom right; BBox origin (10,20)
  const stampStream = c.register(c.stream('1 0 0 rg 10 20 20 50 re f 0 0 1 rg 40 20 m 110 20 l 110 45 l f', { Type: 'XObject', Subtype: 'Form', BBox: [10, 20, 110, 70] }));
  const add = (pg, o) => { const r = c.register(c.obj({ Type: 'Annot', ...o })); pg.node.addAnnot(r); return r; };
  add(p, { Subtype: 'Stamp', Contents: PDFString.of('stampU'), Rect: [100, 400, 200, 450], AP: { N: stampStream } });          // uniform fit 1:1
  add(p, { Subtype: 'Stamp', Contents: PDFString.of('stampN'), Rect: [300, 400, 450, 425], AP: { N: stampStream, D: stampStream } }); // non-uniform 1.5 x 0.5, same stream
  // non-identity Matrix: turned 30 deg and scaled, with state dict + /AS
  const k = Math.cos(Math.PI / 6), s = Math.sin(Math.PI / 6);
  const rotStream = c.register(c.stream('0 0.6 0 rg 0 0 m 60 0 l 0 30 l f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 60, 30], Matrix: [k * 0.8, s * 0.8, -s * 0.8, k * 0.8, 5, 7] }));
  add(p, { Subtype: 'Square', Contents: PDFString.of('matrix'), Rect: [100, 200, 180, 250], AS: 'On', AP: { N: { On: rotStream, Off: stampStream } } });
  const inkStream = c.register(c.stream('0 0 0 RG 2 w 300 200 m 350 250 l 400 220 l S', { Type: 'XObject', Subtype: 'Form', BBox: [300, 200, 400, 250] }));
  add(p, { Subtype: 'Ink', Contents: PDFString.of('ink'), Rect: [300, 200, 400, 250], InkList: [[300, 200, 350, 250, 400, 220]], AP: { N: inkStream } });
  const ftStream = c.register(c.stream('0 0 0 rg BT /Helv 10 Tf 2 5 Td (FT) Tj ET 1 0 1 rg 0 0 8 8 re f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 120, 20], Resources: { Font: { Helv: c.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' }) } } }));
  const ft = add(p, { Subtype: 'FreeText', Contents: PDFString.of('freetext'), Rect: [100, 550, 220, 570], DA: PDFString.of('/Helv 10 Tf 0 g'), AP: { N: ftStream } });
  // markup with a popup (links both ways)
  const pop = c.register(c.obj({ Type: 'Annot', Subtype: 'Popup', Rect: [450, 500, 600, 600], Parent: ft }));
  p.node.addAnnot(pop);
  c.lookup(ft).set(PDFName.of('Popup'), pop);
  add(p, { Subtype: 'Link', Rect: [100, 100, 200, 120], Border: [0, 0, 0], A: { S: 'URI', URI: PDFString.of('https://d.test') } });
  const form = d.getForm();
  form.createTextField('dfield').addToPage(p, { x: 300, y: 600, width: 200, height: 24 });
  form.getTextField('dfield').setText('kept');
  // a field merged with its only widget (as Acrobat writes them)
  const merged = c.register(c.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Tx', T: PDFString.of('merged'), V: PDFString.of('mv'), Rect: [300, 650, 400, 670], F: 4, P: p.ref }));
  p.node.addAnnot(merged);
  form.acroForm.addField(merged);
  // another page uses the same stamp stream
  add(p2, { Subtype: 'Stamp', Contents: PDFString.of('stamp2'), Rect: [100, 400, 200, 450], AP: { N: stampStream } });
  return d.save();
}
const D = await addSource(await fixtureD(), 'd.pdf');
const dPages = (skews) => [
  { id: 'D1', src: D, index: 0, rot: 0, crop: null, skew: skews[0] },
  { id: 'D2', src: D, index: 1, rot: 0, crop: null, skew: skews[1] ?? 0 },
  ...(skews[2] === undefined ? [] : [
    { id: 'D1b', src: D, index: 0, rot: 0, crop: null, skew: skews[2] },
    { id: 'D1c', src: D, index: 0, rot: 0, crop: null, skew: skews[3] },
  ]),
  ...(skews[4] === undefined ? [] : [{ id: 'D1d', src: D, index: 0, rot: 0, crop: null, skew: skews[4] }]),
];
const dForms = { [`${D}:dfield`]: 'kept' };
/** pdf.js's own placement of each annotation appearance: form space -> page user space (Matrix, then the fit). */
async function placements(bytes) {
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const pagesOut = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const p = await doc.getPage(n);
    const anns = await p.getAnnotations();
    const ol = await p.getOperatorList({ annotationMode: pdfjs.AnnotationMode.ENABLE });
    const byTag = {};
    for (let i = 0; i < ol.fnArray.length; i++) {
      if (ol.fnArray[i] !== pdfjs.OPS.beginAnnotation) continue;
      const [id, rect, T, M] = ol.argsArray[i];
      const a = anns.find((x) => x.id === id);
      const tag = a?.fieldName ?? a?.contentsObj?.str ?? a?.subtype;
      byTag[tag] = { rect: Array.from(rect), F: mulM(Array.from(M), Array.from(T)), a };
    }
    pagesOut.push({ byTag, anns });
  }
  return pagesOut;
}
const mulM = (m, n) => [m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3], m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3], m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5]];
const BB = { stampU: [10, 20, 110, 70], stampN: [10, 20, 110, 70], matrix: [0, 0, 60, 30], ink: [300, 200, 400, 250], freetext: [0, 0, 120, 20], stamp2: [10, 20, 110, 70] };
const probe = (b) => [[b[0], b[1]], [b[2], b[1]], [b[0], b[3]], [b[2], b[3]], [(b[0] * 3 + b[2]) / 4, (b[1] + b[3] * 2) / 3]];
{
  const e0 = await exportDoc({ pages: dPages([0, 0]), objs: [], forms: dForms });
  const eU = await exportDoc({ pages: dPages([undefined, undefined]), objs: [], forms: dForms });
  ok(e0.length === eU.length && e0.every((v, i) => v === eU[i]), 'annotations: skew 0 export byte-identical to one without skew');
  const P0 = await placements(e0);
  for (const angle of [3, -4.5, 7]) {
    const bytes = await exportDoc({ pages: dPages([angle, 0]), objs: [], forms: dForms });
    if (angle === 3) writeFileSync(path.join(root, 'node_modules/.tmp/test-export-annots.pdf'), bytes);
    const r = { id: 'x', src: D, index: 0, rot: 0, crop: null, skew: angle };
    const U = pdf.userSkew(await pdf.getPage(r), r);
    const P = await placements(bytes);
    for (const tag of ['stampU', 'stampN', 'matrix', 'ink', 'freetext']) {
      const a = P0[0].byTag[tag], b = P[0].byTag[tag];
      if (!a || !b) { ok(false, `skew ${angle}: ${tag} painted`); continue; }
      const err = Math.max(...probe(BB[tag]).map(([x, y]) => {
        const [ux, uy] = ap(U, ...ap(a.F, x, y)), [gx, gy] = ap(b.F, x, y);
        return Math.hypot(ux - gx, uy - gy);
      }));
      ok(err < 1e-3, `skew ${angle}: ${tag} appearance lands where U puts the original (pdf.js placement)`, `max err ${err.toExponential(2)} pt`);
    }
    // the widget: upright, same size, centre through U, value intact
    const w0 = P0[0].anns.find((a) => a.fieldName === 'dfield'), w3 = P[0].anns.find((a) => a.fieldName === 'dfield');
    const cs = (q) => [(q[0] + q[2]) / 2, (q[1] + q[3]) / 2, q[2] - q[0], q[3] - q[1]];
    const [cx, cy, ww, wh] = cs(w0.rect), [cx3, cy3, ww3, wh3] = cs(w3.rect);
    ok(nearAll([cx3, cy3], ap(U, cx, cy), 1e-3) && nearAll([ww3, wh3], [ww, wh], 1e-6), `skew ${angle}: widget Rect centre = U·centre, size kept`);
    const wf = P[0].byTag.dfield?.F;
    ok(!!wf && nearAll(wf.slice(0, 4), [1, 0, 0, 1], 1e-9), `skew ${angle}: widget appearance upright (no turn, no scale)`, wf && JSON.stringify(wf.slice(0, 4)));
    const lib = await PDFDocument.load(bytes);
    ok(lib.getForm().getTextField('dfield').getText() === 'kept' && lib.getForm().getTextField('merged').getText() === 'mv', `skew ${angle}: field values intact`);
    // the popup stays an upright window, moved by its centre
    const pp0 = P0[0].anns.find((a) => a.subtype === 'Popup'), pp = P[0].anns.find((a) => a.subtype === 'Popup');
    ok(!!pp && nearAll(cs(pp.rect).slice(2), cs(pp0.rect).slice(2), 1e-6) && nearAll(cs(pp.rect).slice(0, 2), ap(U, ...cs(pp0.rect).slice(0, 2)), 1e-3), `skew ${angle}: popup upright, size kept, centre = U·centre`);
    // the Link without /AP keeps today's behaviour: upright moved Rect
    const l0 = P0[0].anns.find((a) => a.url === 'https://d.test/'), l3 = P[0].anns.find((a) => a.url === 'https://d.test/');
    ok(!!l3 && nearAll(cs(l3.rect).slice(2), [100, 20], 1e-6) && nearAll(cs(l3.rect).slice(0, 2), ap(U, 150, 110), 1e-3), `skew ${angle}: link without /AP: Rect moved by its centre`, l0 && '');
    // page 2 (unskewed) shares the stamp stream: untouched
    const s2a = P0[1].byTag.stamp2, s2b = P[1].byTag.stamp2;
    ok(!!s2b && nearAll(s2b.F, s2a.F, 1e-9), `skew ${angle}: stamp on the unskewed page sharing the stream unchanged`);
  }
  // the source stream objects are not modified: same Matrix (none) on the unskewed page's stamp
  const bytes = await exportDoc({ pages: dPages([3, 0]), objs: [], forms: dForms });
  const lib = await PDFDocument.load(bytes);
  const apOf = (pi, tag) => {
    const dd = lib.getPages()[pi].node.Annots().asArray().map((x) => lib.context.lookup(x)).find((x) => x.lookupMaybe(PDFName.of('Contents'), PDFString)?.decodeText() === tag);
    return dd && lib.context.lookup(dd.lookup(PDFName.of('AP')).get(PDFName.of('N')));
  };
  ok(!apOf(1, 'stamp2').dict.get(PDFName.of('Matrix')), 'original appearance stream keeps no Matrix (copied, not modified)');
  ok(apOf(0, 'stampU') !== apOf(1, 'stamp2') && !!apOf(0, 'stampU').dict.get(PDFName.of('Matrix')), 'skewed page uses its own turned copy of the stream');
  const sn = lib.getPages()[0].node.Annots().asArray().map((x) => lib.context.lookup(x)).find((x) => x.lookupMaybe(PDFName.of('Contents'), PDFString)?.decodeText() === 'stampN');
  const snAP = sn.lookup(PDFName.of('AP'));
  ok(snAP.get(PDFName.of('N')) === snAP.get(PDFName.of('D')), 'N and D sharing a stream share its turned copy');

  // rasterise the 3-degree export for a look
  const pdfPath = path.join(root, 'node_modules/.tmp/test-export-annots.pdf');
  try {
    const { execFileSync } = await import('node:child_process');
    execFileSync('pdftoppm', ['-r', '72', '-f', '1', '-l', '1', '-png', pdfPath, path.join(root, 'node_modules/.tmp/test-export-annots')]);
    console.log('      rasterised', path.join(root, 'node_modules/.tmp/test-export-annots-1.png'));
  } catch (e) { if (e.code === 'ENOENT') console.log('SKIP  pdftoppm check (missing: pdftoppm)'); else ok(false, 'pdftoppm check', String(e.message).split('\n')[0]); }
}
{ // duplicated pages sharing annotations: each copy gets its own widget (a kid of the same field) and its own markup/popup pair
  { // all copies sharing the widget skewed: the last keeps the shared object, so no kid is left on no page
    const lib2 = await PDFDocument.load(await exportDoc({ pages: dPages([0, 0, 3, -4]), objs: [], forms: dForms }));
    const onPages = new Set(lib2.getPages().flatMap((p) => p.node.Annots().asArray()));
    const wd = lib2.getPages()[2].node.Annots().asArray().map((x) => lib2.context.lookup(x)).find((x) => x.get(PDFName.of('Parent')) && x.get(PDFName.of('Subtype')) === PDFName.of('Widget'));
    const kids = lib2.context.lookup(wd.get(PDFName.of('Parent'))).lookup(PDFName.of('Kids')).asArray();
    ok(kids.length === 2 && kids.every((k) => onPages.has(k)), 'duplicated pages, all copies skewed: field has 2 kids, each on a page', String(kids));
  }
  // pages: D1 (original, unskewed), D2, three copies of D1 sharing annotations: skew 3, -4, 0
  const bytes = await exportDoc({ pages: dPages([0, 0, 3, -4, 0]), objs: [], forms: dForms });
  writeFileSync(path.join(root, 'node_modules/.tmp/test-export-annots-dup.pdf'), bytes);
  const P = await placements(bytes);
  const lib = await PDFDocument.load(bytes);
  const Uof = async (skew) => { const r = { id: 'x', src: D, index: 0, rot: 0, crop: null, skew }; return pdf.userSkew(await pdf.getPage(r), r); };
  const cs = (q) => [(q[0] + q[2]) / 2, (q[1] + q[3]) / 2, q[2] - q[0], q[3] - q[1]];
  const w0 = P[0].anns.find((a) => a.fieldName === 'dfield');
  for (const [pi, skew] of [[2, 3], [3, -4]]) {
    const U = await Uof(skew);
    for (const name of ['dfield', 'merged']) {
      const a0 = P[0].anns.find((a) => a.fieldName === name), a = P[pi].anns.find((a) => a.fieldName === name);
      ok(!!a && nearAll(cs(a.rect).slice(0, 2), ap(U, ...cs(a0.rect).slice(0, 2)), 1e-3) && nearAll(cs(a.rect).slice(2), cs(a0.rect).slice(2), 1e-6),
        `duplicated pages: ${name} widget on the copy with skew ${skew} placed by its own skew`, a && JSON.stringify(a.rect.map((v) => +v.toFixed(2))));
    }
    // ink appearance on each copy by its own skew
    const a = P[0].byTag.ink, b = P[pi].byTag.ink;
    const err = Math.max(...probe(BB.ink).map(([x, y]) => { const [ux, uy] = ap(U, ...ap(a.F, x, y)), [gx, gy] = ap(b.F, x, y); return Math.hypot(ux - gx, uy - gy); }));
    ok(err < 1e-3, `duplicated pages: ink on the copy with skew ${skew} turned by its own skew`, `max err ${err.toExponential(2)}`);
    // popup links stay on the page
    const pg = lib.getPages()[pi], refs = pg.node.Annots().asArray();
    const dicts = refs.map((x) => lib.context.lookup(x));
    const ftD = dicts.find((x) => x.get(PDFName.of('Subtype')) === PDFName.of('FreeText'));
    const popD = dicts.find((x) => x.get(PDFName.of('Subtype')) === PDFName.of('Popup'));
    ok(refs.includes(ftD.get(PDFName.of('Popup'))) && refs.includes(popD.get(PDFName.of('Parent'))) && lib.context.lookup(popD.get(PDFName.of('Parent'))) === ftD,
      `duplicated pages: copy with skew ${skew}: FreeText /Popup and popup /Parent point at this page's annotations`);
  }
  // the two skewed copies' dfield widgets are kids of one field; the value is shared
  const kidsOf = (pi) => {
    const wd = lib.getPages()[pi].node.Annots().asArray().map((x) => lib.context.lookup(x)).find((x) => x.get(PDFName.of('Subtype')) === PDFName.of('Widget') && x.get(PDFName.of('Parent')));
    return wd && lib.context.lookup(wd.get(PDFName.of('Parent')));
  };
  const f2 = kidsOf(2), f3 = kidsOf(3);
  const onPages = new Set(lib.getPages().flatMap((p) => p.node.Annots().asArray()));
  ok(!!f2 && f2 === f3 && f2.lookup(PDFName.of('Kids')).size() === 3 && f2.lookup(PDFName.of('Kids')).asArray().every((k) => onPages.has(k)),
    'duplicated pages: the three copies\' widgets are three kids of one field, each on a page', f2 && String(f2.lookup(PDFName.of('Kids'))));
  ok(w0 && P[2].anns.find((a) => a.fieldName === 'dfield')?.fieldValue === 'kept' && P[3].anns.find((a) => a.fieldName === 'dfield')?.fieldValue === 'kept', 'duplicated pages: field value on every copy');
  // the unskewed copy's widget was not moved
  const w1 = P[4].anns.find((a) => a.fieldName === 'dfield');
  ok(!!w1 && nearAll(w1.rect, w0.rect, 1e-6), 'duplicated pages: unskewed copy keeps its widget in place');
}
{ // a deskewed page of another source: its carried fields stay upright live widgets, moved by their centre
  const d = await PDFDocument.create();
  const f = d.getForm();
  const pg = d.addPage([400, 300]);
  f.createTextField('flat').addToPage(pg, { x: 100, y: 100, width: 150, height: 20 });
  f.getTextField('flat').setText('FLATVAL');
  const E = await addSource(await d.save(), 'e.pdf');
  const mk = (skew) => ({ pages: [{ id: 'eC', src: C, index: 0, rot: 0, crop: null }, { id: 'eE', src: E, index: 0, rot: 0, crop: null, skew }], objs: [], forms: {} });
  const b0 = await exportDoc(mk(0)), b5 = await exportDoc(mk(5));
  const r = { id: 'x', src: E, index: 0, rot: 0, crop: null, skew: 5 };
  const U = pdf.userSkew(await pdf.getPage(r), r);
  const P0 = await placements(b0), P5 = await placements(b5);
  const w0 = P0[1].anns.find((a) => a.fieldName === 'flat'), w5 = P5[1].anns.find((a) => a.fieldName === 'flat');
  const cs = (q) => [(q[0] + q[2]) / 2, (q[1] + q[3]) / 2, q[2] - q[0], q[3] - q[1]];
  ok(!!w0 && nearAll(w0.rect, [99.5, 99.5, 250.5, 120.5], 1e-6) && w0.fieldValue === 'FLATVAL', 'carried field on an unskewed page of another source: in place, value kept', JSON.stringify(w0 && [w0.rect, w0.fieldValue]));
  ok(!!w5 && nearAll(cs(w5.rect).slice(0, 2), ap(U, 175, 110), 1e-3) && nearAll(cs(w5.rect).slice(2), [151, 21], 1e-6), 'carried field on a deskewed page of another source: Rect centre = U·centre, size kept');
  const wf = P5[1].byTag.flat?.F;
  ok(!!wf && nearAll(wf.slice(0, 4), [1, 0, 0, 1], 1e-9), 'carried field on a deskewed page: appearance upright', wf && JSON.stringify(wf.slice(0, 4)));
  const l5 = await PDFDocument.load(b5);
  const tf = l5.getForm().getTextField('flat');
  ok(tf.getText() === 'FLATVAL' && tf.acroField.getWidgets()[0].P() === l5.getPages()[1].ref, 'carried field on a deskewed page: value kept, /P = its page');
  tf.setText('again'); ok(tf.getText() === 'again', 'carried field on a deskewed page can still be filled');
  const raw = new TextDecoder('latin1').decode(b5);
  ok(!raw.includes('InkveroUpright'), 'deskewed page of another source: no marker left in the file');
}

// ---- multiline fields with automatic font size ----------------------------------------------------------
// pdf-lib scales auto-sized multiline text until it fills the box; the export pins a normal size instead.
{
  const { decodePDFRawStream } = await import('pdf-lib');
  const d = await PDFDocument.create();
  const p = d.addPage([400, 400]);
  const f = d.getForm();
  const auto = f.createTextField('auto'); auto.enableMultiline(); auto.addToPage(p, { x: 50, y: 250, width: 300, height: 120 });
  const fixed = f.createTextField('fixed'); fixed.enableMultiline(); fixed.addToPage(p, { x: 50, y: 100, width: 300, height: 120 }); fixed.setFontSize(9);
  const baked = f.createTextField('baked'); baked.enableMultiline(); baked.addToPage(p, { x: 50, y: 5, width: 300, height: 30 }); // /DA size set below
  const one = f.createTextField('one'); one.addToPage(p, { x: 50, y: 40, width: 300, height: 20 });
  const daBefore = (doc) => Object.fromEntries(doc.getForm().getFields().map((x) => [x.getName(), [x.acroField.getDefaultAppearance() ?? null, x.acroField.getWidgets()[0].getDefaultAppearance() ?? null]]));
  // as other tools write it: size 0 = automatic. (pdf-lib's own save would bake a computed size into /DA.)
  baked.acroField.setDefaultAppearance('0 g\n/Helvetica 26 Tf'); // what pdf-lib leaves behind for an empty 30 pt box
  auto.acroField.setDefaultAppearance('/Helv 0 Tf 0 g'); one.acroField.setDefaultAppearance('/Helv 0 Tf 0 g');
  const bytes = await d.save({ updateFieldAppearances: false });
  const before = daBefore(await PDFDocument.load(bytes));
  const M = await addSource(bytes, 'multi.pdf');
  store.resetDoc({
    pages: [{ id: 'm1', src: M, index: 0, rot: 0, crop: null }], objs: [],
    forms: { [`${M}:auto`]: 'short note\nsecond line', [`${M}:fixed`]: 'nine point', [`${M}:baked`]: 'baked', [`${M}:one`]: 'single' },
  }, 'multi.pdf');
  const outDoc = await PDFDocument.load(await buildPdf());
  const sizeOf = (name) => {
    const w = outDoc.getForm().getTextField(name).acroField.getWidgets()[0];
    const ap = outDoc.context.lookup(w.getAppearances().normal);
    const txt = new TextDecoder('latin1').decode(decodePDFRawStream(ap).decode());
    const m = [...txt.matchAll(/\/\S+\s+([\d.]+)\s+Tf/g)].pop();
    return m ? Number(m[1]) : NaN;
  };
  ok(sizeOf('auto') === 12, 'auto-sized multiline field is drawn at 12 pt, not scaled to fill the box', `(${sizeOf('auto')})`);
  ok(sizeOf('baked') === 12, 'multiline field with a box-filling size left by pdf-lib is drawn at 12 pt', `(${sizeOf('baked')})`);
  ok(sizeOf('fixed') === 9, 'multiline field with its own size keeps it', `(${sizeOf('fixed')})`);
  ok(sizeOf('one') > 0 && sizeOf('one') <= 20, 'single-line auto-size field still fits its height', `(${sizeOf('one')})`);
  const after = daBefore(outDoc);
  ok(JSON.stringify([after.auto, after.fixed, after.baked]) === JSON.stringify([before.auto, before.fixed, before.baked]), 'multiline /DA entries are unchanged, so the field stays auto-sized for viewers', JSON.stringify(after));
  ok(outDoc.getForm().getTextField('auto').getText() === 'short note\nsecond line', 'multiline value is kept');
}


// ---- partial export: buildPdf({ only }) ----------------------------------------------------------------
console.log('\n-- partial export (only)');
{
  const mkDoc = () => ({
    pages: [
      { id: 'x0', src: A, index: 0, rot: 0, crop: null },
      { id: 'x1', src: A, index: 1, rot: 0, crop: null },
      { id: 'x2', src: A, index: 2, rot: 0, crop: null },
      { id: 'x3', src: B, index: 0, rot: 90, crop: null },
    ],
    objs: [
      obj('x0', 'rect', { x: 10, y: 10, w: 20, h: 20 }, { fill: '#0a0a0a', stroke: 0 }),
      obj('x1', 'rect', { x: 50, y: 60, w: 100, h: 40 }, { fill: '#aa0000', stroke: 0 }),
      obj('x2', 'link', { x: 400, y: 50, w: 80, h: 20 }, { text: '2' }),   // -> x1, exported
      obj('x2', 'link', { x: 400, y: 80, w: 80, h: 20 }, { text: '1' }),   // -> x0, left out: no link
      obj('x2', 'link', { x: 400, y: 110, w: 80, h: 20 }, { text: '99' }), // clamps to page 4 = x3, exported
      obj('x2', 'field', { x: 50, y: 400, w: 150, h: 22 }, { kind: 'text', name: 'name' }),
      obj('x3', 'rect', { x: 5, y: 5, w: 50, h: 30 }, { fill: '#00aa00', stroke: 0 }),
    ],
    forms: { [`${A}:name`]: 'Alice', [`${A}:gone`]: 'kept-x', [`${B}:bfield`]: 'Bob' },
  });
  store.resetDoc(mkDoc(), 'part.pdf');
  const full = await buildPdf(), fullU = await buildPdf(undefined), fullAll = await buildPdf({ only: ['x0', 'x1', 'x2', 'x3'] }), fullNo = await buildPdf({});
  const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  ok(same(full, fullU) && same(full, fullNo), 'only absent: byte-identical to buildPdf()');
  ok(same(full, fullAll), 'only listing every page: byte-identical to a full export');

  const part = await buildPdf({ only: ['x3', 'nope', 'x2', 'x1'] });
  writeFileSync(path.join(root, 'node_modules/.tmp/test-export-part.pdf'), part);
  const jp = await pdfjs.getDocument({ data: part.slice() }).promise;
  const labelsP = [];
  for (let i = 1; i <= jp.numPages; i++) labelsP.push((await (await jp.getPage(i)).getTextContent()).items.map((t) => t.str).find((x) => x.startsWith('LABEL-')));
  ok(jp.numPages === 3 && JSON.stringify(labelsP) === JSON.stringify(['LABEL-A2', 'LABEL-A3', 'LABEL-B1']), 'only: 3 pages in document order, unknown id ignored', JSON.stringify(labelsP));
  ok((await jp.getPage(1)).rotate === 90 && (await jp.getPage(3)).rotate === 90, 'only: rotations kept');
  await checkRectIn(part, 1, '#aa0000', { x: 50, y: 60, w: 100, h: 40 });
  await checkRectIn(part, 3, '#00aa00', { x: 5, y: 5, w: 50, h: 30 });
  ok(!(await filledRects(await jp.getPage(1))).some((q) => colorIs(q.fill, '#0a0a0a')) && !(await filledRects(await jp.getPage(2))).some((q) => colorIs(q.fill, '#0a0a0a')), 'only: object of a left-out page not drawn');
  const links = (await (await jp.getPage(2)).getAnnotations()).filter((a) => a.subtype === 'Link');
  const idx = await Promise.all(links.map((l) => jp.getPageIndex(l.dest[0])));
  ok(links.length === 2 && JSON.stringify(idx.sort()) === JSON.stringify([0, 2]), 'only: page links retargeted to the output pages; link to a left-out page dropped', JSON.stringify(idx));
  const lp = await PDFDocument.load(part);
  const fm = Object.fromEntries(lp.getForm().getFields().map((f) => [f.getName(), f]));
  ok(fm.gone instanceof PDFTextField && fm.gone.getText() === 'kept-x', 'only: base field on an included page keeps its value');
  ok(!fm.agree && !fm.name?.getText?.(), 'only: base fields on the left-out page are gone');
  ok(fm.name instanceof PDFTextField && fm.name.acroField.getWidgets()[0].P() === lp.getPages()[1].ref, 'only: created field takes the name freed by the left-out page, on its page');
  ok(fm.bfield instanceof PDFTextField && fm.bfield.getText() === 'Bob' && fm.bfield.acroField.getWidgets()[0].P() === lp.getPages()[2].ref, 'only: other source field carried over with its value, on its page');
  ok(lp.catalog.Pages().Count().asNumber() === 3, 'only: page tree /Count 3');

  // the first included page decides the base: B is the base, its field stays live
  const onlyB = await PDFDocument.load(await buildPdf({ only: ['x3'] }));
  ok(onlyB.getPageCount() === 1 && onlyB.getForm().getTextField('bfield').getText() === 'Bob', 'only: first included page\'s source is the base (live field, value kept)');

  for (const only of [[], ['nope']]) {
    let err = null;
    try { await buildPdf({ only }); } catch (e) { err = e; }
    ok(err instanceof Error && /selected pages/.test(err.message), `only ${JSON.stringify(only)}: throws a clear error`, err?.message);
  }
}

// ---- outline (bookmarks) ---------------------------------------------------------------------------
console.log('\n-- outline');
/** Write an outline tree with the low-level API. Nodes: { title, dest?, A?, open?, kids? }. */
function writeOutline(d, nodes, extraRoot = {}) {
  const c = d.context;
  const rootRef = c.nextRef();
  const vis = (ns) => ns.reduce((s, n) => s + 1 + (n.open ? vis(n.kids ?? []) : 0), 0);
  const list = (parent, ns) => {
    const refs = ns.map(() => c.nextRef());
    ns.forEach((n, i) => {
      const kids = n.kids ?? [];
      const kr = list(refs[i], kids);
      const dict = { Title: PDFHexString.fromText(n.title), Parent: parent };
      if (i > 0) dict.Prev = refs[i - 1];
      if (i + 1 < ns.length) dict.Next = refs[i + 1];
      if (kids.length) { dict.First = kr[0]; dict.Last = kr[kr.length - 1]; dict.Count = (n.open ? 1 : -1) * vis(kids); }
      if (n.dest) dict.Dest = n.dest;
      if (n.A) dict.A = n.A;
      c.assign(refs[i], c.obj(dict));
    });
    return refs;
  };
  const top = list(rootRef, nodes);
  c.assign(rootRef, c.obj({ Type: 'Outlines', First: top[0], Last: top[top.length - 1], Count: vis(nodes), ...extraRoot }));
  d.catalog.set(PDFName.of('Outlines'), rootRef);
}
const { PDFHexString } = await import('pdf-lib');
async function fixtureO() {
  const d = await PDFDocument.create();
  const f = await d.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < 5; i++) d.addPage([300, 300]).drawText(`OUT-${i + 1}`, { x: 20, y: 20, size: 12, font: f });
  const P = d.getPages().map((p) => p.ref), c = d.context;
  d.catalog.set(PDFName.of('Dests'), c.obj({ chap2: [P[1], 'XYZ', null, null, null] }));                       // catalog /Dests
  d.catalog.set(PDFName.of('Names'), c.obj({ Dests: { Names: [PDFString.of('sec'), { D: [P[4], 'Fit'] }] } })); // name tree
  d.catalog.set(PDFName.of('PageMode'), PDFName.of('UseOutlines'));
  writeOutline(d, [
    { title: 'One', dest: c.obj([P[0], 'XYZ', 0, 300, null]) },
    { title: 'Two', dest: PDFName.of('chap2') },
    { title: 'Parent', dest: c.obj([P[2], 'Fit']), open: true, kids: [
      { title: 'Kid A', A: c.obj({ S: 'GoTo', D: [P[3], 'Fit'] }) },
      { title: 'Kid B', dest: PDFString.of('sec') },
    ] },
    { title: 'Web', A: c.obj({ S: 'URI', URI: PDFString.of('https://out.test/') }) },
    { title: 'Closed', dest: c.obj([P[4], 'Fit']), kids: [{ title: 'Deep', dest: c.obj([P[0], 'Fit']) }] },
  ]);
  return d.save();
}
async function fixtureQ() { // only page destinations, PageMode UseOutlines
  const d = await PDFDocument.create();
  const f = await d.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < 2; i++) d.addPage([300, 300]).drawText(`Q-${i + 1}`, { x: 20, y: 20, size: 12, font: f });
  const P = d.getPages().map((p) => p.ref), c = d.context;
  d.catalog.set(PDFName.of('PageMode'), PDFName.of('UseOutlines'));
  writeOutline(d, [{ title: 'Q first', dest: c.obj([P[0], 'Fit']), open: true, kids: [{ title: 'Q second', dest: c.obj([P[1], 'Fit']) }] }]);
  return d.save();
}
const O = await addSource(await fixtureO(), 'outline.pdf');
const Q = await addSource(await fixtureQ(), 'q.pdf');

/** pdf.js view of the outline: [title, label of target page or url or null, children]. */
async function pdfjsOutline(bytes) {
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const label = async (i) => (await (await doc.getPage(i + 1)).getTextContent()).items.map((t) => t.str).find((x) => /^(OUT|Q|LABEL)-/.test(x));
  const conv = async (items) => Promise.all((items ?? []).map(async (it) => {
    let to = it.url ?? null;
    if (!to && it.dest) {
      const d = typeof it.dest === 'string' ? await doc.getDestination(it.dest) : it.dest;
      to = d ? await label(typeof d[0] === 'number' ? d[0] : await doc.getPageIndex(d[0])) : 'BROKEN'; // a bare number: pdf.js takes it as the index
    }
    return [it.title, to, await conv(it.items)];
  }));
  return conv(await doc.getOutline());
}
/** Walk the outline dictionaries; returns { tree: [title, count|null, kids], errors } checking every link. */
function walkOutline(lib) {
  const errors = [];
  const N = (k) => PDFName.of(k);
  const rootRef = lib.catalog.get(N('Outlines'));
  if (!rootRef) return { tree: null, errors, pageMode: lib.catalog.get(N('PageMode'))?.toString() };
  const pages = new Set(lib.getPages().map((p) => p.ref));
  const vis = (nodes) => nodes.reduce((s, n) => s + 1 + (n.open ? vis(n.kids) : 0), 0);
  const walk = (parentRef, parent) => {
    const out = [];
    let prev = null;
    for (let r = parent.get(N('First')); r; r = lib.context.lookup(r).get(N('Next'))) {
      const d = lib.context.lookup(r);
      if (d.get(N('Parent')) !== parentRef) errors.push(`Parent of ${d.lookup(N('Title')).decodeText()}`);
      if ((d.get(N('Prev')) ?? null) !== prev) errors.push(`Prev of ${d.lookup(N('Title')).decodeText()}`);
      const kids = walk(r, d);
      const cnt = d.get(N('Count'))?.asNumber() ?? null;
      const open = (cnt ?? 0) > 0;
      if (kids.length) {
        if (Math.abs(cnt ?? 0) !== vis(kids)) errors.push(`Count of ${d.lookup(N('Title')).decodeText()}`);
        if (d.get(N('Last')) !== kids[kids.length - 1].ref) errors.push(`Last of ${d.lookup(N('Title')).decodeText()}`);
      } else if (d.get(N('First')) || d.get(N('Last')) || cnt) errors.push(`childless ${d.lookup(N('Title')).decodeText()} has First/Last/Count`);
      const dest = d.lookup(N('Dest'));
      if (dest instanceof PDFArray && dest.get(0) && !pages.has(dest.get(0))) errors.push(`dangling Dest of ${d.lookup(N('Title')).decodeText()}`);
      out.push({ ref: r, title: d.lookup(N('Title')).decodeText(), open, kids });
      prev = r;
    }
    if (out.length && parent.get(N('Last')) !== out[out.length - 1].ref) errors.push('Last of a list');
    return out;
  };
  const root = lib.context.lookup(rootRef);
  const top = walk(rootRef, root);
  if (root.get(N('Count'))?.asNumber() !== vis(top)) errors.push(`root Count ${root.get(N('Count'))} != ${vis(top)}`);
  const simple = (ns) => ns.map((n) => [n.title, ...(n.kids.length ? [simple(n.kids)] : [])]);
  return { tree: simple(top), errors, pageMode: lib.catalog.get(N('PageMode'))?.toString() };
}
const J = JSON.stringify;
async function outlineOf(doc) {
  store.resetDoc({ objs: [], forms: {}, ...doc }, 'o.pdf');
  const b = await buildPdf(doc.only && { only: doc.only });
  return { b, pj: await pdfjsOutline(b), w: walkOutline(await PDFDocument.load(b)) };
}
const oPages = (idx, src = O, pre = 'o') => idx.map((i) => ({ id: `${pre}${i}`, src, index: i, rot: 0, crop: null }));
{
  const srcOutline = await pdfjsOutline(pdf.sources[O].bytes);
  const expected = [['One', 'OUT-1', []], ['Two', 'OUT-2', []], ['Parent', 'OUT-3', [['Kid A', 'OUT-4', []], ['Kid B', 'OUT-5', []]]],
    ['Web', 'https://out.test/', []], ['Closed', 'OUT-5', [['Deep', 'OUT-1', []]]]];
  ok(J(srcOutline) === J(expected), 'fixture: outline as pdf.js reads it (direct, named, name-tree, GoTo, URI)', J(srcOutline));

  const full = await outlineOf({ pages: oPages([0, 1, 2, 3, 4]) });
  ok(J(full.pj) === J(expected) && !full.w.errors.length, 'outline: full export unchanged', J(full.pj));
  const fullLib = await PDFDocument.load(full.b), srcLib = await PDFDocument.load(pdf.sources[O].bytes);
  const titleRefs = (lib) => { const r = []; for (let x = lib.context.lookup(lib.catalog.get(PDFName.of('Outlines'))).get(PDFName.of('First')); x; x = lib.context.lookup(x).get(PDFName.of('Next'))) r.push(String(x)); return r; };
  ok(J(titleRefs(fullLib)) === J(titleRefs(srcLib)) && full.w.pageMode === '/UseOutlines', 'outline: full export keeps the very same item objects and /PageMode');

  const del = await outlineOf({ pages: oPages([0, 1, 3, 4]) }); // page 3 (Parent's) deleted
  ok(J(del.pj) === J([['One', 'OUT-1', []], ['Two', 'OUT-2', []], ['Kid A', 'OUT-4', []], ['Kid B', 'OUT-5', []], ['Web', 'https://out.test/', []], ['Closed', 'OUT-5', [['Deep', 'OUT-1', []]]]]),
    'outline: delete a page: its item removed, children promoted into its place', J(del.pj));
  ok(!del.w.errors.length, 'outline: delete: First/Last/Prev/Next/Parent/Count consistent', J(del.w.errors));

  const rev = await outlineOf({ pages: oPages([4, 3, 2, 1, 0]) });
  ok(J(rev.pj) === J(expected) && !rev.w.errors.length, 'outline: reordered pages: every item still lands on its own page', J(rev.pj));

  const sub = await outlineOf({ pages: oPages([0, 1, 2, 3, 4]), only: ['o1', 'o3'] });
  ok(J(sub.pj) === J([['Two', 'OUT-2', []], ['Kid A', 'OUT-4', []], ['Web', 'https://out.test/', []]]), 'outline: subset via only: items of left-out pages dropped (named dest, GoTo, name tree)', J(sub.pj));
  ok(!sub.w.errors.length && sub.w.pageMode === '/UseOutlines', 'outline: subset: links consistent, PageMode kept', J(sub.w.errors));

  const delClosed = await outlineOf({ pages: oPages([1, 2, 3]) }); // One, Closed, Deep, Kid B gone
  ok(J(delClosed.pj) === J([['Two', 'OUT-2', []], ['Parent', 'OUT-3', [['Kid A', 'OUT-4', []]]], ['Web', 'https://out.test/', []]]) && !delClosed.w.errors.length,
    'outline: removed closed parent with no surviving child; open parent keeps its remaining child', J(delClosed.pj));

  const noneQ = await outlineOf({ pages: [...oPages([1], Q, 'q'), ...oPages([0], O)], only: ['o0'] });
  ok(J(noneQ.pj) === J([['One', 'OUT-1', []], ['Web', 'https://out.test/', []], ['Deep', 'OUT-1', []]]) && !noneQ.w.errors.length,
    'outline: only a page of the second source: that source is the base, its outline pruned to that page', J(noneQ.pj));
  const qFull = await outlineOf({ pages: oPages([0, 1], Q, 'q') });
  ok(J(qFull.pj) === J([['Q first', 'Q-1', [['Q second', 'Q-2', []]]]]), 'outline: Q fixture reads as expected', J(qFull.pj));
  const noItems = await outlineOf({ pages: [{ id: 'qq', src: Q, index: 1, rot: 0, crop: null }, { id: 'qx', src: Q, index: 0, rot: 0, crop: null }], only: ['qq'] });
  ok(J(noItems.pj) === J([['Q second', 'Q-2', []]]) && !noItems.w.errors.length && noItems.w.pageMode === '/UseOutlines', 'outline: parent of a kept child removed, child promoted to top level', J(noItems.pj));
}
{ // every item gone: /Outlines and the misleading /PageMode removed
  const d = await PDFDocument.create();
  const f = await d.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < 2; i++) d.addPage([300, 300]).drawText(`Q-${i + 1}`, { x: 20, y: 20, size: 12, font: f });
  const P = d.getPages().map((p) => p.ref);
  d.catalog.set(PDFName.of('PageMode'), PDFName.of('UseOutlines'));
  writeOutline(d, [{ title: 'only one', dest: d.context.obj([P[0], 'Fit']) }]);
  const R = await addSource(await d.save(), 'r.pdf');
  const r = await outlineOf({ pages: oPages([0, 1], R, 'r'), only: ['r1'] });
  ok(r.w.tree === null && r.w.pageMode === undefined, 'outline: subset leaving no item: /Outlines and /PageMode UseOutlines removed', J(r.w));
  const rl = await PDFDocument.load(r.b);
  ok(rl.getPageCount() === 1 && (await pdfjs.getDocument({ data: r.b.slice() }).promise.then((x) => x.getOutline())) === null, 'outline: pdf.js sees no outline');
}
{ // two sources: the other source's outline is carried over, after the base outline, pointing at the copied pages
  const two = await outlineOf({ pages: [...oPages([0], O), ...oPages([0, 1], Q, 'q'), ...oPages([1], O)] });
  writeFileSync(path.join(root, 'node_modules/.tmp/test-export-outline-two.pdf'), two.b);
  ok(J(two.pj) === J([['One', 'OUT-1', []], ['Two', 'OUT-2', []], ['Web', 'https://out.test/', []], ['Deep', 'OUT-1', []], ['Q first', 'Q-1', [['Q second', 'Q-2', []]]]]),
    'outline: two sources: base items kept/pruned, other source\'s outline appended pointing at its copied pages', J(two.pj));
  ok(!two.w.errors.length, 'outline: two sources: links and counts consistent', J(two.w.errors));
  // base without an outline, other source with one: an outline is created; items of pages not brought in dropped
  const fromA = await outlineOf({ pages: [...oPages([0], A, 'a'), ...oPages([2, 0, 1], O)] });
  ok(J(fromA.pj) === J([['One', 'OUT-1', []], ['Two', 'OUT-2', []], ['Parent', 'OUT-3', []], ['Web', 'https://out.test/', []], ['Deep', 'OUT-1', []]]),
    'outline: base without outline: other source\'s outline copied (named dest, URI), dropped items\' children promoted', J(fromA.pj));
  ok(!fromA.w.errors.length, 'outline: copied outline consistent', J(fromA.w.errors));
  // duplicated page of the other source: the bookmark points at its first copy
  const dupO = await outlineOf({ pages: [...oPages([0], A, 'a'), { id: 'oa', src: O, index: 1, rot: 0, crop: null }, { id: 'ob', src: O, index: 1, rot: 0, crop: null }] });
  const dl = await PDFDocument.load(dupO.b);
  const twoItem = dl.context.lookup(dl.context.lookup(dl.catalog.get(PDFName.of('Outlines'))).get(PDFName.of('First')));
  ok(twoItem.lookup(PDFName.of('Dest')).get(0) === dl.getPages()[1].ref, 'outline: duplicated page of another source: bookmark goes to its first copy');
  // two sources, subset leaving none of the other source's targets: only the base outline
  const subTwo = await outlineOf({ pages: [...oPages([0, 1, 2, 3, 4]), ...oPages([0, 1], Q, 'q')], only: ['o0', 'o2', 'o3', 'o4'] });
  ok(J(subTwo.pj.map((x) => x[0])) === J(['One', 'Parent', 'Web', 'Closed']) && !subTwo.w.errors.length, 'outline: two sources, subset without the other source\'s pages', J(subTwo.pj));
}

// ---- edited bookmarks (doc.outline) ---------------------------------------------------------------------
console.log('\n-- edited outline');
{
  const N = (id, title, page, children = [], extra = {}) => ({ id, title, page, children, ...extra });
  const edited = [
    N('n1', 'Intro', 'o0', [], { bold: true }),
    N('n2', 'Part', 'o2', [
      N('n3', 'Sub', 'o3', [N('n4', 'Deep', 'o4')]),                  // closed
      N('n5', 'Gone parent', 'deleted-page', [N('n6', 'Survivor', 'o1')]), // its page was deleted: dropped, child promoted
    ], { open: true, italic: true }),
    N('n7', 'Heading', null, [], { bold: true, italic: true }),
  ];
  const all = oPages([0, 1, 2, 3, 4]);
  const full = await outlineOf({ pages: all, outline: edited });
  writeFileSync(path.join(root, 'node_modules/.tmp/test-export-outline-edited.pdf'), full.b);
  ok(J(full.pj) === J([['Intro', 'OUT-1', []], ['Part', 'OUT-3', [['Sub', 'OUT-4', [['Deep', 'OUT-5', []]]], ['Survivor', 'OUT-2', []]]], ['Heading', null, []]]),
    'edited outline: written as the outline (nested; node on a deleted page dropped, its child promoted; title-only node kept)', J(full.pj));
  ok(!full.w.errors.length && full.w.pageMode === '/UseOutlines', 'edited outline: First/Last/Prev/Next/Parent/Count consistent, PageMode kept', J(full.w.errors));
  const fl = await PDFDocument.load(full.b);
  const items = new Map();
  const walk = (ref) => { for (let r = ref; r; r = fl.context.lookup(r).get(PDFName.of('Next'))) { const d = fl.context.lookup(r); items.set(d.lookup(PDFName.of('Title')).decodeText(), d); walk(d.get(PDFName.of('First'))); } };
  walk(fl.context.lookup(fl.catalog.get(PDFName.of('Outlines'))).get(PDFName.of('First')));
  const num = (d, k) => d.get(PDFName.of(k))?.asNumber();
  ok(num(items.get('Intro'), 'F') === 2 && num(items.get('Part'), 'F') === 1 && num(items.get('Heading'), 'F') === 3 && num(items.get('Deep'), 'F') === undefined, 'edited outline: /F 2 bold, 1 italic, 3 both, absent when neither');
  ok(num(items.get('Part'), 'Count') === 2 && num(items.get('Sub'), 'Count') === -1, 'edited outline: open parent has a positive /Count (visible descendants), closed one negative', J([num(items.get('Part'), 'Count'), num(items.get('Sub'), 'Count')]));
  const dest = items.get('Intro').lookup(PDFName.of('Dest'));
  ok(dest.get(0) === fl.getPages()[0].ref && J(dest.asArray().slice(1).map(String)) === J(['/XYZ', 'null', 'null', 'null']) && !items.get('Heading').get(PDFName.of('Dest')),
    'edited outline: /Dest [page /XYZ null null null]; a title-only node has no destination');
  ok(!items.has('One') && !items.has('Two') && !items.has('Gone parent'), 'edited outline: replaces the base document\'s own outline');
  const jd = await pdfjs.getDocument({ data: full.b.slice() }).promise;
  const jo = await jd.getOutline();
  ok(jo[0].bold === true && jo[0].italic === false && jo[1].italic === true && jo[1].count > 0 && jo[1].items[0].count < 0, 'edited outline: pdf.js reads bold / italic and the open state');

  const rev = await outlineOf({ pages: oPages([4, 3, 2, 1, 0]), outline: edited });
  ok(J(rev.pj) === J(full.pj) && !rev.w.errors.length, 'edited outline: reordered pages: each node still lands on its page', J(rev.pj));
  const del = await outlineOf({ pages: oPages([0, 1, 2, 4]), outline: edited }); // o3 (Sub) deleted
  ok(J(del.pj) === J([['Intro', 'OUT-1', []], ['Part', 'OUT-3', [['Deep', 'OUT-5', []], ['Survivor', 'OUT-2', []]]], ['Heading', null, []]]) && !del.w.errors.length,
    'edited outline: deleted page: its node dropped, its child promoted into its place', J(del.pj));
  const sub = await outlineOf({ pages: all, only: ['o2', 'o4'], outline: edited });
  ok(J(sub.pj) === J([['Part', 'OUT-3', [['Deep', 'OUT-5', []]]], ['Heading', null, []]]) && !sub.w.errors.length,
    'edited outline: subset export: nodes of excluded pages dropped (children promoted)', J(sub.pj));
  const none = await outlineOf({ pages: all, outline: [] });
  ok(none.w.tree === null && none.w.pageMode === undefined, 'edited outline: every bookmark deleted: no /Outlines, no /PageMode UseOutlines');
  // two sources: a node on a page of the other source points at its copy
  const two = await outlineOf({ pages: [...oPages([0], A, 'a'), ...oPages([1, 3], O)], outline: [N('m1', 'On A', 'a0'), N('m2', 'On O', 'o3', [N('m3', 'Also O', 'o1')], { open: true })] });
  ok(J(two.pj) === J([['On A', 'LABEL-A1', []], ['On O', 'OUT-4', [['Also O', 'OUT-2', []]]]]) && !two.w.errors.length, 'edited outline: merged document: nodes point at the copied pages', J(two.pj));
  // web links / actions (orig: the file's own item) and colour survive editing
  {
    const web = (extra) => N('w', 'Web link', null, [], { color: [1, 0, 0], orig: { src: O, path: [3], title: 'Web' }, ...extra });
    const aOf = async (b) => { const l = await PDFDocument.load(b); const d = l.context.lookup(l.context.lookup(l.catalog.get(PDFName.of('Outlines'))).get(PDFName.of('First'))); return { l, d }; };
    const base = await outlineOf({ pages: all, outline: [web(), N('i', 'Intro', 'o0', [], { color: [0, 0, 0.5] })] });
    ok(J(base.pj) === J([['Web link', 'https://out.test/', []], ['Intro', 'OUT-1', []]]) && !base.w.errors.length, 'edited outline: a web bookmark of the base keeps its action (renamed)', J(base.pj));
    const bo = await (await pdfjs.getDocument({ data: base.b.slice() }).promise).getOutline();
    ok(J(Array.from(bo[0].color)) === J([255, 0, 0]) && J(Array.from(bo[1].color)) === J([0, 0, 128]), 'edited outline: /C written (pdf.js reads the colours)', J(bo.map((x) => Array.from(x.color))));
    const merged = await outlineOf({ pages: [...oPages([0], A, 'a'), ...oPages([1], O)], outline: [web()] });
    const { d: md } = await aOf(merged.b);
    ok(J(merged.pj) === J([['Web link', 'https://out.test/', []]]) && md.lookup(PDFName.of('A')).get(PDFName.of('S')).toString() === '/URI', 'edited outline: merged: the other source\'s action is copied', J(merged.pj));
    const gone = await outlineOf({ pages: oPages([0], A, 'a'), outline: [web({ url: 'https://fallback.test/a(b)' })] });
    ok(J(gone.pj) === J([['Web link', 'https://fallback.test/a(b)', []]]), 'edited outline: source no longer in the document: URI from url', J(gone.pj));
    // reading: the derived tree carries what materialise keeps (packages/pdf-editor/src/outline.ts readItems)
    const raw = await (await import('../packages/pdf-editor/src/outline.ts')).loadOutline(O);
    ok(raw[3].link && raw[3].url === 'https://out.test/' && J(raw[3].path) === J([3]) && J(raw[2].children[1].path) === J([2, 1]) && !raw[0].url && !raw[0].color, 'outline read: url and index path of each item', J(raw[3]));
    const red = await (await import('../packages/pdf-editor/src/outline.ts')).loadOutline(await addSource(base.b, 'red.pdf'));
    ok(J(red[0].color) === J([1, 0, 0]) && J(red[1].color) === J([0, 0, 0.502]), 'outline read: /C as RGB 0..1', J(red.map((x) => x.color)));
    const wrong = await outlineOf({ pages: all, outline: [web({ orig: { src: O, path: [3], title: 'Not it' } })] });
    const { d: wd } = await aOf(wrong.b);
    ok(J(wrong.pj) === J([['Web link', null, []]]) && !wd.get(PDFName.of('A')) && !wd.get(PDFName.of('Dest')), 'edited outline: an item that does not match its reference: title only', J(wrong.pj));
  }
  // absent = derived: the bytes do not depend on the field being there
  store.resetDoc({ pages: all, objs: [], forms: {} }, 'o.pdf');
  const a1 = await buildPdf();
  store.resetDoc({ pages: all, objs: [], forms: {}, outline: undefined }, 'o.pdf');
  const a2 = await buildPdf();
  ok(a1.length === a2.length && a1.every((v, i) => v === a2[i]), 'outline absent: byte-identical export (derived outline as before)');
}

// ---- links and destinations inside the source ---------------------------------------------------------
console.log('\n-- internal links and named destinations');
const { PDFRef, PDFDict: PDFDictL, PDFPageLeaf } = await import('pdf-lib');
async function fixtureL() {
  const d = await PDFDocument.create();
  const f = await d.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < 6; i++) d.addPage([333, 222]).drawText(`LABEL-L${i + 1}`, { x: 20, y: 20, size: 12, font: f });
  const pg = d.getPages(), P = pg.map((p) => p.ref), c = d.context;
  const S = (s) => PDFString.of(s);
  const link = (rect, extra) => c.register(c.obj({ Type: 'Annot', Subtype: 'Link', Rect: rect, Border: [0, 0, 0], ...extra }));
  const r = (k) => [10, 30 + k * 20, 100, 45 + k * 20];
  [
    link(r(0), { Dest: [P[1], 'Fit'] }),                                         // direct -> L2
    link(r(1), { Dest: PDFName.of('nameA') }),                                   // catalog /Dests -> L3
    link(r(2), { Dest: S('treeB') }),                                            // name tree -> L4
    link(r(3), { A: { S: 'GoTo', D: [P[4], 'XYZ', 0, 222, null] } }),            // GoTo -> L5
    link(r(4), { A: { S: 'GoTo', D: S('treeC') } }),                             // GoTo to a name-tree name -> L6
    link(r(5), { A: { S: 'URI', URI: S('https://l.test/') } }),                  // URI: never touched
    link(r(6), { Dest: [5, 'Fit'] }),                                            // integer index (invalid locally, seen in the wild) -> L6
    c.register(c.obj({ Type: 'Annot', Subtype: 'Text', Rect: [200, 30, 220, 50], Contents: S('note'), P: P[0] })), // /P: its page
    link(r(7), { A: { S: 'GoToR', F: S('other.pdf'), D: [2, 'Fit'] } }),          // remote: an index into another file, left alone
  ].forEach((a) => pg[0].node.addAnnot(a));
  pg[2].node.addAnnot(link(r(0), { Dest: [P[0], 'Fit'] }));                      // L3 -> L1
  d.catalog.set(PDFName.of('Dests'), c.obj({ nameA: [P[2], 'Fit'], nameGone: [P[1], 'Fit'] }));
  const kid1 = c.register(c.obj({ Names: [S('treeB'), [P[3], 'Fit'], S('treeC'), { D: [P[5], 'Fit'] }], Limits: [S('treeB'), S('treeC')] }));
  const kid2 = c.register(c.obj({ Names: [S('treeD'), [P[1], 'Fit']], Limits: [S('treeD'), S('treeD')] }));
  d.catalog.set(PDFName.of('Names'), c.obj({ Dests: { Kids: [kid1, kid2] } }));
  d.catalog.set(PDFName.of('OpenAction'), c.obj([P[1], 'Fit']));
  writeOutline(d, [{ title: 'IntDest', dest: c.obj([3, 'Fit']) }, { title: 'RefDest', dest: c.obj([P[2], 'Fit']) }]);
  return d.save();
}
const L = await addSource(await fixtureL(), 'links.pdf');
/** Every annotation of every page as pdf.js sees it: [page label, [target label | url | 'NOTE' | 'REMOTE' ...]]. */
async function linkView(bytes) {
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const labels = [];
  for (let i = 1; i <= doc.numPages; i++) labels.push((await (await doc.getPage(i)).getTextContent()).items.map((t) => t.str).find((x) => x.startsWith('LABEL-')));
  const out = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const anns = await (await doc.getPage(i)).getAnnotations();
    const ts = [];
    for (const a of anns) {
      if (a.subtype === 'Text') { ts.push('NOTE'); continue; }
      if (a.url) { ts.push(a.url); continue; }
      if (a.action === undefined && a.dest === undefined && a.unsafeUrl) { ts.push('REMOTE'); continue; }
      if (!a.dest) { ts.push(a.unsafeUrl ? 'REMOTE' : 'NONE'); continue; }
      const dd = typeof a.dest === 'string' ? await doc.getDestination(a.dest) : a.dest;
      if (!dd) { ts.push('BROKEN'); continue; }
      const idx = typeof dd[0] === 'number' ? dd[0] : await doc.getPageIndex(dd[0]);
      ts.push(labels[idx] ?? 'BROKEN');
    }
    out.push([labels[i - 1], ts]);
  }
  const named = {};
  for (const n of ['nameA', 'nameGone', 'treeB', 'treeC', 'treeD']) {
    const dd = await doc.getDestination(n).catch(() => null);
    named[n] = dd ? labels[typeof dd[0] === 'number' ? dd[0] : await doc.getPageIndex(dd[0])] : null;
  }
  return { doc, labels, out, named };
}
/** Page objects reachable from the trailer, and every page object in the file, against the page tree. */
function pageCensus(lib) {
  const c = lib.context, tree = new Set(lib.getPages().map((p) => p.ref));
  const seen = new Set(), reach = new Set();
  const visit = (o) => {
    if (o instanceof PDFRef) { if (seen.has(o)) return; seen.add(o); const v = c.lookup(o); if (v instanceof PDFPageLeaf || (v instanceof PDFDictL && v.get(PDFName.of('Type')) === PDFName.of('Page'))) reach.add(o); visit(v); return; }
    if (o instanceof PDFDictL) { for (const [, v] of o.entries()) visit(v); return; }
    if (o instanceof PDFArray) { for (const v of o.asArray()) visit(v); return; }
    if (o?.dict instanceof PDFDictL) visit(o.dict);
  };
  visit(c.trailerInfo.Root);
  const all = c.enumerateIndirectObjects().filter(([, o]) => o instanceof PDFPageLeaf || (o instanceof PDFDictL && o.get(PDFName.of('Type')) === PDFName.of('Page')));
  const lSized = (o) => J(o.lookup(PDFName.of('MediaBox'))?.asArray().map((v) => v.asNumber())) === '[0,0,333,222]';
  return {
    strayReachable: [...reach].filter((r) => !tree.has(r)).length,
    /** every L-sized page object in the file */
    allL: all.filter(([, o]) => lSized(o)).length,
    /** copies of L pages that are not in the page tree (pages the base dropped stay in the file, as before) */
    strayL: all.filter(([r, o]) => lSized(o) && !tree.has(r)).length,
  };
}
const lPages = (idx, pre = 'l') => idx.map((i) => ({ id: `${pre}${i}`, src: L, index: i, rot: 0, crop: null }));
async function linksOf(doc) {
  store.resetDoc({ objs: [], forms: {}, ...doc }, 'l.pdf');
  const b = await buildPdf(doc.only && { only: doc.only });
  const lib = await PDFDocument.load(b);
  return { b, lib, v: await linkView(b), pj: await pdfjsOutline(b), census: pageCensus(lib) };
}
const L1 = ['LABEL-L2', 'LABEL-L3', 'LABEL-L4', 'LABEL-L5', 'LABEL-L6', 'https://l.test/', 'LABEL-L6', 'NOTE', 'REMOTE'];
{
  const src = await linkView(pdf.sources[L].bytes);
  ok(J(src.out[0]) === J(['LABEL-L1', L1]) && J(src.out[2]) === J(['LABEL-L3', ['LABEL-L1']]), 'links fixture: pdf.js reads every link (direct, named, name tree, GoTo, GoTo name, URI, integer, note, GoToR)', J(src.out));
  ok(J(src.named) === J({ nameA: 'LABEL-L3', nameGone: 'LABEL-L2', treeB: 'LABEL-L4', treeC: 'LABEL-L6', treeD: 'LABEL-L2' }), 'links fixture: named destinations', J(src.named));

  // untouched document: nothing changes
  const same = await linksOf({ pages: lPages([0, 1, 2, 3, 4, 5]) });
  ok(J(same.v.out) === J(src.out) && J(same.v.named) === J(src.named), 'links: untouched document: every link and name as in the file', J(same.v.out));
  const sameLib = same.lib, srcLib = await PDFDocument.load(pdf.sources[L].bytes);
  const annDump = (lib) => lib.getPages().map((p) => (p.node.Annots()?.asArray() ?? []).map((a) => String(lib.context.lookup(a)))).flat();
  ok(J(annDump(sameLib)) === J(annDump(srcLib)) && String(sameLib.catalog.get(PDFName.of('OpenAction'))) === String(srcLib.catalog.get(PDFName.of('OpenAction')))
    && String(sameLib.catalog.lookup(PDFName.of('Names'))) === String(srcLib.catalog.lookup(PDFName.of('Names'))), 'links: untouched document: annotation dicts, /OpenAction, /Names byte for byte as in the file (integer dest not rewritten)');
  store.resetDoc({ pages: lPages([0, 1, 2, 3, 4, 5]), objs: [], forms: {} }, 'l.pdf');
  const s2 = await buildPdf();
  ok(s2.length === same.b.length && s2.every((x, i) => x === same.b[i]), 'links: untouched document: the export is deterministic (byte-identical twice)');
  // against the committed export.ts: a full export of an untouched document (no doc.outline) is unchanged
  if (headSrc) {
    const HEADX = await import(headUrl);
    for (const [name, pg] of [['links', lPages([0, 1, 2, 3, 4, 5])], ['outline', oPages([0, 1, 2, 3, 4])], ['form', oPages([0, 1, 2], A, 'a')]]) {
      store.resetDoc({ pages: pg, objs: [], forms: {} }, 'u.pdf');
      const now = await buildPdf(), was = await HEADX.buildPdf();
      ok(now.length === was.length && now.every((x, i) => x === was[i]), `untouched ${name} document: byte-identical to the committed export.ts`, `${now.length} vs ${was.length}`);
    }
  }

  // page L2 deleted
  const del = await linksOf({ pages: lPages([0, 2, 3, 4, 5]) });
  writeFileSync(path.join(root, 'node_modules/.tmp/test-export-links-del.pdf'), del.b);
  ok(J(del.v.out[0]) === J(['LABEL-L1', L1.slice(1)]), 'links: delete a page: the link to it removed (direct /Dest); the others still land on their pages', J(del.v.out[0]));
  ok(J(del.v.named) === J({ nameA: 'LABEL-L3', nameGone: null, treeB: 'LABEL-L4', treeC: 'LABEL-L6', treeD: null }), 'links: delete: named destinations of the deleted page removed (catalog /Dests and name tree), the rest resolve', J(del.v.named));
  const dn = del.lib.catalog.lookup(PDFName.of('Names')).lookup(PDFName.of('Dests'));
  const kids = dn.lookup(PDFName.of('Kids')).asArray().map((k) => del.lib.context.lookup(k));
  ok(kids.length === 1 && J(kids[0].lookup(PDFName.of('Limits')).asArray().map((s) => s.decodeText())) === J(['treeB', 'treeC']), 'links: delete: a name-tree leaf left empty is removed from /Kids; /Limits of the rest valid');
  ok(!del.lib.catalog.get(PDFName.of('OpenAction')), 'links: delete: /OpenAction to the deleted page dropped');
  ok(J(del.pj) === J([['IntDest', 'LABEL-L4', []], ['RefDest', 'LABEL-L3', []]]), 'links: delete: integer outline destination rewritten (still L4, now page 3 of the output)', J(del.pj));
  const intItem = del.lib.context.lookup(del.lib.context.lookup(del.lib.catalog.get(PDFName.of('Outlines'))).get(PDFName.of('First')));
  ok(intItem.lookup(PDFName.of('Dest')).get(0) === del.lib.getPages()[2].ref, 'links: integer outline destination is now the page ref');
  ok(del.census.strayReachable === 0, 'links: delete: no page object outside the page tree is referenced', J(del.census));

  // reversed
  const rev = await linksOf({ pages: lPages([5, 4, 3, 2, 1, 0]) });
  ok(J(rev.v.out[5]) === J(['LABEL-L1', L1]) && J(rev.v.out[3]) === J(['LABEL-L3', ['LABEL-L1']]), 'links: reordered: every link (named, GoTo, integer) still lands on its own page', J(rev.v.out));
  const l1 = rev.lib.getPages()[5].node.Annots().asArray().map((a) => rev.lib.context.lookup(a));
  ok(l1[6].lookup(PDFName.of('Dest')).get(0) === rev.lib.getPages()[0].ref, 'links: reordered: the integer link destination is now the page ref');
  ok(J(l1[8].lookup(PDFName.of('A')).lookup(PDFName.of('D')).asArray().map(String)) === J(['2', '/Fit']), 'links: reordered: the remote GoToR page index is left alone');
  ok(J(rev.pj) === J([['IntDest', 'LABEL-L4', []], ['RefDest', 'LABEL-L3', []]]), 'links: reordered: integer outline destination still L4', J(rev.pj));
  ok(J(rev.v.named) === J(src.named) && !!rev.lib.catalog.get(PDFName.of('OpenAction')), 'links: reordered: names and /OpenAction kept');

  // subset: L1 and L4 only
  const sub = await linksOf({ pages: lPages([0, 1, 2, 3, 4, 5]), only: ['l0', 'l3'] });
  ok(J(sub.v.out) === J([['LABEL-L1', ['LABEL-L4', 'https://l.test/', 'NOTE', 'REMOTE']], ['LABEL-L4', []]]), 'links: subset: links to excluded pages removed (direct, named, GoTo, integer); URI, note, remote kept', J(sub.v.out));
  ok(J(sub.v.named) === J({ nameA: null, nameGone: null, treeB: 'LABEL-L4', treeC: null, treeD: null }), 'links: subset: only the names of exported pages remain', J(sub.v.named));
  const sk = sub.lib.catalog.lookup(PDFName.of('Names')).lookup(PDFName.of('Dests')).lookup(PDFName.of('Kids')).asArray().map((k) => sub.lib.context.lookup(k));
  ok(sk.length === 1 && J(sk[0].lookup(PDFName.of('Limits')).asArray().map((s) => s.decodeText())) === J(['treeB', 'treeB']) && sk[0].lookup(PDFName.of('Names')).size() === 2, 'links: subset: name-tree leaf trimmed, /Limits recomputed');
  ok(J(sub.pj) === J([['IntDest', 'LABEL-L4', []]]), 'links: subset: integer outline destination kept and resolved; the item of an excluded page dropped', J(sub.pj));
  ok(sub.census.strayReachable === 0, 'links: subset: no stray page referenced', J(sub.census));

  {
    // nothing unreferenced is written: the content of pages left out must not stay in the file
    const { dropUnreachable } = await import('../packages/pdf-editor/src/redact.ts');
    ok(dropUnreachable(sub.lib) === 0, 'export: no unreferenced objects in the saved file (dropped pages are really gone)');
  }
  // every name gone: the name tree goes, /Names stays valid
  const one = await linksOf({ pages: lPages([0, 1, 2, 3, 4, 5]), only: ['l0'] });
  ok(!one.lib.catalog.lookup(PDFName.of('Names'))?.get(PDFName.of('Dests')) && J(one.v.out) === J([['LABEL-L1', ['https://l.test/', 'NOTE', 'REMOTE']]]), 'links: subset of one page: the empty name tree removed, only URI/note/remote remain', J(one.v.out));

  // a base page used twice: the copy's links also point at the base's pages, nothing copied along
  const dup = await linksOf({ pages: [...lPages([0, 1, 2]), { id: 'lx', src: L, index: 0, rot: 0, crop: null }] });
  ok(J(dup.v.out[3]) === J(['LABEL-L1', ['LABEL-L2', 'LABEL-L3', 'https://l.test/', 'NOTE', 'REMOTE']]), 'links: duplicated base page: links to kept pages resolve, links to dropped pages removed', J(dup.v.out[3]));
  const dupPages = dup.lib.getPages().map((p) => p.ref);
  const dupDests = dup.lib.getPages()[3].node.Annots().asArray().map((a) => dup.lib.context.lookup(a).lookup(PDFName.of('Dest'))).filter((x) => x instanceof PDFArray).map((x) => x.get(0));
  ok(dupDests.length > 0 && dupDests.every((r) => dupPages.includes(r)), 'links: duplicated base page: its link destinations are pages of the output (not copies)');
  ok(dup.census.strayReachable === 0 && dup.census.allL === 4, 'links: duplicated base page: one copy of the page, no further page copies, dropped pages not written (the 3 kept + 1)', J(dup.census));

  // merged in after another document: L is copied
  const two = await linksOf({ pages: [...oPages([0], A, 'a'), ...lPages([0, 2, 3])] });
  writeFileSync(path.join(root, 'node_modules/.tmp/test-export-links-two.pdf'), two.b);
  ok(J(two.v.out[1]) === J(['LABEL-L1', ['LABEL-L3', 'LABEL-L4', 'https://l.test/', 'NOTE', 'REMOTE']]) && J(two.v.out[2]) === J(['LABEL-L3', ['LABEL-L1']]),
    'links: copied source: links to pages brought in point at the copies (named ones made explicit), links to pages left behind removed', J(two.v.out));
  ok(two.census.strayL === 0 && two.census.strayReachable === 0, 'links: copied source: no orphan page copies (links and /P did not bring pages in again)', J(two.census));
  const tl = two.lib, note = tl.getPages()[1].node.Annots().asArray().map((a) => tl.context.lookup(a)).find((d) => d.get(PDFName.of('Subtype')) === PDFName.of('Text'));
  ok(note.get(PDFName.of('P')) === tl.getPages()[1].ref, 'links: copied source: a note\'s /P is its copied page');
  const twoDests = tl.getPages()[1].node.Annots().asArray().map((a) => tl.context.lookup(a)).map((d) => d.lookup(PDFName.of('Dest')) ?? d.lookup(PDFName.of('A'))?.lookup(PDFName.of('D'))).filter((x) => x instanceof PDFArray && x.get(0) instanceof PDFRef);
  ok(twoDests.length === 2 && twoDests.every((x) => tl.getPages().some((p) => p.ref === x.get(0))), 'links: copied source: named destinations became explicit ones to the copied pages');
  ok(J(two.pj) === J([['IntDest', 'LABEL-L4', []], ['RefDest', 'LABEL-L3', []]]), 'links: copied source: its outline (integer destination too) carried to the copies', J(two.pj));
  // the same source copied twice over (page used twice): links of both copies go to the first copy
  const two2 = await linksOf({ pages: [...oPages([0], A, 'a'), ...lPages([2, 0]), { id: 'ly', src: L, index: 2, rot: 0, crop: null }] });
  ok(J(two2.v.out.slice(1).map((x) => x[1])) === J([['LABEL-L1'], ['LABEL-L3', 'https://l.test/', 'NOTE', 'REMOTE'], ['LABEL-L1']]) && two2.census.strayL === 0, 'links: copied source, a page used twice: no orphan, links resolve', J(two2.v.out));
}

// ---- multi-select list boxes ------------------------------------------------------------------------
console.log('\n-- multi-select list box');
{
  const { PDFOptionList } = await import('pdf-lib');
  const d = await PDFDocument.create();
  const p = d.addPage([400, 300]);
  const f = d.getForm();
  const ml = f.createOptionList('ml'); ml.addOptions(['a', 'b', 'c', 'd']); ml.enableMultiselect(); ml.select(['b']);
  ml.addToPage(p, { x: 50, y: 150, width: 120, height: 80 });
  const sl = f.createOptionList('sl'); sl.addOptions(['x', 'y', 'z']); sl.select('x'); sl.addToPage(p, { x: 200, y: 150, width: 120, height: 80 });
  const G = await addSource(await d.save(), 'multi-list.pdf');
  const gAnn = await (await pdf.getPage({ src: G, index: 0 })).getAnnotations();
  const gml = gAnn.find((a) => a.fieldName === 'ml'), gsl = gAnn.find((a) => a.fieldName === 'sl');
  ok(gml?.multiSelect === true && JSON.stringify(gml.fieldValue) === '["b"]' && gsl?.multiSelect === false, 'pdf.js: multiSelect flag and the selection as an array (what the editor reads)', JSON.stringify([gml?.multiSelect, gml?.fieldValue, gsl?.multiSelect]));
  const forms = { [`${G}:ml`]: ['a', 'c', 'not-an-option'], [`${G}:sl`]: 'z' };
  ok(JSON.stringify(JSON.parse(JSON.stringify(forms))) === JSON.stringify(forms) && Array.isArray({ ...forms }[`${G}:ml`]), 'an array value survives JSON and a spread copy');
  store.resetDoc({ pages: [{ id: 'g1', src: G, index: 0, rot: 0, crop: null }], objs: [], forms }, 'g.pdf');
  const b = await buildPdf();
  const lib = await PDFDocument.load(b);
  const oml = lib.getForm().getField('ml');
  ok(oml instanceof PDFOptionList && JSON.stringify(oml.getSelected()) === '["a","c"]' && oml.isMultiselect(), 'multi-select list: both selections exported (unknown value dropped), still multi-select', JSON.stringify(oml.getSelected?.()));
  ok(JSON.stringify(lib.getForm().getOptionList('sl').getSelected()) === '["z"]', 'single-select list: one value as before');
  const jAnn = await (await (await pdfjs.getDocument({ data: b.slice() }).promise).getPage(1)).getAnnotations();
  ok(JSON.stringify(jAnn.find((a) => a.fieldName === 'ml')?.fieldValue) === '["a","c"]', 'multi-select list: pdf.js reads both selections back', JSON.stringify(jAnn.find((a) => a.fieldName === 'ml')?.fieldValue));
  oml.select(['d']); ok(JSON.stringify(oml.getSelected()) === '["d"]', 'multi-select list: still fillable');
  // carried from another source
  store.resetDoc({ pages: [{ id: 'ga', src: A, index: 0, rot: 0, crop: null }, { id: 'g2', src: G, index: 0, rot: 0, crop: null }], objs: [], forms: { [`${G}:ml`]: ['d', 'a'] } }, 'g2.pdf');
  const cl = await PDFDocument.load(await buildPdf());
  ok(JSON.stringify(cl.getForm().getOptionList('ml').getSelected().sort()) === '["a","d"]', 'multi-select list of another source: carried with both selections', JSON.stringify(cl.getForm().getOptionList('ml').getSelected()));
}

// ---- fields of another source: carried over as live fields -------------------------------------------
console.log('\n-- form fields of another source');
async function fixtureF() {
  const d = await PDFDocument.create();
  const font = await d.embedFont(StandardFonts.Helvetica);
  const p1 = d.addPage([400, 300]), p2 = d.addPage([400, 300]);
  p1.drawText('LABEL-F1', { x: 20, y: 20, size: 10, font }); p2.drawText('LABEL-F2', { x: 20, y: 20, size: 10, font });
  const f = d.getForm();
  f.createTextField('name').addToPage(p1, { x: 20, y: 250, width: 150, height: 20 });        // collides with A's "name"
  f.createCheckBox('fchk').addToPage(p1, { x: 200, y: 250, width: 14, height: 14 });
  const rad = f.createRadioGroup('frad');
  rad.addOptionToPage('r1', p1, { x: 230, y: 250, width: 14, height: 14 });
  rad.addOptionToPage('r2', p2, { x: 230, y: 250, width: 14, height: 14 });
  const dd = f.createDropdown('fdd'); dd.addOptions(['alpha', 'beta', 'gamma']); dd.addToPage(p1, { x: 20, y: 210, width: 120, height: 20 });
  f.createTextField('grp.kid').addToPage(p1, { x: 20, y: 170, width: 150, height: 20 });  // hierarchical name
  const span = f.createTextField('span'); span.addToPage(p1, { x: 200, y: 170, width: 150, height: 20 }); span.addToPage(p2, { x: 200, y: 170, width: 150, height: 20 });
  const ml = f.createTextField('fmulti'); ml.enableMultiline(); ml.addToPage(p1, { x: 20, y: 60, width: 200, height: 90 });
  ml.acroField.setDefaultAppearance('/Helv 0 Tf 0 g');
  const c = d.context;
  // a field merged with its only widget (as Acrobat writes them)
  const merged = c.register(c.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Tx', T: PDFString.of('fmerged'), V: PDFString.of('mv'), Rect: [250, 60, 380, 80], F: 4, P: p1.ref }));
  p1.node.addAnnot(merged); f.acroForm.addField(merged);
  // a signature field (stays flattened)
  const sigAP = c.register(c.stream('0.5 0 0.5 rg 0 0 80 20 re f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 80, 20] }));
  const sig = c.register(c.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Sig', T: PDFString.of('fsig'), Rect: [250, 100, 330, 120], F: 4, P: p1.ref, AP: { N: sigAP } }));
  p1.node.addAnnot(sig); f.acroForm.addField(sig);
  // form resources: /Fx is Times here; a field using it, with an appearance of its own
  const dr = c.obj({ Font: { Fx: c.register(c.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Times-Roman' })), Helv: c.register(c.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' })) } });
  f.acroForm.dict.set(PDFName.of('DR'), dr);
  const fdrAP = c.register(c.stream('', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 100, 20] }));
  const fdr = c.register(c.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Tx', T: PDFString.of('fdr'), DA: PDFString.of('/Fx 9 Tf 0 g'), Rect: [250, 20, 350, 40], F: 4, P: p1.ref, AP: { N: fdrAP } }));
  p1.node.addAnnot(fdr); f.acroForm.addField(fdr);
  return d.save({ updateFieldAppearances: true });
}
const F = await addSource(await fixtureF(), 'f.pdf');
const fForms = {
  [`${A}:name`]: 'Alice', [`${F}:name`]: 'Fiona', [`${F}:fchk`]: true, [`${F}:frad`]: 'r2', [`${F}:fdd`]: 'beta',
  [`${F}:grp.kid`]: 'kidval', [`${F}:span`]: 'both', [`${F}:fmulti`]: 'l1\nl2', [`${F}:fmerged`]: 'merged2',
};
const fieldMap = (lib) => Object.fromEntries(lib.getForm().getFields().map((x) => [x.getName(), x]));
const pageOf = (lib, w) => lib.getPages().findIndex((p) => p.ref === w.P());
const listedOn = (lib, w) => lib.getPages().findIndex((p) => (p.node.Annots()?.asArray() ?? []).some((r) => lib.context.lookup(r) === w.dict));
const widgetPages = (lib, f) => f.acroField.getWidgets().map((w) => [pageOf(lib, w), listedOn(lib, w)]);
/** Page objects of the second source (400x300) that are not pages of the output (base pages dropped from the tree stay in the file, as before). */
const is400 = (d) => J(d.lookup(PDFName.of('MediaBox'))?.asArray().map((v) => v.asNumber())) === '[0,0,400,300]';
const orphanPages = (lib) => lib.context.enumerateIndirectObjects().filter(([, o]) => o instanceof PDFDict && o.get(PDFName.of('Type')) === PDFName.of('Page') && is400(o)).length
  - lib.getPages().filter((p) => is400(p.node)).length;
const { PDFDict } = await import('pdf-lib');
{
  store.resetDoc({ pages: [{ id: 'fa', src: A, index: 0, rot: 0, crop: null }, { id: 'f1', src: F, index: 0, rot: 0, crop: null }, { id: 'f2', src: F, index: 1, rot: 0, crop: null }], objs: [
    obj('fa', 'field', { x: 50, y: 400, w: 150, h: 22 }, { kind: 'text', name: 'span' }), // a created field colliding with a carried one
  ], forms: fForms }, 'two.pdf');
  const b = await buildPdf();
  writeFileSync(path.join(root, 'node_modules/.tmp/test-export-carry.pdf'), b);
  const lib = await PDFDocument.load(b);
  const fm = fieldMap(lib);
  console.log('      fields:', Object.keys(fm).sort().join(', '));
  ok(fm.name?.getText() === 'Alice' && fm.name_2 instanceof PDFTextField && fm.name_2.getText() === 'Fiona', 'carry: colliding name renamed "name_2", each keeps its own value');
  ok(J(widgetPages(lib, fm.name_2)) === J([[1, 1]]), 'carry: name_2 widget on page 2 (/P and /Annots)', J(widgetPages(lib, fm.name_2)));
  ok(fm.fchk instanceof PDFCheckBox && fm.fchk.isChecked() && J(widgetPages(lib, fm.fchk)) === J([[1, 1]]), 'carry: checkbox checked, on page 2');
  ok(fm.frad instanceof PDFRadioGroup && fm.frad.getSelected() === 'r2' && J(widgetPages(lib, fm.frad)) === J([[1, 1], [2, 2]]), 'carry: radio group, two widgets on pages 2 and 3, r2 selected', J([fm.frad?.getSelected(), widgetPages(lib, fm.frad)]));
  ok(fm.fdd instanceof PDFDropdown && J(fm.fdd.getSelected()) === '["beta"]', 'carry: dropdown value');
  ok(fm['grp.kid'] instanceof PDFTextField && fm['grp.kid'].getText() === 'kidval', 'carry: hierarchical field grp.kid with its value');
  ok(fm.span instanceof PDFTextField && fm.span.getText() === 'both' && J(widgetPages(lib, fm.span)) === J([[1, 1], [2, 2]]), 'carry: field with widgets on two pages', J(widgetPages(lib, fm.span)));
  ok(fm.span_2 instanceof PDFTextField && J(widgetPages(lib, fm.span_2)) === J([[0, 0]]), 'carry: a created field avoids the carried name ("span_2", on page 1)');
  ok(fm.fmerged instanceof PDFTextField && fm.fmerged.getText() === 'merged2', 'carry: field merged with its widget');
  ok(!fm.fsig, 'carry: signature field flattened, not carried');
  const xo = lib.getPages()[1].node.Resources().lookup(PDFName.of('XObject'));
  ok(!!xo && xo.keys().some((k) => /FlatWidget/.test(k.decodeText())), 'carry: the flattened signature is drawn into its page');
  { // multiline automatic size: drawn at 12 pt, /DA left automatic
    const w = fm.fmulti.acroField.getWidgets()[0];
    const txt = new TextDecoder('latin1').decode(decodePDFRawStream(lib.context.lookup(w.getAppearances().normal)).decode());
    const m = [...txt.matchAll(/\/\S+\s+([\d.]+)\s+Tf/g)].pop();
    const srcDa = (await PDFDocument.load(pdf.sources[F].bytes)).getForm().getTextField('fmulti').acroField.getDefaultAppearance();
    ok(m && Number(m[1]) === 12 && fm.fmulti.acroField.getDefaultAppearance() === srcDa, 'carry: auto-sized multiline field drawn at 12 pt, /DA as in its file', `${m?.[1]} ${fm.fmulti.acroField.getDefaultAppearance()}`);
  }
  ok(orphanPages(lib) === 0, 'carry: no stray page objects copied along', String(orphanPages(lib)));
  // pdf.js view
  const jd = await pdfjs.getDocument({ data: b.slice() }).promise;
  const fo = Object.fromEntries(await jd.getFieldObjects());
  const val = (n) => fo[n]?.filter((e) => e.type).map((e) => [e.page, e.value]); // (untyped entries: parent fields)
  ok(J(val('name_2')) === J([[1, 'Fiona']]) && J(val('grp.kid')) === J([[1, 'kidval']]) && J(val('fmerged')) === J([[1, 'merged2']]), 'carry (pdf.js): text fields with values on page 2', J([val('name_2'), val('grp.kid')]));
  const typed = (n) => fo[n]?.filter((e) => e.type) ?? [];
  ok(J(typed('frad').map((e) => e.page)) === J([1, 2]) && typed('fchk')[0]?.page === 1 && typed('fdd')[0]?.value === 'beta' && !fo.fsig, 'carry (pdf.js): radio widgets on pages 2 and 3, checkbox, dropdown; no signature field', J([typed('frad').map((e) => e.page), typed('fdd')[0]?.value]));
  // fillable afterwards
  fm.name_2.setText('Fill'); fm.fchk.uncheck(); fm.frad.select('r1'); fm.fdd.select('gamma'); fm['grp.kid'].setText('k2');
  const again = await PDFDocument.load(await lib.save());
  const fa = fieldMap(again);
  ok(fa.name_2.getText() === 'Fill' && !fa.fchk.isChecked() && fa.frad.getSelected() === 'r1' && J(fa.fdd.getSelected()) === '["gamma"]' && fa['grp.kid'].getText() === 'k2', 'carry: carried fields can be filled with pdf-lib and saved');
}
{ // form resources: a font name the base uses for another font is renamed in the carried /DA
  const d = await PDFDocument.create();
  d.addPage([300, 300]);
  const c = d.context;
  const af = c.obj({ Fields: [], DR: { Font: { Fx: c.register(c.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Courier' })), Helv: c.register(c.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' })) } }, DA: PDFString.of('/Helv 0 Tf 0 g') });
  d.catalog.set(PDFName.of('AcroForm'), c.register(af));
  const H = await addSource(await d.save(), 'h.pdf');
  for (const [baseSrc, tag] of [[H, 'base with its own /Fx'], [A, 'base without /DR']]) {
    store.resetDoc({ pages: [{ id: 'h0', src: baseSrc, index: 0, rot: 0, crop: null }, { id: 'h1', src: F, index: 0, rot: 0, crop: null }], objs: [], forms: {} }, 'h.pdf');
    const lib = await PDFDocument.load(await buildPdf());
    const fonts = lib.catalog.getAcroForm().dict.lookup(PDFName.of('DR')).lookup(PDFName.of('Font'));
    const base = (n) => fonts.lookup(PDFName.of(n))?.lookup(PDFName.of('BaseFont'))?.decodeText();
    const da = lib.getForm().getTextField('fdr').acroField.getDefaultAppearance();
    const m = /\/(\S+) 9 Tf/.exec(da);
    ok(!!m && base(m[1]) === 'Times-Roman' && base('Helv') === 'Helvetica', `carry, ${tag}: carried /DA font resolves to its own font in /DR`, `${da} -> ${m && base(m[1])}`);
    if (baseSrc === H) ok(base('Fx') === 'Courier' && m?.[1] !== 'Fx', 'carry: the base keeps its /Fx; the carried one is renamed', da);
  }
}
{ // subset exports
  const mk = () => ({ pages: [{ id: 'sa', src: A, index: 0, rot: 0, crop: null }, { id: 's1', src: F, index: 0, rot: 0, crop: null }, { id: 's2', src: F, index: 1, rot: 0, crop: null }], objs: [], forms: fForms });
  store.resetDoc(mk(), 'sub.pdf');
  const onlyF = await PDFDocument.load(await buildPdf({ only: ['s2'] }));
  const of = fieldMap(onlyF);
  ok(onlyF.getPageCount() === 1 && of.frad?.getSelected() === 'r2' && of.span?.getText() === 'both' && !of.name_2, 'only pages of the second source: it is the base, its fields live with their values, names unchanged', Object.keys(of).join(','));
  const both = await PDFDocument.load(await buildPdf({ only: ['sa', 's2'] }));
  const bf = fieldMap(both);
  ok(J(Object.keys(bf).filter((k) => !['name', 'agree'].includes(k)).sort()) === J(['frad', 'span']), 'subset with the second source\'s page 2 only: just the fields with a widget there are carried', Object.keys(bf).join(','));
  ok(J(widgetPages(both, bf.frad)) === J([[1, 1]]) && bf.frad.getSelected() === 'r2' && J(widgetPages(both, bf.span)) === J([[1, 1]]), 'subset: radio group and two-page field keep only the widget on the included page', J([widgetPages(both, bf.frad), bf.frad.getSelected(), widgetPages(both, bf.span)]));
  ok(orphanPages(both) === 0, 'subset: no stray page objects (widgets of left-out pages not copied)', String(orphanPages(both)));
}
{ // a page of the second source used twice (and deskewed once)
  store.resetDoc({ pages: [
    { id: 'da', src: A, index: 0, rot: 0, crop: null }, { id: 'd1', src: F, index: 0, rot: 0, crop: null }, { id: 'd2', src: F, index: 0, rot: 0, crop: null, skew: 4 },
  ], objs: [], forms: fForms }, 'dupF.pdf');
  const b = await buildPdf();
  writeFileSync(path.join(root, 'node_modules/.tmp/test-export-carry-dup.pdf'), b);
  const lib = await PDFDocument.load(b);
  const fm = fieldMap(lib);
  for (const n of ['name_2', 'fchk', 'fdd', 'grp.kid', 'fmerged']) {
    const ws = fm[n]?.acroField.getWidgets() ?? [];
    ok(J(widgetPages(lib, fm[n])) === J([[1, 1], [2, 2]]) && ws[0].dict !== ws[1].dict, `page used twice: "${n}" has a widget of its own on each copy`, J(fm[n] && widgetPages(lib, fm[n])));
  }
  ok(fm.fmerged.getText() === 'merged2' && fm.name_2.getText() === 'Fiona', 'page used twice: one value per field');
  ok(J(widgetPages(lib, fm.frad)) === J([[1, 1], [2, 2]]), 'page used twice: radio widget on each copy (the r2 widget on the left-out page dropped)');
  fm.frad.select('r1');
  ok(fm.frad.getSelected() === 'r1' && fm.frad.acroField.getWidgets().every((w) => w.getAppearanceState() === w.getOnValue()), 'page used twice: selecting the radio option turns on its widget on both copies');
  const jd = await pdfjs.getDocument({ data: b.slice() }).promise;
  const on = async (n, name) => (await (await jd.getPage(n)).getAnnotations()).find((a) => a.fieldName === name);
  const a2 = await on(2, 'name_2'), a3 = await on(3, 'name_2'), m3 = await on(3, 'fmerged');
  ok(a2?.fieldValue === 'Fiona' && a3?.fieldValue === 'Fiona' && m3?.fieldValue === 'merged2', 'page used twice (pdf.js): values on both copies');
  const r = { id: 'x', src: F, index: 0, rot: 0, crop: null, skew: 4 };
  const U = pdf.userSkew(await pdf.getPage(r), r);
  const cs = (q) => [(q[0] + q[2]) / 2, (q[1] + q[3]) / 2, q[2] - q[0], q[3] - q[1]];
  ok(!!a2 && !!a3 && nearAll(cs(a3.rect).slice(0, 2), ap(U, ...cs(a2.rect).slice(0, 2)), 1e-3) && nearAll(cs(a3.rect).slice(2), cs(a2.rect).slice(2), 1e-6), 'page used twice, copy deskewed: its widget moved by its own skew, upright; the other copy in place', J([a2?.rect, a3?.rect]));
  fm.fmerged.setText('both copies');
  const back2 = await PDFDocument.load(await lib.save());
  ok(back2.getForm().getTextField('fmerged').getText() === 'both copies', 'page used twice: a split merged field is fillable');
  ok(orphanPages(lib) === 0, 'page used twice: no stray page objects');
}

console.log('\n-- embedded fonts (Liberation, fonts.ts)');
{
  const fontkit = (await import('@pdf-lib/fontkit')).default;
  const { PDFDict, PDFArray, PDFRawStream, decodePDFRawStream } = await import('pdf-lib');
  const NM = (n) => PDFName.of(n);
  const J = JSON.stringify;
  // the editor's WinAnsi rule is pdf-lib's: every BMP character the standard fonts can or cannot encode
  {
    const helv = await (await PDFDocument.create()).embedFont(StandardFonts.Helvetica);
    const bad = [];
    for (let c = 0; c <= 0xffff; c++) {
      if ((c >= 0xd800 && c <= 0xdfff) || c === 9 || c === 10 || c === 13) continue;
      const ch = String.fromCharCode(c);
      let enc = true; try { helv.encodeText(ch); } catch { enc = false; }
      if (enc !== fonts.isWinAnsi(ch)) bad.push(c.toString(16));
    }
    ok(bad.length === 0, 'isWinAnsi agrees with what pdf-lib can encode in a standard font (whole BMP)', bad.slice(0, 20).join(','));
  }
  const faces = ['Liberation Sans', 'Liberation Serif', 'Liberation Mono'];
  const styles = [[false, false], [true, false], [false, true], [true, true]];
  const fk = (face, b, i) => fontkit.create(readFileSync(path.join(root, 'packages/pdf-editor/fonts', fonts.fontFile(face, b, i))));
  for (const face of faces) { // TEXT_ASC as derived from the font's own vertical metrics, in every style
    const asc = styles.map(([b, i]) => { const f = fk(face, b, i); return (TEXT_LINE + (f.hhea.ascent + f.hhea.descent) / f.unitsPerEm) / 2; });
    ok(asc.every((a) => near(a, TEXT_ASC[face], 1e-4)), `TEXT_ASC["${face}"] = (TEXT_LINE + (hhea ascent + descent) / unitsPerEm) / 2 (descent < 0)`, asc.map((a) => a.toFixed(5)).join(' '));
  }
  const blank = async (w = 600, h = 900) => { const d = await PDFDocument.create(); d.addPage([w, h]); return d.save(); };
  const E = await addSource(await blank(), 'emb.pdf');
  const exportObjs = async (objs) => { store.resetDoc({ pages: [{ id: 'e1', src: E, index: 0, rot: 0, crop: null }], objs, forms: {} }, 'emb.pdf'); return buildPdf(); };
  /** Fonts the page uses: BaseFont -> { subtype, toUnicode, file (FontFile2/3 decoded bytes), fileKey } */
  const pageFonts = async (bytes) => {
    const lib = await PDFDocument.load(bytes);
    const dict = lib.getPages()[0].node.Resources().lookup(NM('Font'), PDFDict);
    const outF = {};
    for (const [, ref] of dict.entries()) {
      const f = lib.context.lookup(ref, PDFDict);
      const base = f.lookup(NM('BaseFont')).decodeText();
      const desc = f.lookupMaybe(NM('DescendantFonts'), PDFArray)?.lookup(0, PDFDict);
      const fd = (desc ?? f).lookupMaybe(NM('FontDescriptor'), PDFDict);
      const ffKey = fd && ['FontFile2', 'FontFile3'].find((k) => fd.get(NM(k)));
      const st = ffKey && fd.lookup(NM(ffKey));
      outF[base] = {
        subtype: f.lookup(NM('Subtype')).decodeText(), cid: desc?.lookup(NM('Subtype')).decodeText(), toUnicode: !!f.get(NM('ToUnicode')),
        ffKey, file: st instanceof PDFRawStream ? decodePDFRawStream(st).decode() : null,
      };
    }
    return outF;
  };
  /** Text runs of page 1 as display-space lines: pdf.js splits a monospaced line into words, so the items of one
   *  font on one baseline are joined (str in x order; width from the first item's start to the last one's end). */
  const items = async (bytes) => {
    const d = await pdfjs.getDocument({ data: bytes.slice() }).promise;
    const p = await d.getPage(1);
    const vp = p.getViewport({ scale: 1 });
    const groups = new Map();
    for (const t of (await p.getTextContent()).items) {
      if (!t.str) continue;
      const k = `${t.fontName}@${t.transform[5].toFixed(2)}`;
      const g = groups.get(k) ?? []; g.push(t); groups.set(k, g);
    }
    const lines = [...groups.values()].map((g) => {
      g.sort((a, b) => a.transform[4] - b.transform[4]);
      const last = g[g.length - 1];
      return { str: g.map((t) => t.str).join(''), width: last.transform[4] + last.width - g[0].transform[4], transform: g[0].transform };
    });
    return { items: lines, vp };
  };
  const SAMPLES = ['The quick brown fox jumps', 'Größe, Fußgänger, Äpfel', 'Zażółć gęślą jaźń', 'Съешь же ещё этих булок', 'Ξεσκεπάζω την ψυχοφθόρα'];
  const size = 10;
  const objsE = [];
  let k = 0;
  for (const face of faces) for (const [bold, italic] of styles) {
    objsE.push(obj('e1', 'text', { x: 20 + (k % 2) * 290, y: 20 + Math.floor(k / 2) * 72, w: 260, h: 62 }, { font: face, bold, italic, size, text: SAMPLES.join('\n') }));
    k++;
  }
  const r0 = rasterCalls;
  const bE = await exportObjs(objsE);
  writeFileSync(path.join(root, 'node_modules/.tmp/test-export-fonts.pdf'), bE);
  ok(rasterCalls === r0, 'Latin/German/Polish/Russian/Greek in the Liberation faces: nothing rasterised');
  const pf = await pageFonts(bE);
  const { items: its, vp } = await items(bE);
  const progs = new Map();
  for (const o of objsE) {
    const f = fk(o.font, o.bold, o.italic);
    const tag = `${o.font} ${o.bold ? 'bold ' : ''}${o.italic ? 'italic' : ''}`.trim();
    const name = Object.keys(pf).find((n) => new RegExp(`^[A-Z]{6}\\+${f.postscriptName}$`).test(n));
    const fi = name && pf[name];
    ok(!!fi && fi.subtype === 'Type0' && fi.cid === 'CIDFontType2' && fi.ffKey === 'FontFile2' && fi.toUnicode, `${tag}: embedded as a tagged subset (${name}), FontFile2 + ToUnicode`, J(fi && { ...fi, file: fi.file?.length }));
    if (fi?.file) {
      ok(fi.file.length < 60000 && fontkit.create(fi.file).numGlyphs < 120, `${tag}: font program is a subset`, `${fi.file.length} bytes, ${fontkit.create(fi.file).numGlyphs} glyphs (full file ${readFileSync(path.join(root, 'packages/pdf-editor/fonts', fonts.fontFile(o.font, o.bold, o.italic))).length} bytes)`);
      progs.set(tag, fi.file);
    }
    SAMPLES.forEach((s, i) => {
      // the editor's model: baseline TEXT_PAD.y + i * line + TEXT_ASC * size; width = sum of advance widths (no kerning)
      const ex = [o.x + TEXT_PAD.x, o.y + TEXT_PAD.y + i * size * TEXT_LINE + TEXT_ASC[o.font] * size];
      const cand = its.filter((t) => t.str === s);
      const it = cand.find((t) => nearAll(vp.convertToViewportPoint(t.transform[4], t.transform[5]), ex, 0.02));
      const w = Array.from(s).reduce((a, ch) => a + f.glyphForCodePoint(ch.codePointAt(0)).advanceWidth, 0) / f.unitsPerEm * size;
      ok(!!it && near(it.width, w, 0.02), `${tag}: "${s}" extracted exactly, baseline and width as the editor lays it out`, it ? `w ${it.width.toFixed(3)} vs ${w.toFixed(3)}` : `${cand.length} items with that text, none at ${ex.map((v) => v.toFixed(2))}`);
    });
  }
  for (const face of faces) {
    const ps = ['', 'bold', 'italic', 'bold italic'].map((s) => progs.get(`${face} ${s}`.trim()));
    const distinct = ps.every((a, i) => a && ps.every((b, j) => i === j || !b || a.length !== b.length || a.some((v, x) => v !== b[x])));
    ok(distinct, `${face}: regular, bold, italic and bold italic are four different font programs (real faces, nothing synthetic)`);
  }
  ok(J(Array.from(await exportObjs(objsE))) === J(Array.from(bE)), 'embedded fonts: the export is deterministic (same bytes twice)');

  // automatic fallback, per run: a standard font keeps the letters it can write, the rest is set in the matching
  // Liberation face (fonts.ts textRuns); spaces and punctuation between two fallback letters join their run
  const auto = [
    obj('e1', 'text', { x: 20, y: 20, w: 200, h: 26 }, { font: 'Helvetica', size: 14, text: 'Hello Привет' }),
    obj('e1', 'text', { x: 20, y: 60, w: 200, h: 26 }, { font: 'Times', size: 14, text: 'Καλημέρα', bold: true }),
    obj('e1', 'text', { x: 20, y: 100, w: 200, h: 26 }, { font: 'Courier', size: 14, text: 'Łódź', italic: true }),
  ];
  const runsOf = (o) => fonts.textRuns(o.font, o.text).map((r) => [r.text, r.face]);
  ok(J(auto.map(runsOf)) === J([[['Hello ', 'Helvetica'], ['Привет', 'Liberation Sans']], [['Καλημέρα', 'Liberation Serif']], [['Ł', 'Liberation Mono'], ['ód', 'Courier'], ['ź', 'Liberation Mono']]])
    && J(fonts.textRuns('Helvetica', 'Привет, мир!').map((r) => [r.text, r.face])) === J([['Привет, мир', 'Liberation Sans'], ['!', 'Helvetica']])
    && J(fonts.textRuns('Helvetica', 'Grüße')) === J([{ text: 'Grüße', face: 'Helvetica' }]) && fonts.textRuns('Times', '').length === 0,
    'textRuns: a standard font keeps WinAnsi letters, the rest goes to its Liberation counterpart run by run', J(auto.map(runsOf)));
  const r1 = rasterCalls;
  const bA = await exportObjs(auto);
  const pa = await pageFonts(bA);
  ok(rasterCalls === r1 && J(Object.keys(pa).map((n) => n.replace(/^[A-Z]{6}\+/, '')).sort()) === J(['Courier-Oblique', 'Helvetica', 'LiberationMono-Italic', 'LiberationSans', 'LiberationSerif-Bold']),
    'automatic fallback: the standard fonts write their letters, Liberation Sans/Serif/Mono the others, nothing rasterised', Object.keys(pa).join(', '));
  {
    const d = await pdfjs.getDocument({ data: bA.slice() }).promise;
    const p = await d.getPage(1), vp = p.getViewport({ scale: 1 });
    const tc = (await p.getTextContent()).items.filter((t) => t.str);
    for (const o of auto) {
      const ex = [o.x + TEXT_PAD.x, o.y + TEXT_PAD.y + TEXT_ASC[o.font] * o.size];
      const on = tc.filter((t) => near(vp.convertToViewportPoint(t.transform[4], t.transform[5])[1], ex[1], 0.02)).sort((a, b) => a.transform[4] - b.transform[4]);
      ok(on.map((t) => t.str).join('') === o.text && near(vp.convertToViewportPoint(on[0].transform[4], on[0].transform[5])[0], ex[0], 0.02),
        `automatic fallback: "${o.text}" (${o.font}) is real text on the ${o.font} baseline`, J(on.map((t) => t.str)));
    }
  }

  // what no shipped face can write is still a picture: CJK, emoji
  const r2 = rasterPictures;
  const bC = await exportObjs([
    obj('e1', 'text', { x: 20, y: 20, w: 200, h: 26 }, { font: 'Helvetica', size: 14, text: '你好 мир' }),
    obj('e1', 'text', { x: 20, y: 60, w: 200, h: 26 }, { font: 'Liberation Serif', size: 14, text: 'OK 👍' }),
    // the face has these glyphs, but right-to-left text and combining marks need shaping the export does not do
    obj('e1', 'text', { x: 20, y: 100, w: 200, h: 26 }, { font: 'Liberation Sans', size: 14, text: 'שלום' }),
    obj('e1', 'text', { x: 20, y: 140, w: 200, h: 26 }, { font: 'Helvetica', size: 14, text: 'cafe\u0301 ok' }),
  ]);
  const { items: ic } = await items(bC);
  ok(rasterPictures - r2 === 4 && !ic.some((t) => /你好|мир|👍|OK|ok|שלום/.test(t.str)) && Object.keys(await pageFonts(bC).catch(() => ({}))).length === 0,
    'CJK / emoji / Hebrew / a combining accent: the object is rasterised, and no font is embedded for it', `pictures ${rasterPictures - r2}, items ${J(ic.map((t) => t.str))}`);

  // the cost of one short Cyrillic line
  const plain = await exportObjs([]);
  const one = await exportObjs([obj('e1', 'text', { x: 20, y: 20, w: 200, h: 26 }, { font: 'Helvetica', size: 14, text: 'Привет, мир!' })]);
  ok(one.length - plain.length < 15000, 'one short Cyrillic line costs a few KB, not the whole font', `${one.length - plain.length} bytes`);

  // these checks set text in a real subset font taken from the bash article
  if (needs('document font runs and line spacing', { files: [bashDoc('article.pdf')] })) {
    // ---- a document font (Obj.pf) and line spacing (Obj.lineGap) ----------------------------------------------------
    console.log('\n-- document font runs, line spacing');
    const { scanFonts, displayText } = await import('../packages/pdf-editor/src/pdftext.ts');
    /** x (display) where each run starts: pdf.js may split a run into several items (at spaces). */
    const runStarts = (items, runs) => {
      const xs = [...items].sort((a, c) => a.x - c.x);
      const at = new Map();
      let n = 0;
      for (const t of xs) { at.set(n, t.x); n += t.str.length; }
      let k = 0;
      return { text: xs.map((t) => t.str).join(''), starts: runs.map((r) => { const x = at.get(k); k += r.length; return x; }) };
    };
    const T = await import('../packages/pdf-editor/src/types.ts');
    // the source of the document font: a real subset font (Times-Roman, Type 1C) from a file test-rewrite.mjs also uses
    const article = bashDoc('article.pdf');
    const P = await pdf.addSource(new Uint8Array(readFileSync(article)), 'article.pdf'); // pdf.ts: with pdf.js's font data
    const fm = await scanFonts(P);
    const docKey = [...fm.keys()].filter((k) => /^[A-Z]{6}\+Times-Roman/.test(fm.get(k).name)).sort((a, b) => fm.get(b).glyphs.size - fm.get(a).glyphs.size)[0];
    const docName = docKey && fm.get(docKey).name;
    const docHas = (t) => Array.from(t).every((ch) => fonts.docCan(fm.get(docKey), ch));
    ok(!!docKey && fm.get(docKey).glyphs.size < 100 && docHas('Hello world') && !docHas('ö') && !docHas('Ж'),
      'fixture: a subset document font that has the letters of "Hello world", not "ö" or "Ж"', `${docName} [${docKey && [...fm.get(docKey).glyphs.keys()].join('')}]`);
    const pfOf = { src: P, key: docKey, asc: 0.9 };
    const recP = [{ id: 'q1', src: E, index: 0, rot: 0, crop: null }]; // a blank page of another source: the font is copied in
    const exportP = async (objs, build = buildPdf) => { store.resetDoc({ pages: recP, objs, forms: {} }, 'docfont.pdf'); return build(); };
    /** Text shown on page 1, in drawing order: { font (BaseFont as pdf.js names it), text, x, y (display space) }. */
    const shown = async (bytes) => {
      const d = await pdfjs.getDocument({ data: bytes.slice(), standardFontDataUrl: pdfAssets + 'standard_fonts/', fontExtraProperties: true }).promise;
      const p = await d.getPage(1), vp = p.getViewport({ scale: 1 });
      const tc = (await p.getTextContent()).items.filter((t) => t.str);
      const ol = await p.getOperatorList();
      const runs = [];
      let font = '';
      for (let i = 0; i < ol.fnArray.length; i++) {
        const fn = ol.fnArray[i], a = ol.argsArray[i];
        if (fn === pdfjs.OPS.setFont) { try { font = p.commonObjs.get(a[0])?.name ?? a[0]; } catch { font = a[0]; } }
        else if (fn === pdfjs.OPS.showText) runs.push({ font: font === docName ? 'DOC' : font.replace(/^[A-Z]{6}\+/, ''), text: a[0].filter((g) => g && typeof g === 'object').map((g) => g.unicode).join('') });
      }
      const items = tc.map((t) => { const [x, y] = vp.convertToViewportPoint(t.transform[4], t.transform[5]); return { str: t.str, x, y, w: t.width }; });
      return { runs, items };
    };
    const helvW = (t, sz) => helvStd.widthOfTextAtSize(t, sz);
    const helvStd = await (await PDFDocument.create()).embedFont(StandardFonts.Helvetica);
    const sansFk = fk('Liberation Sans', false, false);
    const sansW = (t, sz) => Array.from(t).reduce((a, ch) => a + sansFk.glyphForCodePoint(ch.codePointAt(0)).advanceWidth, 0) / sansFk.unitsPerEm * sz;
    const docW = (t, sz) => Array.from(t).reduce((a, ch) => a + fm.get(docKey).glyphs.get(ch).width, 0) / 1000 * sz;

    // byte identity with the committed export.ts: no lineGap, nothing needing a fallback, every kind of font
    {
      const HEAD = headSrc ? await import(headUrl) : null;
      const multi = 'Line one\nLine two, longer\n\nLast line';
      const same = [
        obj('q1', 'text', { x: 20, y: 20, w: 200, h: 60 }, { font: 'Helvetica', size: 11, text: multi }),
        obj('q1', 'text', { x: 20, y: 100, w: 200, h: 60 }, { font: 'Times', bold: true, size: 13, text: multi }),
        obj('q1', 'text', { x: 20, y: 180, w: 200, h: 60 }, { font: 'Courier', italic: true, size: 9.5, text: multi }),
        obj('q1', 'text', { x: 20, y: 260, w: 200, h: 60 }, { font: 'Liberation Sans', size: 10, text: multi + '\nПривет' }),
        obj('q1', 'text', { x: 20, y: 340, w: 200, h: 60 }, { font: 'Liberation Serif', bold: true, size: 10, text: multi }),
        obj('q1', 'text', { x: 20, y: 420, w: 200, h: 60 }, { font: 'Liberation Mono', size: 10, text: multi, rot: 90 }),
        obj('q1', 'text', { x: 300, y: 20, w: 200, h: 60 }, { font: 'Helvetica', size: 12, text: 'Hello world\nworld Hello\n\nhole', pf: pfOf }),
        obj('q1', 'text', { x: 300, y: 100, w: 200, h: 60 }, { font: 'Times', size: 7, text: 'Hello\nworld', pf: pfOf, rot: 180 }),
      ];
      const now = await exportP(same), was = HEAD ? await exportP(same, HEAD.buildPdf) : now;
      if (HEAD) ok(now.length === was.length && now.every((b, i) => b === was[i]), 'no lineGap, no fallback: standard, Liberation and document-font text export byte for byte as the committed export.ts', `${now.length} vs ${was.length} bytes`);
      const sh = await shown(now);
      ok(sh.runs.filter((r) => r.font === 'DOC').map((r) => r.text).join('|') === 'Hello world|world Hello|hole|Hello|world', 'document-font text: drawn in the document font', J(sh.runs));
    }

    // the baseline formula (types.ts baselineAt)
    ok(T.baselineAt({ font: 'Helvetica', size: 10 }, 2) === TEXT_PAD.y + 2 * 10 * TEXT_LINE + TEXT_ASC.Helvetica * 10
      && near(T.firstBaseline({ font: 'Helvetica', size: 10, lineGap: 14.4 }), TEXT_PAD.y + (14.4 - 12) / 2 + TEXT_ASC.Helvetica * 10, 1e-12)
      && near(T.baselineAt({ font: 'Times', size: 10, lineGap: 11, pf: { asc: 0.8 } }, 3), TEXT_PAD.y + (11 - 12) / 2 + 0.8 * 10 + 3 * 11, 1e-12)
      && T.lineStep({ size: 10 }) === 12 && T.lineStep({ size: 10, lineGap: 11 }) === 11,
      'baselineAt / firstBaseline / lineStep: box top fixed, first baseline moves by half the change of line spacing');

    // lineGap: baselines first + i * gap, in every kind of font
    for (const gap of [14.4, 11]) {
      const kinds = [
        obj('q1', 'text', { x: 30, y: 40, w: 200, h: 60 }, { font: 'Helvetica', size: 10, lineGap: gap, text: 'Abc one\nDef two\nGhi three' }),
        obj('q1', 'text', { x: 30, y: 140, w: 200, h: 60 }, { font: 'Liberation Serif', size: 10, lineGap: gap, text: 'Abc one\nDef two\nGhi three' }),
        obj('q1', 'text', { x: 30, y: 240, w: 200, h: 60 }, { font: 'Helvetica', size: 10, lineGap: gap, text: 'Hello\nworld\nHello', pf: pfOf }),
        obj('q1', 'text', { x: 30, y: 340, w: 200, h: 60 }, { font: 'Times', size: 10, lineGap: gap, text: 'Abc one\nДва two\nGhi three' }),
      ];
      const r0 = rasterPictures;
      const { items: it } = await shown(await exportP(kinds));
      ok(rasterPictures === r0, `lineGap ${gap}: nothing rasterised`);
      for (const o of kinds) {
        const asc = o.pf ? o.pf.asc : TEXT_ASC[o.font];
        const first = o.y + TEXT_PAD.y + (gap - TEXT_LINE * o.size) / 2 + asc * o.size;
        const mine = it.filter((t) => t.y > o.y - 5 && t.y < o.y + 80);
        const ys = [...new Set(mine.map((t) => +t.y.toFixed(3)))].sort((a, b) => a - b);
        const lines = o.text.split('\n');
        const byLine = ys.map((y) => mine.filter((t) => near(t.y, y, 0.005)).sort((a, b) => a.x - b.x).map((t) => t.str).join(''));
        ok(ys.length === 3 && ys.every((y, i) => near(y, first + i * gap, 0.02)) && J(byLine) === J(lines) && mine.every((t) => t.x >= o.x + TEXT_PAD.x - 0.02),
          `lineGap ${gap} at size 10, ${o.pf ? 'document font' : o.font}${/Два/.test(o.text) ? ' with a Liberation run' : ''}: baselines first + i * ${gap}, first = y + pad + (gap - 1.2 size) / 2 + asc * size`,
          `${ys.map((v) => v.toFixed(2))} vs ${[0, 1, 2].map((i) => (first + i * gap).toFixed(2))}; ${J(byLine)}`);
      }
      // the raster fallback draws on the same baselines
      const ro = obj('q1', 'text', { x: 30, y: 440, w: 200, h: 60 }, { font: 'Helvetica', size: 10, lineGap: gap, text: 'ab 你好 cd\nok\n你好' });
      rasterLog.length = 0;
      const r1 = rasterPictures;
      await exportP([ro]);
      const first = TEXT_PAD.y + (gap - 12) / 2 + TEXT_ASC.Helvetica * 10;
      const got = rasterLog.map((c) => [c.text, +c.x.toFixed(3), +c.y.toFixed(3), /Inkvero Liberation Sans/.test(c.font) ? 'L' : /^(bold |italic )*10px Arial/.test(c.font) ? 'H' : c.font]);
      const want = [['ab ', 2, first, 'H'], ['你好', 17, first, 'L'], [' cd', 27, first, 'H'], ['ok', 2, first + gap, 'H'], ['你好', 2, first + 2 * gap, 'L']].map(([t, x, y, f]) => [t, x, +y.toFixed(3), f]);
      ok(rasterPictures - r1 === 1 && J(got) === J(want), `lineGap ${gap}: the raster fallback draws run by run on baselines first + i * gap`, J(got));
    }

    // per-letter fallback in a standard font: three runs, one after the other on one baseline
    {
      const o = obj('q1', 'text', { x: 50, y: 50, w: 200, h: 26 }, { font: 'Helvetica', size: 14, text: 'Hello Привет world' });
      const b = await exportP([o]);
      const { runs, items: it } = await shown(b);
      ok(J(runs) === J([{ font: 'Helvetica', text: 'Hello ' }, { font: 'LiberationSans', text: 'Привет' }, { font: 'Helvetica', text: ' world' }]),
        '"Hello Привет world" in Helvetica: three runs, Helvetica + Liberation Sans + Helvetica', J(runs));
      const ex = [0, helvW('Hello ', 14), helvW('Hello ', 14) + sansW('Привет', 14)].map((v) => o.x + TEXT_PAD.x + v);
      const rs = runStarts(it, ['Hello ', 'Привет', ' world']);
      ok(rs.text === o.text && rs.starts.every((x, i) => x !== undefined && near(x, ex[i], 0.02)) && it.every((t) => near(t.y, o.y + TEXT_PAD.y + TEXT_ASC.Helvetica * 14, 0.02)),
        'each run starts where the ones before end (their advance widths in their own fonts), on the Helvetica baseline; text extracts exactly', J(rs) + ' vs ' + J(ex.map((v) => +v.toFixed(3))));
      const cyr = it.find((t) => t.str === 'Привет');
      ok(!!cyr && near(cyr.x + cyr.w, ex[2], 0.03), 'the Liberation run is as wide as the editor measures it (advance widths)', cyr && `${(cyr.x + cyr.w).toFixed(3)} vs ${ex[2].toFixed(3)}`);
    }

    // per-letter fallback in a document font: only the missing letter leaves it
    {
      const o = obj('q1', 'text', { x: 50, y: 100, w: 200, h: 26 }, { font: 'Helvetica', size: 12, text: 'Hello wörld', pf: pfOf });
      ok(J(fonts.textRuns(o.font, o.text, (ch) => fonts.docCan(fm.get(docKey), ch))) === J([{ text: 'Hello w', face: null }, { text: 'ö', face: 'Helvetica' }, { text: 'rld', face: null }]),
        'textRuns with a document font: the letters it has, then the object font for the one it lacks');
      const r0 = rasterPictures;
      const { runs, items: it } = await shown(await exportP([o]));
      ok(rasterPictures === r0 && J(runs) === J([{ font: 'DOC', text: 'Hello w' }, { font: 'Helvetica', text: 'ö' }, { font: 'DOC', text: 'rld' }]),
        'document font lacking "ö": the other letters stay in the document font, only "ö" is in Helvetica', J(runs));
      const ex = [0, docW('Hello w', 12), docW('Hello w', 12) + helvW('ö', 12)].map((v) => o.x + TEXT_PAD.x + v);
      const rs = runStarts(it, ['Hello w', 'ö', 'rld']);
      ok(rs.text === o.text && rs.starts.every((x, i) => x !== undefined && near(x, ex[i], 0.02)) && it.every((t) => near(t.y, o.y + TEXT_PAD.y + 0.9 * 12, 0.02)),
        'document-font runs: x = sum of the widths before, on the document font baseline (pf.asc)', J(rs) + ' vs ' + J(ex.map((v) => +v.toFixed(3))));
      // a letter outside WinAnsi too: document font -> Helvetica cannot -> Liberation Sans
      const o2 = obj('q1', 'text', { x: 50, y: 150, w: 200, h: 26 }, { font: 'Helvetica', size: 12, text: 'Hello Ж world', pf: pfOf });
      const s2 = await shown(await exportP([o2]));
      ok(J(s2.runs) === J([{ font: 'DOC', text: 'Hello ' }, { font: 'LiberationSans', text: 'Ж' }, { font: 'DOC', text: ' world' }]),
        'document font lacking a Cyrillic letter: that letter in Liberation Sans (the object font\'s fallback), the rest in the document font', J(s2.runs));
      // nothing can write CJK: the whole object is still a picture
      const r1 = rasterPictures;
      rasterLog.length = 0;
      const s3 = await shown(await exportP([obj('q1', 'text', { x: 50, y: 200, w: 200, h: 26 }, { font: 'Helvetica', size: 12, text: 'Hello 你好', pf: pfOf })]));
      ok(rasterPictures - r1 === 1 && s3.items.length === 0 && J(rasterLog.map((c) => c.text)) === J([displayText(fm.get(docKey), 'Hello '), '你好']) && /^12px "[^"]+", Arial/.test(rasterLog[0].font) && /Inkvero Liberation Sans/.test(rasterLog[1].font)
        && near(rasterLog[1].x, TEXT_PAD.x + 6 * 0.5 * 12, 1e-9),
        'CJK in a document-font object: the whole object rasterised (document-font run, then the fallback run)', J(rasterLog.map((c) => [c.text, c.font])));
      const s4 = await shown(await exportP([obj('q1', 'text', { x: 50, y: 200, w: 200, h: 26 }, { font: 'Times', size: 12, text: 'Hi 你好' })]));
      ok(rasterPictures - r1 === 2 && s4.items.length === 0, 'CJK in a standard-font object: still rasterised as a whole');
    }

    // Cover text in the document's fonts on every page of article.pdf: the page's own copy of each font (or the
    // base file's object) is reused, never a duplicate (was 41 -> 45 font objects)
    {
      const fontObjs = async (bytes) => {
        const d = await PDFDocument.load(bytes);
        return d.context.enumerateIndirectObjects().filter(([, o]) => o instanceof PDFDict && o.get(PDFName.of('Type'))?.toString() === '/Font').length;
      };
      const n = pdf.sources[P].pdf.numPages;
      const coverObjs = (page) => [...fm.keys()].filter((k) => fm.get(k).glyphs.size).map((k, j) => obj(page, 'text', { x: 20, y: 20 + 12 * j, w: 200, h: 14 },
        { font: 'Helvetica', size: 10, text: [...fm.get(k).glyphs.keys()].filter((u) => /\S/.test(u)).slice(0, 4).join(''), pf: { src: P, key: k, asc: 0.9 } }));
      const artPages = Array.from({ length: n }, (_, i) => ({ id: 'a' + i, src: P, index: i, rot: 0, crop: null }));
      const inCount = await fontObjs(readFileSync(article));
      for (const [label, pagesNow] of [['article as the base file', artPages], ['article pages copied in after another file\'s page', [recP[0], ...artPages]]]) {
        store.resetDoc({ pages: pagesNow, objs: [], forms: {} }, 'cover.pdf');
        const plain = await fontObjs(await buildPdf());
        store.resetDoc({ pages: pagesNow, objs: artPages.flatMap((p) => coverObjs(p.id)), forms: {} }, 'cover.pdf');
        const out = await buildPdf(), got = await fontObjs(out);
        ok(plain === inCount && got === inCount && (pagesNow.length > n || (await shown(out)).runs.some((r) => r.font === 'DOC')),
          `document-font text on every page (${label}): font object count unchanged`, `input ${inCount}, export without edits ${plain}, with document-font text ${got}`);
      }
    }
  }
}

// the family list of a text box while it is edited: every letter must reach the face textRuns gives it
{
  const covered = fonts.nonWinAnsiRange().split(', ').map((r) => r.slice(2).split('-').map((h) => parseInt(h, 16))).map(([a, b = a]) => [a, b]);
  const inRange = (c) => covered.some(([a, b]) => c >= a && c <= b);
  let wrong = 0;
  for (let c = 0x20; c <= 0x3000; c++) if (inRange(c) === fonts.isWinAnsi(String.fromCodePoint(c))) wrong++;
  ok(wrong === 0 && inRange(0x1f600) && inRange(0x10ffff) && !inRange(0x20) && !inRange(0x20ac) && inRange(0x416),
    'nonWinAnsiRange: exactly the characters a standard font cannot write', String(wrong));
  ok(fonts.editFamily({ font: 'Times' }, false) === '"Inkvero Fallback Liberation Serif", "Times New Roman", Times, serif'
    && fonts.editFamily({ font: 'Helvetica', pf: { key: 'g_d0_f1' } }, true) === '"g_d0_f1", "Inkvero Fallback Liberation Sans", Arial, Helvetica, sans-serif'
    && fonts.editFamily({ font: 'Helvetica', pf: { key: 'g_d0_f1' } }, false).startsWith('"Inkvero Fallback')
    && fonts.editFamily({ font: 'Liberation Mono', pf: { key: 'k', css: 'monospace' } }, true) === 'monospace, "Inkvero Liberation Mono", "Courier New", Courier, monospace',
    'editFamily: document font, then (standard fonts) Liberation for non-WinAnsi letters, then the object font');
}

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);

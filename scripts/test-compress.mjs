// Standalone check of packages/pdf-editor/src/compress.ts in Node:  node scripts/test-compress.mjs [outDir]
// Loads the real packages/pdf-editor/src/*.ts modules the way scripts/test-redact.mjs does. JPEG goes through libjpeg's cjpeg / djpeg
// (Homebrew) in place of the browser canvas. Fixtures are built with pdf-lib; real inputs are
// /usr/share/doc/bash/*.pdf and scans generated from it (make-skewed.mjs). Renders are compared with
// Poppler (pdftoppm), text with pdftotext.
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { writeFileSync, readFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { bashDoc } from './lib/tools.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.resolve(process.argv[2] ?? path.join(root, 'node_modules/.tmp/test-compress'));
mkdirSync(OUT, { recursive: true });
const legacy = pathToFileURL(path.join(root, 'node_modules/pdfjs-dist/legacy/build/pdf.mjs')).href;
const legacyWorker = pathToFileURL(path.join(root, 'node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs')).href;
const assets = path.join(root, 'node_modules/pdfjs-dist') + '/';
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
    if (url.endsWith('/src/host.ts')) return { ...r, source: String(r.source).replace('resolveAssets();', `resolveAssets(${JSON.stringify({ pdfjs: assets, pdfjsWorker: legacyWorker })});`) };
    return r;
  },
});

const { PDFDocument, StandardFonts, PDFName, PDFDict, PDFArray, PDFString, PDFRef, degrees } = await import('pdf-lib');
const C = await import('../packages/pdf-editor/src/compress.ts');

let passed = 0, failures = 0;
const ok = (cond, msg, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}${extra && !cond ? '  ' + extra : ''}`); if (cond) passed++; else failures++; };
const { skipScript } = await import('./lib/tools.mjs');
// JPEG goes through libjpeg (standing in for the browser canvas); results are read back with Poppler
skipScript('reduced-size checks', { tools: ['cjpeg', 'djpeg', 'pdftotext', 'pdftoppm'] });
const sh = (cmd, args, input) => execFileSync(cmd, args, { maxBuffer: 1 << 28, input });
const save = (name, bytes) => { const f = path.join(OUT, name); writeFileSync(f, bytes); return f; };
const text = (file) => sh('pdftotext', ['-layout', file, '-']).toString('utf8');
const N = (k) => PDFName.of(k);
const kb = (n) => (n / 1024).toFixed(1) + ' KB';

// ---- JPEG through libjpeg (stands in for the browser canvas / createImageBitmap) ------------------------------
function parsePnm(b) {
  let p = 0;
  const word = () => { while ([0x20, 0x0a, 0x0d, 0x09].includes(b[p])) p++; let s = ''; while (![0x20, 0x0a, 0x0d, 0x09].includes(b[p])) s += String.fromCharCode(b[p++]); return s; };
  const magic = word(), W = +word(), H = +word(); word(); p++;
  const c = magic === 'P6' ? 3 : magic === 'P5' ? 1 : 0;
  if (!c) throw new Error('not a PNM: ' + magic);
  return { W, H, c, data: b.subarray(p, p + W * H * c) };
}
const encodeJpeg = async (img, q) => {
  const head = Buffer.from(`P6\n${img.width} ${img.height}\n255\n`);
  const rgb = Buffer.alloc(img.width * img.height * 3);
  for (let i = 0; i < img.width * img.height; i++) { rgb[i * 3] = img.rgba[i * 4]; rgb[i * 3 + 1] = img.rgba[i * 4 + 1]; rgb[i * 3 + 2] = img.rgba[i * 4 + 2]; }
  return new Uint8Array(sh('cjpeg', ['-quality', String(Math.round(q * 100))], Buffer.concat([head, rgb])));
};
const decodeJpeg = async (bytes) => {
  const p = parsePnm(sh('djpeg', ['-pnm'], Buffer.from(bytes)));
  const rgba = new Uint8Array(p.W * p.H * 4);
  for (let i = 0; i < p.W * p.H; i++) { for (let k = 0; k < 3; k++) rgba[i * 4 + k] = p.data[i * p.c + (p.c === 1 ? 0 : k)]; rgba[i * 4 + 3] = 255; }
  return { width: p.W, height: p.H, rgba };
};
const run = (bytes, opts = {}) => C.compressPdf(bytes, { decodeJpeg, encodeJpeg, ...opts });

// ---- renders --------------------------------------------------------------------------------------------------
/** Gray render of every page at `dpi`, as one concatenated pixel array per page. */
let renderSeq = 0;
function renders(file, dpi = 24) {
  const base = path.join(OUT, `r${++renderSeq}-` + path.basename(file, '.pdf'));
  sh('pdftoppm', ['-r', String(dpi), '-gray', file, base]);
  const dir = path.dirname(base), pre = path.basename(base) + '-';
  return readdirSync(dir).filter((f) => f.startsWith(pre) && f.endsWith('.pgm')).sort().map((f) => parsePnm(readFileSync(path.join(dir, f))));
}
/** Mean absolute gray difference (0..255) of two sets of renders (Infinity if their shapes differ). */
function renderDiff(fa, fb, dpi) {
  const a = renders(fa, dpi), b = renders(fb, dpi);
  if (a.length !== b.length) return Infinity;
  let sum = 0, n = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i].W !== b[i].W || a[i].H !== b[i].H) return Infinity;
    for (let k = 0; k < a[i].data.length; k++) sum += Math.abs(a[i].data[k] - b[i].data[k]);
    n += a[i].data.length;
  }
  return sum / n;
}

// ---- fixtures -------------------------------------------------------------------------------------------------
function rng(seed) { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32); }
/** A photo-like RGB image: smooth colour fields plus grain. */
function photo(W, H, seed = 1) {
  const r = rng(seed), d = new Uint8Array(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const o = (y * W + x) * 3, g = (r() - 0.5) * 24;
    d[o] = 128 + 90 * Math.sin(x / 70) + g;
    d[o + 1] = 128 + 90 * Math.cos(y / 55) + g;
    d[o + 2] = 128 + 60 * Math.sin((x + y) / 90) + g;
  }
  return d;
}
/** A screenshot-like RGB image: flat panels, thin dark lines, a few colours. */
function screenshot(W, H) {
  const d = new Uint8Array(W * H * 3).fill(245);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const o = (y * W + x) * 3;
    let c = [245, 245, 245];
    if (y < 60) c = [40, 90, 160];
    else if (x < 200) c = [230, 232, 236];
    if ((y % 24 === 0 && x > 220) || (x > 240 && x < 900 && y % 24 > 6 && y % 24 < 14 && (x >> 3) % 5 !== 0)) c = [30, 30, 30];
    d.set(c, o);
  }
  return d;
}
function imageStream(ctx, { W, H, data, cs = 'DeviceRGB', bpc = 8, extra = {}, raw = false }) {
  const dict = { Type: 'XObject', Subtype: 'Image', Width: W, Height: H, ColorSpace: cs, BitsPerComponent: bpc, ...extra };
  return ctx.register(raw ? ctx.stream(data, dict) : ctx.flateStream(data, dict));
}
function addXObjects(page, map) {
  const ctx = page.doc.context;
  const res = page.node.Resources();
  let xo = res.lookupMaybe(N('XObject'), PDFDict);
  if (!xo) { xo = ctx.obj({}); res.set(N('XObject'), xo); }
  for (const [k, v] of Object.entries(map)) xo.set(N(k), v);
}
function addContent(page, ops) {
  const ctx = page.doc.context;
  const s = ctx.register(ctx.flateStream(ops));
  const c = page.node.get(N('Contents'));
  if (c instanceof PDFRef || !c) page.node.set(N('Contents'), c ? ctx.obj([c, s]) : s);
  else c.push(s);
}
const imgInfo = (lib, ref) => {
  const s = lib.context.lookup(ref);
  const f = s.dict.lookup(N('Filter'));
  return { W: s.dict.lookup(N('Width')).asNumber(), H: s.dict.lookup(N('Height')).asNumber(), filter: f ? f.toString() : 'none', s, len: s.contents.length };
};
/** Image XObjects of page `i` by resource name: their refs in the (re-loaded) output. */
const pageImages = (lib, i) => {
  const xo = lib.getPage(i).node.Resources().lookup(N('XObject'), PDFDict);
  return Object.fromEntries(xo.entries().map(([k, v]) => [k.decodeText(), v]));
};

// ---- 1. a big photo drawn small ------------------------------------------------------------------------------
{
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([400, 300]);
  page.drawText('Holiday photo, page one', { x: 30, y: 270, size: 14, font });
  const ref = imageStream(doc.context, { W: 1200, H: 900, data: photo(1200, 900) });
  addXObjects(page, { Im1: ref });
  addContent(page, 'q 200 0 0 150 100 60 cm /Im1 Do Q');
  const src = await doc.save();
  const r = await run(src);
  const fa = save('photo-in.pdf', src), fb = save('photo-out.pdf', r.bytes);
  const lib = await PDFDocument.load(r.bytes);
  const im = imgInfo(lib, pageImages(lib, 0).Im1);
  const want = Math.round(1200 * (200 / 72 * 150) / 1200); // 417
  ok(im.W === want && im.H === Math.round(900 * want / 1200), `photo: downsampled to 150 ppi (${want} px wide)`, `${im.W}x${im.H}`);
  ok(/DCTDecode/.test(im.filter), 'photo: re-encoded as JPEG', im.filter);
  ok(r.report.images.considered === 1 && r.report.images.downsampled === 1 && r.report.images.converted === 1, 'photo: report counts it', JSON.stringify(r.report.images));
  ok(r.bytes.length < src.length / 4, `photo: file much smaller (${kb(src.length)} -> ${kb(r.bytes.length)})`);
  ok(r.report.before === src.length && r.report.after === r.bytes.length && !r.report.unchanged, 'photo: report sizes');
  const diff = renderDiff(fa, fb, 36);
  ok(diff < 4, 'photo: renders the same at 36 dpi (mean gray diff < 4)', diff.toFixed(2));
  ok(text(fa) === text(fb), 'photo: text unchanged');
  const rs = await run(src, { preset: 'screen' }), rp = await run(src, { preset: 'print' });
  const ws = imgInfo(await PDFDocument.load(rs.bytes), pageImages(await PDFDocument.load(rs.bytes), 0).Im1).W;
  const libp = await PDFDocument.load(rp.bytes), wp = imgInfo(libp, pageImages(libp, 0).Im1).W;
  ok(ws === Math.round(200 / 72 * 96) && wp === Math.round(200 / 72 * 220), 'photo: screen 96 ppi / print 220 ppi widths', `${ws} ${wp}`);
  ok(rs.bytes.length < r.bytes.length && r.bytes.length < rp.bytes.length, `photo: screen < balanced < print (${kb(rs.bytes.length)} / ${kb(r.bytes.length)} / ${kb(rp.bytes.length)})`);
  // already at the target: left alone
  const again = await run(r.bytes);
  ok(again.report.images.downsampled === 0 && again.report.images.reasons['at or below the target resolution'] === 1, 'photo: the reduced file is not reduced again', JSON.stringify(again.report.images));
}

// ---- 2. one image drawn at two sizes: the larger decides; also inside a form XObject -----------------------------
{
  const doc = await PDFDocument.create();
  const p1 = doc.addPage([600, 600]), p2 = doc.addPage([600, 600]);
  const ref = imageStream(doc.context, { W: 1200, H: 900, data: photo(1200, 900, 7) });
  addXObjects(p1, { Im: ref });
  addContent(p1, 'q 100 0 0 75 50 50 cm /Im Do Q');
  // page 2 draws it 250 pt wide, from inside a form XObject scaled by 0.5 (form draws it 500 wide)
  const form = doc.context.register(doc.context.flateStream('q 500 0 0 375 0 0 cm /Im Do Q', {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 600, 600], Matrix: [0.5, 0, 0, 0.5, 0, 0], Resources: { XObject: { Im: ref } },
  }));
  addXObjects(p2, { Fm: form });
  addContent(p2, 'q 1 0 0 1 20 20 cm /Fm Do Q');
  const src = await doc.save();
  const r = await run(src);
  const lib = await PDFDocument.load(r.bytes);
  const im = imgInfo(lib, pageImages(lib, 0).Im);
  const want = Math.round(250 / 72 * 150); // 521, not the 208 the small use would allow
  ok(im.W === want, `two sizes: the larger (in a form, 250 pt) decides: ${want} px`, String(im.W));
  ok(r.report.images.considered === 1, 'two sizes: one image considered');
  const fa = save('twice-in.pdf', src), fb = save('twice-out.pdf', r.bytes);
  const diff = renderDiff(fa, fb, 36);
  ok(diff < 4, 'two sizes: renders the same', diff.toFixed(2));
}

// ---- 3. soft mask; 1-bit image; small logo; colour-key mask; screenshot; annotation-only use ---------------------
{
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const ctx = doc.context;
  const W = 1000, H = 800;
  const alpha = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) alpha[y * W + x] = Math.min(255, Math.hypot(x - W / 2, y - H / 2) < 300 ? 255 : 0);
  const smask = imageStream(ctx, { W, H, data: alpha, cs: 'DeviceGray' });
  const masked = imageStream(ctx, { W, H, data: photo(W, H, 3), extra: { SMask: smask } });
  const bits = new Uint8Array(100 * 800).map((_, i) => (i * 37) & 255);
  const bw = imageStream(ctx, { W: 800, H: 800, data: bits, cs: 'DeviceGray', bpc: 1 });
  const logo = imageStream(ctx, { W: 40, H: 40, data: photo(40, 40, 5) });
  const keyed = imageStream(ctx, { W: 600, H: 600, data: photo(600, 600, 9), extra: { Mask: [0, 10, 0, 10, 0, 10] } });
  const shot = imageStream(ctx, { W: 1200, H: 900, data: screenshot(1200, 900) });
  const annotOnly = imageStream(ctx, { W: 900, H: 900, data: photo(900, 900, 11) });
  const shared = imageStream(ctx, { W: 900, H: 900, data: photo(900, 900, 13) });
  addXObjects(page, { Ms: masked, Bw: bw, Lg: logo, Ky: keyed, Sh: shot, Sd: shared });
  addContent(page, [
    'q 1 1 0.9 rg 0 0 612 792 re f Q',
    'q 150 0 0 120 30 640 cm /Ms Do Q', 'q 100 0 0 100 200 640 cm /Bw Do Q', 'q 20 0 0 20 320 640 cm /Lg Do Q',
    'q 100 0 0 100 360 640 cm /Ky Do Q', 'q 240 0 0 180 30 400 cm /Sh Do Q', 'q 50 0 0 50 300 400 cm /Sd Do Q',
  ].join('\n'));
  // an annotation appearance draws two images: one only there, one also on the page (its size there is unknown)
  const ap = ctx.register(ctx.flateStream('q 100 0 0 100 0 0 cm /A Do Q q 50 0 0 50 0 0 cm /B Do Q', {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 100, 100], Resources: { XObject: { A: annotOnly, B: shared } },
  }));
  const annot = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Stamp', Rect: [400, 100, 500, 200], AP: { N: ap } }));
  page.node.set(N('Annots'), ctx.obj([annot]));
  const src = await doc.save();
  const r = await run(src);
  const fa = save('mixed-in.pdf', src), fb = save('mixed-out.pdf', r.bytes);
  const lib = await PDFDocument.load(r.bytes);
  const ims = pageImages(lib, 0);
  const ms = imgInfo(lib, ims.Ms);
  const mk = ms.s.dict.lookup(N('SMask'));
  const mi = mk && { W: mk.dict.lookup(N('Width')).asNumber(), H: mk.dict.lookup(N('Height')).asNumber(), f: mk.dict.lookup(N('Filter'))?.toString() };
  ok(ms.W === Math.round(150 / 72 * 150) && /DCT/.test(ms.filter), 'soft mask: its image downsampled to JPEG', `${ms.W} ${ms.filter}`);
  ok(mi && mi.W === ms.W && mi.H === ms.H && /Flate/.test(mi.f), 'soft mask: downsampled with the image, kept lossless (Flate)', JSON.stringify(mi));
  const orig = await PDFDocument.load(src);
  const same = (name) => { const a = imgInfo(orig, pageImages(orig, 0)[name]), b = imgInfo(lib, ims[name]); return a.W === b.W && a.filter === b.filter && Buffer.compare(Buffer.from(a.s.contents), Buffer.from(b.s.contents)) === 0; };
  ok(same('Bw'), '1-bit image untouched');
  ok(same('Lg'), 'small logo untouched');
  ok(same('Ky'), 'colour-key /Mask image untouched');
  ok(same('Sd'), 'image also drawn in an annotation appearance untouched');
  const sh2 = imgInfo(lib, ims.Sh);
  ok(sh2.W === Math.round(240 / 72 * 150) && /Flate/.test(sh2.filter), 'screenshot: downsampled but stays lossless (Flate)', `${sh2.W} ${sh2.filter}`);
  const apOut = lib.context.lookup(lib.getPage(0).node.lookup(N('Annots'), PDFArray).lookup(0, PDFDict).lookup(N('AP'), PDFDict).get(N('N')));
  const a = apOut.dict.lookup(N('Resources'), PDFDict).lookup(N('XObject'), PDFDict).lookup(N('A'));
  ok(a.dict.lookup(N('Width')).asNumber() === 900, 'image drawn only in an annotation appearance untouched');
  const rs = r.report.images.reasons;
  ok(r.report.images.considered === 7 && r.report.images.downsampled === 2 && r.report.images.converted === 1 && r.report.images.left === 5,
    'report: 7 considered (soft mask not counted), 2 downsampled, 1 converted, 5 left', JSON.stringify(r.report.images));
  ok(rs['1-bit'] === 1 && rs.small === 1 && rs['colour-key or stencil mask'] === 1 && rs['also used where its size is unknown'] === 1 && rs['not drawn on a page'] === 1,
    'report: reasons', JSON.stringify(rs));
  const diff = renderDiff(fa, fb, 36);
  ok(diff < 3, 'mixed page renders the same at 36 dpi', diff.toFixed(2));
}

// ---- 4. JPEG source: above target re-encoded, below target left (no generation loss) -----------------------------
{
  const jpg = await encodeJpeg({ width: 1200, height: 900, rgba: (() => { const p = photo(1200, 900, 21), o = new Uint8Array(1200 * 900 * 4); for (let i = 0; i < 1200 * 900; i++) { o.set(p.subarray(i * 3, i * 3 + 3), i * 4); o[i * 4 + 3] = 255; } return o; })() }, 0.9);
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const p1 = doc.addPage([600, 600]);
  const big = ctx.register(ctx.stream(jpg, { Type: 'XObject', Subtype: 'Image', Width: 1200, Height: 900, ColorSpace: 'DeviceRGB', BitsPerComponent: 8, Filter: 'DCTDecode' }));
  const fine = ctx.register(ctx.stream(jpg.slice(), { Type: 'XObject', Subtype: 'Image', Width: 1200, Height: 900, ColorSpace: 'DeviceRGB', BitsPerComponent: 8, Filter: 'DCTDecode', Interpolate: true }));
  addXObjects(p1, { Big: big, Fine: fine });
  addContent(p1, 'q 160 0 0 120 20 20 cm /Big Do Q q 576 0 0 432 12 160 cm /Fine Do Q');
  const src = await doc.save();
  const r = await run(src);
  const lib = await PDFDocument.load(r.bytes);
  const ims = pageImages(lib, 0);
  const b = imgInfo(lib, ims.Big), f = imgInfo(lib, ims.Fine);
  ok(b.W === Math.round(160 / 72 * 150) && /DCT/.test(b.filter), 'jpeg above target: decoded, downsampled, JPEG again', `${b.W} ${b.filter}`);
  ok(f.W === 1200 && f.len === jpg.length, 'jpeg below target: left as it is');
  ok(r.report.images.converted === 0 && r.report.images.downsampled === 1, 'jpeg: not counted as converted', JSON.stringify(r.report.images));
  const r0 = await C.compressPdf(src, { decodeJpeg: async () => null, encodeJpeg });
  ok(r0.report.images.reasons['cannot decode'] === 1, 'jpeg without a decoder: left (cannot decode)', JSON.stringify(r0.report.images));
}

// ---- 5. structure: duplicates, uncompressed streams, thumbnails; what must survive --------------------------------
{
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.TimesRoman);
  const ctx = doc.context;
  const lorem = 'The quick brown fox jumps over the lazy dog. ';
  const p1 = doc.addPage([612, 792]);
  const p2 = doc.addPage([612, 792]);
  p2.setRotation(degrees(90));
  p2.setCropBox(36, 36, 540, 720);
  for (const p of [p1, p2]) for (let i = 0; i < 30; i++) p.drawText(lorem + i, { x: 40, y: 740 - i * 20, size: 11, font });
  // the same 'logo' form twice, as two objects (what repeated stamping produces), and an uncompressed content stream
  const logoOps = Array.from({ length: 200 }, (_, i) => `${i % 50} ${i} m ${i * 2} ${i + 10} l S`).join('\n');
  const f1 = ctx.register(ctx.flateStream(logoOps, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 200, 200] }));
  const f2 = ctx.register(ctx.flateStream(logoOps, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 200, 200] }));
  addXObjects(p1, { L: f1 });
  addXObjects(p2, { L: f2 });
  addContent(p1, 'q 0.5 0 0 0.5 400 20 cm /L Do Q');
  addContent(p2, 'q 0.5 0 0 0.5 400 20 cm /L Do Q');
  const plain = ctx.register(ctx.stream(Array.from({ length: 300 }, (_, i) => `0.5 g ${i} 10 2 2 re f`).join('\n')));
  const c1 = p1.node.lookup(N('Contents'), PDFArray);
  c1.push(plain);
  p1.node.set(N('Thumb'), ctx.register(ctx.flateStream(new Uint8Array(64 * 64 * 3).fill(128), { Width: 64, Height: 64, ColorSpace: 'DeviceRGB', BitsPerComponent: 8 })));
  p1.node.set(N('PieceInfo'), ctx.obj({ App: { LastModified: PDFString.of('D:2026') } }));
  // a form field and a bookmark
  const form = doc.getForm();
  const tf = form.createTextField('name');
  tf.setText('Ada Lovelace');
  tf.addToPage(p1, { x: 40, y: 100, width: 200, height: 24 });
  const outlines = ctx.nextRef(), item = ctx.nextRef();
  ctx.assign(item, ctx.obj({ Title: PDFString.of('Chapter two'), Parent: outlines, Dest: [p2.ref, 'Fit'] }));
  ctx.assign(outlines, ctx.obj({ Type: 'Outlines', First: item, Last: item, Count: 1 }));
  doc.catalog.set(N('Outlines'), outlines);
  doc.setTitle('Structure fixture');
  const src = await doc.save({ useObjectStreams: false });
  const r = await run(src);
  const fa = save('struct-in.pdf', src), fb = save('struct-out.pdf', r.bytes);
  ok(r.report.duplicates >= 1, 'duplicate streams merged', String(r.report.duplicates));
  const lib = await PDFDocument.load(r.bytes, { updateMetadata: false });
  const x1 = pageImages(lib, 0).L, x2 = pageImages(lib, 1).L;
  ok(x1.tag === x2.tag, 'both pages now paint the same form object');
  const plainOut = lib.getPage(0).node.lookup(N('Contents'), PDFArray).lookup(2);
  ok(/Flate/.test(plainOut.dict.lookup(N('Filter'))?.toString() ?? ''), 'uncompressed content stream now Flate');
  ok(r.report.compressedStreams >= 1, 'report counts compressed streams', String(r.report.compressedStreams));
  ok(!lib.getPage(0).node.has(N('Thumb')) && !lib.getPage(0).node.has(N('PieceInfo')), 'page /Thumb and /PieceInfo removed');
  ok(lib.getPageCount() === 2 && lib.getPage(1).getRotation().angle === 90, 'page count and rotation unchanged');
  const cb = lib.getPage(1).getCropBox();
  ok(cb.x === 36 && cb.y === 36 && cb.width === 540 && cb.height === 720, 'crop box unchanged', JSON.stringify(cb));
  ok(lib.getForm().getTextField('name').getText() === 'Ada Lovelace', 'form field and value kept');
  const ol = lib.catalog.lookup(N('Outlines'), PDFDict);
  ok(ol?.lookup(N('First'), PDFDict)?.lookup(N('Title'))?.decodeText() === 'Chapter two', 'bookmark kept');
  ok(lib.getTitle() === 'Structure fixture', 'document info kept');
  ok(text(fa) === text(fb), 'text extracts identically (pdftotext)');
  const diff = renderDiff(fa, fb, 36);
  ok(diff < 0.01, 'renders identically', diff.toFixed(3));
  ok(r.bytes.length < src.length, `smaller (${kb(src.length)} -> ${kb(r.bytes.length)})`);
  // a file that cannot get smaller comes back as it is
  const again = await run(r.bytes);
  ok(again.report.unchanged && again.bytes === r.bytes && again.report.after === r.bytes.length, 'already reduced: returned unchanged', JSON.stringify(again.report));
  ok(/could not be made smaller/.test(C.describeReport(again.report)) && /smaller\)/.test(C.describeReport(r.report)), 'describeReport wording', C.describeReport(r.report));
}

// ---- 6. helpers -------------------------------------------------------------------------------------------------
{
  const img = { W: 4, H: 2, c: 1, data: new Uint8Array([0, 100, 200, 255, 0, 100, 200, 255]) };
  const s = C.resample(img, 2, 1);
  ok(s.data[0] === 50 && s.data[1] === 228, 'resample: area average', String([...s.data]));
  const s3 = C.resample({ W: 3, H: 1, c: 1, data: new Uint8Array([0, 90, 180]) }, 2, 1);
  ok(s3.data[0] === 30 && s3.data[1] === 150, 'resample: fractional cells', String([...s3.data]));
  ok(C.photoLike({ W: 300, H: 300, c: 3, data: photo(300, 300) }) && !C.photoLike({ W: 1200, H: 900, c: 3, data: screenshot(1200, 900) }), 'photoLike: photo yes, screenshot no');
  const jg = await encodeJpeg({ width: 8, height: 8, rgba: new Uint8Array(256).fill(90) }, 0.5);
  ok(C.jpegComponents(jg) === 3, 'jpegComponents reads the SOF');
}

// ---- 7. real inputs ---------------------------------------------------------------------------------------------
const real = ['article.pdf', 'bashref.pdf', 'builtins.pdf', 'rose94.pdf'].map((f) => bashDoc(f));
// generated scans (make-skewed.mjs: the bash article page as a tilted JPEG scan, and a photo-like page; needs Poppler)
try {
  const { makeScan, makePhoto, FIXTURE_DIR } = await import('./make-skewed.mjs');
  for (const [n, make] of [['scan', () => makeScan(2.3)], ['photo', makePhoto]]) {
    const f = path.join(FIXTURE_DIR, `compress-${n}.pdf`);
    writeFileSync(f, await make());
    real.push(f);
  }
} catch (e) { console.log('SKIP  generated scans (' + String(e?.message ?? e).split('\n')[0] + ')'); }
for (const file of real) {
  if (!existsSync(file)) { console.log('SKIP  ' + file); continue; }
  const src = new Uint8Array(readFileSync(file));
  const name = path.basename(file, '.pdf');
  const r = await run(src);
  const fb = save(`real-${name}-out.pdf`, r.bytes);
  const a = await PDFDocument.load(src, { updateMetadata: false }), b = await PDFDocument.load(r.bytes, { updateMetadata: false });
  ok(a.getPageCount() === b.getPageCount(), `${name}: page count kept (${a.getPageCount()})`);
  ok(text(file) === text(fb), `${name}: text identical (pdftotext)`);
  ok(r.bytes.length <= src.length, `${name}: ${kb(src.length)} -> ${kb(r.bytes.length)}  images ${JSON.stringify(r.report.images)} dups ${r.report.duplicates}`);
  if (a.getPageCount() <= 20) {
    const diff = renderDiff(file, fb, 24);
    ok(diff < 3, `${name}: renders the same at 24 dpi`, diff.toFixed(2));
  }
  if (/compress-(scan|photo)\.pdf$/.test(file) && r.report.images.considered) {
    // the scans are 150 ppi JPEGs: Balanced leaves them, Screen (96 ppi) takes them down
    const s = await run(src, { preset: 'screen' });
    const fs = save(`real-${name}-screen.pdf`, s.bytes);
    ok(s.report.images.downsampled === r.report.images.considered && s.bytes.length < src.length * 0.8,
      `${name} (screen): ${kb(src.length)} -> ${kb(s.bytes.length)}`, JSON.stringify(s.report.images));
    const diff = renderDiff(file, fs, 24);
    ok(diff < 3, `${name} (screen): renders the same at 24 dpi`, diff.toFixed(2));
    ok(text(file) === text(fs), `${name} (screen): text identical`);
  }
}

console.log(failures ? `${failures} FAILED, ${passed} passed` : `all passed (${passed})`);
process.exit(failures ? 1 : 0);

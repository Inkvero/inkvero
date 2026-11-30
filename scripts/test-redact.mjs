// Standalone check of packages/pdf-editor/src/redact.ts in Node:  node scripts/test-redact.mjs [outDir]
// Loads the real packages/pdf-editor/src/*.ts modules the way scripts/test-rewrite.mjs does. Generated fixtures (pdf-lib) plus the
// real-world /usr/share/doc/bash/{article,builtins}.pdf. Results are checked with our own reader (pdftext.ts),
// a scan of every object in the output (strings and decoded streams), and Poppler (pdftotext, pdfimages, pdftoppm).
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { bashDoc, needs, skipScript } from './lib/tools.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.resolve(process.argv[2] ?? path.join(root, 'node_modules/.tmp/test-redact'));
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

const {
  PDFDocument, StandardFonts, PDFName, PDFRawStream, PDFStream, PDFDict, PDFArray, PDFString, PDFHexString,
  decodePDFRawStream, degrees, PDFOperator,
} = await import('pdf-lib');
const pdfm = await import('../packages/pdf-editor/src/pdf.ts');
const R = await import('../packages/pdf-editor/src/redact.ts');
const { analyzePage, tokenize } = await import('../packages/pdf-editor/src/pdftext.ts');

let passed = 0, failures = 0;
const ok = (cond, msg, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}${extra && !cond ? '  ' + extra : ''}`); if (cond) passed++; else failures++; };
// results are read back with Poppler throughout
skipScript('redaction checks', { tools: ['pdftotext', 'pdftoppm', 'pdfimages'] });
const sh = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 28 });
const save = (name, bytes) => { const f = path.join(OUT, name); writeFileSync(f, bytes); return f; };
const text = (file, page) => sh('pdftotext', [...(page ? ['-f', String(page), '-l', String(page)] : []), file, '-']);
const openPdf = (bytes) => pdfm.pdfjsTask(bytes).promise;
const te = (s) => new TextEncoder().encode(s);

// ---- helpers ------------------------------------------------------------------------------------------------
/** Every glyph of a page with its unicode and user-space quad (our reader, the same one redact.ts uses). */
async function glyphsOf(bytes, index) {
  const lib = await PDFDocument.load(bytes, { updateMetadata: false });
  const pdf = await openPdf(bytes);
  const pt = await analyzePage(lib, pdf, index);
  const out = [];
  for (const u of pt.units) {
    if (!u.ok) throw new Error('unit not ok: ' + u.reason);
    for (const s of u.shows) {
      let x = 0;
      for (const it of s.items) {
        if (it.g) {
          const gw = it.w * s.meta.wscale * s.size * s.Th;
          const q = [[x, s.rise + s.meta.desc * s.size], [x + gw, s.rise + s.meta.desc * s.size], [x + gw, s.rise + s.meta.asc * s.size], [x, s.rise + s.meta.asc * s.size]]
            .map(([a, b]) => [s.M[0] * a + s.M[2] * b + s.M[4], s.M[1] * a + s.M[3] * b + s.M[5]]);
          out.push({ u: it.u, q, o: [s.M[0] * x + s.M[4], s.M[1] * x + s.M[5]] });
        }
        x += it.adv;
      }
    }
  }
  return out;
}
/** A box (user space quad) just inside the glyphs of the n-th occurrence of `word` (ink-wise: baseline+1 .. 60% em). */
function boxOf(glyphs, word, n = 0, pad = 0.3) {
  const s = glyphs.map((g) => g.u).join('');
  let at = -1;
  for (let k = 0; k <= n; k++) { at = s.indexOf(word, at + 1); if (at < 0) throw new Error(`"${word}" #${n} not found`); }
  const gs = glyphs.slice(at, at + word.length);
  const xs = gs.flatMap((g) => g.q.map((p) => p[0])), ys = gs.flatMap((g) => g.q.map((p) => p[1]));
  const x0 = Math.min(...xs) + pad, x1 = Math.max(...xs) - pad;
  const y0 = Math.min(...ys), y1 = Math.max(...ys), h = y1 - y0;
  return [[x0, y0 + h * 0.3], [x1, y0 + h * 0.3], [x1, y0 + h * 0.7], [x0, y0 + h * 0.7]];
}
const key = (g) => `${g.u}@${g.o[0].toFixed(2)},${g.o[1].toFixed(2)}`;
/** The glyphs outside the boxes are exactly where they were; none remain inside. */
async function samePlaces(before, afterBytes, index, boxes, label) {
  const after = await glyphsOf(afterBytes, index);
  const inBox = (g) => boxes.some((b) => R.glyphHit(g.q, b));
  const want = before.filter((g) => !inBox(g)), got = after;
  // same letter within 0.005 pt (keys rounded to 0.01 would flip at a .xx5 boundary)
  const pool = [...got];
  const missing = want.filter((w) => {
    const i = pool.findIndex((x) => x.u === w.u && Math.abs(x.o[0] - w.o[0]) < 0.005 && Math.abs(x.o[1] - w.o[1]) < 0.005);
    if (i < 0) return true;
    pool.splice(i, 1);
    return false;
  }).map(key);
  ok(after.every((g) => !inBox(g)), `${label}: no glyph left under the box`);
  ok(missing.length === 0 && got.length === want.length, `${label}: the other ${want.length} glyphs did not move`, `missing ${missing.slice(0, 5)} got ${got.length}`);
  return after;
}
/** All the text in a file: strings, decoded streams, and the string operands inside them (latin1). */
async function dump(bytes) {
  const lib = await PDFDocument.load(bytes, { updateMetadata: false });
  let out = '';
  const latin = (u8) => Buffer.from(u8).toString('latin1');
  const visit = (o) => {
    if (o instanceof PDFString || o instanceof PDFHexString) out += o.decodeText() + '\n';
    else if (o instanceof PDFDict) o.values().forEach(visit);
    else if (o instanceof PDFArray) o.asArray().forEach(visit);
    else if (o instanceof PDFStream) {
      visit(o.dict);
      let d;
      try { d = o instanceof PDFRawStream ? decodePDFRawStream(o).decode() : o.getContents(); } catch { d = o.contents ?? new Uint8Array(); }
      out += latin(d) + '\n';
      try { for (const t of tokenize(d)) if (t.k === 'str') out += latin(t.b); } catch { /* binary */ }
      out += '\n';
    }
  };
  for (const [, o] of lib.context.enumerateIndirectObjects()) visit(o);
  return out;
}
/** Decoded samples of image XObject `name` of page `index` (from the page resources, or a form's). */
async function imageOf(bytes, index, name) {
  const lib = await PDFDocument.load(bytes, { updateMetadata: false });
  const xo = lib.getPage(index).node.Resources().lookup(PDFName.of('XObject'), PDFDict);
  const s = xo.lookup(PDFName.of(name));
  const f = s.dict.lookup(PDFName.of('Filter'));
  return { s, data: decodePDFRawStream(s).decode(), filter: f?.toString(), lib };
}
/** Renderer for the raster fallback: Poppler at `dpi`, crop box, annotations hidden (unrotated pages only). */
const ppmRender = (file) => async (pdf, index, dpi) => {
  const page = await pdf.getPage(index + 1);
  const [x0, , , y1] = page.view;
  const base = path.join(OUT, 'raster');
  sh('pdftoppm', ['-r', String(dpi), '-f', String(index + 1), '-l', String(index + 1), '-singlefile', '-hide-annotations', file, base]);
  const b = readFileSync(base + '.ppm');
  let p = 0;
  const word = () => { while (b[p] === 0x20 || b[p] === 0x0a) p++; let s = ''; while (b[p] !== 0x20 && b[p] !== 0x0a) s += String.fromCharCode(b[p++]); return s; };
  const magic = word(), W = +word(), H = +word(); word(); p++;
  if (magic !== 'P6') throw new Error('not a PPM');
  const rgba = new Uint8Array(W * H * 4);
  for (let i = 0; i < W * H; i++) { rgba.set(b.subarray(p + i * 3, p + i * 3 + 3), i * 4); rgba[i * 4 + 3] = 255; }
  const s = dpi / 72;
  return { width: W, height: H, rgba, m: [s, 0, 0, -s, -x0 * s, y1 * s] };
};
const noRender = async () => { throw new Error('the raster fallback should not be used here'); };
const run = (bytes, jobs, opts = {}) => R.redactPdf(bytes, jobs, { render: noRender, decodeJpeg: async () => null, ...opts });
const rect = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

// ---- 1. geometry helpers -------------------------------------------------------------------------------------
{
  ok(R.touches(rect(0, 0, 10, 10), rect(5, 5, 20, 20)) && !R.touches(rect(0, 0, 10, 10), rect(11, 0, 20, 10)), 'geometry: overlapping / separate boxes');
  const tilted = [[5, -3], [13, 5], [5, 13], [-3, 5]];
  ok(R.touches(tilted, rect(11, 0, 13, 1)) === false && R.touches(tilted, rect(9, 4, 12, 6)), 'geometry: a tilted box is tested as a polygon, not its bounding box');
  const cov = R.coverage([100, 0, 0, 50, 0, 0], 10, 5, [rect(25, 10, 55, 30)]);
  ok(cov && [...cov.keys()].sort().join() === '2,3' && cov.get(2).join() === '2,6', 'geometry: pixel coverage of an axis-aligned box (cells only touching an edge are not covered)', JSON.stringify([...cov ?? []]));
}

{ // a hand-drawn box grazes the lines above and below by 1pt: only the middle line goes
  const d = await PDFDocument.create();
  const hv = await d.embedFont(StandardFonts.Helvetica);
  const p = d.addPage([612, 792]);
  for (const [y, t] of [[712, 'Above line keeps glyphs'], [700, 'Middle GRAZEWORD here'], [688, 'Below line keeps glyphs']]) p.drawText(t, { x: 50, y, size: 10, font: hv });
  const src = await d.save();
  const g = await glyphsOf(src, 0);
  const mid = g.filter((x) => Math.abs(x.o[1] - 700) < 0.01);
  // top and bottom: the middle line's glyph box plus 1pt each way, which overlaps the neighbours' boxes by ~1pt
  const lo = Math.min(...mid.flatMap((x) => x.q.map((q) => q[1]))) - 1, hi = Math.max(...mid.flatMap((x) => x.q.map((q) => q[1]))) + 1;
  const b = rect(45, lo, 300, hi);
  ok(g.some((x) => x.o[1] > 701 && R.touches(x.q, b)) && g.some((x) => x.o[1] < 699 && R.touches(x.q, b)), 'graze: the box does touch the glyph boxes of both neighbouring lines (sanity)');
  const { bytes } = await run(src, [{ pageIndex: 0, boxes: [b] }]);
  const after = await glyphsOf(bytes, 0);
  const line = (list, y) => list.filter((x) => Math.abs(x.o[1] - y) < 0.01).map(key).join('|');
  ok(line(after, 712) === line(g, 712) && line(after, 688) === line(g, 688), 'graze: the lines above and below keep every glyph, in place');
  ok(after.filter((x) => Math.abs(x.o[1] - 700) < 0.01).length === 0, 'graze: the middle line under the box is gone');
}

// ---- 2. text: page content, invisible text, TJ kerning, ActualText, a form, a path ---------------------------
async function textFixture() {
  const d = await PDFDocument.create();
  const hv = await d.embedFont(StandardFonts.Helvetica);
  const ctx = d.context;
  const H = (s) => hv.encodeText(s).toString();
  const p = d.addPage([612, 792]);
  const f = p.node.newFontDictionary(hv.name, hv.ref).decodeText();
  const form = ctx.register(ctx.flateStream(te(`BT /F 12 Tf 0 0 Td ${H('Form FORMSECRET end')} Tj ET`), {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 400, 40], Resources: { Font: { F: hv.ref } } }));
  const fm = p.node.newXObject('Fm', form).decodeText();
  p.node.set(PDFName.of('Contents'), ctx.register(ctx.flateStream(te([
    `BT /${f} 12 Tf 1 0 0 1 50 700 Tm ${H('Alpha SECRETONE Omega')} Tj ET`,
    `BT /${f} 12 Tf 3 Tr 1 0 0 1 50 670 Tm ${H('Ocr HIDDENWORD layer')} Tj ET`,
    `BT /${f} 12 Tf 1 0 0 1 50 640 Tm [${H('Kern ')} -120 ${H('SEC')} -50 ${H('RETTWO')} 200 ${H(' tail')}] TJ ET`,
    `/Span <</MCID 0 /ActualText (ALTSECRET)>> BDC BT /${f} 12 Tf 1 0 0 1 50 610 Tm ${H('Masked')} Tj ET EMC`,
    `BT /${f} 12 Tf 1 0 0 1 150 610 Tm ${H('Visible')} Tj ET`,
    `q 0 0 1 rg 300 600 20 20 re f Q q 0 1 0 rg 300 560 200 20 re f Q`,
    `q 1 0 0 1 50 520 cm /${fm} Do Q`,
  ].join('\n')))));
  // structure tree: the Span owning MCID 0 has its own alternate text
  const span = ctx.register(ctx.obj({ Type: 'StructElem', S: 'Span', Pg: p.ref, K: 0, ActualText: PDFString.of('STRUCTALT') }));
  const doc = ctx.register(ctx.obj({ Type: 'StructElem', S: 'Document', K: [span] }));
  ctx.lookup(span).set(PDFName.of('P'), doc);
  d.catalog.set(PDFName.of('StructTreeRoot'), ctx.register(ctx.obj({ Type: 'StructTreeRoot', K: doc })));
  p.node.set(PDFName.of('StructParents'), ctx.obj(0));
  // page 2 paints the same form; it is not redacted and must keep it
  const p2 = d.addPage([612, 792]);
  const fm2 = p2.node.newXObject('Fm', form);
  p2.node.newFontDictionary(hv.name, hv.ref);
  p2.pushOperators(PDFOperator.of('q'), PDFOperator.of('cm', [1, 0, 0, 1, 50, 520].map((n) => ctx.obj(n))), PDFOperator.of('Do', [fm2]), PDFOperator.of('Q'));
  return d.save();
}
{
  const src = await textFixture();
  const inFile = save('text-in.pdf', src);
  const g = await glyphsOf(src, 0);
  const boxes = [boxOf(g, 'SECRETONE'), boxOf(g, 'HIDDENWORD'), boxOf(g, 'SECRETTWO'), boxOf(g, 'Masked'), boxOf(g, 'FORMSECRET'), rect(295, 595, 325, 625)];
  const before = await dump(src);
  ok(['SECRETONE', 'HIDDENWORD', 'ALTSECRET', 'STRUCTALT', 'FORMSECRET'].every((w) => before.includes(w)), 'text: the fixture really contains the words (sanity check of the scan)');
  const { bytes, report } = await run(src, [{ pageIndex: 0, boxes }]);
  const f = save('text-out.pdf', bytes);
  const rep = report.pages[0];
  ok(!rep.raster, 'text: page edited in place, not rasterised', rep.raster);
  await samePlaces(g, bytes, 0, boxes, 'text');
  const t1 = text(f, 1), t2 = text(f, 2);
  ok(!/SECRETONE|HIDDENWORD|SECRETTWO|RETTWO|ALTSECRET|Masked|FORMSECRET/.test(t1), 'text: pdftotext no longer finds the redacted words on page 1', t1);
  ok(/Alpha/.test(t1) && /Omega/.test(t1) && /Kern/.test(t1) && /tail/.test(t1) && /Visible/.test(t1) && /Form/.test(t1) && /end/.test(t1), 'text: the neighbours are still there', t1);
  ok(/FORMSECRET/.test(t2), 'text: page 2 (not redacted) still paints the original form');
  const after = await dump(bytes);
  ok(!/SECRETONE|HIDDENWORD|ALTSECRET|STRUCTALT/.test(after), 'text: no object of the file holds the redacted words, alternate texts or structure alt text');
  ok(rep.paths === 1, 'text: the vector path entirely inside a box is removed, the one outside stays', `paths ${rep.paths}`);
  const gone = g.filter((x) => boxes.some((b) => R.glyphHit(x.q, b))).map((x) => x.u).join('');
  ok(rep.glyphs === gone.length && gone.replace(/ /g, '') === 'SECRETONEHIDDENWORDSECRETTWOMaskedFORMSECRET', 'text: glyph count in the report', `glyphs ${rep.glyphs} "${gone}"`);
  // the black boxes are page content
  const lib = await PDFDocument.load(bytes);
  const content = Buffer.from(decodePDFRawStream(lib.getPage(0).node.lookup(PDFName.of('Contents'))).decode()).toString('latin1');
  ok((content.match(/ h f Q/g) ?? []).length === boxes.length && /^q\n/.test(content), 'text: one black polygon per box, original content wrapped in q..Q');
  // the safety net knows the original is not clean
  const libO = await PDFDocument.load(src), pdfO = await openPdf(src);
  ok(typeof (await R.verifyPage(libO, pdfO, 0, boxes)) === 'string', 'verify: the unredacted original fails the check');
  const libN = await PDFDocument.load(bytes), pdfN = await openPdf(bytes);
  ok((await R.verifyPage(libN, pdfN, 0, boxes)) === null, 'verify: the redacted page passes it');
  void inFile;
}

// ---- 3. images ------------------------------------------------------------------------------------------------
function pngPredict(rows, rowBytes) { // PNG "Up" + "Sub" filters alternating: exercises the predictor decoder
  const out = new Uint8Array(rows.length * (rowBytes + 1));
  rows.forEach((r, j) => {
    const o = j * (rowBytes + 1);
    out[o] = j % 2 ? 2 : 1;
    for (let i = 0; i < rowBytes; i++) out[o + 1 + i] = (r[i] - (j % 2 ? (j ? rows[j - 1][i] : 0) : (i ? r[i - 1] : 0))) & 255;
  });
  return out;
}
async function imageFixture() {
  const d = await PDFDocument.create();
  const ctx = d.context;
  const p = d.addPage([612, 792]);
  const W = 40, Hh = 30;
  const rgbData = new Uint8Array(W * Hh * 3).map((_, i) => 1 + (i % 250));
  const im = ctx.register(ctx.flateStream(rgbData, { Type: 'XObject', Subtype: 'Image', Width: W, Height: Hh, ColorSpace: 'DeviceRGB', BitsPerComponent: 8 }));
  const rows = Array.from({ length: Hh }, (_, j) => Uint8Array.from({ length: W }, (_, i) => 1 + ((i * 7 + j * 3) % 200)));
  const { deflateSync } = await import('node:zlib');
  const smask = ctx.register(PDFRawStream.of(ctx.obj({ Type: 'XObject', Subtype: 'Image', Width: W, Height: Hh, ColorSpace: 'DeviceGray', BitsPerComponent: 8, Filter: 'FlateDecode', DecodeParms: { Predictor: 15, Colors: 1, BitsPerComponent: 8, Columns: W } }),
    deflateSync(pngPredict(rows, W))));
  const gray = ctx.register(PDFRawStream.of(ctx.obj({ Type: 'XObject', Subtype: 'Image', Width: W, Height: Hh, ColorSpace: 'DeviceGray', BitsPerComponent: 8, Filter: 'FlateDecode', DecodeParms: { Predictor: 15, Colors: 1, BitsPerComponent: 8, Columns: W }, SMask: smask }),
    deflateSync(pngPredict(rows, W))));
  const n1 = p.node.newXObject('Im1', im).decodeText(), n2 = p.node.newXObject('Im2', gray).decodeText();
  const inline = 'BI /W 4 /H 4 /BPC 8 /CS /G ID ' + 'ABCDEFGHIJKLMNOP' + ' EI';
  p.node.set(PDFName.of('Contents'), ctx.register(ctx.stream(te([
    `q 200 0 0 150 100 500 cm /${n1} Do Q`,   // 5 pt per pixel
    `q 200 0 0 150 100 300 cm /${n2} Do Q`,
    `q 20 0 0 20 400 100 cm ${inline} Q`,
    `q 20 0 0 20 500 100 cm ${inline} Q`,
  ].join('\n')))));
  return { bytes: await d.save(), rgbData, rows, W, H: Hh, n1, n2 };
}
{
  const fx = await imageFixture();
  const boxes = [rect(200, 520, 300, 650), rect(140, 340, 160, 360), rect(405, 105, 410, 110)];
  const { bytes, report } = await run(fx.bytes, [{ pageIndex: 0, boxes }]);
  const f = save('image-out.pdf', bytes);
  const rep = report.pages[0];
  ok(!rep.raster && rep.images === 2 && rep.inlineImages === 1, 'image: two images edited, one inline image blanked, no raster', JSON.stringify(rep));
  const a = await imageOf(bytes, 0, fx.n1);
  // box x 200..300 -> pixel columns 20..39; y 520..650 -> image rows (from top) 0..25 (row j spans y 650-5j-5 .. 650-5j)
  let bad = 0, kept = 0;
  for (let j = 0; j < fx.H; j++) for (let i = 0; i < fx.W; i++) for (let c = 0; c < 3; c++) {
    const v = a.data[(j * fx.W + i) * 3 + c], orig = fx.rgbData[(j * fx.W + i) * 3 + c];
    const covered = i >= 20 && j <= 25;
    if (covered ? v !== 0 : v !== orig) bad++; else if (!covered) kept++;
  }
  ok(bad === 0 && kept > 0, 'image: the RGB pixels under the box are zero, all others unchanged', `bad ${bad}`);
  const b = await imageOf(bytes, 0, fx.n2);
  const sm = decodePDFRawStream(b.s.dict.lookup(PDFName.of('SMask'))).decode();
  // box x 140..160 -> columns 8..11, y 340..360 -> rows 18..21
  let bad2 = 0;
  for (let j = 0; j < fx.H; j++) for (let i = 0; i < fx.W; i++) {
    const covered = i >= 8 && i <= 11 && j >= 18 && j <= 21;
    for (const arr of [b.data, sm]) if (covered ? arr[j * fx.W + i] !== 0 : arr[j * fx.W + i] !== fx.rows[j][i]) bad2++;
  }
  ok(bad2 === 0 && !b.s.dict.has(PDFName.of('DecodeParms')), 'image: predictor-coded gray image and its soft mask decoded, blanked under the box, re-stored', `bad ${bad2}`);
  const list = sh('pdfimages', ['-list', f]).split('\n').slice(2).filter(Boolean);
  ok(list.length === 5 && list.filter((l) => /\[inline\]/.test(l)).length === 2, 'image: pdfimages sees the two images, the smask and both inline images', list.join(' | '));
  { // the inline image under the box: decoded, the covered pixel zeroed, re-stored as ASCIIHex; the other one unchanged
    const lib = await PDFDocument.load(bytes);
    const c = Buffer.from(decodePDFRawStream(lib.getPage(0).node.lookup(PDFName.of('Contents'))).decode()).toString('latin1');
    const m = c.match(/\/F \/AHx ID\n([0-9a-f\n]+)>/);
    const px = m ? Buffer.from(m[1].replace(/\n/g, ''), 'hex') : Buffer.alloc(0);
    const want = Buffer.from('ABCDEFGHIJKLMNOP'); want[2 * 4 + 1] = 0; // box x 405..410 -> column 1, y 105..110 -> row 2 from the top
    ok(px.equals(want), 'inline image: decoded, the one pixel under the box zeroed, the other 15 kept', px.toString('hex'));
    ok((c.match(/ABCDEFGHIJKLMNOP/g) ?? []).length === 1, 'inline image: the inline image outside the box is untouched');
  }
  // the original image data is gone from the file: no stream still decodes to the original samples
  const lib = await PDFDocument.load(bytes);
  const origStr = Buffer.from(fx.rgbData).toString('latin1');
  let found = false;
  for (const [, o] of lib.context.enumerateIndirectObjects()) if (o instanceof PDFRawStream) { try { if (Buffer.from(decodePDFRawStream(o).decode()).toString('latin1') === origStr) found = true; } catch { /* */ } }
  ok(!found, 'image: the original pixel data is not left in the file as an unused object');
}

// ---- 4. JPEG ---------------------------------------------------------------------------------------------------
// a 160 x 120 colour gradient, encoded by libjpeg's cjpeg
if (needs('jpeg checks (JPEG fixture made with cjpeg)', { tools: ['cjpeg'] })) {
  const W = 160, H = 120, ppm = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) ppm.set([Math.round(255 * x / W), Math.round(255 * y / H), 128], (y * W + x) * 3);
  const jpg = execFileSync('cjpeg', ['-quality', '85'], { input: Buffer.concat([Buffer.from(`P6\n${W} ${H}\n255\n`), ppm]) });
  const d = await PDFDocument.create();
  const img = await d.embedJpg(jpg);
  const p = d.addPage([612, 792]);
  p.drawImage(img, { x: 100, y: 300, width: 300, height: 300 * img.height / img.width });
  const src = await d.save();
  const file = save('jpeg-in.pdf', src);
  const boxes = [rect(150, 350, 250, 400)];
  const r1 = await R.redactPdf(src, [{ pageIndex: 0, boxes }], { render: ppmRender(file), decodeJpeg: async () => null, dpi: 72 });
  ok(/JPEG/.test(r1.report.pages[0].raster ?? ''), 'jpeg: without a decoder the page falls back to rasterising', r1.report.pages[0].raster);
  const r2 = await R.redactPdf(src, [{ pageIndex: 0, boxes }], {
    render: noRender, decodeJpeg: async () => ({ width: img.width, height: img.height, rgba: new Uint8Array(img.width * img.height * 4).fill(200) }),
  });
  const rep = r2.report.pages[0];
  const name = [...(await PDFDocument.load(r2.bytes)).getPage(0).node.Resources().lookup(PDFName.of('XObject'), PDFDict).keys()][0].decodeText();
  const im = await imageOf(r2.bytes, 0, name);
  ok(!rep.raster && rep.images === 1 && /FlateDecode/.test(im.filter), 'jpeg: with a decoder the JPEG is decoded, blanked and re-stored as Flate', JSON.stringify(rep));
  ok(im.data.includes(0) && im.data.includes(200), 'jpeg: some pixels zero (under the box), others kept');
}

// ---- 5. annotations and form fields -------------------------------------------------------------------------
{
  const d = await PDFDocument.create();
  const hv = await d.embedFont(StandardFonts.Helvetica);
  const p = d.addPage([612, 792]);
  p.drawText('Fields page', { x: 50, y: 750, size: 12, font: hv });
  const form = d.getForm();
  const sf = form.createTextField('secretField'); sf.setText('TopSecretValue'); sf.addToPage(p, { x: 100, y: 600, width: 200, height: 24 });
  const kf = form.createTextField('keepField'); kf.setText('KeepValue'); kf.addToPage(p, { x: 100, y: 200, width: 200, height: 24 });
  const ctx = d.context;
  const popup = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Popup', Rect: [400, 600, 550, 700] }));
  const note = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Text', Rect: [320, 600, 340, 620], Contents: PDFString.of('NOTESECRET'), Popup: popup }));
  ctx.lookup(popup).set(PDFName.of('Parent'), note);
  const link = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [110, 640, 200, 660], A: { S: 'URI', URI: PDFString.of('https://LINKSECRET.example') } }));
  const annots = p.node.lookup(PDFName.of('Annots'), PDFArray);
  annots.push(note); annots.push(popup); annots.push(link);
  const src = await d.save({ updateFieldAppearances: true });
  ok(/TopSecretValue/.test(await dump(src)), 'fields: fixture holds the value (sanity)');
  const { bytes, report } = await run(src, [{ pageIndex: 0, boxes: [rect(90, 590, 345, 665)] }]);
  save('fields-out.pdf', bytes);
  const rep = report.pages[0];
  const out = await PDFDocument.load(bytes);
  const names = out.getForm().getFields().map((x) => x.getName());
  ok(names.join() === 'keepField', 'fields: the field under the box is removed from the form, the other stays', names.join());
  ok(rep.annots === 4 && report.fields.join() === 'secretField', 'fields: widget, note, its popup and the link are removed (4 annotations)', JSON.stringify(rep));
  const all = await dump(bytes);
  ok(!/TopSecretValue|NOTESECRET|LINKSECRET/.test(all) && /KeepValue/.test(all), 'fields: no object holds the removed value, note or link; the other value is kept');
  ok(out.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray).size() === 1, 'fields: one annotation left on the page (the other widget)');
}

// ---- 5b. replies (/IRT) to a removed annotation go with it, wherever they lie -----------------------------------
{
  const d = await PDFDocument.create();
  const p = d.addPage([612, 792]);
  const ctx = d.context;
  const reg = (o) => ctx.register(ctx.obj({ Type: 'Annot', ...o }));
  const note = reg({ Subtype: 'Text', Rect: [320, 600, 340, 620], Contents: PDFString.of('NOTESECRET') });
  const rPop = reg({ Subtype: 'Popup', Rect: [400, 300, 550, 400] });
  const reply = reg({ Subtype: 'Text', Rect: [450, 100, 470, 120], Contents: PDFString.of('REPLYSECRET'), IRT: note, Popup: rPop });
  ctx.lookup(rPop).set(PDFName.of('Parent'), reply);
  const reply2 = reg({ Subtype: 'Text', Rect: [480, 100, 500, 120], Contents: PDFString.of('DEEPSECRET'), IRT: reply, RT: PDFName.of('R') });
  const other = reg({ Subtype: 'Text', Rect: [50, 50, 70, 70], Contents: PDFString.of('KEEPNOTE') });
  const otherReply = reg({ Subtype: 'Text', Rect: [80, 50, 100, 70], Contents: PDFString.of('KEEPREPLY'), IRT: other });
  p.node.set(PDFName.of('Annots'), ctx.obj([reply2, note, reply, rPop, other, otherReply])); // a reply listed before what it answers
  const { bytes, report } = await run(await d.save(), [{ pageIndex: 0, boxes: [rect(300, 590, 350, 630)] }]);
  save('replies-out.pdf', bytes);
  const left = (await PDFDocument.load(bytes)).getPage(0).node.lookup(PDFName.of('Annots'), PDFArray);
  const all = await dump(bytes);
  ok(report.pages[0].annots === 4, 'replies: the note, its reply, the reply to that and the reply\'s popup are removed (4)', JSON.stringify(report.pages[0]));
  ok(left.size() === 2 && !/NOTESECRET|REPLYSECRET|DEEPSECRET/.test(all) && /KEEPNOTE/.test(all) && /KEEPREPLY/.test(all), 'replies: nothing of the thread is left; an unrelated note and its reply stay');
}

// ---- 6. rotated, cropped and deskewed pages: display box -> user space ---------------------------------------
async function geoFixture() {
  const d = await PDFDocument.create();
  const hv = await d.embedFont(StandardFonts.Helvetica);
  const a = d.addPage([612, 792]);
  a.setRotation(degrees(90));
  a.drawText('Left ROTWORD right', { x: 100, y: 300, size: 14, font: hv });
  const b = d.addPage([612, 792]);
  b.drawText('Crop CROPWORD after', { x: 120, y: 650, size: 14, font: hv });
  const c = d.addPage([612, 792]);
  c.drawText('Skew SKEWWORD after', { x: 120, y: 400, size: 14, font: hv });
  return d.save();
}
{
  const src = await geoFixture();
  const si = await pdfm.addSource(src, 'geo.pdf'); // pageMatrix reads page sizes from the source registry
  const pdf = pdfm.sources[si].pdf;
  const wordUser = async (i, w) => boxOf(await glyphsOf(src, i), w);
  // page 1, /Rotate 90: display (x, y) = (y_user, x_user)
  const q1 = await wordUser(0, 'ROTWORD');
  const xs = q1.map((p) => p[0]), ys = q1.map((p) => p[1]);
  const disp1 = { x: Math.min(...ys), y: Math.min(...xs), w: Math.max(...ys) - Math.min(...ys), h: Math.max(...xs) - Math.min(...xs) };
  const rec1 = { id: 'a', src: si, index: 0, rot: 0, crop: null };
  const M1 = pdfm.pageMatrix(await pdf.getPage(1), rec1, 1);
  const u1 = R.displayToUser(M1, disp1);
  ok(u1.every(([x, y]) => q1.some(([a, b]) => Math.abs(a - x) < 1e-6 && Math.abs(b - y) < 1e-6)), 'geometry: on a /Rotate 90 page the display box maps back onto the word', JSON.stringify(u1));
  // page 2, cropped (crop in display space): display (x, y) = (x_user - 50, 792 - y_user - 60)
  const q2 = await wordUser(1, 'CROPWORD');
  const rec2 = { id: 'b', src: si, index: 1, rot: 0, crop: { x: 50, y: 60, w: 400, h: 300 } };
  const disp2 = { x: q2[0][0] - 50, y: 792 - q2[2][1] - 60, w: q2[1][0] - q2[0][0], h: q2[2][1] - q2[0][1] };
  const u2 = R.displayToUser(pdfm.pageMatrix(await pdf.getPage(2), rec2, 1), disp2);
  ok(u2.every(([x, y]) => q2.some(([a, b]) => Math.abs(a - x) < 1e-6 && Math.abs(b - y) < 1e-6)), 'geometry: on a cropped page the display box maps back onto the word', JSON.stringify(u2));
  // page 3, deskewed by 10 degrees: the display box is the word's (tilted) display bbox; its user quad is tilted
  const q3 = await wordUser(2, 'SKEWWORD');
  const rec3 = { id: 'c', src: si, index: 2, rot: 0, crop: null, skew: 10 };
  const M3 = pdfm.pageMatrix(await pdf.getPage(3), rec3, 1);
  const dq = q3.map(([x, y]) => [M3[0] * x + M3[2] * y + M3[4], M3[1] * x + M3[3] * y + M3[5]]);
  const disp3 = { x: Math.min(...dq.map((p) => p[0])), y: Math.min(...dq.map((p) => p[1])), w: 0, h: 0 };
  disp3.w = Math.max(...dq.map((p) => p[0])) - disp3.x; disp3.h = Math.max(...dq.map((p) => p[1])) - disp3.y;
  const u3 = R.displayToUser(M3, disp3);
  ok(Math.abs(u3[0][1] - u3[1][1]) > 1, 'geometry: on a deskewed page the user-space box is a tilted quadrilateral');
  const g0 = await glyphsOf(src, 0), g1 = await glyphsOf(src, 1), g2 = await glyphsOf(src, 2);
  const { bytes, report } = await run(src, [{ pageIndex: 0, boxes: [u1] }, { pageIndex: 1, boxes: [u2] }, { pageIndex: 2, boxes: [u3] }]);
  const f = save('geo-out.pdf', bytes);
  ok(report.pages.every((p) => !p.raster), 'geometry: all three pages edited in place');
  await samePlaces(g0, bytes, 0, [u1], 'rotated page');
  await samePlaces(g1, bytes, 1, [u2], 'cropped page');
  await samePlaces(g2, bytes, 2, [u3], 'deskewed page');
  const t = text(f);
  ok(!/ROTWORD|CROPWORD|SKEWWORD/.test(t) && /Left/.test(t) && /right/.test(t) && /Crop/.test(t) && /Skew/.test(t), 'geometry: pdftotext no longer finds the words, finds their neighbours', t);
  const lib = await PDFDocument.load(bytes);
  ok(lib.getPage(0).getRotation().angle === 90, 'geometry: page rotation unchanged');
}

// ---- 7. fallback: Type 3 text, forced raster, raster output -------------------------------------------------
{
  const d = await PDFDocument.create();
  const hv = await d.embedFont(StandardFonts.Helvetica);
  const ctx = d.context;
  const procs = { B: ctx.register(ctx.stream('620 0 40 0 580 700 d1 40 0 540 700 re f')) };
  const widths = Array(67 - 32 + 1).fill(0); widths[66 - 32] = 620;
  const t3 = ctx.register(ctx.obj({
    Type: 'Font', Subtype: 'Type3', FontBBox: [0, 0, 1000, 1000], FontMatrix: [0.001, 0, 0, 0.001, 0, 0],
    CharProcs: procs, Encoding: { Type: 'Encoding', Differences: [66, PDFName.of('B')] }, FirstChar: 32, LastChar: 67, Widths: widths, Resources: {},
  }));
  const p = d.addPage([612, 792]);
  const fH = p.node.newFontDictionary(hv.name, hv.ref).decodeText();
  const f3 = p.node.newFontDictionary('T3', t3).decodeText();
  p.node.set(PDFName.of('Contents'), ctx.register(ctx.flateStream(te([
    `BT /${fH} 14 Tf 1 0 0 1 50 700 Tm ${hv.encodeText('Helvetica T3SECRET line').toString()} Tj ET`,
    `BT /${f3} 14 Tf 1 0 0 1 50 650 Tm (BBB) Tj ET`,
  ].join('\n')))));
  const src = await d.save();
  const file = save('type3-in.pdf', src);
  const g = await glyphsOf(src, 0);
  const boxes = [boxOf(g, 'T3SECRET')];
  const { bytes, report } = await R.redactPdf(src, [{ pageIndex: 0, boxes }], { render: ppmRender(file), dpi: 100 });
  const f = save('type3-out.pdf', bytes);
  const rep = report.pages[0];
  ok(/Type 3/.test(rep.raster ?? ''), 'fallback: a page with Type 3 text is rasterised', rep.raster);
  ok(text(f).trim() === '', 'fallback: the rasterised page has no text left (not selectable; OCR can bring it back)');
  ok(!/T3SECRET/.test(await dump(bytes)), 'fallback: no object holds the redacted word');
  const im = await imageOf(bytes, 0, 'RdIm');
  const W = im.s.dict.lookup(PDFName.of('Width')).asNumber(), Hh = im.s.dict.lookup(PDFName.of('Height')).asNumber();
  const s = 100 / 72;
  const cx = Math.round(((boxes[0][0][0] + boxes[0][1][0]) / 2) * s), cy = Math.round((792 - (boxes[0][0][1] + boxes[0][2][1]) / 2) * s);
  const px = (x, y) => [...im.data.subarray((y * W + x) * 3, (y * W + x) * 3 + 3)];
  ok(px(cx, cy).every((v) => v === 0) && px(5, 5).every((v) => v === 255), 'fallback: the raster is black under the box, white elsewhere', `${px(cx, cy)} ${W}x${Hh}`);
  const list = sh('pdfimages', ['-list', f]).split('\n').slice(2).filter(Boolean);
  ok(list.length === 1, 'fallback: the page is one image');
  const lib = await PDFDocument.load(bytes);
  ok(lib.getPage(0).getSize().width === 612 && lib.getPage(0).getSize().height === 792, 'fallback: page size unchanged');
}

{ // a form painted twice, only one painting under the box: one stream cannot serve both -> raster
  const d = await PDFDocument.create();
  const hv = await d.embedFont(StandardFonts.Helvetica);
  const ctx = d.context;
  const form = ctx.register(ctx.flateStream(te(`BT /F 12 Tf 0 0 Td ${hv.encodeText('TWICEFORM text').toString()} Tj ET`), {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 400, 40], Resources: { Font: { F: hv.ref } } }));
  const p = d.addPage([612, 792]);
  const fm = p.node.newXObject('Fm', form).decodeText();
  p.node.set(PDFName.of('Contents'), ctx.register(ctx.stream(te(`q 1 0 0 1 50 700 cm /${fm} Do Q q 1 0 0 1 50 600 cm /${fm} Do Q`))));
  const src = await d.save();
  const file = save('twice-in.pdf', src);
  const g = await glyphsOf(src, 0);
  const { bytes, report } = await R.redactPdf(src, [{ pageIndex: 0, boxes: [boxOf(g, 'TWICEFORM')] }], { render: ppmRender(file), dpi: 72 });
  ok(/more than once/.test(report.pages[0].raster ?? ''), 'fallback: a form drawn twice needing different edits sends the page to the raster path', report.pages[0].raster);
  ok(!/TWICEFORM/.test(await dump(bytes)), 'fallback: no object holds the word afterwards');
}

// ---- 8. real-world files ---------------------------------------------------------------------------------------
async function realWorld(file, page, word, label) {
  if (!needs(`${label}: real-world redaction`, { files: [file] })) return null;
  const src = new Uint8Array(readFileSync(file));
  const g = await glyphsOf(src, page);
  const boxes = [boxOf(g, word)];
  const count = (t) => (t.match(new RegExp(word, 'g')) ?? []).length;
  const before = count(text(file, page + 1));
  const { bytes, report } = await run(src, [{ pageIndex: page, boxes }]);
  const f = save(`${label}-out.pdf`, bytes);
  ok(!report.pages[0].raster, `${label}: edited in place`, report.pages[0].raster);
  ok(count(text(f, page + 1)) === before - 1, `${label}: pdftotext finds "${word}" once less on that page (${before} -> ${before - 1})`, String(count(text(f, page + 1))));
  await samePlaces(g, bytes, page, boxes, label);
  ok(text(f).length > text(file).length * 0.95, `${label}: the rest of the document's text is intact`);
  return { src, bytes };
}
await realWorld(bashDoc('article.pdf'), 0, 'Ramey', 'article.pdf');
await realWorld(bashDoc('builtins.pdf'), 0, 'getopts', 'builtins.pdf (form XObjects)');
if (needs('fallback: a forced raster page', { files: [bashDoc('article.pdf')] })) {
  const file = bashDoc('article.pdf');
  const src = new Uint8Array(readFileSync(file));
  const g = await glyphsOf(src, 0);
  const { bytes, report } = await R.redactPdf(src, [{ pageIndex: 0, boxes: [boxOf(g, 'Ramey')] }], { render: ppmRender(file), dpi: 100, forceRaster: [0] });
  const f = save('article-raster.pdf', bytes);
  ok(report.pages[0].raster === 'requested' && !/Ramey/.test(text(f, 1)) && /Ramey|Bash/.test(text(f, 2)), 'fallback: a forced raster page loses its text; the other pages keep theirs');
}

// ---- 9. the app side: marks in display space -> new source, objects, form values, recovery copy --------------
if (needs('app side (marks on the bash article)', { files: [bashDoc('article.pdf')] })) {
  globalThis.document ??= { createElement: () => ({ getContext: () => ({ measureText: () => ({ width: 0 }), font: '' }) }) };
  const store = await import('../packages/pdf-editor/src/store.ts');
  const { redactMarks, pendingMarks } = await import('../packages/pdf-editor/src/redactActions.ts');
  const { usedSources } = await import('../packages/pdf-editor/src/autosave.ts');
  const { buildPdf } = await import('../packages/pdf-editor/src/export.ts');
  const file = bashDoc('article.pdf');
  const src = new Uint8Array(readFileSync(file));
  const si = await pdfm.addSource(src, 'article.pdf');
  const pages = pdfm.sources[si].pages.map((_, i) => ({ id: 'p' + i, src: si, index: i, rot: 90, crop: null }));
  store.resetDoc({ pages, objs: [], forms: { [`${si}:x`]: 'v' } }, 'article.pdf');
  // the mark: the display bbox of "Ramey" on page 1 shown rotated by 90
  const q = boxOf(await glyphsOf(src, 0), 'Ramey');
  const M = pdfm.pageMatrix(await pdfm.getPage(pages[0]), pages[0], 1);
  const d = q.map(([x, y]) => [M[0] * x + M[2] * y + M[4], M[1] * x + M[3] * y + M[5]]);
  const box = { x: Math.min(...d.map((p) => p[0])), y: Math.min(...d.map((p) => p[1])) };
  Object.assign(box, { w: Math.max(...d.map((p) => p[0])) - box.x, h: Math.max(...d.map((p) => p[1])) - box.y });
  const base = { rot: 0, color: '#000000', fill: '', stroke: 0, font: 'Helvetica', size: 12, bold: false, italic: false };
  store.addObj({ ...base, id: 'm1', page: 'p0', type: 'redact', ...box });
  store.addObj({ ...base, id: 'in', page: 'p0', type: 'rect', x: box.x + 0.5, y: box.y + 0.5, w: 1, h: 1 });
  store.addObj({ ...base, id: 'out', page: 'p0', type: 'rect', x: 5, y: 5, w: 10, h: 10 });
  let threw = false;
  try { await buildPdf(); } catch (e) { threw = /redaction marks/.test(e.message); }
  ok(threw, 'app: buildPdf refuses a document with pending marks');
  ok(pendingMarks().length === 1, 'app: one pending mark');
  const r = await redactMarks();
  const doc = store.getState().doc;
  ok(r && r.boxes === 1 && !r.rasterised.length && /1 area redacted/.test(r.message), 'app: summary', r?.message);
  ok(doc.pages.every((p) => p.src !== si) && new Set(doc.pages.map((p) => p.src)).size === 1, 'app: every page of the source is repointed to the redacted copy');
  ok(doc.objs.map((o) => o.id).join() === 'out', 'app: the mark and the object entirely under it are gone, the other object stays');
  ok(Object.keys(doc.forms).join() === `${doc.pages[0].src}:x`, 'app: form values follow the new source');
  ok(!usedSources(doc).includes(si), 'app: the recovery copy no longer needs the unredacted source');
  const out = await buildPdf();
  const f = save('app-out.pdf', out);
  ok((text(f, 1).match(/Ramey/g) ?? []).length === 1 && (text(file, 1).match(/Ramey/g) ?? []).length === 2, 'app: the exported file lacks the redacted word');
  store.undo();
  ok(store.getState().doc.objs.some((o) => o.type === 'redact') && store.getState().doc.pages[0].src === si, 'app: one undo step brings the marks and the old source back');
}

// ---- 10. the width of removed text is not in the file ------------------------------------------------------------
/** Every number of the decoded content streams of page `index` (page and forms); `tj`: only those inside arrays. */
async function numbersOf(bytes, index, tj = false) {
  const lib = await PDFDocument.load(bytes, { updateMetadata: false });
  const out = [];
  const visit = (st) => { let inArr = false; for (const t of tokenize(decodePDFRawStream(st).decode())) { if (t.k === '[') inArr = true; else if (t.k === ']') inArr = false; else if (t.k === 'num' && (inArr || !tj)) out.push(t.n); } };
  const c = lib.getPage(index).node.lookup(PDFName.of('Contents'));
  for (const st of c instanceof PDFArray ? c.asArray().map((r) => lib.context.lookup(r)) : [c]) visit(st);
  const xo = lib.getPage(index).node.Resources().lookupMaybe(PDFName.of('XObject'), PDFDict);
  for (const [, r] of xo?.entries() ?? []) { const f = lib.context.lookup(r); if (f instanceof PDFRawStream && f.dict.lookup(PDFName.of('Subtype'))?.toString() === '/Form') visit(f); }
  return out;
}
{
  const d = await PDFDocument.create();
  const hv = await d.embedFont(StandardFonts.Helvetica);
  const ctx = d.context;
  const H = (s) => hv.encodeText(s).toString();
  const p = d.addPage([612, 792]);
  const f = p.node.newFontDictionary(hv.name, hv.ref).decodeText();
  const form = ctx.register(ctx.flateStream(te(`BT /F 11 Tf 0 0 Td ${H('In form ')} Tj ${H('FORMGAP')} Tj ${H(' after')} Tj ET`), {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 400, 40], Resources: { Font: { F: hv.ref } } }));
  const fm = p.node.newXObject('Fm', form).decodeText();
  p.node.set(PDFName.of('Contents'), ctx.register(ctx.flateStream(te([
    // carried shows: a removed word in the middle, then a Td relative to the line start
    `BT /${f} 12 Tf 1 0 0 1 50 700 Tm ${H('Hello ')} Tj ${H('SECRETA')} Tj ${H(' world')} Tj 0 -16 Td ${H('Next line')} Tj ET`,
    // character / word spacing, horizontal scaling, rise, leading; TJ kerning; ' and "
    `BT /${f} 12 Tf 1.5 Tc 4 Tw 85 Tz 2 Ts 15 TL 1 0 0 1 50 640 Tm [${H('Pre ')} -80 ${H('SECRETB')} 40 ${H(' post')} -25 ${H('x')}] TJ ${H('then')} Tj`,
    ` ${H('SECRETC quoted')} ' 2 0.5 ${H('dq SECRETD end')} " T* ${H('last line')} Tj ET`,
    // a rotated, scaled text matrix; the removed word at the start, and one at the end followed by a carried show
    `BT /${f} 10 Tf 0.9 0.25 -0.25 0.9 60 500 Tm ${H('LEADGAP rest')} Tj ${H(' and TAILGAP')} Tj ${H(' more')} Tj ET`,
    `q 1 0 0 1 50 400 cm /${fm} Do Q`,
  ].join('\n')))));
  const src = await d.save();
  const g = await glyphsOf(src, 0);
  const boxes = ['SECRETA', 'SECRETB', 'SECRETC', 'SECRETD', 'LEADGAP', 'TAILGAP', 'FORMGAP'].map((w) => boxOf(g, w));
  const old = await run(src, [{ pageIndex: 0, boxes }], { keepGaps: true });
  const now = await run(src, [{ pageIndex: 0, boxes }]);
  ok(!old.report.pages[0].raster && !now.report.pages[0].raster, 'gaps: both ways edit the page in place', now.report.pages[0].raster);
  await samePlaces(g, old.bytes, 0, boxes, 'gaps (old way: one number per removed run)');
  await samePlaces(g, now.bytes, 0, boxes, 'gaps (default: absolute positions)');
  // the numbers the old way adds are the removed widths; none of them may be in the default output
  const orig = await numbersOf(src, 0), withGaps = await numbersOf(old.bytes, 0, true), def = await numbersOf(now.bytes, 0);
  const near = (list, v) => list.some((x) => Math.abs(Math.abs(x) - Math.abs(v)) < 0.002);
  const leaks = withGaps.filter((v) => !near(orig, v));
  ok(leaks.length >= 6, 'gaps: the old way writes a width number per removed run (sanity)', JSON.stringify(leaks));
  const found = leaks.filter((v) => near(def, v));
  ok(found.length === 0, 'gaps: no removed width (in thousandths of an em) appears as a number in the default output', JSON.stringify(found));
  // nor the width in text space units
  const lib = await PDFDocument.load(src), pdf = await openPdf(src);
  const pt = await analyzePage(lib, pdf, 0);
  const widths = [];
  for (const u of pt.units) for (const s of u.shows) {
    let run = 0, x = 0;
    s.items.forEach((it) => {
      const q = it.g ? [[x, 0], [x + it.adv, 0], [x + it.adv, s.size * 0.7], [x, s.size * 0.7]].map(([a, b]) => [s.M[0] * a + s.M[2] * b + s.M[4], s.M[1] * a + s.M[3] * b + s.M[5]]) : null;
      if (q && boxes.some((b) => R.glyphHit(q, b))) run += it.adv; else if (it.g && run) { widths.push(run); run = 0; }
      x += it.adv;
    });
    if (run) widths.push(run);
  }
  ok(widths.length >= 6 && widths.every((w) => !near(def, w)), 'gaps: nor in text space units', JSON.stringify(widths.filter((w) => near(def, w))));
  const t = text(save('gaps-out.pdf', now.bytes), 1);
  ok(!/SECRET|GAP/.test(t) && /Hello/.test(t) && /world/.test(t) && /Next line/.test(t) && /last line/.test(t) && /more/.test(t) && /after/.test(t), 'gaps: pdftotext finds the neighbours, not the removed words', t);
  const libN = await PDFDocument.load(now.bytes), pdfN = await openPdf(now.bytes);
  ok((await R.verifyPage(libN, pdfN, 0, boxes)) === null, 'gaps: the default output passes the read-back check');
}

// ---- 11. subset fonts: outlines of letters only removed text used are emptied ---------------------------------------
{
  const fontkit = (await import('@pdf-lib/fontkit')).default;
  const ttf = readFileSync(path.join(root, 'packages/pdf-editor/fonts/LiberationSans-Regular.ttf'));
  const make = async (file) => {
    const d = await PDFDocument.create();
    d.registerFontkit(fontkit);
    const f = await d.embedFont(file, { subset: true });
    const p = d.addPage([612, 792]);
    p.drawText('Keep this line as it is', { x: 50, y: 700, size: 14, font: f });
    p.drawText('Code: ZQXJ and more', { x: 50, y: 650, size: 14, font: f });
    const p2 = d.addPage([612, 792]);
    p2.drawText('Second page keeps letters', { x: 50, y: 700, size: 14, font: f });
    return d.save();
  };
  const fontFile = (lib) => {
    for (const [, o] of lib.context.enumerateIndirectObjects()) {
      const desc = o instanceof PDFDict && o.lookup(PDFName.of('Type'))?.toString() === '/FontDescriptor' ? o : null;
      for (const k of ['FontFile2', 'FontFile3']) { const s = desc?.lookup(PDFName.of(k)); if (s) return { key: k, data: decodePDFRawStream(s).decode(), s }; }
    }
    return null;
  };
  const crop = (file, y) => { // the line at user y (baseline), rendered at 144 dpi
    const base = path.join(OUT, 'crop');
    sh('pdftoppm', ['-r', '144', '-f', '1', '-l', '1', '-x', '0', '-y', String(Math.round((792 - y - 16) * 2)), '-W', '1224', '-H', '48', '-singlefile', file, base]);
    return readFileSync(base + '.ppm');
  };
  // a CFF (OpenType) font of the system, when there is one: no freely redistributable CFF font is in the dependencies
  const cff = ['/System/Library/Fonts/Supplemental/STIXGeneral.otf', '/usr/share/fonts/opentype/stix/STIXGeneral-Regular.otf'].find((f) => existsSync(f));
  if (!cff) console.log('SKIP  fonts (CFF): emptying CFF charstrings (missing: a system CFF font such as STIXGeneral.otf)');
  for (const [label, file] of [['TrueType', ttf], ...(cff ? [['CFF', readFileSync(cff)]] : [])]) {
    const src = await make(file);
    const inF = save(`font-${label}-in.pdf`, src);
    const g = await glyphsOf(src, 0);
    const boxes = [boxOf(g, 'ZQXJ')];
    const codes = (await analyzePage(await PDFDocument.load(src), await openPdf(src), 0)).units[0].shows.flatMap((s) => s.items.filter((it) => it.g && 'ZQXJ'.includes(it.u)).map((it) => it.code[0] * 256 + it.code[1]));
    const { bytes, report } = await run(src, [{ pageIndex: 0, boxes }]);
    const outF = save(`font-${label}-out.pdf`, bytes);
    ok(report.fonts.length === 1 && report.fonts[0].letters === 4 && report.fonts[0].emptied, `fonts (${label}): 4 letters only the removed text used, emptied`, JSON.stringify(report.fonts));
    const a = fontFile(await PDFDocument.load(src)), b = fontFile(await PDFDocument.load(bytes));
    if (label === 'TrueType') {
      const fa = fontkit.create(Buffer.from(a.data)), fb = fontkit.create(Buffer.from(b.data));
      ok(codes.length === 4 && codes.every((c) => fa.getGlyph(c).path.commands.length > 0 && fb.getGlyph(c).path.commands.length === 0), 'fonts (TrueType): the removed letters have no outline left', String(codes));
      let same = true;
      for (let gi = 0; gi < fa.numGlyphs; gi++) if (!codes.includes(gi) && fa.getGlyph(gi).path.toSVG() !== fb.getGlyph(gi).path.toSVG()) same = false;
      ok(same && fa.numGlyphs === fb.numGlyphs, 'fonts (TrueType): every other glyph has the same outline, glyph count unchanged');
      ok((!fb.directory.tables.cmap || fb.glyphForCodePoint(0x5a).id === 0) && !(fb.post?.names ?? []).includes('Z'), 'fonts (TrueType): the font\'s own cmap and glyph names no longer name the letters');
    } else {
      const { cffCharstring } = await import('../packages/pdf-editor/src/redactFonts.ts');
      ok(a.data.length === b.data.length && codes.every((c) => cffCharstring(b.data, c).at(-1) === 14 && !Buffer.from(cffCharstring(b.data, c)).equals(Buffer.from(cffCharstring(a.data, c)))), 'fonts (CFF): the removed letters\' charstrings are blanked in place', String(codes));
    }
    const tu = (lib) => { for (const [, o] of lib.context.enumerateIndirectObjects()) { const t = o instanceof PDFDict ? o.lookup(PDFName.of('ToUnicode')) : null; if (t) return Buffer.from(decodePDFRawStream(t).decode()).toString('latin1'); } return ''; };
    const hexes = (t) => new Set([...t.matchAll(/<([0-9a-fA-F]{4})>\s*<([0-9a-fA-F]+)>/g)].map((m) => parseInt(m[1], 16)));
    const before = hexes(tu(await PDFDocument.load(src))), after = hexes(tu(await PDFDocument.load(bytes)));
    ok(codes.every((c) => before.has(c) && !after.has(c)) && after.size === before.size - 4, `fonts (${label}): ToUnicode lost exactly the 4 codes`, `${before.size} -> ${after.size}`);
    ok(crop(inF, 700).equals(crop(outF, 700)), `fonts (${label}): the untouched line renders pixel for pixel the same (pdftoppm)`);
    ok(/Keep this line as it is/.test(text(outF, 1)) && /Second page keeps letters/.test(text(outF, 2)) && /Code:/.test(text(outF, 1)) && /and more/.test(text(outF, 1)), `fonts (${label}): the other text still reads`);
    // the font as pdf.js loads it (its own conversion): the same glyphs, four of them now without ink
    const pjPaths = async (bytes) => {
      const pdf = await openPdf(bytes), page = await pdf.getPage(1);
      const ol = await page.getOperatorList();
      const name = ol.argsArray[ol.fnArray.indexOf(pdfm.pdfjs.OPS.setFont)][0];
      const fk = fontkit.create(Buffer.from(page.commonObjs.get(name).data));
      return Array.from({ length: fk.numGlyphs }, (_, gi) => fk.getGlyph(gi).path.toSVG());
    };
    const pa = await pjPaths(src), pb = await pjPaths(bytes);
    const changed = pa.map((v, i) => i).filter((i) => pa[i] !== pb[i]);
    ok(pa.length === pb.length && changed.length === 4 && changed.every((i) => /^(M0 0Z\s*)*$/.test(pb[i]) && /[LCQ]/.test(pa[i])), `fonts (${label}): pdf.js loads the font; 4 glyphs lost their ink, all others are unchanged`, JSON.stringify(changed.map((i) => pb[i].slice(0, 30))));
    const kept = await run(src, [{ pageIndex: 0, boxes }], { keepFonts: true });
    ok(kept.report.fonts.length === 0 && fontFile(await PDFDocument.load(kept.bytes)).data.length === a.data.length, `fonts (${label}): keepFonts leaves the program alone`);
  }
  { // a letter the second page still uses keeps its outline; a font also used by an annotation appearance is left alone
    const d = await PDFDocument.create();
    d.registerFontkit(fontkit);
    const f = await d.embedFont(ttf, { subset: true });
    const p = d.addPage([612, 792]);
    p.drawText('Visible', { x: 50, y: 700, size: 14, font: f });
    p.drawText('QQQ', { x: 50, y: 650, size: 14, font: f });
    p.drawText('Name ZZZ', { x: 50, y: 600, size: 14, font: f });
    const p2 = d.addPage([612, 792]);
    p2.drawText('Q on page two', { x: 50, y: 700, size: 14, font: f });
    const src = await d.save();
    const { report } = await run(src, [{ pageIndex: 0, boxes: [boxOf(await glyphsOf(src, 0), 'QQQ')] }]);
    ok(report.fonts.length === 0 || (report.fonts.length === 1 && report.fonts[0].letters === 0), 'fonts: a letter other text still uses is not reported nor emptied', JSON.stringify(report.fonts));
    const ctx = d.context;
    const ap = ctx.register(ctx.flateStream(te('BT /F 10 Tf 2 2 Td (X) Tj ET'), { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 50, 20], Resources: { Font: { F: f.ref } } }));
    p2.node.set(PDFName.of('Annots'), ctx.obj([ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'FreeText', Rect: [300, 300, 350, 320], AP: { N: ap } }))]));
    const src2 = await d.save();
    const r2 = await run(src2, [{ pageIndex: 0, boxes: [boxOf(await glyphsOf(src2, 0), 'ZZZ')] }]);
    ok(r2.report.fonts.length === 1 && !r2.report.fonts[0].emptied && r2.report.fonts[0].letters === 1, 'fonts: a font an annotation appearance also uses is only reported (1 letter)', JSON.stringify(r2.report.fonts));
  }
  { // a form painted on the page and an appearance stream share one resource dictionary: the font's use there is unseen
    const d = await PDFDocument.create();
    d.registerFontkit(fontkit);
    const f = await d.embedFont(ttf, { subset: true });
    d.addPage([612, 792]).drawText('Shared WVK here', { x: 50, y: 700, size: 14, font: f });
    const keep = f.encodeText('Kept').toString(), w = f.encodeText('W').toString();
    const d2 = await PDFDocument.load(await d.save());
    const p = d2.getPage(0), ctx = d2.context;
    const fontRef = p.node.Resources().lookup(PDFName.of('Font'), PDFDict).values()[0];
    const shared = ctx.register(ctx.obj({ Font: { F: fontRef } }));
    const f1 = ctx.register(ctx.flateStream(te(`BT /F 12 Tf 0 0 Td ${keep} Tj ET`), { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 200, 20], Resources: shared }));
    const f2 = ctx.register(ctx.flateStream(te(`BT /F 10 Tf 2 2 Td ${w} Tj ET`), { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 50, 20], Resources: shared }));
    const fx = p.node.newXObject('Fx', f1).decodeText();
    p.node.set(PDFName.of('Contents'), ctx.obj([...p.node.Contents().asArray(), ctx.register(ctx.stream(te(`q 1 0 0 1 50 500 cm /${fx} Do Q`)))]));
    p.node.set(PDFName.of('Annots'), ctx.obj([ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'FreeText', Rect: [300, 300, 350, 320], AP: { N: f2 } }))]));
    const src = await d2.save();
    const { report } = await run(src, [{ pageIndex: 0, boxes: [boxOf(await glyphsOf(src, 0), 'WVK')] }]);
    ok(report.fonts.length === 1 && !report.fonts[0].emptied, 'fonts: a font an appearance stream reaches through shared resources is only reported', JSON.stringify(report.fonts));
  }
  if (needs('simple fonts of article.pdf', { files: [bashDoc('article.pdf')] })) { // simple fonts (Type1C subsets of article.pdf): reported only
    const srcA = new Uint8Array(readFileSync(bashDoc('article.pdf')));
    const { report } = await run(srcA, [{ pageIndex: 0, boxes: [boxOf(await glyphsOf(srcA, 0), 'Ramey')] }]);
    ok(report.fonts.every((f) => !f.emptied), 'fonts: simple (Type 1C) fonts are not changed', JSON.stringify(report.fonts));
  }
}

// ---- 12. document-level data ------------------------------------------------------------------------------------------
async function propsFixture() {
  const d0 = await PDFDocument.create();
  const hv = await d0.embedFont(StandardFonts.Helvetica);
  d0.setTitle('PROPTITLE'); d0.setAuthor('PROPAUTHOR'); d0.setSubject('PROPSUBJECT'); d0.setKeywords(['PROPKEYWORD']); d0.setCreator('PROPCREATOR'); d0.setProducer('PROPPRODUCER');
  const p0 = d0.addPage([612, 792]);
  p0.drawText('Report about ProjectAurora results', { x: 50, y: 700, size: 12, font: hv });
  p0.drawText('Plain other text', { x: 50, y: 600, size: 12, font: hv });
  await d0.attach(te('ATTACHSECRET'), 'secret.txt', { mimeType: 'text/plain' });
  const d = await PDFDocument.load(await d0.save(), { updateMetadata: false });
  const p = d.getPage(0);
  const ctx = d.context;
  const xmp = ctx.register(ctx.stream('<x:xmpmeta>XMPSECRET</x:xmpmeta>', { Type: 'Metadata', Subtype: 'XML' }));
  d.catalog.set(PDFName.of('Metadata'), xmp);
  d.catalog.set(PDFName.of('PieceInfo'), ctx.obj({ App: { Private: PDFString.of('PIECESECRET') } }));
  const js = ctx.register(ctx.obj({ S: 'JavaScript', JS: PDFString.of('app.alert("JSSECRET")') }));
  d.catalog.set(PDFName.of('OpenAction'), js);
  const names = d.catalog.lookup(PDFName.of('Names'), PDFDict);
  names.set(PDFName.of('JavaScript'), ctx.obj({ Names: [PDFString.of('a'), ctx.register(ctx.obj({ S: 'JavaScript', JS: PDFString.of('NAMEDJSSECRET') }))] }));
  p.node.set(PDFName.of('AA'), ctx.obj({ O: { S: 'JavaScript', JS: PDFString.of('PAGEJSSECRET') } }));
  p.node.set(PDFName.of('Metadata'), ctx.register(ctx.stream('PAGEXMPSECRET', { Type: 'Metadata', Subtype: 'XML' })));
  p.node.set(PDFName.of('Thumb'), ctx.register(ctx.stream('THUMBSECRET', { Width: 1, Height: 1 })));
  const fa = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'FileAttachment', Rect: [500, 50, 520, 70], FS: { Type: 'Filespec', F: PDFString.of('x.txt'), EF: { F: ctx.register(ctx.stream('FILEANNOTSECRET', { Type: 'EmbeddedFile' })) } } }));
  p.node.set(PDFName.of('Annots'), ctx.obj([fa]));
  // a bookmark whose title repeats the word that will be removed, and one that does not
  const outlines = ctx.nextRef();
  const b1 = ctx.register(ctx.obj({ Title: PDFString.of('ProjectAurora overview'), Parent: outlines, Dest: [p.ref, PDFName.of('Fit')] }));
  const b2 = ctx.register(ctx.obj({ Title: PDFString.of('Plain chapter'), Parent: outlines, Prev: b1, Dest: [p.ref, PDFName.of('Fit')] }));
  ctx.lookup(b1).set(PDFName.of('Next'), b2);
  ctx.assign(outlines, ctx.obj({ Type: 'Outlines', First: b1, Last: b2, Count: 2 }));
  d.catalog.set(PDFName.of('Outlines'), outlines);
  return d.save({ useObjectStreams: false });
}
const PROP_SECRETS = /PROPTITLE|PROPAUTHOR|PROPSUBJECT|PROPKEYWORD|PROPCREATOR|PROPPRODUCER|ATTACHSECRET|XMPSECRET|PIECESECRET|JSSECRET|PAGEXMPSECRET|THUMBSECRET|FILEANNOTSECRET/;
{
  const src = await propsFixture();
  const before = await dump(src);
  ok(before.match(new RegExp(PROP_SECRETS, 'g'))?.length >= 13, 'props: the fixture holds every kind of document data (sanity)');
  const boxes = [boxOf(await glyphsOf(src, 0), 'ProjectAurora')];
  const plain = await run(src, [{ pageIndex: 0, boxes }]);
  ok(/PROPTITLE/.test(await dump(plain.bytes)) && plain.report.cleaned.length === 0, 'props: without the option document data is not touched');
  const { bytes, report } = await run(src, [{ pageIndex: 0, boxes }], { cleanDoc: true });
  const all = await dump(bytes);
  ok(!PROP_SECRETS.test(all), 'props: with the option no object of the file holds properties, XMP, attachments, JavaScript, thumbnails', String(all.match(PROP_SECRETS)));
  const lib = await PDFDocument.load(bytes, { updateMetadata: false });
  ok(!lib.context.trailerInfo.Info && !lib.catalog.has(PDFName.of('Metadata')) && !lib.catalog.has(PDFName.of('OpenAction')) && !lib.getPage(0).node.has(PDFName.of('AA')), 'props: no Info, no catalog /Metadata, /OpenAction or page /AA');
  ok(['document properties', 'XMP metadata', 'attachments', 'JavaScript'].every((k) => report.cleaned.includes(k)), 'props: the report lists what went', report.cleaned.join());
  ok(/Plain chapter/.test(all) && /ProjectAurora overview/.test(all), 'props: bookmarks are not deleted');
  ok(removedOk(report), 'props: the removed text is known to the app side');
  function removedOk(r) { return r.removedText.join(' ').includes('ProjectAurora'); }
}

// ---- 13. a field with widgets on two pages, only one under a box --------------------------------------------------
{
  const d = await PDFDocument.create();
  const p1 = d.addPage([612, 792]), p2 = d.addPage([612, 792]);
  const form = d.getForm();
  const tf = form.createTextField('shared'); tf.setText('MULTISECRET');
  tf.addToPage(p1, { x: 100, y: 600, width: 200, height: 24 });
  tf.addToPage(p2, { x: 100, y: 600, width: 200, height: 24 });
  const cb = form.createCheckBox('agree'); cb.addToPage(p1, { x: 100, y: 500, width: 20, height: 20 }); cb.addToPage(p2, { x: 100, y: 500, width: 20, height: 20 }); cb.check();
  const other = form.createTextField('other'); other.setText('OTHERVALUE'); other.addToPage(p2, { x: 100, y: 300, width: 200, height: 24 });
  const src = await d.save({ updateFieldAppearances: true });
  ok((await dump(src)).includes('MULTISECRET'), 'multi-widget: fixture holds the value (sanity)');
  const { bytes, report } = await run(src, [{ pageIndex: 0, boxes: [rect(90, 490, 310, 630)] }]);
  save('multiwidget-out.pdf', bytes);
  const out = await PDFDocument.load(bytes);
  const f = out.getForm();
  ok(report.emptied.sort().join() === 'agree,shared' && report.fields.length === 0, 'multi-widget: both fields reported as emptied, none removed', JSON.stringify(report));
  ok(f.getTextField('shared').getText() === undefined && !f.getCheckBox('agree').isChecked() && f.getTextField('other').getText() === 'OTHERVALUE', 'multi-widget: the fields stay, empty and unchecked; the other field keeps its value');
  const w2 = f.getTextField('shared').acroField.getWidgets();
  ok(w2.length === 1 && !w2[0].dict.has(PDFName.of('AP')) && out.getPage(1).node.lookup(PDFName.of('Annots'), PDFArray).size() === 3, 'multi-widget: the widget on page 2 stays, without an appearance');
  ok(!(await dump(bytes)).includes('MULTISECRET'), 'multi-widget: no object holds the value');
}

// ---- 14. the app side: option, notice, bookmark warning, export keeps the cleaned properties out ------------------------
{
  const mem = new Map();
  globalThis.localStorage ??= { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  const store = await import('../packages/pdf-editor/src/store.ts');
  const RA = await import('../packages/pdf-editor/src/redactActions.ts');
  const { buildPdf } = await import('../packages/pdf-editor/src/export.ts');
  const src = await propsFixture();
  const mark = async (si) => {
    const pages = [{ id: 'q0', src: si, index: 0, rot: 0, crop: null }];
    store.resetDoc({ pages, objs: [], forms: {} }, 'props.pdf');
    const q = boxOf(await glyphsOf(src, 0), 'ProjectAurora');
    const xs = q.map((v) => v[0]), ys = q.map((v) => 792 - v[1]);
    store.addObj({ rot: 0, color: '#000000', fill: '', stroke: 0, font: 'Helvetica', size: 12, bold: false, italic: false, id: 'rm', page: 'q0', type: 'redact',
      x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) });
  };
  ok(RA.cleanPref() === false, 'app: "Also clean document properties" is off by default');
  await mark(await pdfm.addSource(src, 'props.pdf'));
  const r1 = await RA.redactMarks();
  ok(/Bookmarks, document properties, attachments and scripts were not changed\./.test(r1.message), 'app: without the option the notice says what was not touched', r1.message);
  ok(/bookmark “ProjectAurora overview”/.test(r1.message) && !/Plain chapter/.test(r1.message), 'app: the notice names the bookmark that repeats a removed word', r1.message);
  ok(/PROPTITLE/.test(await dump(await buildPdf())), 'app: without the option the export keeps the properties');
  RA.setCleanPref(true);
  ok(RA.cleanPref() === true && mem.get('inkvero-redact-clean') === '1', 'app: the option is remembered (localStorage inkvero-redact-clean)');
  await mark(await pdfm.addSource(src, 'props.pdf'));
  const r2 = await RA.redactMarks();
  ok(/metadata, attachments and scripts were removed; bookmarks, named destinations and page labels were not changed/.test(r2.message), 'app: with the option the notice says so', r2.message);
  const out = await buildPdf();
  const outLib = await PDFDocument.load(out, { updateMetadata: false });
  const all = await dump(out);
  ok(!PROP_SECRETS.test(all) && !outLib.context.trailerInfo.Info && !outLib.catalog.has(PDFName.of('Metadata')), 'app: buildPdf does not bring the properties back (no Info, no XMP)', String(all.match(PROP_SECRETS)));
  ok(/Plain chapter/.test(all) && !/ProjectAurora results/.test(text(save('props-app-out.pdf', out))), 'app: the export keeps the bookmarks, not the removed word');
  RA.setCleanPref(false);
  ok(RA.removedWords(['ab John-Smith 42', 'x']).sort().join() === 'john,smith' && RA.wordsIn('About SMITH.', ['smith']) && !RA.wordsIn('Smithers', ['smith']), 'app: removed words are whole runs of 3+ letters, matched as whole words');
}

console.log(failures ? `${failures} FAILED, ${passed} passed` : `all passed (${passed})`);
process.exit(failures ? 1 : 0);

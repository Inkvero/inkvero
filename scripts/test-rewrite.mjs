// Standalone check of packages/pdf-editor/src/rewrite.ts + src/pdftext.ts in Node, against real-world PDFs:
//   node scripts/test-rewrite.mjs [outDir]
// Loads the real packages/pdf-editor/src/*.ts modules (Node type stripping) the same way scripts/test-export.mjs does, runs
// rewriteAll() on each fixture and checks the result with Poppler (pdftotext / pdffonts / pdftoppm), pdf.js and
// pdf-lib. Fixtures that are generated (pdf-lib, headless Chrome, cupsfilter) and all outputs go to outDir.
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { bashDoc, needs, skipScript } from './lib/tools.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.resolve(process.argv[2] ?? path.join(root, 'node_modules/.tmp/test-rewrite'));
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
    // host.ts holds the asset folders a page would serve; point pdf.js at its files on disk instead.
    if (url.endsWith('/src/host.ts')) {
      const src = String(r.source).replace('resolveAssets();', `resolveAssets(${JSON.stringify({ pdfjs: assets, pdfjsWorker: legacyWorker })});`);
      return { ...r, source: src };
    }
    return r;
  },
});
// replace.ts (cover-mode finder, used for the skip floor) measures text on a canvas; widths are irrelevant here.
globalThis.document = { createElement: () => ({ getContext: () => ({ measureText: () => ({ width: 0 }), font: '' }) }) };

const { PDFDocument, StandardFonts, degrees, rgb, PDFName, PDFNumber, PDFString, PDFDict, PDFRef, PDFRawStream, decodePDFRawStream, pushGraphicsState, popGraphicsState, PDFOperator,
  PDFTextField, PDFCheckBox, PDFDropdown, PDFOptionList, PDFRadioGroup } = await import('pdf-lib');
const pdf = await import('../packages/pdf-editor/src/pdf.ts');
const store = await import('../packages/pdf-editor/src/store.ts');
const { rewriteAll } = await import('../packages/pdf-editor/src/rewrite.ts');
const { buildPdf } = await import('../packages/pdf-editor/src/export.ts');
const { analyzePage, scanFonts } = await import('../packages/pdf-editor/src/pdftext.ts');
// every case is checked with Poppler's reading of the rewritten file
skipScript('rewrite checks', { tools: ['pdftotext', 'pdffonts', 'pdftoppm'] });
const pdfjs = await import(legacy);

let failures = 0;
const ok = (cond, msg, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}${extra ? '  ' + extra : ''}`); if (!cond) failures++; };
const sh = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 28 });
const esc = (q) => q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const reOf = (q, o = {}) => new RegExp(o.wholeWord ? `(?<![\\p{L}\\p{N}_])${esc(q)}(?![\\p{L}\\p{N}_])` : esc(q), o.matchCase === false ? 'giu' : 'gu');
const count = (text, q, o) => (q ? [...text.matchAll(reOf(q, o))].length : 0);
const text = (file, page) => sh('pdftotext', [...(page ? ['-f', String(page), '-l', String(page)] : []), file, '-']);
const fonts = (file) => sh('pdffonts', [file]).split('\n').slice(2).filter(Boolean).map((l) => l.replace(/\s+/g, ' ').trim()).sort();

// ---- fixtures ------------------------------------------------------------------------------------------------
async function pdfLibFixture() {
  const d = await PDFDocument.create();
  const hv = await d.embedFont(StandardFonts.Helvetica);
  const tr = await d.embedFont(StandardFonts.TimesRoman);
  const op = (...xs) => PDFOperator.of(xs[xs.length - 1], xs.slice(0, -1).map((x) => (typeof x === 'number' ? String(x) : x)));
  const H = (s) => hv.encodeText(s), T = (s) => tr.encodeText(s);
  const p1 = d.addPage([612, 792]);
  // drawText: one Tj per line
  p1.drawText('Bash is the GNU shell. Zebra Shell quiz.', { x: 50, y: 740, size: 14, font: hv });
  p1.drawText('Every Bash user loves Bash scripts.', { x: 50, y: 715, size: 12, font: tr, color: rgb(0.7, 0.1, 0.1) });
  const fH = p1.node.newFontDictionary(hv.name, hv.ref), fT = p1.node.newFontDictionary(tr.name, tr.ref);
  // Several words of one line placed with separate Td / Tm, and a TJ with kerning numbers.
  p1.pushOperators(
    op('BT'), op('/' + fH.decodeText(), 12, 'Tf'), op(1, 0, 0, 1, 50, 680, 'Tm'),
    op(H('Words:'), 'Tj'), op(42, 0, 'Td'), op(H('Bash'), 'Tj'), op(32, 0, 'Td'), op(H('then'), 'Tj'),
    op(1, 0, 0, 1, 155, 680, 'Tm'), op(H('more'), 'Tj'), op(35, 0, 'Td'), op(H('text'), 'Tj'), op('ET'),
    op('BT'), op('/' + fT.decodeText(), 12, 'Tf'), op(1, 0, 0, 1, 50, 655, 'Tm'),
    op(`[${T('Ba')} -20 ${T('sh')} 0 ${T(' and')} -250 ${T('Bash')} 120 ${T('!')} -500 ${T('tail end')}]`, 'TJ'), op('ET'),
    // A match spanning a carried boundary (Tj Tj) and a positioned one (Tj Td Tj) on one line.
    op('BT'), op('/' + fH.decodeText(), 12, 'Tf'), op(1, 0, 0, 1, 50, 630, 'Tm'),
    op(H('Carried Ba'), 'Tj'), op(H('sh here'), 'Tj'), op(H(' and B'), 'Tj'), op(hv.widthOfTextAtSize('Carried Bash here and B', 12), 0, 'Td'), op(H('ash split.'), 'Tj'), op('ET'),
  );
  // Rotated page.
  const p2 = d.addPage([612, 792]);
  p2.setRotation(degrees(90));
  p2.drawText('Rotated page: Bash runs here, Bash ends.', { x: 60, y: 300, size: 16, font: hv });
  p2.drawText('Turned text: Bash sideways.', { x: 300, y: 200, size: 12, font: hv, rotate: degrees(30) });
  // A match inside a form XObject.
  const p3 = d.addPage([612, 792]);
  p3.drawText('Page three Bash outside the form.', { x: 50, y: 700, size: 12, font: hv });
  const form = d.context.formXObject([op('BT'), op('/FH', 12, 'Tf'), op(1, 0, 0, 1, 0, 0, 'Tm'), op(H('Bash in a form'), 'Tj'), op('ET')],
    { BBox: [0, 0, 300, 50], Resources: { Font: { FH: hv.ref } } });
  const fref = d.context.register(form);
  const xname = p3.node.newXObject('Fm', fref);
  p3.pushOperators(pushGraphicsState(), op(1, 0, 0, 1, 50, 600, 'cm'), op('/' + xname.decodeText(), 'Do'), popGraphicsState());
  // Raw content: an inline image whose data contains "EI", parentheses and "BT"; escaped and octal strings;
  // the ' and " operators; and the page content split over two streams (one Flate, one plain) mid text object.
  const p4 = d.addPage([612, 792]);
  const f4 = p4.node.newFontDictionary(hv.name, hv.ref).decodeText();
  const te = (x) => new TextEncoder().encode(x);
  const img = Uint8Array.from({ length: 16 }, (_, i) => [0x45, 0x49, 0x28, 0x29, 0x0a, 0x42, 0x54][i % 7]);
  const c1 = new Uint8Array([...te('q 40 0 0 40 50 700 cm BI /W 4 /H 4 /BPC 8 /CS /G ID '), ...img,
    ...te(` EI Q\nBT /${f4} 12 Tf 14 TL 50 650 Td (Inline image above; Bash \\(escaped\\) \\102ash x) Tj T* (Next line) Tj\n`)]);
  const c2 = te(`(Bash via quote) ' 2 1 (Bash via dquote then tail) " [(B) 10 (a\\163h) -300 (end)] TJ ET`);
  p4.node.set(PDFName.of('Contents'), d.context.obj([d.context.register(d.context.flateStream(c1)), d.context.register(d.context.stream(c2))]));
  return d.save();
}

/** Form XObject fixtures: one form painted twice on a page; a header form shared by pages 2 and 3; a nested
 *  form (outer has its own /Resources, inner has none and inherits them); a form without Tf painted after
 *  two different fonts (comes out differently, must be left alone). */
async function formsFixture() {
  const d = await PDFDocument.create();
  const hv = await d.embedFont(StandardFonts.Helvetica);
  const tr = await d.embedFont(StandardFonts.TimesRoman);
  const ctx = d.context;
  const H = (x) => hv.encodeText(x).toString(), T = (x) => tr.encodeText(x).toString();
  const form = (content, res, extra = {}) => ctx.register(ctx.flateStream(new TextEncoder().encode(content), {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 500, 60], ...(res ? { Resources: res } : {}), ...extra }));
  const raw = (page, content, res) => {
    for (const [k, v] of Object.entries(res.Font ?? {})) page.node.setFontDictionary(PDFName.of(k), v);
    for (const [k, v] of Object.entries(res.XObject ?? {})) page.node.setXObject(PDFName.of(k), v);
    page.node.set(PDFName.of('Contents'), ctx.register(ctx.flateStream(new TextEncoder().encode(content))));
  };
  const zed = `BT /FH 10 Tf 1 0 0 1 400 30 Tm ${H('Zebra')} Tj ET`; // makes "Z" available in Helvetica
  // Page 1: form A painted twice.
  const A = form(`BT /FH 14 Tf 1 0 0 1 0 10 Tm ${H('Twice: Bash in A, then more.')} Tj ET`, { Font: { FH: hv.ref } });
  raw(d.addPage([612, 792]), `${zed} q 1 0 0 1 50 700 cm /A Do Q q 1 0 0 1 50 600 cm /A Do Q`, { Font: { FH: hv.ref }, XObject: { A } });
  // Pages 2, 3: shared header form S plus body text.
  const S = form(`BT /FH 12 Tf 1 0 0 1 0 10 Tm ${H('Header: Bash Corp letterhead')} Tj ET`, { Font: { FH: hv.ref } });
  for (const n of [2, 3]) raw(d.addPage([612, 792]), `q 1 0 0 1 50 740 cm /S Do Q BT /FH 12 Tf 1 0 0 1 50 600 Tm ${H(`Body ${n}: Bash text here.`)} Tj ET`, { Font: { FH: hv.ref }, XObject: { S } });
  // Page 4: nested. Inner form N2 has no /Resources: its /FH and /FT come from N1's resources.
  const N2 = form(`BT /FT 12 Tf 1 0 0 1 0 0 Tm ${T('inner sh')} Tj /FH 12 Tf ${H(' Bash nested deep')} Tj ET`, null);
  const N1 = form(`BT /FH 12 Tf 1 0 0 1 0 30 Tm ${H('Outer: Bash outer text')} Tj ET q 1 0 0 1 0 0 cm /N2 Do Q`,
    { Font: { FH: hv.ref, FT: tr.ref }, XObject: { N2 } }, { Matrix: [1, 0, 0, 1, 10, 5] });
  raw(d.addPage([612, 792]), `q 1 0 0 1 40 600 cm /N1 Do Q`, { XObject: { N1 } });
  // Page 5: form V has no Tf: painted once in Helvetica (Z is code 90), once in a Times whose /Differences put Z
  // at code 200 (both draw every WinAnsi letter: non-embedded standard fonts), so "Zsh" needs different bytes.
  const V = form(`BT 1 0 0 1 0 10 Tm (Varies: Bash) Tj ET`, { Font: {} });
  const T5 = ctx.register(ctx.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Times-Roman',
    Encoding: { Type: 'Encoding', BaseEncoding: 'WinAnsiEncoding', Differences: [90, 'Euro', 200, 'Z'] } }));
  raw(d.addPage([612, 792]), `BT /FH 12 Tf ET q 1 0 0 1 50 700 cm /V Do Q BT /FT 12 Tf ET q 1 0 0 1 50 600 cm /V Do Q`, { Font: { FH: hv.ref, FT: T5 }, XObject: { V } });
  return d.save();
}

/** AcroForm fixture: real fillable fields (text, checkbox, dropdown, radio, multiline) with values saved in
 *  the file, some of them containing the query text, on two pages; body text around them. */
async function acroFixture() {
  const d = await PDFDocument.create();
  const hv = await d.embedFont(StandardFonts.Helvetica);
  const form = d.getForm();
  const p1 = d.addPage([612, 792]), p2 = d.addPage([612, 792]);
  p1.drawText('Zebra Bash application form', { x: 50, y: 740, size: 16, font: hv });
  p1.drawText('Name:', { x: 50, y: 700, size: 12, font: hv });
  p1.drawText('Favourite shell (Bash or other):', { x: 50, y: 660, size: 12, font: hv });
  p1.drawText('Agree to the Bash terms:', { x: 50, y: 620, size: 12, font: hv });
  p1.drawText('Notes:', { x: 50, y: 540, size: 12, font: hv });
  p2.drawText('Page two: Bash again, next to a field.', { x: 50, y: 740, size: 12, font: hv });
  const name = form.createTextField('name'); name.setText('Bash user'); name.addToPage(p1, { x: 250, y: 694, width: 200, height: 20 });
  const shell = form.createDropdown('shell'); shell.addOptions(['Bash', 'Zsh', 'Fish']); shell.select('Bash'); shell.addToPage(p1, { x: 250, y: 654, width: 120, height: 20 });
  const agree = form.createCheckBox('agree'); agree.addToPage(p1, { x: 250, y: 616, width: 14, height: 14 }); agree.check();
  const os = form.createRadioGroup('os');
  os.addOptionToPage('mac', p1, { x: 250, y: 580, width: 14, height: 14 });
  os.addOptionToPage('linux', p1, { x: 280, y: 580, width: 14, height: 14 });
  os.select('linux');
  const notes = form.createTextField('notes'); notes.enableMultiline(); notes.addToPage(p1, { x: 250, y: 480, width: 250, height: 70 });
  const p2f = form.createTextField('p2field'); p2f.setText('Second page Bash value'); p2f.addToPage(p2, { x: 50, y: 700, width: 250, height: 20 });
  return d.save();
}

/** Type 3 fixture: a Type 3 font (filled-box glyphs named by a standard /Differences encoding, so pdf.js and
 *  Poppler read real letters) next to Helvetica, alone on a line, inside a Helvetica line, and with a match
 *  that starts in Helvetica and ends in the Type 3 font. */
async function type3Fixture() {
  const d = await PDFDocument.create();
  const hv = await d.embedFont(StandardFonts.Helvetica);
  const ctx = d.context;
  const glyphs = { space: [32, 250], B: [66, 620], a: [97, 520], h: [104, 540], s: [115, 480] };
  const procs = {}, widths = Array(115 - 32 + 1).fill(0), diffs = [];
  for (const [n, [code, w]] of Object.entries(glyphs)) {
    procs[n] = ctx.register(ctx.stream(n === 'space' ? `${w} 0 d0` : `${w} 0 40 0 ${w - 40} 700 d1 40 0 ${w - 80} 700 re f`));
    widths[code - 32] = w; diffs.push(code, PDFName.of(n));
  }
  const t3 = ctx.register(ctx.obj({
    Type: 'Font', Subtype: 'Type3', FontBBox: [0, 0, 1000, 1000], FontMatrix: [0.001, 0, 0, 0.001, 0, 0],
    CharProcs: procs, Encoding: { Type: 'Encoding', Differences: diffs }, FirstChar: 32, LastChar: 115, Widths: widths, Resources: {},
  }));
  const page = d.addPage([612, 792]);
  const fH = page.node.newFontDictionary(hv.name, hv.ref).decodeText();
  const f3 = page.node.newFontDictionary('T3', t3).decodeText();
  const H = (x) => hv.encodeText(x).toString();
  const T = (x) => `(${x})`;
  page.node.set(PDFName.of('Contents'), ctx.register(ctx.flateStream(new TextEncoder().encode([
    `BT /${fH} 14 Tf 1 0 0 1 50 700 Tm ${H('Zebra Bash in Helvetica.')} Tj ET`,
    `BT /${f3} 14 Tf 1 0 0 1 50 650 Tm ${T('Bash Bash')} Tj ET`,
    `BT /${fH} 14 Tf 1 0 0 1 50 600 Tm ${H('Before ')} Tj /${f3} 14 Tf ${T('Bash')} Tj /${fH} 14 Tf ${H(' after Bash')} Tj ET`,
    `BT /${fH} 14 Tf 1 0 0 1 50 550 Tm ${H('Spans Ba')} Tj /${f3} 14 Tf ${T('sh')} Tj /${fH} 14 Tf ${H(' fonts')} Tj ET`,
    `BT /${fH} 14 Tf 1 0 0 1 50 500 Tm ${H('Bash first, then ')} Tj /${f3} 14 Tf ${T('Bash')} Tj /${fH} 14 Tf ${H(' last')} Tj ET`,
  ].join('\n')))));
  return d.save();
}

/** Vertical text fixture: page 1 has a Type0 font with Identity-V (WMode 1; not embedded, ToUnicode maps
 *  CID = Unicode) beside ordinary Helvetica text; page 2 is horizontal Helvetica only; page 3 has horizontal
 *  page text and paints a form XObject whose text is vertical. */
async function verticalFixture() {
  const d = await PDFDocument.create();
  const hv = await d.embedFont(StandardFonts.Helvetica);
  const ctx = d.context;
  const cmap = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def
/CMapName /Adobe-Identity-UCS def /CMapType 2 def 1 begincodespacerange <0000> <FFFF> endcodespacerange
1 beginbfrange <0020> <007E> <0020> endbfrange endcmap CMapName currentdict /CMap defineresource pop end end`;
  const desc = ctx.obj({ Type: 'FontDescriptor', FontName: 'Helvetica', Flags: 32, FontBBox: [-166, -225, 1000, 931], ItalicAngle: 0, Ascent: 718, Descent: -207, CapHeight: 718, StemV: 88 });
  const cid = ctx.obj({ Type: 'Font', Subtype: 'CIDFontType2', BaseFont: 'Helvetica', CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of('Identity'), Supplement: 0 },
    FontDescriptor: ctx.register(desc), DW: 1000, CIDToGIDMap: 'Identity' });
  const v = ctx.register(ctx.obj({ Type: 'Font', Subtype: 'Type0', BaseFont: 'Helvetica', Encoding: 'Identity-V', DescendantFonts: [ctx.register(cid)],
    ToUnicode: ctx.register(ctx.flateStream(new TextEncoder().encode(cmap))) }));
  const u16 = (x) => '<' + [...x].map((c) => c.charCodeAt(0).toString(16).padStart(4, '0')).join('') + '>';
  const p1 = d.addPage([612, 792]);
  const fH = p1.node.newFontDictionary(hv.name, hv.ref).decodeText();
  const fV = p1.node.newFontDictionary('FV', v).decodeText();
  p1.node.set(PDFName.of('Contents'), ctx.register(ctx.flateStream(new TextEncoder().encode([
    `BT /${fH} 14 Tf 1 0 0 1 50 700 Tm ${hv.encodeText('Zebra Bash horizontal').toString()} Tj ET`,
    `BT /${fV} 14 Tf 1 0 0 1 400 700 Tm ${u16('Bash')} Tj ET`,
  ].join('\n')))));
  const p2 = d.addPage([612, 792]);
  p2.drawText('Page two: Zebra Bash horizontal only.', { x: 50, y: 700, size: 14, font: hv });
  const p3 = d.addPage([612, 792]);
  const fx = ctx.register(ctx.flateStream(new TextEncoder().encode(`BT /FV 14 Tf 1 0 0 1 0 0 Tm ${u16('Bash')} Tj ET`),
    { Type: 'XObject', Subtype: 'Form', BBox: [-20, -100, 20, 20], Resources: { Font: { FV: v } } }));
  p3.drawText('Page three: Zebra Bash outside the form.', { x: 50, y: 700, size: 14, font: hv });
  const xn = p3.node.newXObject('VF', fx).decodeText();
  p3.pushOperators(pushGraphicsState(), PDFOperator.of('cm', ['1', '0', '0', '1', '400', '650'].map((n) => PDFNumber.of(Number(n)))), PDFOperator.of('Do', [PDFName.of(xn)]), popGraphicsState());
  return d.save();
}

// ---- helpers -----------------------------------------------------------------------------------------------------
async function load(bytes, name) {
  const src = await pdf.addSource(new Uint8Array(bytes), name);
  const pages = pdf.sources[src].pages.map((_, i) => ({ id: `${name}#${i}`, src, index: i, rot: 0, crop: null }));
  return { src, pages };
}
async function validation(src) {
  const lib = await PDFDocument.load(pdf.sources[src].bytes);
  const n = pdf.sources[src].pdf.numPages, bad = [];
  for (let i = 0; i < n; i++) { const a = await analyzePage(lib, src, i); if (!a.ok) bad.push(`p${i + 1}: ${a.reason}`); }
  return { n, ok: n - bad.length, bad };
}
function wordsFile(t, f) { writeFileSync(f, t.split(/\s+/).filter(Boolean).join('\n') + '\n'); return f; }
function diffCount(a, b) {
  try { sh('diff', [a, b]); return 0; } catch (e) { return String(e.stdout).split('\n').filter((l) => /^[<>]/.test(l)).length; }
}
const png = (file, page, tag) => {
  const base = path.join(OUT, tag);
  sh('pdftoppm', ['-f', String(page), '-l', String(page), '-r', '110', '-png', '-singlefile', file, base]);
  return base + '.png';
};

const table = [];
// ONLY=label1,label2 runs just those fixtures (labels as passed to run()).
const ONLY = process.env.ONLY?.split(',');
const want = (label) => !ONLY || ONLY.includes(label);
async function run(label, inFile, inBytes, cases, renderPage) {
  if (!want(label)) return;
  console.log(`\n=== ${label} (${inFile}) ===`);
  const { src, pages } = await load(inBytes, path.basename(inFile));
  const v = await validation(src);
  console.log(`lockstep validation: ${v.ok}/${v.n} pages`);
  for (const b of v.bad.slice(0, 8)) console.log('   not editable: ' + b);
  const fm = await scanFonts(src);
  console.log(`fonts: ${[...fm.values()].map((f) => `${f.name}[${f.glyphs.size}]`).slice(0, 10).join(', ')}${fm.size > 10 ? ` … (${fm.size})` : ''}`);
  const inText = text(inFile);
  const inFonts = fonts(inFile);
  for (const c of cases) {
    const o = { matchCase: true, ...c.o };
    store.resetDoc({ pages: pages.map((p) => ({ ...p })), objs: [], forms: { [`${src}:field`]: 'kept', ...c.forms?.(src) } }, label);
    if (c.page !== undefined) o.page = pages[c.page].id;
    const t0 = Date.now();
    const res = await rewriteAll(c.q, c.r, o);
    const ms = Date.now() - t0;
    const newSrc = store.getState().doc.pages[0].src;
    const tag = `${label}-${c.q}-${c.r || 'EMPTY'}`.replace(/[^\w.-]+/g, '_');
    const outFile = path.join(OUT, tag + '.pdf');
    writeFileSync(outFile, pdf.sources[newSrc].bytes);
    const scopeText = c.page !== undefined ? text(inFile, c.page + 1) : inText;
    const outText = text(outFile), outScope = c.page !== undefined ? text(outFile, c.page + 1) : outText;
    const popIn = count(scopeText, c.q, o);
    const oldLeft = count(outScope, c.q, o);
    const newIn = count(scopeText, c.r, o), newOut = count(outScope, c.r, o);
    const sameFonts = JSON.stringify(fonts(outFile)) === JSON.stringify(inFonts);
    let reopen = true;
    try { await PDFDocument.load(pdf.sources[newSrc].bytes); const d = await pdfjs.getDocument({ data: pdf.sources[newSrc].bytes.slice() }).promise; for (let i = 1; i <= d.numPages; i++) await (await d.getPage(i)).getTextContent(); } catch (e) { reopen = false; console.log('   reopen error', e); }
    // Surrounding text: words of (input with matches replaced) vs words of the output.
    const expected = c.r.includes(c.q) ? null : scopeText.replace(reOf(c.q, o), c.r);
    const dw = expected === null ? NaN : diffCount(wordsFile(expected, path.join(OUT, tag + '.exp.txt')), wordsFile(outScope, path.join(OUT, tag + '.out.txt')));
    const row = { file: label, q: c.q, r: c.r, page: c.page, poppler: popIn, replaced: res.replaced, skipped: res.skipped, oldLeft, newOut: newOut - newIn, sameFonts, reopen, wordDiff: dw, ms };
    table.push(row);
    console.log(`"${c.q}" -> "${c.r}"${c.page !== undefined ? ` (page ${c.page + 1} only)` : ''}: poppler ${popIn}, replaced ${res.replaced}, skipped ${res.skipped}${res.reason ? ` — ${res.reason}` : ''}  [${ms} ms]`);
    console.log(`   output: old ${oldLeft} left, new +${newOut - newIn}, same fonts ${sameFonts}, reopens ${reopen}, word diffs vs expected ${dw}`);
    ok(res.replaced + res.skipped >= popIn || c.allowFewer, `${label} "${c.q}": replaced+skipped covers Poppler's count`, `${res.replaced}+${res.skipped} vs ${popIn}`);
    ok(oldLeft === (c.r.includes(c.q) ? oldLeft : res.skipped) || c.allowFewer, `${label} "${c.q}"→"${c.r}": old text left only where skipped`, `${oldLeft} left, ${res.skipped} skipped`);
    if (c.r && !c.r.includes(' ')) ok(newOut - newIn === res.replaced - (c.unreadable ?? 0), `${label} "${c.r}" appears once per replacement`, `${newOut - newIn} vs ${res.replaced}`);
    ok(sameFonts, `${label}: same font objects as the input`);
    ok(reopen, `${label}: output re-opens in pdf.js and pdf-lib`);
    const growth = pdf.sources[newSrc].bytes.length / inBytes.length;
    ok(growth <= 1.1, `${label}: output no more than 10% above the input size`, `${inBytes.length} -> ${pdf.sources[newSrc].bytes.length} (${(growth * 100).toFixed(0)}%)`);
    if (c.expectSkip !== undefined) ok(res.skipped === c.expectSkip, `${label} "${c.q}"→"${c.r}": skipped ${c.expectSkip}`, `got ${res.skipped}`);
    if (c.expectReplaced !== undefined) ok(res.replaced === c.expectReplaced, `${label} "${c.q}"→"${c.r}": replaced ${c.expectReplaced}`, `got ${res.replaced}`);
    if (c.expectReason) ok(c.expectReason.test(res.reason ?? ''), `${label} "${c.q}"→"${c.r}": reason ${c.expectReason}`, res.reason ?? '(none)');
    // Document state: every page repointed in one undo step, form values carried over.
    const st = store.getState().doc;
    if (res.replaced) {
      ok(newSrc !== src && st.pages.every((p) => p.src === newSrc) && st.pages.every((p, i) => p.index === i), `${label}: all pages repointed to the new source`);
      ok(st.forms[`${newSrc}:field`] === 'kept', `${label}: form values copied to the new source`);
      const v2 = await validation(newSrc);
      ok(v2.n - v2.ok === (c.invalidPages ?? 0), `${label}: output passes lockstep validation on every page${c.invalidPages ? ` but the ${c.invalidPages} expected` : ''}`, `${v2.ok}/${v2.n}`);
      if (!c.r.includes(c.q)) {
        const again = await rewriteAll(c.q, c.r, o);
        ok(again.replaced === 0 && again.skipped === res.skipped, `${label}: running again on the output finds only the skipped matches`, `replaced ${again.replaced}, skipped ${again.skipped}`);
        if (again.replaced) store.undo();
      }
      store.undo();
      ok(store.getState().doc.pages.every((p) => p.src === src), `${label}: one undo restores the original source`);
    }
    if (c.check) await c.check({ outFile, src, newSrc, res, scopeText, outText, inFile });
    if (c.render) for (const pg of [c.render].flat()) { console.log(`   rendered: ${png(inFile, pg, tag + `-p${pg}-before`)}  ${png(outFile, pg, tag + `-p${pg}-after`)}`); }
  }
  void renderPage;
}

// ---- runs ---------------------------------------------------------------------------------------------------------
const fixtures = path.join(OUT, 'pdflib.pdf');
writeFileSync(fixtures, await pdfLibFixture());

if (needs(`real-world file pdflib`, { files: [fixtures] })) await run('pdflib', fixtures, readFileSync(fixtures), [
  // The 30°-rotated "Bash" on page 2 is replaced, but pdftotext cannot read rotated text (it is not in Poppler's count).
  { q: 'Bash', r: 'Zsh', render: [1, 2, 3, 4], unreadable: 1 },
  { q: 'Bash', r: 'Zebra Shell', render: [1, 4], unreadable: 1 },
  { q: 'Bash', r: '' },
  { q: 'Bash', r: 'Bourne', unreadable: 1 },
  { q: 'Bash', r: 'Ksh', page: 0, expectSkip: 0 }, // K never drawn, but non-embedded Helvetica can draw it
]);

const formsFile = path.join(OUT, 'forms.pdf');
writeFileSync(formsFile, await formsFixture());
const pageText = (f, p) => text(f, p).replace(/\s+/g, ' ').trim();
const xoRef = async (bytes, page, name) => {
  const d = await PDFDocument.load(bytes);
  return d.getPages()[page].node.Resources().lookup(PDFName.of('XObject')).get(PDFName.of(name))?.toString();
};
if (needs(`real-world file forms`, { files: [formsFile] })) await run('forms', formsFile, readFileSync(formsFile), [
  { q: 'Bash', r: 'Zsh', render: [1, 2, 4, 5], check: async ({ outFile, newSrc }) => {
    for (let p = 1; p <= 5; p++) console.log(`   p${p}: ${pageText(outFile, p)}`);
    const b = pdf.sources[newSrc].bytes, a = readFileSync(formsFile);
    const [s2, s3, s2in] = [await xoRef(b, 1, 'S'), await xoRef(b, 2, 'S'), await xoRef(a, 1, 'S')];
    ok(s2 === s3 && s2 !== s2in, 'shared header form: one edited copy, used by both pages in scope', `${s2} ${s3} (was ${s2in})`);
    ok(pageText(outFile, 1).split('Zsh in A').length === 3, 'form painted twice on one page: both paintings changed');
    ok(/Zsh outer/.test(pageText(outFile, 4)) && /Zsh nested deep/.test(pageText(outFile, 4)), 'nested form: outer and inner (inherited resources) changed');
    ok(pageText(outFile, 5).split('Bash').length === 3, 'form that comes out differently in two places is left alone');
  } },
  { q: 'Bash', r: 'Zsh', page: 1, check: async ({ outFile, inFile, newSrc }) => {
    ok(pageText(outFile, 3) === pageText(inFile, 3), 'current-page scope: page 3 (shares the header form) unchanged', pageText(outFile, 3));
    ok(/Header: Zsh Corp/.test(pageText(outFile, 2)), 'current-page scope: page 2 header changed', pageText(outFile, 2));
    const b = pdf.sources[newSrc].bytes, a = readFileSync(formsFile);
    ok(await xoRef(b, 2, 'S') === await xoRef(a, 2, 'S'), 'page 3 still paints the original header form object');
  } },
  { q: 'Bash', r: '' },
]);

const article = bashDoc('article.pdf');
if (needs(`real-world file article`, { files: [article] })) await run('article', article, readFileSync(article), [
  { q: 'Bash', r: 'Zsh', render: 1 },
  { q: 'Bash', r: 'Bourne-Again', render: 1 },
  { q: 'Bash', r: 'Zsh Shell' },
  { q: 'Bash', r: '' },
  { q: 'Bash', r: 'Bäsh' },
]);

const bashref = bashDoc('bashref.pdf');
if (needs(`real-world file bashref`, { files: [bashref] })) await run('bashref', bashref, readFileSync(bashref), [
  { q: 'Bash', r: 'Zsh', render: [1, 9] },
  { q: 'Readline', r: 'Editline', render: 9, check: async () => {
    // Two rewrites in a row (the case itself was undone): the file must not keep growing (it once went
    // 527 KB -> 842 KB).
    const size = () => pdf.sources[store.getState().doc.pages[0].src].bytes.length;
    const a = await rewriteAll('Readline', 'Editline', { matchCase: true }), first = size();
    const b = await rewriteAll('Bash', 'Zsh', { matchCase: true }), second = size();
    const input = readFileSync(bashref).length;
    ok(a.replaced > 0 && b.replaced > 0 && second <= first * 1.05 && second <= input * 1.1, 'bashref: two successive rewrites stay about the input size', `${input} -> ${first} -> ${second}`);
    if (b.replaced) store.undo();
    if (a.replaced) store.undo();
  } },
  { q: 'Bash', r: 'Zsh Shell' },
  { q: 'Bash', r: '' },
  { q: 'Readline', r: 'Readline™' },
]);

for (const [label, f] of [['chrome', 'chrome.pdf'], ['cups', 'cups.pdf'], ['typst', 'typst.pdf']]) {
  const file = path.join(OUT, f);
  if (!existsSync(file)) { console.log(`SKIP  ${label} (missing: ${file})`); continue; }
  if (needs(`real-world file ${label}`, { files: [file] })) await run(label, file, readFileSync(file), [
    { q: 'Bash', r: 'Zsh', render: 1 },
    { q: 'Bash', r: 'Zebra Shell', render: 1 },
    { q: 'Bash', r: '' },
    { q: 'Bash', r: 'Bq' },
  ]);
}

// More producers already on disk (Ghostscript 6.01 Type 1, Quartz TrueType).
const fontsCheck = async ({ inFile, outFile }) => {
  console.log('   pdffonts input:\n      ' + fonts(inFile).join('\n      '));
  console.log('   pdffonts output:\n      ' + fonts(outFile).join('\n      '));
};
for (const [label, file] of [['bash.pdf', bashDoc('bash.pdf')], ['builtins', bashDoc('builtins.pdf')], ['rose94', bashDoc('rose94.pdf')]]) {
  if (needs(`real-world file ${label}`, { files: [file] })) await run(label, file, readFileSync(file), [{ q: 'Bash', r: 'Zsh', render: 2, check: label === 'builtins' ? fontsCheck : undefined }, { q: 'Bash', r: '' }, { q: 'shell', r: 'Shell' },
    ...(label === 'builtins' ? [{ q: 'Bash', r: 'Bourne', render: [1, 2] }] : [])]);
}
for (const [label, file] of [['rbash', bashDoc('rbash.pdf')], ['bashbug', bashDoc('bashbug.pdf')]]) {
  if (needs(`real-world file ${label}`, { files: [file] })) await run(label, file, readFileSync(file), [{ q: 'bash', r: 'zsh', render: 1 }, { q: 'shell', r: '' }]);
}

// ---- AcroForm, Type 3, vertical text ------------------------------------------------------------------------------
/** Everything a viewer needs to show the form as saved: field values (pdf.js), and per widget its /AS and the
 *  decoded bytes of its normal appearance stream(s) (pdf-lib), plus the AcroForm's /DA /DR /NeedAppearances. */
async function formState(bytes) {
  const d = await pdfjs.getDocument({ data: new Uint8Array(bytes) }).promise;
  const values = {}; // what the app's form widgets start from: pdf.js widget annotations (PageView)
  for (let i = 1; i <= d.numPages; i++) {
    for (const an of await (await d.getPage(i)).getAnnotations()) {
      if (an.subtype === 'Widget') (values[an.fieldName] ??= []).push(JSON.stringify([an.fieldValue ?? null, an.exportValue ?? null, an.buttonValue ?? null]));
    }
  }
  const lib = await PDFDocument.load(bytes);
  const form = lib.getForm();
  const af = form.acroForm.dict;
  const str = (o) => (o ? String(o) : '');
  const streamText = (s) => s ? Buffer.from(s instanceof PDFRawStream ? decodePDFRawStream(s).decode() : s.getContents()).toString('latin1') : '';
  const widgets = {};
  for (const f of form.getFields()) {
    widgets[f.getName()] = f.acroField.getWidgets().map((w) => {
      const n = w.getAppearances()?.normal;
      const ap = n instanceof PDFDict && !(n instanceof PDFRawStream) ? n.keys().map((k) => k.asString() + ':' + streamText(n.lookup(k))).sort().join('|') : streamText(n);
      return `${str(w.getAppearanceState())} ${ap}`;
    });
  }
  return { values, widgets, fields: form.getFields().length, da: str(af.get(PDFName.of('DA'))), dr: str(af.get(PDFName.of('DR'))), na: str(af.get(PDFName.of('NeedAppearances'))), lib };
}
/** Page text as find sees it (pdf.js text content: page content only, no annotation appearances). */
const pjText = async (bytes) => {
  const d = await pdfjs.getDocument({ data: new Uint8Array(bytes) }).promise;
  let t = '';
  for (let i = 1; i <= d.numPages; i++) t += (await (await d.getPage(i)).getTextContent()).items.map((it) => it.str + (it.hasEOL ? '\n' : '')).join('') + '\n';
  return t;
};
const fieldValue = (f) => f instanceof PDFTextField ? f.getText() ?? '' : f instanceof PDFCheckBox ? f.isChecked() : f instanceof PDFDropdown || f instanceof PDFOptionList ? f.getSelected().join(',') : f instanceof PDFRadioGroup ? f.getSelected() ?? '' : '?';
const libValues = (lib) => Object.fromEntries(lib.getForm().getFields().map((f) => [f.getName(), fieldValue(f)]));

/** Rewrite keeps every field value and appearance byte for byte; export afterwards applies the user's edits
 *  (carried over to the new source key) and keeps every other value. `edits(src)` = the user's form edits. */
const acroCheck = (label, q, r, edits, expectText) => async ({ src, newSrc, inFile, res: res0 }) => {
  const a = await formState(readFileSync(inFile)), b = await formState(pdf.sources[newSrc].bytes);
  console.log(`   fields: ${a.fields}, values: ${JSON.stringify(a.values).slice(0, 300)}`);
  const left = count(await pjText(pdf.sources[newSrc].bytes), q, { matchCase: true });
  ok(left === res0.skipped, `${label}: page text (pdf.js, no annotations) has the query only where skipped`, `${left} left, ${res0.skipped} skipped`);
  ok(a.fields > 0 && b.fields === a.fields, `${label}: same number of fields after rewrite`, `${b.fields} vs ${a.fields}`);
  ok(JSON.stringify(b.values) === JSON.stringify(a.values), `${label}: field values (pdf.js) unchanged by rewrite`);
  const changed = Object.keys(a.widgets).filter((k) => JSON.stringify(a.widgets[k]) !== JSON.stringify(b.widgets[k]));
  ok(!changed.length, `${label}: widget appearance streams and states unchanged by rewrite`, changed.join(', '));
  ok(a.da === b.da && a.dr === b.dr && a.na === b.na, `${label}: AcroForm /DA /DR /NeedAppearances unchanged`, `NeedAppearances ${b.na || '(absent)'}`);
  // Now as the app does it: user edits made before the rewrite, rewrite, then export.
  store.resetDoc({ pages: pdf.sources[src].pages.map((_, i) => ({ id: `acro#${i}`, src, index: i, rot: 0, crop: null })), objs: [], forms: edits(src) }, 'acro');
  const res = await rewriteAll(q, r, { matchCase: true });
  const doc = store.getState().doc, s2 = doc.pages[0].src;
  ok(res.replaced > 0 && s2 !== src && Object.entries(edits(src)).every(([k, v]) => doc.forms[`${s2}:${k.slice(k.indexOf(':') + 1)}`] === v), `${label}: user edits copied to the new source key`);
  const out = await buildPdf();
  const outFile = path.join(OUT, `acro-export-${path.basename(inFile)}`);
  writeFileSync(outFile, out);
  const lib = await PDFDocument.load(out);
  const want = { ...libValues(a.lib) };
  for (const [k, v] of Object.entries(edits(src))) want[k.slice(k.indexOf(':') + 1)] = v;
  const got = libValues(lib);
  const diff = Object.keys(want).filter((k) => JSON.stringify(want[k]) !== JSON.stringify(got[k]));
  ok(!diff.length && Object.keys(got).length === Object.keys(want).length, `${label} export: edited values applied, all other values kept`, diff.map((k) => `${k}: ${JSON.stringify(got[k])} want ${JSON.stringify(want[k])}`).join('; '));
  const st = await formState(out);
  const untouched = Object.keys(a.widgets).filter((k) => !Object.keys(edits(src)).some((e) => e.endsWith(':' + k)));
  const apDiff = untouched.filter((k) => JSON.stringify(a.widgets[k]) !== JSON.stringify(st.widgets[k]));
  ok(!apDiff.length, `${label} export: appearances of fields the user did not edit unchanged`, apDiff.join(', '));
  const t = text(outFile).replace(/\s+/g, ' ');
  ok(count(t, r) >= res.replaced && expectText.every((x) => t.includes(x)), `${label} export: replaced body text and edited field appearances visible to Poppler`, expectText.filter((x) => !t.includes(x)).join(', '));
  console.log(`   export: ${outFile}`);
};

const acroFile = path.join(OUT, 'acroform.pdf');
writeFileSync(acroFile, await acroFixture());
// Poppler's text includes widget appearances ("Bash user", the dropdown's "Bash", "Second page Bash value"): field
// values are not page text, so rewrite (like find) neither counts nor changes them. 4 matches in page text.
if (needs(`real-world file acroform`, { files: [acroFile] })) await run('acroform', acroFile, readFileSync(acroFile), [{
  q: 'Bash', r: 'Zsh', allowFewer: true, expectReplaced: 4, expectSkip: 0, render: 1,
  forms: (s) => ({ [`${s}:notes`]: 'Typed note', [`${s}:agree`]: false }),
  check: async (x) => {
    ok(count(text(x.outFile), 'Bash') === 3, 'acroform: only the 3 field values still read "Bash" in the output', String(count(text(x.outFile), 'Bash')));
    await acroCheck('acroform', 'Bash', 'Zsh', (s) => ({ [`${s}:notes`]: 'Typed note', [`${s}:agree`]: false, [`${s}:name`]: 'Edited name', [`${s}:os`]: 'mac' }), ['Typed note', 'Edited name'])(x);
  },
}]);

// A real-world fillable form if this machine has one (ONLYOFFICE ships templates; CID TrueType Identity-H subsets,
// widgets with placeholder appearances). Its fields are empty, so two are pre-filled (values saved in the file).
const realForm = '/Applications/ONLYOFFICE.app/Contents/Resources/converter/templates/EN/Forms/[32]JJXWEIDQOJXXA33TMFWA====.pdf';
if (existsSync(realForm)) {
  const d = await PDFDocument.load(readFileSync(realForm), { updateMetadata: false });
  const tf = d.getForm().getFields().filter((f) => f instanceof PDFTextField);
  tf[0].setText('Prefilled Job name'); tf[1].setText('Prefilled Job text');
  const realFile = path.join(OUT, 'acro-real.pdf');
  writeFileSync(realFile, await d.save());
  await run('acro-real', realFile, readFileSync(realFile), [{
    q: 'Job', r: 'Post', allowFewer: true, expectSkip: 0, render: 1,
    check: acroCheck('acro-real', 'Job', 'Post', (s) => ({ [`${s}:${tf[2].getName()}`]: 'Filled by test' }), ['Filled by test', 'Prefilled Job name']),
  }]);
} else console.log('SKIP  acro-real (missing: a real-world form template)');

const t3File = path.join(OUT, 'type3.pdf');
writeFileSync(t3File, await type3Fixture());
const itemsAt = async (bytes, y) => {
  const d = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const tc = await (await d.getPage(1)).getTextContent();
  return tc.items.filter((it) => it.str.trim() && Math.abs(it.transform[5] - y) < 0.5).map((it) => [it.str, it.transform[4]]);
};
// 8 matches: 3 in Helvetica only (replaced); 2 + 1 + 1 wholly in Type 3; 1 starting in Helvetica, ending in Type 3.
if (needs(`real-world file type3`, { files: [t3File] })) await run('type3', t3File, readFileSync(t3File), [{
  q: 'Bash', r: 'Zsh', render: 1, expectReplaced: 3, expectSkip: 5, expectReason: /^5 matches are drawn \(at least partly\) with a Type 3 font/,
  check: async ({ newSrc }) => {
    // "Bash first, then " (Helvetica) + T3 "Bash" + " last": the Type 3 operator moves with the shortened line.
    const items = await itemsAt(pdf.sources[newSrc].bytes, 500);
    const hv = await (await PDFDocument.create()).embedFont(StandardFonts.Helvetica);
    const x3 = items.find(([s]) => s.startsWith('Bash'))?.[1];
    const exp = 50 + hv.widthOfTextAtSize('Zsh first, then ', 14);
    ok(x3 !== undefined && Math.abs(x3 - exp) < 0.05, 'type3: Type 3 text after a replacement on its line keeps its place relative to the new text', `x ${x3} vs ${exp}; ${JSON.stringify(items)}`);
  },
}]);

const vFile = path.join(OUT, 'vertical.pdf');
writeFileSync(vFile, await verticalFixture());
// Page 1 (vertical + horizontal "Bash") fails validation: both skipped. Page 2: replaced. Page 3: page text replaced,
// the form XObject with vertical text left alone.
if (needs(`real-world file vertical`, { files: [vFile] })) await run('vertical', vFile, readFileSync(vFile), [{
  q: 'Bash', r: 'Zsh', render: [1, 3], invalidPages: 1, allowFewer: true, expectReplaced: 2, expectSkip: 3,
  expectReason: /^3 matches are on pages \(or in reused graphics\) with vertical text/,
  check: async ({ outFile }) => {
    ok(count(text(outFile, 1), 'Bash') === 2 && count(text(outFile, 2), 'Zsh') === 1 && /Zsh outside/.test(text(outFile, 3)), 'vertical: page 1 untouched, page 2 and page 3 body replaced');
  },
}]);

// ---- non-embedded standard fonts: every letter of the encoding -------------------------------------------------
if (want('stdenc')) {
  console.log('\n=== stdenc (non-embedded Helvetica showing only "abc") ===');
  const d = await PDFDocument.create();
  const page = d.addPage([400, 300]);
  // WinAnsi with /Differences: code 120 ("x" in WinAnsi) shows the Euro sign, so "x" is reachable only as code 201
  const font = d.context.register(d.context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica',
    Encoding: { Type: 'Encoding', BaseEncoding: 'WinAnsiEncoding', Differences: [120, 'Euro', 201, 'x'] } }));
  page.node.setFontDictionary(PDFName.of('F1'), font);
  page.node.addContentStream(d.context.register(d.context.flateStream('BT /F1 24 Tf 50 200 Td (abc) Tj ET')));
  const file = path.join(OUT, 'stdenc.pdf');
  writeFileSync(file, await d.save());
  const { src, pages } = await load(readFileSync(file), 'stdenc.pdf');
  const fm = await scanFonts(src);
  const fi = [...fm.values()][0];
  const g = (u) => fi?.glyphs.get(u);
  ok(g('x')?.code.join() === '201' && g('€')?.code.join() === '120' && g('é')?.code.join() === '233' && g('y')?.width === 500 && g('é')?.width === 556 && !!g('x')?.fontChar,
    'stdenc: scanFonts lists the whole encoding, /Differences applied, standard widths', `${fi?.glyphs.size} glyphs; x ${JSON.stringify(g('x'))} é ${JSON.stringify(g('é'))}`);
  // what pdf.js draws for a code must be what the editor was told (fontChar), so draw them and compare
  const firstShow = async (bytes) => {
    const dd = await pdfjs.getDocument({ data: bytes.slice(), fontExtraProperties: true, standardFontDataUrl: assets + 'standard_fonts/' }).promise;
    const ol = await (await dd.getPage(1)).getOperatorList();
    return ol.argsArray.filter((a, i) => ol.fnArray[i] === pdfjs.OPS.showText).flatMap((a) => a[0]).filter((x) => x && typeof x === 'object');
  };
  for (const r of ['xyz', 'é']) {
    store.resetDoc({ pages: pages.map((p) => ({ ...p })), objs: [], forms: {} }, 'stdenc');
    const res = await rewriteAll('abc', r, { matchCase: true });
    const out = pdf.sources[store.getState().doc.pages[0].src].bytes;
    const outFile = path.join(OUT, `stdenc-${r === 'é' ? 'eacute' : r}.pdf`);
    writeFileSync(outFile, out);
    const gl = await firstShow(out);
    ok(res.replaced === 1 && text(outFile).trim() === r && gl.map((x) => x.unicode).join('') === r && gl.every((x) => x.fontChar === g(x.unicode)?.fontChar && x.width === g(x.unicode)?.width)
      && JSON.stringify(fonts(outFile)) === JSON.stringify(fonts(file)),
      `stdenc: Rewrite "abc" -> "${r}" in the document's own font (letters it never showed)`, `${res.replaced} ${res.reason ?? ''} ${JSON.stringify(gl.map((x) => [x.unicode, x.originalCharCode]))}`);
    if (r === 'xyz') ok(gl[0]?.originalCharCode === 201, 'stdenc: "x" written with its /Differences code 201');
  }
  // Cover: text in the document font (pf) exported with the page's own font object and encoding
  store.resetDoc({ pages: pages.map((p) => ({ ...p })), objs: [{ id: 'c1', type: 'text', page: pages[0].id, x: 40, y: 40, w: 200, h: 30, rot: 0,
    font: 'Helvetica', size: 18, color: '#000000', text: 'xyz é', pf: { src, key: fi.css, asc: 0.9 } }], forms: {} }, 'stdenc');
  const cov = await buildPdf();
  const covFile = path.join(OUT, 'stdenc-cover.pdf');
  writeFileSync(covFile, cov);
  const gl = await firstShow(cov);
  const covText = gl.map((x) => x.unicode).join('');
  ok(/xyzé|xyz é/.test(covText) && JSON.stringify(fonts(covFile)) === JSON.stringify(fonts(file)) && gl.find((x) => x.unicode === 'x')?.originalCharCode === 201,
    'stdenc: Cover text "xyz é" drawn with the page\'s Helvetica (no new font), "x" as code 201', `${JSON.stringify(covText)}; ${fonts(covFile).join(' | ')}`);
  // an embedded subset font still refuses a letter it lacks
  if (needs('subset font refuses a missing letter', { files: [bashDoc('article.pdf')] })) {
  const art = await load(readFileSync(bashDoc('article.pdf')), 'article-std.pdf');
  store.resetDoc({ pages: art.pages, objs: [], forms: {} }, 'article');
  const no = await rewriteAll('Bash', 'Жsh', { matchCase: true });
  ok(no.replaced === 0 && no.skipped > 0 && /Ж/.test(no.reason ?? ''), 'embedded subset font: a missing letter is still refused', `${no.replaced}/${no.skipped} ${no.reason}`);
  }
}

// ---- non-embedded fonts whose /Widths gives 0 to every code the document never uses ------------------------------
// Word writes /Widths this way for a non-embedded Times New Roman: real widths for the letters it set, 0 for the
// rest. A replacement that brings in one of those letters must still advance by the letter's real width, in the
// editor (Rewrite), in the downloaded file (Cover) and in any viewer, since viewers draw a non-embedded font
// with the advances /Widths gives.
if (want('zerowidths')) {
  console.log('\n=== zerowidths (non-embedded fonts with /Widths 0 for unused codes) ===');
  const { StandardFontEmbedder } = await import('pdf-lib');
  const { findMatches } = await import('../packages/pdf-editor/src/replace.ts');
  const afmOf = (face) => StandardFontEmbedder.for(face).font;
  const winAnsiName = (ch) => StandardFontEmbedder.for(StandardFonts.TimesRoman).encoding.encodeUnicodeCodePoint(ch.codePointAt(0)).name;
  const afmW = (face, ch) => afmOf(face).getWidthOfGlyph(winAnsiName(ch));
  const wordW = (face, s, size) => [...s].reduce((a, ch) => a + afmW(face, ch), 0) * size / 1000;
  /** A simple non-embedded font: /Widths has the standard width for the characters in `used` and 0 elsewhere,
   *  except `zero` (characters the document draws with width 0 on purpose). */
  const zwFont = (d, { base, face, subtype = 'TrueType', used, first = 32, last = 255, missingWidth, zero = '', count, encoding = 'WinAnsiEncoding', toUnicode, widths: wref }) => {
    const widths = [];
    for (let c = first; c <= (count ? first + count - 1 : last); c++) {
      const ch = String.fromCharCode(c);
      widths.push(c < 127 && used.includes(ch) && !zero.includes(ch) ? afmW(face, ch) : 0);
    }
    const fd = { Type: 'FontDescriptor', FontName: base.replace(/[ ,]/g, ''), Flags: 34, FontBBox: [-168, -218, 1000, 898], ItalicAngle: 0,
      Ascent: 891, Descent: -216, CapHeight: 662, StemV: 80, ...(missingWidth !== undefined ? { MissingWidth: missingWidth } : {}) };
    return d.context.register(d.context.obj({ Type: 'Font', Subtype: subtype, BaseFont: base, FirstChar: first, LastChar: last,
      Widths: wref ?? widths, Encoding: encoding, FontDescriptor: d.context.register(d.context.obj(fd)), ...(toUnicode ? { ToUnicode: toUnicode } : {}) }));
  };
  const zwDoc = async (pagesSpec) => {
    const d = await PDFDocument.create();
    for (const { fonts: fs, content } of pagesSpec) {
      const page = d.addPage([400, 300]);
      for (const [n, ref] of Object.entries(fs)) page.node.setFontDictionary(PDFName.of(n), ref(d));
      page.node.addContentStream(d.context.register(d.context.flateStream(content)));
    }
    return d.save();
  };
  /** Every glyph pdf.js draws on page `p`, with the advance it uses (from the file's /Widths). */
  const pjGlyphs = async (bytes, p = 1) => {
    const dd = await pdfjs.getDocument({ data: bytes.slice(), fontExtraProperties: true, standardFontDataUrl: assets + 'standard_fonts/' }).promise;
    const ol = await (await dd.getPage(p)).getOperatorList();
    return ol.argsArray.filter((a, i) => ol.fnArray[i] === pdfjs.OPS.showText).flatMap((a) => a[0]).filter((x) => x && typeof x === 'object');
  };
  /** The /Widths entry of `code` in the font dictionary page `p` names `res`. */
  const widthIn = async (bytes, res, code, p = 0) => {
    const lib = await PDFDocument.load(bytes);
    const f = lib.getPage(p).node.Resources().lookup(PDFName.of('Font')).lookup(PDFName.of(res));
    const first = f.lookup(PDFName.of('FirstChar')).asNumber();
    return f.lookup(PDFName.of('Widths')).lookup(code - first)?.asNumber();
  };
  /** Horizontal extent (points) of the ink Poppler draws between x0 and the page's right edge, in the band of
   *  a baseline at y (PDF user space, 400 x 300 page). */
  const inkWidth = (file, x0, y, size, tag) => {
    const base = path.join(OUT, tag);
    sh('pdftoppm', ['-f', '1', '-l', '1', '-r', '288', '-gray', '-singlefile', file, base]);
    const buf = readFileSync(base + '.pgm');
    const hdr = buf.toString('latin1', 0, 64).match(/^P5\s+(\d+)\s+(\d+)\s+(\d+)\s/);
    const W = +hdr[1], H = +hdr[2], off = hdr[0].length, k = 4;
    let lo = Infinity, hi = -Infinity;
    for (let row = Math.floor((300 - y - size) * k); row < Math.ceil((300 - y + 0.3 * size) * k); row++) {
      for (let col = Math.floor(x0 * k); col < W; col++) {
        if (row >= 0 && row < H && buf[off + row * W + col] < 128) { lo = Math.min(lo, col); hi = Math.max(hi, col); }
      }
    }
    return hi < lo ? 0 : (hi - lo + 1) / k;
  };
  const near = (a, b, tol = 0.5) => Math.abs(a - b) <= tol;
  /** The glyphs of the first run that spells `word`. */
  const spell = (gl, word) => {
    const n = [...word].length;
    for (let i = 0; i + n <= gl.length; i++) if (gl.slice(i, i + n).map((g) => g.unicode).join('') === word) return gl.slice(i, i + n);
    return [];
  };
  const TR = StandardFonts.TimesRoman, TB = StandardFonts.TimesRomanBold;

  // 1. Times New Roman (as Word writes it) and its bold face; the replaced word ends the line, so its ink is measurable.
  const regular = { base: 'Times New Roman', face: TR, used: ' Indebtoa' };
  const bold = { base: 'Times New Roman,Bold', face: TB, used: ' Debtin' };
  const zwFile = path.join(OUT, 'zerowidths.pdf');
  writeFileSync(zwFile, await zwDoc([
    { fonts: { F1: (d) => zwFont(d, regular), F2: (d) => zwFont(d, bold) },
      content: 'BT /F1 24 Tf 50 200 Td (In debt) Tj ET BT /F2 24 Tf 50 120 Td (Debt in) Tj ET' },
  ]));
  const zw = await load(readFileSync(zwFile), 'zerowidths.pdf');
  for (const [q, r, face, res, y, x0] of [
    ['debt', 'IOU', TR, 'F1', 200, 50 + wordW(TR, 'In ', 24)],
    ['debt', 'OMX', TR, 'F1', 200, 50 + wordW(TR, 'In ', 24)],
    ['Debt', 'DUX', TB, 'F2', 120, 50],
  ]) {
    const tag = `zerowidths-${q}-${r}`;
    store.resetDoc({ pages: zw.pages.map((p) => ({ ...p })), objs: [], forms: {} }, 'zerowidths');
    const rr = await rewriteAll(q, r, { matchCase: true });
    const out = pdf.sources[store.getState().doc.pages[0].src].bytes;
    const outFile = path.join(OUT, tag + '.pdf');
    writeFileSync(outFile, out);
    ok(rr.replaced === 1 && rr.skipped === 0, `${tag}: Rewrite replaces the match`, `${rr.replaced}/${rr.skipped} ${rr.reason ?? ''}`);
    const gl = spell(await pjGlyphs(out), r);
    const exp = [...r].map((ch) => afmW(face, ch));
    ok(gl.length === r.length && gl.every((g, i) => near(g.width, exp[i])), `${tag}: viewers advance each new letter by its real width (pdf.js reads /Widths)`,
      JSON.stringify(gl.map((g) => [g.unicode, g.width])) + ` want ${JSON.stringify(exp)}`);
    const dictW = [];
    for (const ch of r) dictW.push(await widthIn(out, res, ch.charCodeAt(0)));
    ok(dictW.every((w, i) => near(w, exp[i])), `${tag}: the font's /Widths now gives the new letters their width`, JSON.stringify(dictW));
    const words = text(outFile).split(/\s+/).filter(Boolean);
    ok(words.includes(r) && !words.includes(q), `${tag}: pdftotext reads "${r}" as one word`, JSON.stringify(words));
    const found = await findMatches(r, { matchCase: true, wholeWord: true });
    const wantW = wordW(face, r, 24);
    ok(found.count === 1, `${tag}: a search for "${r}" afterwards finds it`, `count ${found.count}`);
    // hit boxes and the text layer come from pdf.js's text items: the line holding the word must be as wide as its letters
    const items = (await (await (await pdfjs.getDocument({ data: out.slice(), standardFontDataUrl: assets + 'standard_fonts/' }).promise).getPage(1)).getTextContent()).items;
    const item = items.find((it) => it.str.includes(r));
    ok(!!item && near(item.width, wordW(face, item.str, 24), 1), `${tag}: the text item holding "${r}" is as wide as its letters (hit boxes, selection)`,
      `${item?.str}: ${item?.width?.toFixed(1)} vs ${item ? wordW(face, item.str, 24).toFixed(1) : '?'}`);
    const ink = inkWidth(outFile, x0 - 1, y, 24, tag);
    const inkR = r === 'DUX' ? inkWidth(outFile, 50 - 1, y, 24, tag) - wordW(face, ' in', 24) : ink;
    ok(inkR > 0.8 * wantW && inkR < 1.1 * wantW, `${tag}: Poppler draws "${r}" at its full width, letters side by side`, `ink ${inkR.toFixed(1)} pt vs ${wantW.toFixed(1)} pt`);
    const again = await rewriteAll(r, q, { matchCase: true });
    ok(again.replaced === 1, `${tag}: Rewrite of the new word back to "${q}" finds it`, `${again.replaced}/${again.skipped}`);
    store.undo();
  }

  // 2. Cover: text set in the document's font is exported with the page's font object; its /Widths must agree.
  {
    const fm = await scanFonts(zw.src);
    const fi = [...fm.values()].find((f) => f.name === 'Times New Roman');
    store.resetDoc({ pages: zw.pages.map((p) => ({ ...p })), objs: [{ id: 'c1', type: 'text', page: zw.pages[0].id, x: 50, y: 20, w: 200, h: 30, rot: 0,
      font: 'Times', size: 24, color: '#000000', text: 'IOU', pf: { src: zw.src, key: fi.css, asc: 0.9 } }], forms: {} }, 'zerowidths');
    const cov = await buildPdf();
    const covFile = path.join(OUT, 'zerowidths-cover.pdf');
    writeFileSync(covFile, cov);
    const gl = spell(await pjGlyphs(cov), 'IOU');
    const exp = [...'IOU'].map((ch) => afmW(TR, ch));
    ok(gl.length === 3 && gl.every((g, i) => near(g.width, exp[i])), 'zerowidths-cover: the downloaded file advances "IOU" by the real widths',
      JSON.stringify(gl.map((g) => [g.unicode, g.width])) + ` want ${JSON.stringify(exp)}`);
    ok(/\bIOU\b/.test(text(covFile)), 'zerowidths-cover: pdftotext reads "IOU" as one word', JSON.stringify(text(covFile)));
    ok(JSON.stringify(fonts(covFile)) === JSON.stringify(fonts(zwFile)), 'zerowidths-cover: no new font object');
  }

  // 3. A code outside FirstChar..LastChar takes /MissingWidth, which is no width of that letter: such a letter is
  //    refused with the usual reason, while a 0 inside the range is corrected as above.
  const mwFile = path.join(OUT, 'zerowidths-missing.pdf');
  const mwFont = { base: 'Times New Roman', face: TR, used: ' ADNQS', last: 90, missingWidth: 500 };
  writeFileSync(mwFile, await zwDoc([{ fonts: { F1: (d) => zwFont(d, mwFont) }, content: 'BT /F1 24 Tf 50 200 Td (NASDAQ) Tj ET' }]));
  const mw = await load(readFileSync(mwFile), 'zerowidths-missing.pdf');
  store.resetDoc({ pages: mw.pages.map((p) => ({ ...p })), objs: [], forms: {} }, 'zerowidths');
  const low = await rewriteAll('NASDAQ', 'Nasdaq', { matchCase: true });
  ok(low.replaced === 0 && low.skipped === 1 && /"a"/.test(low.reason ?? ''), 'zerowidths-missing: a letter past LastChar is refused with the reason', `${low.replaced}/${low.skipped} ${low.reason}`);
  if (low.replaced) store.undo();
  const omx = await rewriteAll('NASDAQ', 'OMX', { matchCase: true });
  const omxOut = pdf.sources[store.getState().doc.pages[0].src].bytes;
  const omxG = spell(await pjGlyphs(omxOut), 'OMX');
  ok(omx.replaced === 1 && omxG.length === 3 && omxG.every((g) => near(g.width, afmW(TR, g.unicode))), 'zerowidths-missing: letters inside the range with /Widths 0 get their real width',
    `${omx.replaced} ${JSON.stringify(omxG.map((g) => [g.unicode, g.width]))}`);
  if (omx.replaced) store.undo();

  // 4. A width of 0 the document itself draws with is the font's real width: kept, and /Widths left alone. Page 2
  //    has its own copy of the same font that draws "Q"; page 1's copy never does.
  const gzFile = path.join(OUT, 'zerowidths-genuine.pdf');
  const gz = { base: 'Times New Roman', face: TR, used: ' IndebtoaQ', zero: 'Q' };
  writeFileSync(gzFile, await zwDoc([
    { fonts: { F1: (d) => zwFont(d, gz) }, content: 'BT /F1 24 Tf 50 200 Td (In debt) Tj ET' },
    { fonts: { F1: (d) => zwFont(d, gz) }, content: 'BT /F1 24 Tf 50 200 Td [(Q) -722 (a)] TJ ET' },
  ]));
  const gzd = await load(readFileSync(gzFile), 'zerowidths-genuine.pdf');
  store.resetDoc({ pages: gzd.pages.map((p) => ({ ...p })), objs: [], forms: {} }, 'zerowidths');
  const gq = await rewriteAll('debt', 'OQ', { matchCase: true, page: gzd.pages[0].id });
  const gqOut = pdf.sources[store.getState().doc.pages[0].src].bytes;
  const gqG = spell(await pjGlyphs(gqOut), 'OQ');
  ok(gq.replaced === 1 && gqG.map((g) => `${g.unicode}${g.width}`).join(' ') === `O${afmW(TR, 'O')} Q0`, 'zerowidths-genuine: a 0 the document draws with stays 0, an unused 0 is corrected',
    `${gq.replaced} ${JSON.stringify(gqG.map((g) => [g.unicode, g.width]))}`);
  ok(await widthIn(gqOut, 'F1', 81) === 0, 'zerowidths-genuine: /Widths of the drawn zero-width code unchanged');
  if (gq.replaced) store.undo();

  /** Poppler's word boxes on page `p`: "word@xMin-xMax" for each word. */
  const wordBoxes = (bytes, tag, p = 1) => {
    const f = path.join(OUT, tag + '.pdf');
    writeFileSync(f, bytes);
    const x = sh('pdftotext', ['-f', String(p), '-l', String(p), '-bbox', f, '-']);
    return [...x.matchAll(/<word xMin="([\d.]+)" yMin="[\d.]+" xMax="([\d.]+)" yMax="[\d.]+">([^<]*)<\/word>/g)].map((m) => `${m[3]}@${(+m[1]).toFixed(1)}-${(+m[2]).toFixed(1)}`);
  };
  /** The /Widths entry of `res` on page `p` as stored: an indirect reference (its tag) or 'direct'. */
  const widthsRef = async (bytes, res, p = 0) => {
    const lib = await PDFDocument.load(bytes);
    const v = lib.getPage(p).node.Resources().lookup(PDFName.of('Font')).lookup(PDFName.of(res)).get(PDFName.of('Widths'));
    return v instanceof PDFRef ? v.tag : 'direct';
  };

  // 6. A code the page draws whose /ToUnicode names another character (here "Q", code 81, drawn with width 0 and
  //    mapped to U+0301): it is drawn, so its 0 is real. It must not be offered as an unused "Q" whose width gets
  //    written into /Widths, which would move every place the page already draws it.
  {
    const d = await PDFDocument.create();
    const cmap = '/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /X def 1 begincodespacerange <00> <FF> endcodespacerange\n'
      + '1 beginbfrange <20> <7E> <0020> endbfrange 1 beginbfchar <51> <0301> endbfchar endcmap CMapName currentdict /CMap defineresource pop end end';
    const tu = d.context.register(d.context.flateStream(cmap));
    const page = d.addPage([400, 300]);
    page.node.setFontDictionary(PDFName.of('F1'), zwFont(d, { base: 'Times New Roman', face: TR, used: ' IndebtoaQe', zero: 'Q', toUnicode: tu }));
    page.node.addContentStream(d.context.register(d.context.flateStream('BT /F1 24 Tf 50 200 Td (In debt) Tj ET BT /F1 24 Tf 50 120 Td (eQ end) Tj ET')));
    const tb = await load(await d.save(), 'zerowidths-tounicode.pdf');
    store.resetDoc({ pages: tb.pages.map((p) => ({ ...p })), objs: [], forms: {} }, 'zerowidths');
    const before = wordBoxes(pdf.sources[tb.src].bytes, 'zerowidths-tounicode-in').filter((w) => /^end@/.test(w));
    const rr = await rewriteAll('debt', 'OQ', { matchCase: true });
    const out = pdf.sources[store.getState().doc.pages[0].src].bytes;
    const after = wordBoxes(out, 'zerowidths-tounicode-out').filter((w) => /^end@/.test(w));
    ok(before.length === 1 && JSON.stringify(after) === JSON.stringify(before), 'zerowidths-tounicode: text the page already draws with that code stays where it was', `${before} -> ${after}`);
    ok(await widthIn(out, 'F1', 81) === 0, 'zerowidths-tounicode: /Widths of the drawn code unchanged', String(await widthIn(out, 'F1', 81)));
    ok(rr.replaced === 0 && rr.skipped === 1 && /"Q"/.test(rr.reason ?? ''), 'zerowidths-tounicode: the replacement needing that code is refused with the reason', `${rr.replaced}/${rr.skipped} ${rr.reason}`);
    if (rr.replaced) store.undo();
  }

  // 7. /Widths shorter than FirstChar..LastChar: viewers draw the codes past its end with 0 (or /MissingWidth),
  //    which is no width of the letter, so those letters are missing.
  {
    const d = await PDFDocument.create();
    const page = d.addPage([400, 300]);
    page.node.setFontDictionary(PDFName.of('F1'), zwFont(d, { base: 'Times New Roman', face: TR, used: ' Indebtoa', count: 91 })); // 32..122
    page.node.addContentStream(d.context.register(d.context.flateStream('BT /F1 24 Tf 50 200 Td (In debt) Tj ET')));
    const sh2 = await load(await d.save(), 'zerowidths-short.pdf');
    store.resetDoc({ pages: sh2.pages.map((p) => ({ ...p })), objs: [], forms: {} }, 'zerowidths');
    const rr = await rewriteAll('debt', 'éé', { matchCase: true });
    ok(rr.replaced === 0 && rr.skipped === 1 && /"é"/.test(rr.reason ?? ''), 'zerowidths-short: a code past the end of a short /Widths is refused with the reason', `${rr.replaced}/${rr.skipped} ${rr.reason}`);
    if (rr.replaced) store.undo();
  }

  // 8. One indirect /Widths array shared by two font dictionaries (different BaseFont names, so different fonts):
  //    replacing in one corrects that font only, with its own indirect /Widths; the other keeps the shared array
  //    until a replacement in it corrects it too.
  {
    const d = await PDFDocument.create();
    const W = [];
    for (let c = 32; c <= 255; c++) W.push(c < 127 && ' Indebtoa'.includes(String.fromCharCode(c)) ? afmW(TR, String.fromCharCode(c)) : 0);
    const wr = d.context.register(d.context.obj(W));
    const pa = d.addPage([400, 300]), pb = d.addPage([400, 300]);
    pa.node.setFontDictionary(PDFName.of('F1'), zwFont(d, { base: 'Times New Roman', face: TR, used: '', widths: wr }));
    pb.node.setFontDictionary(PDFName.of('F2'), zwFont(d, { base: 'TimesNewRomanPSMT', face: TR, used: '', widths: wr }));
    for (const [pg, f] of [[pa, 'F1'], [pb, 'F2']]) pg.node.addContentStream(d.context.register(d.context.flateStream(`BT /${f} 24 Tf 50 200 Td (In debt) Tj ET`)));
    const sw = await load(await d.save(), 'zerowidths-shared.pdf');
    const shared = await widthsRef(pdf.sources[sw.src].bytes, 'F1');
    store.resetDoc({ pages: sw.pages.map((p) => ({ ...p })), objs: [], forms: {} }, 'zerowidths');
    const r1 = await rewriteAll('debt', 'OMX', { matchCase: true, page: sw.pages[0].id });
    const o1 = pdf.sources[store.getState().doc.pages[0].src].bytes;
    const g1 = spell(await pjGlyphs(o1, 1), 'OMX'), w1 = await widthsRef(o1, 'F1'), w2 = await widthsRef(o1, 'F2', 1);
    ok(r1.replaced === 1 && g1.length === 3 && g1.every((g) => near(g.width, afmW(TR, g.unicode))) && w1 !== 'direct' && w1 !== shared,
      'zerowidths-shared: the drawn font gets a corrected /Widths of its own, as an indirect object', `${JSON.stringify(g1.map((g) => [g.unicode, g.width]))} F1 /Widths ${w1} (shared ${shared})`);
    ok(await widthIn(o1, 'F2', 79, 1) === 0, 'zerowidths-shared: the other font sharing the array is left as it was', `F2 /Widths ${w2}, O = ${await widthIn(o1, 'F2', 79, 1)}`);
    const r2 = await rewriteAll('debt', 'OMX', { matchCase: true });
    const o2 = pdf.sources[store.getState().doc.pages[0].src].bytes;
    const g2 = spell(await pjGlyphs(o2, 2), 'OMX');
    ok(r2.replaced === 1 && g2.length === 3 && g2.every((g) => near(g.width, afmW(TR, g.unicode))), 'zerowidths-shared: a later replacement in the other font corrects that one too',
      `${r2.replaced} ${JSON.stringify(g2.map((g) => [g.unicode, g.width]))}`);
    store.undo(); store.undo();
  }

  // 9. A Type 1 font with /Differences: code 201 shows "x", so its width is the standard width of the glyph "x".
  {
    const d = await PDFDocument.create();
    const page = d.addPage([400, 300]);
    const enc = d.context.obj({ Type: 'Encoding', BaseEncoding: 'WinAnsiEncoding', Differences: [120, 'Euro', 201, 'x'] });
    page.node.setFontDictionary(PDFName.of('F1'), zwFont(d, { base: 'Times-Roman', face: TR, subtype: 'Type1', used: ' Indebtoa', encoding: enc }));
    page.node.addContentStream(d.context.register(d.context.flateStream('BT /F1 24 Tf 50 200 Td (In debt) Tj ET')));
    const df = await load(await d.save(), 'zerowidths-diff.pdf');
    store.resetDoc({ pages: df.pages.map((p) => ({ ...p })), objs: [], forms: {} }, 'zerowidths');
    const rr = await rewriteAll('debt', 'xO', { matchCase: true });
    const out = pdf.sources[store.getState().doc.pages[0].src].bytes;
    const g = spell(await pjGlyphs(out), 'xO');
    ok(rr.replaced === 1 && g.length === 2 && g[0].originalCharCode === 201 && near(g[0].width, afmW(TR, 'x')) && near(g[1].width, afmW(TR, 'O'))
      && near(await widthIn(out, 'F1', 201), afmW(TR, 'x')), 'zerowidths-diff: /Differences letters get the width of their glyph name, at their code',
      `${rr.replaced} ${rr.reason ?? ''} ${JSON.stringify(g.map((x) => [x.unicode, x.originalCharCode, x.width]))}`);
    if (rr.replaced) store.undo();
  }

  // 5. An embedded subset font only has the outlines of the letters it draws: others are refused, as before.
  {
    const fontkit = (await import('@pdf-lib/fontkit')).default;
    const d = await PDFDocument.create();
    d.registerFontkit(fontkit);
    const f = await d.embedFont(readFileSync(path.join(root, 'packages/pdf-editor/fonts/LiberationSerif-Regular.ttf')), { subset: true });
    d.addPage([400, 300]).drawText('In debt', { x: 50, y: 200, size: 24, font: f });
    const sb = await load(await d.save(), 'zerowidths-subset.pdf');
    store.resetDoc({ pages: sb.pages.map((p) => ({ ...p })), objs: [], forms: {} }, 'zerowidths');
    const no = await rewriteAll('debt', 'IOU', { matchCase: true });
    ok(no.replaced === 0 && no.skipped === 1 && /"O"/.test(no.reason ?? ''), 'zerowidths-subset: an embedded subset refuses letters it lacks', `${no.replaced}/${no.skipped} ${no.reason}`);
    if (no.replaced) store.undo();
  }
}

// ---- hidden text (render modes 3 and 7) ------------------------------------------------------------------------
// A scan's searchable layer is drawn invisibly over the picture of the page. Rewrite mode leaves such matches alone
// and says so; text in any visible render mode is replaced as before. Each case builds its own file.
if (want('hidden')) {
  console.log('\n=== hidden (text render modes 3 and 7) ===');
  const { findMatches } = await import('../packages/pdf-editor/src/replace.ts');
  const { HIDDEN_TAIL } = await import('../packages/pdf-editor/src/rewrite.ts');
  const te = (s) => new TextEncoder().encode(s);
  const one = `1 match is ${HIDDEN_TAIL}.`;
  const picture = (d) => {
    const w = 120, h = 30, px = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) px[y * w + x] = (Math.floor(x / 6) % 2 === 0 && y > 4 && y < 26) ? 20 : 200;
    return d.context.register(d.context.flateStream(px, { Type: 'XObject', Subtype: 'Image', Width: w, Height: h, ColorSpace: 'DeviceGray', BitsPerComponent: 8 }));
  };
  const pic = (y) => `q 120 0 0 30 50 ${y} cm /Im1 Do Q`;
  const txt = (y, s, mode = '') => `BT /F1 24 Tf ${mode !== '' ? mode + ' Tr ' : ''}1 0 0 1 50 ${y + 6} Tm (${s}) Tj ET`;
  async function build(pageContents, forms = {}) {
    const d = await PDFDocument.create();
    const hv = await d.embedFont(StandardFonts.Helvetica);
    const img = picture(d);
    const fo = {};
    for (const [name, content] of Object.entries(forms)) {
      fo[name] = d.context.register(d.context.flateStream(te(content), { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 300, 60], Resources: { Font: { F1: hv.ref }, XObject: { Im1: img } } }));
    }
    for (const content of pageContents) {
      const p = d.addPage([612, 792]);
      p.node.setFontDictionary(PDFName.of('F1'), hv.ref);
      p.node.setXObject(PDFName.of('Im1'), img);
      for (const [n, r] of Object.entries(fo)) p.node.setXObject(PDFName.of(n), r);
      p.node.set(PDFName.of('Contents'), d.context.register(d.context.flateStream(te(content))));
    }
    return d.save({ useObjectStreams: false });
  }
  const pixels = (file, page, tag) => {
    const base = path.join(OUT, tag);
    execFileSync('pdftoppm', ['-f', String(page), '-l', String(page), '-r', '72', '-singlefile', file, base]);
    return readFileSync(base + '.ppm');
  };
  /** Rewrite "Invoice" to "Receipt" in a generated file; check the totals against the cover-mode finder. */
  async function hid(name, pageContents, forms, expect) {
    const inFile = path.join(OUT, `hidden-${name}-in.pdf`), outFile = path.join(OUT, `hidden-${name}-out.pdf`);
    writeFileSync(inFile, await build(pageContents, forms));
    const { src, pages } = await load(readFileSync(inFile), `hidden-${name}.pdf`);
    store.resetDoc({ pages: pages.map((p) => ({ ...p })), objs: [], forms: {} }, 'hidden');
    const undoBefore = store.canUndo();
    const floor = (await findMatches('Invoice', { mode: 'cover', matchCase: true })).count;
    const res = await rewriteAll('Invoice', 'Receipt', { matchCase: true });
    const outBytes = pdf.sources[store.getState().doc.pages[0].src].bytes;
    writeFileSync(outFile, outBytes);
    ok(res.replaced === expect.replaced && res.skipped === expect.skipped, `hidden ${name}: replaced ${expect.replaced}, skipped ${expect.skipped}`, `got ${res.replaced}/${res.skipped} ${res.reason ?? ''}`);
    ok(res.reason === expect.reason, `hidden ${name}: reason`, res.reason ?? '(none)');
    ok(res.replaced + res.skipped === floor, `hidden ${name}: replaced + skipped equals the cover-mode finder's count, nothing lost`, `${res.replaced}+${res.skipped} vs ${floor}`);
    if (res.replaced) {
      ok(store.canUndo(), `hidden ${name}: the replacement is an undo step`);
      store.undo();
      const back = store.getState().doc.pages;
      ok(back.every((p, i) => p.src === src && p.index === i) && Buffer.from(pdf.sources[back[0].src].bytes).equals(readFileSync(inFile)), `hidden ${name}: one undo restores the original file`);
    } else ok(pdf.sources[store.getState().doc.pages[0].src].bytes === outBytes, `hidden ${name}: nothing replaced, the document is unchanged`);
    ok(store.canUndo() === undoBefore, `hidden ${name}: no undo step is left over (or added when nothing was replaced)`);
    const same = pages.map((_, i) => pixels(inFile, i + 1, `hidden-${name}-a${i}`).equals(pixels(outFile, i + 1, `hidden-${name}-b${i}`)));
    return { res, inFile, outFile, same, pages };
  }
  const hiddenOnly = { replaced: 0, skipped: 1, reason: one };

  for (const m of [3, 7]) {
    const r = await hid(`mode${m}`, [`${pic(700)}\n${txt(700, 'Invoice', m)}`], {}, hiddenOnly);
    ok(r.same[0], `hidden mode ${m}: the page's pixels are identical before and after`);
    ok(/Invoice/.test(text(r.outFile)) && !/Receipt/.test(text(r.outFile)), `hidden mode ${m}: the hidden text still reads Invoice`, text(r.outFile).trim());
  }

  { // the same word visible and hidden on one page
    const r = await hid('mixed', [`${txt(740, 'Invoice 1')}\n${pic(680)}\n${txt(680, 'Invoice 2', 3)}`], {}, { replaced: 1, skipped: 1, reason: one });
    const t = text(r.outFile).split(/\s+/).filter(Boolean).join(' ');
    ok(t === 'Receipt 1 Invoice 2', 'hidden mixed: only the visible line changed in pdftotext', t);
    ok(!r.same[0], 'hidden mixed: the page pixels changed (the visible line)');
    // the visible line alone, at the same place, leaves the same pixels: the hidden line added none
    const vis = await hid('mixed-visible-only', [`${txt(740, 'Receipt 1')}\n${pic(680)}`], {}, { replaced: 0, skipped: 0, reason: undefined });
    ok(pixels(r.outFile, 1, 'hidden-mixed-b').equals(pixels(vis.outFile, 1, 'hidden-mixed-v')), 'hidden mixed: the page shows exactly the replaced visible line and the picture');
  }

  { // Q restores the render mode
    const r = await hid('q-restore', [`q ${txt(740, 'Invoice', 3)} Q\n${txt(680, 'Invoice')}`], {}, { replaced: 1, skipped: 1, reason: one });
    const t = text(r.outFile).split(/\s+/).filter(Boolean).join(' ');
    ok(t === 'Invoice Receipt', 'hidden q-restore: the hidden line kept its word, the line after Q was replaced', t);
  }

  { // mode set before BT stays in force inside BT/ET
    const r = await hid('tr-before-bt', [`3 Tr\n${txt(740, 'Invoice')}`], {}, hiddenOnly);
    ok(r.same[0] && /Invoice/.test(text(r.outFile)), 'hidden tr-before-bt: skipped, page and text unchanged');
  }

  { // a form painted on two pages
    const r = await hid('form', [`q 1 0 0 1 50 700 cm /Fm1 Do Q`, `q 1 0 0 1 50 600 cm /Fm1 Do Q`],
      { Fm1: `${pic(0)}\n3 Tr BT /F1 24 Tf 1 0 0 1 0 6 Tm (Invoice) Tj ET` }, { replaced: 0, skipped: 2, reason: `2 matches are ${HIDDEN_TAIL}.` });
    ok(r.same[0] && r.same[1], 'hidden form: both pages unchanged in pixels');
    ok(count(text(r.outFile), 'Invoice') === 2 && !/Receipt/.test(text(r.outFile)), 'hidden form: both pages still read Invoice');
  }

  { // the mode survives ET: a later BT..ET block sets none and is still hidden
    const r = await hid('survives-et', [`BT /F1 24 Tf 3 Tr 1 0 0 1 50 746 Tm (Invoice) Tj ET\nBT /F1 24 Tf 1 0 0 1 50 686 Tm (Invoice) Tj ET`], {},
      { replaced: 0, skipped: 2, reason: `2 matches are ${HIDDEN_TAIL}.` });
    ok(r.same[0] && count(text(r.outFile), 'Invoice') === 2 && !/Receipt/.test(text(r.outFile)), 'hidden survives-et: pixels and text unchanged');
  }

  { // the page sets mode 3 outside any BT, then paints a form whose own text sets no mode: the form inherits it
    const r = await hid('form-inherits', [`3 Tr\nq 1 0 0 1 50 700 cm /Fm1 Do Q`],
      { Fm1: `${pic(0)}\nBT /F1 12 Tf 1 0 0 1 0 6 Tm (Invoice) Tj ET` }, hiddenOnly);
    ok(r.same[0] && /Invoice/.test(text(r.outFile)) && !/Receipt/.test(text(r.outFile)), 'hidden form-inherits: pixels and text unchanged');
  }

  for (const m of [0, 1, 2, 4, 5, 6]) { // visible (or clipping-but-painted) modes are replaced as before
    const r = await hid(`mode${m}`, [txt(700, 'Invoice', m)], {}, { replaced: 1, skipped: 0, reason: undefined });
    ok(/Receipt/.test(text(r.outFile)) && !/Invoice/.test(text(r.outFile)), `hidden: mode ${m} text is replaced`, text(r.outFile).trim());
  }

  { // a match whose letters are partly visible and partly hidden
    const r = await hid('mixed-glyphs', [`BT /F1 24 Tf 1 0 0 1 50 700 Tm (Inv) Tj 3 Tr (oice) Tj ET`], {}, hiddenOnly);
    ok(r.same[0] && /Invoice/.test(text(r.outFile)), 'hidden mixed-glyphs: skipped, page and text unchanged');
  }
}

console.log('\n| file | query → replacement | Poppler count in input | replaced | skipped | old left in output | new added | same fonts | reopens | word diffs |');
console.log('|---|---|---|---|---|---|---|---|---|---|');
for (const r of table) console.log(`| ${r.file} | "${r.q}" → "${r.r}"${r.page !== undefined ? ` (p${r.page + 1})` : ''} | ${r.poppler} | ${r.replaced} | ${r.skipped} | ${r.oldLeft} | ${r.newOut} | ${r.sameFonts} | ${r.reopen} | ${r.wordDiff} |`);
console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);

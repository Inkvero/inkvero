// OCR text layer (packages/pdf-editor/src/ocr.ts) in Node:  node scripts/test-ocr.mjs   (add --no-tesseract to skip the real recognition)
// 1. Pure geometry: words given in image pixels of a page rendered as displayed (/Rotate, user rot, skew; crop
//    ignored) are drawn as invisible text; pdf.js getTextContent on the produced PDF must read them back as the
//    words, on their boxes within a point. Umlauts survive; characters outside WinAnsi do not throw.
// 2. Real recognition (tesseract.js in Node, local language data): the scan fixture from make-skewed.mjs,
//    rasterised by pdftoppm at 300 dpi as a grey PGM (the same image format the browser passes), upright and on a
//    page with /Rotate 90. The read-back words must sit on ink in the image.
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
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
const g = await import('../packages/pdf-editor/src/geom.ts');
const ocr = await import('../packages/pdf-editor/src/ocr.ts');

let pass = 0, fail = 0;
const ok = (c, msg) => { if (c) pass++; else { fail++; console.log('FAIL', msg); } };
const pdfjs = pdf.pdfjs;
const { bashDoc, needs } = await import('./lib/tools.mjs');
const pdftoppm = 'pdftoppm', pdftotext = 'pdftotext';
const std = pathToFileURL(path.join(root, 'node_modules/pdfjs-dist/standard_fonts/')).href;
async function addSource(bytes, name) {
  const doc = await pdfjs.getDocument({ data: bytes.slice(), standardFontDataUrl: std, verbosity: 0 }).promise;
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const p = await doc.getPage(i); const vp = p.getViewport({ scale: 1 });
    pages.push({ w: vp.width, h: vp.height, rotate: p.rotate });
  }
  pdf.sources.push({ name, bytes, pdf: doc, pages });
  return pdf.sources.length - 1;
}
const recOf = (src, index, extra = {}) => ({ id: `p${src}-${index}`, src, index, rot: 0, crop: null, ...extra });

/** pdf.js text items of a page as displayed in the full-page image at scale s: string, baseline start and end
 *  (image px), height (px). */
async function readBack(rec, s) {
  const page = await pdf.getPage(rec);
  const M = pdf.pageMatrix(page, { ...rec, crop: null }, s);
  const tc = await page.getTextContent();
  const items = tc.items.filter((it) => 'str' in it && it.str.trim()).map((it) => {
    const t = it.transform, len = Math.hypot(t[0], t[1]);
    const ux = t[0] / len, uy = t[1] / len;
    const at = (d) => g.apply(M, t[4] + ux * d, t[5] + uy * d); // a point d user units along the item's baseline
    return { str: it.str, a: at(0), b: at(it.width), h: it.height * s, at, width: it.width };
  });
  // the text as pdf.js's text layer gives it to a selection: items in order, a line break after each hasEOL item
  items.lines = tc.items.filter((it) => 'str' in it).map((it) => it.str + (it.hasEOL ? '\n' : '')).join('').split('\n').map((l) => l.trim()).filter(Boolean);
  return items;
}
/** Where each word of each item starts and ends (image px) when the item's characters are spread proportionally over
 *  its width, as pdf.js's text layer and the editor's search boxes (replace.ts offsetIn) do. */
function modelWords(items, widthOf) {
  const out = [];
  for (const it of items) {
    const total = widthOf(it.str);
    for (const m of it.str.matchAll(/\S+/g)) {
      const x0 = (it.width * widthOf(it.str.slice(0, m.index))) / total, x1 = (it.width * widthOf(it.str.slice(0, m.index + m[0].length))) / total;
      out.push({ text: m[0], a: it.at(x0), b: it.at(x1) });
    }
  }
  return out;
}
const helv = await (await PDFDocument.create()).embedFont('Helvetica');
const widthOf = (t) => { let w = 0; for (const c of t) w += helv.widthOfTextAtSize(c, 1000); return w; }; // no kerning, as in a PDF
/** Words and their boxes as poppler's pdftotext sees them (an independent reader): page points, y down. */
function popplerWords(file) {
  const html = execFileSync(pdftotext, ['-f', '1', '-l', '1', '-bbox', file, '-']).toString();
  return [...html.matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([^<]*)<\/word>/g)]
    .map((m) => ({ x0: +m[1], y0: +m[2], x1: +m[3], y1: +m[4], text: m[5].replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&apos;/g, "'") }));
}
const stats = (v) => { const a = [...v].sort((p, q) => p - q); return { n: a.length, mean: a.reduce((x, y) => x + y, 0) / (a.length || 1), p95: a[Math.floor(a.length * 0.95)] ?? 0, max: a[a.length - 1] ?? 0 }; };
const fmt = (st) => `n ${st.n}, mean ${st.mean.toFixed(2)} pt, p95 ${st.p95.toFixed(2)} pt, max ${st.max.toFixed(2)} pt`;

// ---- pure helpers ----------------------------------------------------------------------------------------------
{
  const blocks = [{ paragraphs: [{ lines: [
    { bbox: { x0: 10, y0: 10, x1: 210, y1: 40 }, baseline: { x0: 10, y0: 34, x1: 210, y1: 34 }, words: [
      { text: 'Hello', confidence: 93, bbox: { x0: 10, y0: 10, x1: 80, y1: 34 } },
      { text: ' ', confidence: 95, bbox: { x0: 85, y0: 10, x1: 90, y1: 34 } },
      { text: '%#', confidence: 12, bbox: { x0: 95, y0: 10, x1: 120, y1: 40 } },
      { text: 'world', confidence: 88, bbox: { x0: 130, y0: 10, x1: 210, y1: 34 } },
    ] },
    { bbox: { x0: 10, y0: 50, x1: 60, y1: 80 }, baseline: null, words: [{ text: 'zero', confidence: 90, bbox: { x0: 10, y0: 50, x1: 10, y1: 80 } }] },
  ] }] }];
  const w = ocr.wordsFromBlocks(blocks);
  ok(w.map((x) => x.text).join('|') === 'Hello|world', 'wordsFromBlocks: empty, low-confidence and zero-width words dropped');
  ok(!w[0].eol && w[1].eol, 'wordsFromBlocks: last kept word of a line is eol');
  ok(w[0].lineH === 30 && w[0].base.y0 === 34, 'wordsFromBlocks: line height and baseline attached');
  const tilted = ocr.wordsFromBlocks([{ paragraphs: [{ lines: [{ bbox: { x0: 0, y0: 0, x1: 100, y1: 30 }, baseline: { x0: 0, y0: 20, x1: 100, y1: 30 }, words: [{ text: 'x', confidence: 99, bbox: { x0: 0, y0: 0, x1: 100, y1: 30 } }] }] }] }]);
  ok(Math.abs(tilted[0].lineH - 20) < 1e-9, 'wordsFromBlocks: line height has the tilt taken out');

  const lib = await PDFDocument.create();
  const font = await lib.embedFont('Helvetica');
  const set = new Set(font.getCharacterSet());
  ok(ocr.winAnsi('Grüße Äpfel Öl naïve €5 „Zitat“ – ok', set) === 'Grüße Äpfel Öl naïve €5 „Zitat“ – ok', 'winAnsi: German letters, quotes, euro, dash kept');
  ok(ocr.winAnsi('Grüße', set) === 'Grüße', 'winAnsi: a decomposed umlaut is composed');
  ok(ocr.winAnsi('ﬁnd Ωmega ā😀', set) === 'find mega a', 'winAnsi: ligature expanded, Greek dropped, macron stripped, emoji dropped');
}

// ---- synthetic placement on rotated / skewed pages ---------------------------------------------------------------
{
  const d = await PDFDocument.create();
  d.addPage([612, 792]);
  { const p = d.addPage([500, 700]); p.setMediaBox(20, 30, 500, 700); p.setRotation(degrees(90)); }
  // content that leaves the graphics state changed (an unbalanced cm): the text layer must not be moved by it
  { const p = d.addPage([612, 792]); p.pushOperators(...[]); }
  const bytes = await d.save();
  // add the unbalanced "2 0 0 2 0 0 cm" to page 3's content by hand
  const d2 = await PDFDocument.load(bytes);
  const p3 = d2.getPage(2);
  p3.node.addContentStream(d2.context.register(d2.context.stream('2 0 0 2 0 0 cm')));
  const srcBytes = await d2.save();
  const src = await addSource(srcBytes, 'fixture.pdf');

  const s = 300 / 72;
  const cases = [
    ['plain', recOf(src, 0)],
    ['/Rotate 90', recOf(src, 1)],
    ['user rot 90', recOf(src, 0, { rot: 90 })],
    ['skew 3.5', recOf(src, 0, { skew: 3.5 })],
    ['/Rotate 90 + rot 270 + skew -2 + crop', recOf(src, 1, { rot: 270, skew: -2, crop: { x: 50, y: 60, w: 200, h: 300 } })],
    ['unbalanced cm in the content', recOf(src, 2)],
  ];
  for (const [tag, rec] of cases) {
    const page = await pdf.getPage(rec);
    const full = { ...rec, crop: null };
    const inv = g.invert(pdf.pageMatrix(page, full, s));
    const f = pdf.fullSize(full);
    // two lines in the image of the full page as displayed, straight as displayed. Word boxes are Helvetica at
    // 12 pt drawn 10% wider (a scan's font is not Helvetica), with uneven word gaps (0.85 and 1.2 x the space).
    const y1 = 0.3 * f.h * s, y2 = y1 + 80;
    const x = 0.2 * f.w * s;
    const px = (t) => (widthOf(t) / 1000) * 12 * 1.1 * s;
    const lineOf = (y, list, gaps) => {
      let cx = x;
      const ws = list.map(([t, wt], i) => {
        const box = { x0: cx, y0: y - 40, x1: cx + px(wt ?? t), y1: y + (i === 0 ? 9 : 0) };
        cx = box.x1 + px(' ') * (gaps[i] ?? 1);
        return { text: t, conf: 95, box, lineH: 50, eol: i === list.length - 1 };
      });
      const base = { x0: x, y0: y, x1: ws[ws.length - 1].box.x1, y1: y };
      return ws.map((w) => ({ ...w, base }));
    };
    const words = [...lineOf(y1, [['Grüße'], ['aus'], ['Köln']], [0.85, 1.2]), ...lineOf(y2, [['Ωmega→', 'mega'], ['→', 'xx']], [1])];
    const lib = await PDFDocument.load(srcBytes);
    let n = -1;
    try { n = await ocr.addTextLayer(lib, rec.index, words, inv); } catch (e) { ok(false, `${tag}: addTextLayer threw ${e}`); continue; }
    ok(n === 4, `${tag}: 4 words drawn (the arrow-only word dropped), got ${n}`);
    const outBytes = await lib.save();
    const out = await addSource(outBytes, 'out.pdf');
    const items = await readBack({ ...rec, src: out }, s);
    ok(JSON.stringify(items.lines) === JSON.stringify(['Grüße aus Köln', 'mega']), `${tag}: reads back as two lines "Grüße aus Köln", "mega" (got ${JSON.stringify(items.lines)})`);
    const onLine = items.filter((it) => Math.hypot(...[0, 1].map((j) => it.a[j] - (j ? y1 : it.a[0]))) < s).sort((p, q) => p.a[0] - q.a[0]);
    ok(onLine.map((it) => it.str).join('|') === 'Grüße|aus|Köln', `${tag}: the first line is one pdf.js item per word on one baseline (got ${onLine.map((it) => it.str).join('|')})`);
    const tol = 1 * s; // one point, in image px
    const first = items.find((it) => it.str.includes('Grüße'));
    if (!first) { ok(false, `${tag}: no item with Grüße`); continue; }
    ok(Math.hypot(first.a[0] - x, first.a[1] - y1) < tol, `${tag}: "Grüße" starts on its box (${first.a.map((v) => v.toFixed(1))} vs ${x.toFixed(1)},${y1.toFixed(1)})`);
    ok(Math.abs(first.a[1] - first.b[1]) < tol, `${tag}: the line runs straight across as displayed`);
    ok(Math.abs(first.h - 50) < tol, `${tag}: height = line height (${first.h.toFixed(1)})`);
    const end = words[2].box.x1;
    ok(Math.abs(onLine[onLine.length - 1].b[0] - end) < tol, `${tag}: the line ends at the right edge of "Köln" (${onLine[onLine.length - 1].b[0].toFixed(1)} vs ${end.toFixed(1)})`);
    // word boxes as the text layer / search see them: an item's letters spread over its width
    const mw = modelWords(items, widthOf);
    for (const [i, w] of words.slice(0, 3).entries()) {
      const m = mw[i];
      ok(m && m.text === w.text && Math.hypot(m.a[0] - w.box.x0, m.a[1] - y1) < tol && Math.abs(m.b[0] - w.box.x1) < tol,
        `${tag}: "${w.text}" as the text layer places it: ${m ? `${m.a[0].toFixed(1)}-${m.b[0].toFixed(1)}` : '-'} vs box ${w.box.x0.toFixed(1)}-${w.box.x1.toFixed(1)}`);
    }
    if (tag === 'plain' && needs('pdftotext reading of the synthetic text layer', { tools: ['pdftotext'] })) {
      // an independent reader: poppler's word boxes start exactly where the TJ put them
      const file = path.join(root, 'node_modules/.tmp/ocr/synthetic.pdf');
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, outBytes);
      const pw = popplerWords(file);
      for (const w of words.slice(0, 3)) {
        const q = pw.find((p) => p.text === w.text);
        ok(q && Math.abs(q.x0 * s - w.box.x0) < 0.1 * s, `${tag}: pdftotext puts "${w.text}" at its box start (${q ? (q.x0 * s).toFixed(1) : '-'} vs ${w.box.x0.toFixed(1)})`);
      }
      ok(pw.map((p) => p.text).join(' ') === 'Grüße aus Köln mega', `${tag}: pdftotext reads "Grüße aus Köln mega" (got ${pw.map((p) => p.text).join(' ')})`);
    }
  }
  // the text is invisible: rendering mode 3 in the content
  const lib = await PDFDocument.load(srcBytes);
  await ocr.addTextLayer(lib, 2, [{ text: 'x', conf: 99, box: { x0: 0, y0: 0, x1: 50, y1: 50 }, base: null, lineH: 50, eol: true }], g.invert(pdf.pageMatrix(await pdf.getPage(recOf(src, 2)), recOf(src, 2), s)));
  const refs = lib.getPage(2).node.Contents().asArray();
  const strs = refs.map((r) => lib.context.lookup(r)).map((st) => (st.getContentsString ? st.getContentsString() : ''));
  if (process.env.DBG) console.log(strs.map((x) => x.slice(0, 60)));
  ok(strs[0].trim() === 'q' && strs[strs.length - 1].includes('3 Tr') && strs[strs.length - 2].trim() === 'Q', 'content: old content wrapped in q/Q, then the text layer in rendering mode 3');
}

// ---- real recognition ------------------------------------------------------------------------------------------
const scan = path.join(root, 'node_modules/.tmp/deskew/scan_0.pdf');
if (process.argv.includes('--no-tesseract')) console.log('SKIP  real recognition (--no-tesseract)');
// the scan is made from the bash article (make-skewed.mjs) and rendered for recognition with Poppler
else if (needs('real recognition of a generated scan', { tools: ['pdftoppm', 'pdftotext'], files: [bashDoc('article.pdf')] })) {
  if (!existsSync(scan)) execFileSync('node', [path.join(root, 'scripts/make-skewed.mjs')], { stdio: 'inherit' });
  const tmp = path.join(root, 'node_modules/.tmp/ocr');
  const langDir = path.join(tmp, 'lang');
  mkdirSync(langDir, { recursive: true });
  for (const l of ['eng', 'deu']) copyFileSync(path.join(root, `node_modules/@tesseract.js-data/${l}/4.0.0_best_int/${l}.traineddata.gz`), path.join(langDir, `${l}.traineddata.gz`));
  const { createWorker } = (await import(pathToFileURL(path.join(root, 'node_modules/tesseract.js/src/index.js')).href)).default;
  const t0 = Date.now();
  const worker = await createWorker('eng+deu', 1, { langPath: langDir, cacheMethod: 'none', gzip: true, errorHandler: () => {} });
  await worker.setParameters({ tessedit_pageseg_mode: '3', user_defined_dpi: '300' });
  console.log(`tesseract worker ready in ${Date.now() - t0} ms`);

  // the scan upright, and the same scan on a page with /Rotate 90 whose content is drawn turned back (so it is
  // displayed upright too)
  const base = await PDFDocument.load(readFileSync(scan));
  const turned = await PDFDocument.create();
  {
    const [emb] = await turned.embedPages([base.getPage(0)]);
    const p = turned.addPage([792, 612]); // landscape media box, shown portrait by /Rotate 90
    p.setRotation(degrees(90));
    // user space -> displayed: /Rotate 90 turns clockwise, so draw the portrait page turned counter-clockwise
    p.drawPage(emb, { x: 792, y: 0, rotate: degrees(90) });
  }
  const files = [['upright scan', new Uint8Array(readFileSync(scan))], ['scan on a /Rotate 90 page', await turned.save()]];
  for (const [tag, bytes] of files) {
    const f = path.join(tmp, 'in.pdf');
    writeFileSync(f, bytes);
    execFileSync(pdftoppm, ['-r', '300', '-gray', '-singlefile', f, path.join(tmp, 'page')]);
    const pgm = readFileSync(path.join(tmp, 'page.pgm'));
    const head = /^P5\s+(\d+)\s+(\d+)\s+255\s/.exec(pgm.subarray(0, 40).toString('latin1'));
    const W = +head[1], H = +head[2], off = head[0].length;
    const src = await addSource(bytes, tag);
    const rec = recOf(src, 0);
    const page = await pdf.getPage(rec);
    const f0 = pdf.fullSize(rec);
    const s = W / f0.w;
    ok(Math.abs(H / s - f0.h) < 1, `${tag}: pdftoppm image is the page as displayed (${W}x${H})`);
    const t1 = Date.now();
    const r = await worker.recognize(pgm, {}, { blocks: true, text: false });
    const ms = Date.now() - t1;
    const words = ocr.wordsFromBlocks(r.data.blocks);
    console.log(`${tag}: recognised ${words.length} words in ${ms} ms`);
    const lib = await PDFDocument.load(bytes, { updateMetadata: false });
    const n = await ocr.addTextLayer(lib, 0, words, g.invert(pdf.pageMatrix(page, rec, s)));
    ok(n > 300, `${tag}: drew ${n} words`);
    const out = await addSource(await lib.save(), 'ocr-out.pdf');
    const items = await readBack({ ...rec, src: out }, s);
    const text = items.map((it) => it.str).join(' ').replace(/\s+/g, ' ');
    for (const w of ['Bash', 'Introduction', 'interpreter', 'Bourne-Again', 'operating system']) ok(text.includes(w), `${tag}: text layer contains "${w}"`);
    // every read-back item sits on ink: the image under its box is not blank paper
    const inkIn = (x0, y0, x1, y1) => {
      let dark = 0, all = 0;
      for (let y = Math.max(0, Math.floor(y0)); y < Math.min(H, Math.ceil(y1)); y++) {
        for (let x = Math.max(0, Math.floor(x0)); x < Math.min(W, Math.ceil(x1)); x++) { all++; if (pgm[off + y * W + x] < 128) dark++; }
      }
      return all ? dark / all : 0;
    };
    let onInk = 0, checked = 0;
    for (const it of items) {
      if (it.str.trim().length < 3) continue;
      checked++;
      const x0 = Math.min(it.a[0], it.b[0]), x1 = Math.max(it.a[0], it.b[0]);
      const fr = inkIn(x0, Math.min(it.a[1], it.b[1]) - it.h * 0.7, x1, Math.max(it.a[1], it.b[1]));
      const above = inkIn(x0, Math.min(it.a[1], it.b[1]) - it.h * 2.2, x1, Math.min(it.a[1], it.b[1]) - it.h * 1.5);
      if (fr > 0.04 && fr > above) onInk++;
    }
    ok(checked > 50 && onInk / checked > 0.9, `${tag}: ${onInk} of ${checked} text items sit on ink`);
    // lines: as many as tesseract found, single spaces, the first body line whole
    const tLines = ocr.linesOf(words).length;
    ok(Math.abs(items.lines.length - tLines) <= tLines * 0.1, `${tag}: ${items.lines.length} text lines read back for ${tLines} recognised lines`);
    ok(items.lines.every((l) => !/\s\s/.test(l)), `${tag}: words separated by single spaces`);
    const body = 'Bash is the shell, or command language interpreter, that will appear in the GNU operating system.';
    ok(items.lines.includes(body), `${tag}: the first body line reads back as one line: ${JSON.stringify(items.lines.find((l) => l.startsWith('Bash is the')))}`);
    if (process.env.DBG) console.log(items.lines.slice(0, 12).join('\n'));
    // word starts as the text layer / search boxes see them, against the recognised boxes
    const mw = modelWords(items, widthOf);
    const errs = [], endErrs = [];
    for (const w of words) {
      const by = w.base ? w.base.y0 + ((w.box.x0 - w.base.x0) * (w.base.y1 - w.base.y0)) / (w.base.x1 - w.base.x0) : w.box.y1;
      const near = mw.filter((m) => m.text === w.text && Math.abs(m.a[1] - by) < 3 * s && Math.abs(m.a[0] - w.box.x0) < 30 * s);
      if (!near.length) continue;
      const m = near.reduce((p, q) => (Math.abs(q.a[0] - w.box.x0) < Math.abs(p.a[0] - w.box.x0) ? q : p));
      errs.push(Math.abs(m.a[0] - w.box.x0) / s);
      if (process.env.DBG && Math.abs(m.a[0] - w.box.x0) / s > 2) console.log('outlier', w.text, (m.a[0] - w.box.x0) / s, JSON.stringify(items.filter((it) => Math.abs(it.a[1] - m.a[1]) < s).map((it) => [it.str, Math.round(it.a[0] / s), Math.round(it.b[0] / s)])), JSON.stringify(words.filter((x) => Math.abs(x.box.y1 - w.box.y1) < 3 * s).map((x) => [x.text, Math.round(x.box.x0 / s), Math.round(x.box.x1 / s)])));
      endErrs.push(Math.abs(m.b[0] - w.box.x1) / s);
    }
    const st = stats(errs), en = stats(endErrs);
    console.log(`${tag}: word start error as the text layer places words: ${fmt(st)}; word end: ${fmt(en)}`);
    // a few words share an item with the one before (a gap over ~2x the line's narrowest, e.g. after a bullet) and
    // are spread evenly over it, hence the max
    ok(st.n > words.length * 0.95 && st.p95 < 0.5 && en.p95 < 1.5, `${tag}: text-layer word starts within 0.5 pt (p95) and ends within 1.5 pt (p95) of the recognised boxes`);
    if (tag === 'upright scan') {
      const file = path.join(tmp, 'out.pdf');
      writeFileSync(file, await lib.save());
      const pw = popplerWords(file);
      const e2 = [];
      for (const w of words) {
        const near = pw.filter((p) => p.text === w.text && Math.abs(p.x0 * s - w.box.x0) < 30 * s && Math.abs(p.y1 * s - w.box.y1) < 6 * s);
        if (near.length) e2.push(Math.min(...near.map((p) => Math.abs(p.x0 * s - w.box.x0))) / s);
      }
      const st2 = stats(e2);
      console.log(`${tag}: word start error as pdftotext reads the file: ${fmt(st2)}`);
      // exact, except a word moved right to keep a space after a one-letter word that overlaps it ("— The")
      ok(st2.n > words.length * 0.9 && st2.p95 < 0.1 && st2.max < 2.5, `${tag}: pdftotext word starts within 0.1 pt (p95) of the recognised boxes`);
    }
    const intro = items.find((it) => it.str.includes('Introduction'));
    ok(intro && intro.a[0] < intro.b[0] && Math.abs(intro.a[1] - intro.b[1]) < 3, `${tag}: "Introduction" runs left to right, level, as displayed`);
  }
  await worker.terminate();
  rmSync(path.join(tmp, 'page.pgm'), { force: true });
}

// ---- the kept engine (ocr.ts engineCache), with a stubbed worker factory ----------------------------------------
{
  const made = []; // every engine the factory was asked for
  const factory = (langs, onStatus) => {
    const m = { key: langs.join('+'), terminated: 0, onStatus };
    const p = new Promise((resolve, reject) => {
      m.start = () => resolve((m.engine = { recognize: async () => [], terminate: async () => { m.terminated++; } }));
      m.break = () => reject(new Error('no engine'));
    });
    made.push(m);
    return p;
  };
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const alive = () => made.filter((m) => m.engine && !m.terminated).length;
  const c = ocr.engineCache(factory);
  const both = ['eng', 'deu'];

  // panel opened (warm), opened again, run started while still warming: one worker
  const w1 = c.warm(both), w2 = c.warm(both);
  const status = [];
  const pending = c.lease(both, (st, p) => status.push([st, p]));
  ok(made.length === 1 && !c.ready(both), 'engine: warming and a run that starts meanwhile share one start');
  made[0].onStatus('loading language traineddata', 0.5);
  made[0].start();
  const a = await pending;
  ok(await w1 && await w2 && c.ready(both) && a.engine === made[0].engine, 'engine: the run gets the warmed worker');
  made[0].onStatus('late', 1);
  ok(status.length === 1 && status[0][0] === 'loading language traineddata', 'engine: the waiting run hears the start-up status, and no more afterwards');
  a.release(); a.release();
  for (let i = 0; i < 5; i++) await c.warm(both); // opened and closed again and again
  const b = await c.lease(both);
  ok(made.length === 1 && b.engine === a.engine && alive() === 1, 'engine: kept after a run and across panel openings');
  b.release();

  // another language: the idle one goes, never more than the one in use plus the new one
  const w3 = c.warm(['eng']);
  await tick();
  ok(made.length === 2 && made[0].terminated === 1 && !c.ready(both), 'engine: other languages retire the idle worker');
  const w4 = c.warm(['deu']); // switched again before 'eng' had started
  made[1].start(); await w3; await tick();
  ok(made[1].terminated === 1, 'engine: a worker retired while starting is terminated once it is up');
  made[2].start(); await w4;
  const d = await c.lease(['deu']);
  const w5 = c.warm(['eng']);
  await tick();
  ok(made[2].terminated === 0, 'engine: a worker in use is not terminated under the run');
  d.release(); await tick();
  ok(made[2].terminated === 1, 'engine: ...but as soon as it is released');
  made[3].start(); await w5;
  ok(alive() === 1, 'engine: one worker alive');

  // a recognition that failed: do not keep that worker
  const e = await c.lease(['eng']);
  e.release(true); await tick();
  ok(made[3].terminated === 1 && !c.ready(['eng']), 'engine: a broken worker is dropped');

  // a start that fails is forgotten and reported to the run, quietly to the warm-up
  const w6 = c.warm(['eng']);
  const f = c.lease(['eng']).then(() => 'leased', (err) => err.message);
  made[4].break();
  ok((await w6) === false && (await f) === 'no engine', 'engine: a failed start resolves warm to false and rejects the run');
  const g2 = c.lease(['eng']);
  ok(made.length === 6, 'engine: the next call tries again');
  made[5].start();
  (await g2).release();
  ok(alive() === 1 && made.every((m) => m.terminated <= 1), 'engine: nothing leaked, nothing terminated twice');
}

console.log(fail ? `${fail} FAILED, ${pass} passed` : `all passed (${pass})`);
process.exit(fail ? 1 : 0);

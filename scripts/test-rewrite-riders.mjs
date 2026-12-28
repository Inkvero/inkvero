// Raised and lowered runs ride with their line in Rewrite text:  node scripts/test-rewrite-riders.mjs [outDir]
// A footnote mark or subscript set in its own text matrix on a line moves with the line's text when Replace all
// (replace.replaceAll with mode 'rewrite') makes a word before it longer or shorter: the gap before the mark and
// the gap after it stay as they were (measured on pdf.js's positions in the saved file) and the rendered line equals
// the same line laid out directly. Fixtures are built here: a raised and a lowered mark in their own Tm, a rise set
// with Ts (already one line, a guard), and a lowered, larger glyph between two words (groff's circumflex).
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { writeFileSync, readFileSync, readdirSync, existsSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { skipScript } from './lib/tools.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.resolve(process.argv[2] ?? path.join(root, 'node_modules/.tmp/test-rewrite-riders'));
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
// Enough of a DOM for actions.ts and replace.ts; text widths measured on a canvas are irrelevant here.
globalThis.document = {
  activeElement: null, body: { appendChild() {} }, getElementById: () => null,
  createElement: () => ({ getContext: () => ({ font: '', measureText: () => ({ width: 0 }) }) }),
};
skipScript('rewrite rider checks', { tools: ['pdftotext', 'pdftoppm'] });

const { PDFDocument, PDFName, StandardFonts } = await import('pdf-lib');
const pdf = await import('../packages/pdf-editor/src/pdf.ts');
const store = await import('../packages/pdf-editor/src/store.ts');
const { replaceAll } = await import('../packages/pdf-editor/src/replace.ts');

let failures = 0;
const ok = (cond, msg, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}${extra ? '  ' + extra : ''}`); if (!cond) failures++; };

const textOf = (bytes) => execFileSync('pdftotext', [file(bytes, `out-${Date.now()}-${Math.random().toString(36).slice(2)}.pdf`), '-'], { encoding: 'utf8' });
const W = 612, H = 792, SIZE = 12, SMALL = 7;
const G1 = 1.5, G2 = 2.0; // gap before and after a mark, as the document has it

/** A one-page Helvetica document whose content is written by `draw({F, enc, width})`. */
async function fixture(draw) {
  const d = await PDFDocument.create();
  const hv = await d.embedFont(StandardFonts.Helvetica);
  const page = d.addPage([W, H]);
  const F = page.node.newFontDictionary(hv.name, hv.ref).decodeText();
  const enc = (s) => hv.encodeText(s).toString();
  const width = (s, size = SIZE) => hv.widthOfTextAtSize(s, size);
  const content = draw({ F, enc, width });
  page.node.set(PDFName.of('Contents'), d.context.register(d.context.flateStream(new TextEncoder().encode(content))));
  return await d.save();
}
async function open(bytes, name) {
  const src = await pdf.addSource(new Uint8Array(bytes), name);
  const pages = [{ id: `${name}#0`, src, index: 0, rot: 0, crop: null }];
  store.resetDoc({ pages, objs: [], forms: {} }, name);
}
const savedBytes = () => { const st = store.getState().doc; return pdf.sources[st.pages[0].src].bytes; };
const file = (bytes, name) => { const f = path.join(OUT, name); writeFileSync(f, bytes); return f; };

const pdfjs = await import(legacy);
/** pdf.js's text items with text, by line (rounded baseline), left to right: [{ str, x, end, y }]. */
async function items(bytes) {
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes), standardFontDataUrl: assets + 'standard_fonts/', useSystemFonts: false, verbosity: 0 }).promise;
  const tc = await (await doc.getPage(1)).getTextContent();
  return tc.items.filter((i) => i.str.trim()).map((i) => ({ str: i.str, x: i.transform[4], end: i.transform[4] + i.width, y: i.transform[5] }));
}
/** The gaps between neighbouring items of the line whose first item reads `lead`. */
async function gapsOf(bytes, lead) {
  const all = await items(bytes);
  const first = all.find((i) => i.str.startsWith(lead));
  const row = all.filter((i) => Math.abs(i.y - first.y) < 8).sort((a, b) => a.x - b.x);
  return { row, gaps: row.slice(1).map((it, n) => it.x - row[n].end) };
}
const same = (a, b, tol) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= tol);
const fixed = (a) => a.map((v) => Math.round(v * 100) / 100);

/** Grey pixels of page 1 at 144 dpi. */
function render(bytes, name) {
  const f = file(bytes, name + '.pdf');
  const prefix = path.join(OUT, name);
  execFileSync('pdftoppm', ['-gray', '-r', '144', '-f', '1', '-l', '1', f, prefix]);
  const pgm = readdirSync(OUT).filter((n) => n.startsWith(name + '-') && n.endsWith('.pgm'))[0];
  const buf = readFileSync(path.join(OUT, pgm));
  // P5\nW H\n255\n
  let at = 0; const tok = []; while (tok.length < 4) { while (/\s/.test(String.fromCharCode(buf[at]))) at++; let s = ''; while (!/\s/.test(String.fromCharCode(buf[at]))) s += String.fromCharCode(buf[at++]); tok.push(s); } at++;
  return { w: +tok[1], h: +tok[2], px: buf.subarray(at) };
}
const diffPixels = (a, b) => { let n = 0; for (let i = 0; i < a.px.length; i++) if (Math.abs(a.px[i] - b.px[i]) > 96) n++; return n; };
const inkPixels = (a) => a.px.reduce((n, v) => n + (v < 128 ? 1 : 0), 0);

/** Line 1: "Cheque <word>", a raised "11" in its own Tm, "650.00" on the baseline. Line 2: "Account <word>", a lowered
 *  "a" in its own Tm, "rest 12.50". With `ts`, the marks are one operator run with a rise instead of their own Tm. */
const DOC = (word, mode) => ({ F, enc, width }) => {
  let c = '';
  const L1 = `Cheque ${word}`, L2 = `Account ${word}`;
  const m1 = 50 + width(L1) + G1, m2 = 50 + width(L2) + G1;
  if (mode === 'ts') {
    c += `BT /${F} ${SIZE} Tf 1 0 0 1 50 700 Tm ${enc(L1)} Tj /${F} ${SMALL} Tf 3.6 Ts ${enc('11')} Tj 0 Ts /${F} ${SIZE} Tf ${enc(' 650.00')} Tj ET\n`;
    c += `BT /${F} ${SIZE} Tf 1 0 0 1 50 650 Tm ${enc(L2)} Tj /${F} ${SMALL} Tf -2.5 Ts ${enc('a')} Tj 0 Ts /${F} ${SIZE} Tf ${enc(' rest 12.50')} Tj ET\n`;
    return c;
  }
  c += `BT /${F} ${SIZE} Tf 1 0 0 1 50 700 Tm ${enc(L1)} Tj ET\n`;
  c += `BT /${F} ${SMALL} Tf 1 0 0 1 ${m1} 703.6 Tm ${enc('11')} Tj ET\n`;
  c += `BT /${F} ${SIZE} Tf 1 0 0 1 ${m1 + width('11', SMALL) + G2} 700 Tm ${enc('650.00')} Tj ET\n`;
  c += `BT /${F} ${SIZE} Tf 1 0 0 1 50 650 Tm ${enc(L2)} Tj ET\n`;
  c += `BT /${F} ${SMALL} Tf 1 0 0 1 ${m2} 647.5 Tm ${enc('a')} Tj ET\n`;
  c += `BT /${F} ${SIZE} Tf 1 0 0 1 ${m2 + width('a', SMALL) + G2} 650 Tm ${enc('rest 12.50')} Tj ET\n`;
  return c;
};

// ---- 1. a raised and a lowered mark in their own Tm, 2. the same set with Ts (a guard) ---------------------------
for (const [mode, label] of [['tm', 'own Tm'], ['ts', 'rise (Ts)']]) {
  const orig = await fixture(DOC('00660', mode));
  const before = [(await gapsOf(orig, 'Cheque')).gaps, (await gapsOf(orig, 'Account')).gaps];
  console.log(`${label}: gaps in the original ${JSON.stringify(before.map(fixed))}`);
  for (const word of ['0066012345', '7']) {
    await open(orig, `riders-${mode}.pdf`);
    const res = await replaceAll('00660', word, { mode: 'rewrite' });
    ok(res.replaced === 2 && res.skipped === 0, `${label}: "00660" -> "${word}" replaced on both lines`, `${res.replaced}, ${res.skipped}`);
    const out = savedBytes();
    const after = [(await gapsOf(out, 'Cheque')).gaps, (await gapsOf(out, 'Account')).gaps];
    console.log(`${label} -> ${word}: gaps after ${JSON.stringify(after.map(fixed))}`);
    ok(same(before[0], after[0], 0.5), `${label} -> "${word}": the raised mark keeps its gaps to the text before and after it (within 0.5 pt)`);
    ok(same(before[1], after[1], 0.5), `${label} -> "${word}": the lowered mark keeps its gaps (within 0.5 pt)`);
    ok(after.every((g) => g.every((v) => v > -0.01)), `${label} -> "${word}": no mark touches the text next to it`);
    // the line as laid out directly with the new word
    const direct = await fixture(DOC(word, mode));
    const a = render(out, `r-${mode}-${word}-out`), b = render(direct, `r-${mode}-${word}-direct`);
    const bad = diffPixels(a, b);
    ok(a.w === b.w && a.h === b.h && bad <= 0.002 * inkPixels(b), `${label} -> "${word}": the rendered lines equal the same lines laid out directly (no glyph of a mark over a glyph of the text)`, `${bad} pixels differ of ${inkPixels(b)} inked`);
  }
}

// ---- 3. groff's lowered, larger circumflex between two words -------------------------------------------------------
{
  const G = (F, enc, width) => {
    const big = SIZE * 1.2, drop = 0.42 * big, wc = width('ˆ', big), w1 = width('string1'), w2 = width('string2');
    let x = 50, c = '';
    const put = (s, size, y, w) => { c += `BT /${F} ${size} Tf 1 0 0 1 ${x} ${y} Tm ${enc(s)} Tj ET\n`; x += w; };
    put('ˆ', big, 700 - drop, wc); put('string1', SIZE, 700, w1); put('ˆ', big, 700 - drop, wc); put('string2', SIZE, 700, w2); put('ˆ', big, 700 - drop, wc);
    return c;
  };
  const bytes = await fixture(({ F, enc, width }) => G(F, enc, width));
  await open(bytes, 'groff.pdf');
  const res = await replaceAll('string', 'text', { mode: 'rewrite' });
  const t = textOf(savedBytes()).replace(/\s+/g, '');
  console.log(`groff: replaced ${res.replaced}, skipped ${res.skipped}, text "${t}"`);
  ok(res.replaced === 2 && res.skipped === 0, 'groff kind: both words are found and replaced', `${res.replaced}, ${res.skipped}`);
  ok(t === 'ˆtext1ˆtext2ˆ', 'groff kind: the saved text reads as the replaced words between the circumflexes (spacing aside)', JSON.stringify(t));
}

console.log(failures ? `${failures} failed` : 'all passed');
process.exit(failures ? 1 : 0);

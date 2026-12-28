// Find panel and Replace all agree in Rewrite text:  node scripts/test-rewrite-count.mjs [outDir]
// In Rewrite text the panel's count (actions.previewMatches with mode 'rewrite') must equal what Replace all
// (replace.replaceAll with mode 'rewrite') reports as replaced plus skipped, its highlight boxes must lie over the
// glyphs of the matches it counts, and the estimate of lines run past the paragraph edge must count only lines that
// change. Fixtures are built here: letter-spaced words (Tc, and one Td per glyph), a line under the patch of an
// earlier edit with its text object, and hidden text next to a visible paragraph.
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { skipScript } from './lib/tools.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.resolve(process.argv[2] ?? path.join(root, 'node_modules/.tmp/test-rewrite-count'));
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
skipScript('rewrite count checks', { tools: ['pdftotext'] });

const { PDFDocument, PDFName, StandardFonts } = await import('pdf-lib');
const pdf = await import('../packages/pdf-editor/src/pdf.ts');
const store = await import('../packages/pdf-editor/src/store.ts');
const { previewMatches } = await import('../packages/pdf-editor/src/actions.ts');
const { replaceAll } = await import('../packages/pdf-editor/src/replace.ts');

let failures = 0;
const ok = (cond, msg, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}${extra ? '  ' + extra : ''}`); if (!cond) failures++; };

const W = 612, H = 792, SIZE = 12;
// Helvetica's ascender and descender (per 1000): the glyph box of a line of text, from the font's own metrics
const ASC = 0.718 * SIZE, DESC = 0.207 * SIZE;

/** A one-page document in Helvetica whose content is written by `draw(F, enc, width)`; returns the bytes and the
 *  glyph boxes (display space, top-left origin) the drawing reports for each word it places. */
async function fixture(draw) {
  const d = await PDFDocument.create();
  const hv = await d.embedFont(StandardFonts.Helvetica);
  const page = d.addPage([W, H]);
  const F = page.node.newFontDictionary(hv.name, hv.ref).decodeText();
  const enc = (s) => hv.encodeText(s).toString();
  const width = (s) => hv.widthOfTextAtSize(s, SIZE);
  const words = [];
  /** glyph box of a word from x0 to x1 on baseline y (PDF space) */
  const word = (x0, x1, y) => words.push({ x: x0, y: H - y - ASC, w: x1 - x0, h: ASC + DESC });
  const content = draw({ F, enc, width, word });
  page.node.set(PDFName.of('Contents'), d.context.register(d.context.flateStream(new TextEncoder().encode(content))));
  return { bytes: await d.save(), words };
}

async function open(bytes, name, objs = () => []) {
  const src = await pdf.addSource(new Uint8Array(bytes), name);
  const pages = [{ id: `${name}#0`, src, index: 0, rot: 0, crop: null }];
  store.resetDoc({ pages, objs: objs(pages[0].id), forms: {} }, name);
  return { src, page: pages[0].id };
}

const centreIn = (b, r, pad) => {
  const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
  return cx >= r.x - pad && cx <= r.x + r.w + pad && cy >= r.y - pad && cy <= r.y + r.h + pad;
};
/** The panel's count and boxes in Rewrite text, then Replace all in Rewrite text. */
async function panelThenReplace(q, r, o = {}) {
  const count = await previewMatches(q, { ...o, mode: 'rewrite' }, false);
  const boxes = store.getState().ui.hits.map((h) => ({ ...h }));
  const res = await replaceAll(q, r, { ...o, mode: 'rewrite' });
  return { count, boxes, res };
}
/** Each box over the glyphs of exactly one counted match, and each such match with exactly one box. */
function boxesOverWords(label, boxes, words) {
  const pairs = boxes.map((b) => words.filter((w) => centreIn(b, w, 1)).length);
  const per = words.map((w) => boxes.filter((b) => centreIn(b, w, 1)).length);
  ok(pairs.every((n) => n === 1) && per.every((n) => n === 1), `${label}: every box's centre lies inside one match's glyph box (grown by 1 pt), one box per match`,
    `boxes per match ${JSON.stringify(per)}, matches per box ${JSON.stringify(pairs)}`);
}
const textOf = (bytes) => {
  const f = path.join(OUT, `out-${Date.now()}-${Math.random().toString(36).slice(2)}.pdf`);
  writeFileSync(f, bytes);
  return execFileSync('pdftotext', [f, '-'], { encoding: 'utf8' });
};

// ---- 1. letter-spaced words -------------------------------------------------------------------------------------
{
  const { bytes, words } = await fixture(({ F, enc, width, word }) => {
    let c = `BT /${F} ${SIZE} Tf 1 0 0 1 50 700 Tm ${enc('Invoice 1001 for services')} Tj ET\n`;
    word(50, 50 + width('Invoice'), 700);
    // the whole word in one operator, letters set apart by character spacing (Tc)
    const tc = 3, letters = [...'INVOICE'];
    c += `BT /${F} ${SIZE} Tf ${tc} Tc 1 0 0 1 50 660 Tm ${enc('INVOICE')} Tj 0 Tc ET\n`;
    word(50, 50 + letters.reduce((a, ch) => a + width(ch) + tc, 0) - tc, 660);
    // one operator per letter, each moved on with its own Td
    const gap = 2;
    c += `BT /${F} ${SIZE} Tf 1 0 0 1 50 620 Tm`;
    for (const ch of letters) c += ` ${enc(ch)} Tj ${width(ch) + gap} 0 Td`;
    c += ' ET\n';
    word(50, 50 + letters.reduce((a, ch) => a + width(ch) + gap, 0) - gap, 620);
    return c;
  });
  writeFileSync(path.join(OUT, 'letter-spaced.pdf'), bytes);
  await open(bytes, 'letter-spaced.pdf');
  const { count, boxes, res } = await panelThenReplace('invoice', 'Receipt');
  console.log(`letter-spaced: panel ${count}, boxes ${boxes.length}, replaced ${res.replaced}, skipped ${res.skipped}${res.reason ? ` (${res.reason})` : ''}`);
  ok(count === res.replaced + res.skipped, 'letter-spaced: panel count = replaced + skipped', `${count} vs ${res.replaced}+${res.skipped}`);
  ok(res.replaced === 3 && res.skipped === 0, 'letter-spaced: all three words (plain, Tc, Td per letter) are replaced', `${res.replaced}, ${res.skipped}`);
  ok(boxes.length === count, 'letter-spaced: one box per counted match (no text objects)', `${boxes.length} vs ${count}`);
  boxesOverWords('letter-spaced', boxes, words);
}

// ---- 2. a line under an earlier edit's patch, with its text object ----------------------------------------------
{
  const line = 'Total due on this invoice today';
  let edited;
  const { bytes, words } = await fixture(({ F, enc, width, word }) => {
    edited = { x: 50, y: 700, w: width(line) };
    const at = 50 + width('Second ');
    word(at, at + width('invoice'), 650);
    return `BT /${F} ${SIZE} Tf 1 0 0 1 50 700 Tm ${enc(line)} Tj ET\nBT /${F} ${SIZE} Tf 1 0 0 1 50 650 Tm ${enc('Second invoice line')} Tj ET\n`;
  });
  writeFileSync(path.join(OUT, 'edited-line.pdf'), bytes);
  // What Edit text leaves on the page: the line's original under a patch, its text in a text object on top.
  const base = { rot: 0, color: '#000000', fill: '#ffffff', stroke: 0, font: 'Helvetica', size: SIZE, bold: false, italic: false };
  const box = { x: edited.x - 1, y: H - edited.y - ASC - 1, w: edited.w + 2, h: ASC + DESC + 2 };
  const { src } = await open(bytes, 'edited-line.pdf', (page) => [
    { ...base, ...box, id: 'patch', page, type: 'whiteout' },
    { ...base, ...box, id: 'lifted', page, type: 'text', fill: '', text: line },
  ]);
  const { count, boxes, res } = await panelThenReplace('invoice', 'Receipt');
  console.log(`edited line: panel ${count}, boxes ${boxes.length}, replaced ${res.replaced}, skipped ${res.skipped}`);
  ok(count === res.replaced + res.skipped, 'edited line: panel count = replaced + skipped (the match under the patch is in neither)', `${count} vs ${res.replaced}+${res.skipped}`);
  ok(count === 2, 'edited line: the panel counts the uncovered line and the text object', `${count}`);
  ok(boxes.length === count - 1, 'edited line: boxes = count minus the text object\'s match', `${boxes.length} vs ${count} - 1`);
  boxesOverWords('edited line', boxes, words);
  const st = store.getState().doc;
  const after = textOf(pdf.sources[st.pages[0].src].bytes);
  ok(st.pages[0].src !== src && !/invoice/i.test(after) && (after.match(/Receipt/g) ?? []).length === 2,
    'edited line: the page\'s own text under the patch is rewritten too (the old word leaves the file)', JSON.stringify(after.trim()));
  ok(st.objs.find((o) => o.id === 'lifted')?.text === 'Total due on this Receipt today', 'edited line: the text object is replaced');
}

// ---- 3. hidden text and the overflow estimate --------------------------------------------------------------------
{
  const { bytes, words } = await fixture(({ F, enc, width, word }) => {
    // a visible paragraph of three lines; the middle one ends in the match, so a longer word runs past the edge
    const para = ['Payment terms are thirty days net from', 'the date shown on the enclosed invoice', 'unless agreed otherwise in writing now.'];
    let c = '';
    para.forEach((t, i) => { c += `BT /${F} ${SIZE} Tf 1 0 0 1 50 ${700 - 14 * i} Tm ${enc(t)} Tj ET\n`; });
    const at = 50 + width('the date shown on the enclosed ');
    word(at, at + width('invoice'), 686);
    // hidden text (render mode 3, as in a scan's text layer): four lines each ending in the match
    for (let i = 0; i < 4; i++) {
      const t = 'Hidden layer line with a matching invoice';
      c += `BT 3 Tr /${F} ${SIZE} Tf 1 0 0 1 50 ${500 - 14 * i} Tm ${enc(t)} Tj ET\n`;
      const x = 50 + width('Hidden layer line with a matching ');
      word(x, x + width('invoice'), 500 - 14 * i);
    }
    return c;
  });
  writeFileSync(path.join(OUT, 'hidden.pdf'), bytes);
  await open(bytes, 'hidden.pdf');
  const { count, boxes, res } = await panelThenReplace('invoice', 'invoice receipt', { wholeWord: true });
  console.log(`hidden: panel ${count}, boxes ${boxes.length}, replaced ${res.replaced}, skipped ${res.skipped}, overflowed ${res.overflowed ?? 0}${res.reason ? ` (${res.reason})` : ''}`);
  ok(count === res.replaced + res.skipped, 'hidden: panel count = replaced + skipped', `${count} vs ${res.replaced}+${res.skipped}`);
  ok(res.replaced === 1 && res.skipped === 4, 'hidden: the visible match is replaced, the four hidden ones skipped', `${res.replaced}, ${res.skipped}`);
  ok(boxes.length === count, 'hidden: one box per counted match', `${boxes.length} vs ${count}`);
  boxesOverWords('hidden', boxes, words);
  ok((res.overflowed ?? 0) === 1, 'hidden: the overflow estimate counts only the line that changes (not the hidden lines left alone)', `overflowed ${res.overflowed ?? 0}`);
}

console.log(failures ? `${failures} failed` : 'all passed');
process.exit(failures ? 1 : 0);

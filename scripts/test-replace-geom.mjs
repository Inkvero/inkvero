// Find / cover-replace geometry on skewed pages (packages/pdf-editor/src/replace.ts) in Node:  node scripts/test-replace-geom.mjs
// Covers search hit boxes (findMatches), the "already covered by a patch" filter and the straight-as-displayed
// test (shownQuarter). The cover-mode render, colour sampling and text-object placement need a real canvas and
// are browser-only.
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
// replace.ts measures text with a canvas to place characters inside a fragment: a proportional stand-in will do
globalThis.document = { createElement: () => ({ getContext: () => ({ font: '', measureText: (t) => ({ width: t.length * 50 }) }) }) };

const { PDFDocument, StandardFonts, degrees } = await import('pdf-lib');
const pdf = await import('../packages/pdf-editor/src/pdf.ts');
const store = await import('../packages/pdf-editor/src/store.ts');
const ops = await import('../packages/pdf-editor/src/ops.ts');
const g = await import('../packages/pdf-editor/src/geom.ts');
const { findMatches, shownQuarter } = await import('../packages/pdf-editor/src/replace.ts');

let pass = 0, fail = 0;
const ok = (c, msg) => { if (c) pass++; else { fail++; console.log('FAIL', msg); } };
const near = (a, b, e = 1e-6) => Math.abs(a - b) <= e;

// fixture: a long line drawn at 3 degrees (as a tilted scan's OCR layer would be) and a straight control line
const TILT = 'Tilted line of scanned text that runs across most of the page width';
const STRAIGHT = 'Straight control line of text set horizontally on the page';
const SIZE = 12;
const d = await PDFDocument.create();
const helv = await d.embedFont(StandardFonts.Helvetica);
const pg = d.addPage([612, 400]);
pg.drawText(TILT, { x: 40, y: 120, size: SIZE, font: helv, rotate: degrees(3) });
pg.drawText(STRAIGHT, { x: 40, y: 320, size: SIZE, font: helv });
const doc = await pdf.pdfjs.getDocument({ data: await d.save(), standardFontDataUrl: path.join(root, 'node_modules/pdfjs-dist/standard_fonts/') }).promise;
const pages = [];
for (let i = 1; i <= doc.numPages; i++) {
  const p = await doc.getPage(i); const vp = p.getViewport({ scale: 1 });
  pages.push({ w: vp.width, h: vp.height, rotate: p.rotate });
}
pdf.sources.push({ name: 'skewtext.pdf', bytes: new Uint8Array(), pdf: doc, pages });
const src = pdf.sources.length - 1;
const [base] = ops.pagesOfSource(src);
const page = await pdf.getPage(base);
const tc = await page.getTextContent();
const items = Object.fromEntries(tc.items.filter((it) => it.str).map((it) => [it.str, it]));
ok(items[TILT] && items[STRAIGHT], 'fixture: one text item per line');
const style = tc.styles[items[TILT].fontName] ?? {};
const asc = style.ascent || 0.9, desc = style.descent || -0.22, lineH = (asc - desc) * SIZE;

/** Display box of a whole item: corners of its text frame through M (independent of replace.ts). */
function frameRect(M, it) {
  const t = it.transform, a = Math.atan2(t[1], t[0]), c = Math.cos(a), s = Math.sin(a), h = it.height || Math.hypot(t[2], t[3]);
  const pts = [[0, desc * h], [it.width, desc * h], [0, asc * h], [it.width, asc * h]]
    .map(([u, v]) => g.apply(M, t[4] + u * c - v * s, t[5] + u * s + v * c));
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
}
/** The pre-skew computation: axis-aligned box in USER space, mapped with the viewport. */
function oldRect(vp, it) {
  const t = it.transform, a = Math.atan2(t[1], t[0]), c = Math.cos(a), s = Math.sin(a), h = it.height || Math.hypot(t[2], t[3]);
  const pts = [[0, desc * h], [it.width, desc * h], [0, asc * h], [it.width, asc * h]].map(([u, v]) => [t[4] + u * c - v * s, t[5] + u * s + v * c]);
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  return pdf.toViewRect(vp, [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]);
}
const sameRect = (a, b, e = 1e-6) => near(a.x, b.x, e) && near(a.y, b.y, e) && near(a.w, b.w, e) && near(a.h, b.h, e);
const angleOf = (it) => Math.atan2(it.transform[1], it.transform[0]);
const hitFor = async (rec, q) => { const r = await findMatches(q, { page: rec.id }); return r.hits; };

// sign check against pageMatrix itself: with skew +3 the tilted baseline is horizontal-as-rotated on screen
{
  const rec = { ...base, id: store.uid(), skew: 3 };
  const M = pdf.pageMatrix(page, rec, 1);
  const t = items[TILT].transform, a = angleOf(items[TILT]);
  const p0 = g.apply(M, t[4], t[5]), p1 = g.apply(M, t[4] + 300 * Math.cos(a), t[5] + 300 * Math.sin(a));
  ok(near(p0[1], p1[1], 1e-6), 'skew +3 (clockwise as displayed) levels text drawn at +3 degrees');
}

for (const rot of [0, 90, 180, 270]) for (const crop of [null, { x: 20, y: 30, w: 300, h: 250 }]) {
  const tag = `rot ${rot} crop ${!!crop}: `;
  // skew 0: identical to the old computation, and the straight/skewed verdicts as before
  {
    const rec = { ...base, id: store.uid(), rot, crop };
    store.resetDoc({ pages: [rec], objs: [], forms: {} }, 't');
    const vp = pdf.makeViewport(page, rec, 1);
    for (const str of [TILT, STRAIGHT]) {
      const hits = await hitFor(rec, str);
      ok(hits.length === 1 && sameRect(hits[0], oldRect(vp, items[str])), tag + `skew 0: "${str.slice(0, 8)}" hit unchanged`);
    }
    const M = pdf.pageMatrix(page, rec, 1);
    ok(shownQuarter(M, angleOf(items[TILT])) === null, tag + 'skew 0: tilted text is skipped');
    ok(shownQuarter(M, angleOf(items[STRAIGHT])) === rot, tag + 'skew 0: straight text reads at rot (old formula: R - quarter*90)');
    // a word inside the line (offsets inside an item) as well
    const w = await hitFor(rec, 'scanned');
    ok(w.length === 1 && w[0].w > 1 && w[0].h > 1, tag + 'skew 0: sub-item match found');
  }
  // skew +3 straightens the tilted line: tight boxes where pageMatrix puts it; the control line is now tilted
  {
    const rec = { ...base, id: store.uid(), rot, crop, skew: 3 };
    store.resetDoc({ pages: [rec], objs: [], forms: {} }, 't');
    const M = pdf.pageMatrix(page, rec, 1);
    const [h] = await hitFor(rec, TILT);
    const exp = frameRect(M, items[TILT]);
    const across = rot % 180 ? h.w : h.h, along = rot % 180 ? h.h : h.w;
    ok(h && sameRect(h, exp, 1e-6), tag + 'skew 3: tilted hit lands where pageMatrix puts the text');
    ok(near(across, lineH, 1e-3), tag + `skew 3: tilted hit is one line tall (${across.toFixed(3)} vs ${lineH.toFixed(3)})`);
    ok(near(along, items[TILT].width, 1e-3), tag + 'skew 3: tilted hit is as long as the text');
    const inflated = oldRect(pdf.makeViewport(page, rec, 1), items[TILT]);
    ok((rot % 180 ? inflated.w : inflated.h) > lineH + 10, tag + 'skew 3: (a user-space box would have been >10 pt too tall)');
    const [hs] = await hitFor(rec, STRAIGHT);
    ok(hs && sameRect(hs, frameRect(M, items[STRAIGHT]), 1e-6), tag + 'skew 3: control hit follows pageMatrix too');
    ok(shownQuarter(M, angleOf(items[TILT])) === rot, tag + 'skew 3: tilted text is straight on screen -> replaceable, rot ' + rot);
    ok(shownQuarter(M, angleOf(items[STRAIGHT])) === null, tag + 'skew 3: straight text on a tilted page is skipped');
    // the word "scanned" sits inside the tilted line's box and is tight too
    const [w] = await hitFor(rec, 'scanned');
    ok(w && w.x >= h.x - 1e-6 && w.y >= h.y - 1e-6 && w.x + w.w <= h.x + h.w + 1e-6 && w.y + w.h <= h.y + h.h + 1e-6 &&
      near(rot % 180 ? w.w : w.h, lineH, 1e-3), tag + 'skew 3: sub-item hit is tight and inside the line');
    // a patch over the hit (an earlier replacement) hides it from the next search
    store.resetDoc({ pages: [rec], objs: [{ ...ops.makeObj('whiteout', rec.id, h) }], forms: {} }, 't');
    ok((await hitFor(rec, TILT)).length === 0 && (await hitFor(rec, STRAIGHT)).length === 1, tag + 'skew 3: covered match is not found again');
  }
}
// tolerance: 0.9 degrees either side of a right angle, as displayed
{
  const rec = { ...base, id: store.uid() };
  for (const [sk, want] of [[3.85, 0], [2.15, 0], [3.95, null], [2.05, null]]) {
    const M = pdf.pageMatrix(page, { ...rec, skew: sk }, 1);
    ok(shownQuarter(M, angleOf(items[TILT])) === want, `tolerance: skew ${sk} -> ${want}`);
  }
}
console.log(fail ? `${fail} FAILED, ${pass} passed` : `all passed (${pass})`);
process.exit(fail ? 1 : 0);

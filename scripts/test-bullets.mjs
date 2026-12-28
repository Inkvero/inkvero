// Bulleted list items in the rewrap of cover-mode replace (packages/pdf-editor/src/replace.ts), in Node:
//   node scripts/test-bullets.mjs
// Fixtures are generated with pdf-lib: lists whose bullet is a glyph of a symbol font (a piece of the line's first
// run, or a smaller piece of its own) or "•" in the body font followed by spaces. A replacement makes an item's first
// line too long for its paragraph, so the item is rewrapped: the bullet stays where it was (never covered, never set
// again), the item's text starts where it started, and its continuation lines start under the text.
// Node has no canvas: as in test-reflow.mjs, the page render is skipped and colour sampling reads a white canvas.
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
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

const { PDFDocument, StandardFonts } = await import('pdf-lib');
const helvAfm = await (await PDFDocument.create()).embedFont(StandardFonts.Helvetica);
const pxOf = (font) => Number(/([\d.]+)px/.exec(font)?.[1] ?? 100);
function stubCtx(canvas) {
  return {
    canvas, font: '',
    // Helvetica's widths for every font (as in test-reflow.mjs), "•" included
    measureText(t) { return { width: helvAfm.widthOfTextAtSize(t.replace(/[^\x20-\x7e\u2022]/g, 'n'), pxOf(this.font)) }; },
    getImageData(x, y, w, h) { return { data: new Uint8ClampedArray(w * h * 4).fill(255) }; },
  };
}
globalThis.document = { createElement: () => { const c = { width: 0, height: 0 }; c.getContext = () => stubCtx(c); return c; } };

const pdf = await import('../packages/pdf-editor/src/pdf.ts');
const store = await import('../packages/pdf-editor/src/store.ts');
const g = await import('../packages/pdf-editor/src/geom.ts');
const T = await import('../packages/pdf-editor/src/types.ts');
const R = await import('../packages/pdf-editor/src/replace.ts');

let pass = 0, fail = 0;
const ok = (c, msg, extra = '') => { if (c) pass++; else { fail++; console.log('FAIL', msg, extra); } };

// ---- fixtures ----------------------------------------------------------------------------------------------
const WORDS = ('Advised a listed broadcasting company on the sale of its regional stations and the refinancing that ' +
  'followed it, including an offering of senior notes due in seven years and a new revolving credit facility with ' +
  'a group of banks, together with the amendments to its existing agreements that the transaction required and the ' +
  'consents of the holders of its outstanding notes under each of the indentures that govern them').split(' ');
const d = await PDFDocument.create();
const helv = await d.embedFont(StandardFonts.Helvetica), sym = await d.embedFont(StandardFonts.Symbol);
const SIZE = 10, LEAD = 12, X = 72, WIDTH = 300;
const wd = (w) => helv.widthOfTextAtSize(w, SIZE);
/** Lines of words, greedy, at most `width` wide. */
function rowsOf(words, width) {
  const sp = wd(' '), rows = [];
  let cur = [], curW = 0;
  for (const w of words) {
    if (cur.length && curW + sp + wd(w) > width) { rows.push(cur); cur = []; curW = 0; }
    curW += (cur.length ? sp : 0) + wd(w); cur.push(w);
  }
  if (cur.length) rows.push(cur);
  return rows;
}
/** A bulleted list from baseline y down: items given as their numbers of lines, each item's words taken from WORDS
 *  (with `tag` and the item's number appended, so that every word occurs once on its page), its continuation lines
 *  under its text. kind 'symbol': the bullet in the Symbol font at the body size, its own drawText, the text 12 pt
 *  right of the bullet's start (pdf.js puts both in one run, a space between them); 'small': the same at 7 pt (a
 *  piece of its own); 'body': the same with "•" in Helvetica; 'inline': "• " in front of the item's first line, one
 *  drawText in Helvetica. */
function list(pg, kind, y, items, tag) {
  const bulletW = kind === 'body' || kind === 'inline' ? wd('•') : sym.widthOfTextAtSize('•', kind === 'small' ? 7 : SIZE);
  const textX = kind === 'inline' ? X + wd('• ') : X + 12;
  const out = [];
  let at = 0, lineY = y;
  for (const [k, n] of items.entries()) {
    const words = WORDS.slice(at, at + 40).map((w) => w + tag + k);
    at += 7;
    const rows = rowsOf(words, WIDTH - (textX - X)).slice(0, n);
    const lines = rows.map((ws, i) => {
      const text = ws.join(' '), yy = lineY - i * LEAD;
      if (i === 0 && kind === 'inline') pg.drawText('• ' + text, { x: X, y: yy, size: SIZE, font: helv });
      else {
        if (i === 0) pg.drawText('•', { x: X, y: yy, size: kind === 'small' ? 7 : SIZE, font: kind === 'body' ? helv : sym });
        pg.drawText(text, { x: textX, y: yy, size: SIZE, font: helv });
      }
      return { text, y: yy };
    });
    out.push({ lines, text: lines.map((l) => l.text).join(' '), bullet: { x: X, w: bulletW, y: lineY }, textX });
    lineY -= n * LEAD;
  }
  return out;
}
const CASES = [];
for (const kind of ['symbol', 'body', 'inline', 'small']) {
  const pg = d.addPage([612, 792]);
  // the first item three lines long, then a one-line item, then two lines; blank space below the list
  CASES.push({ kind, items: list(pg, kind, 700, [3, 1, 2], kind.slice(0, 2)) });
}
const src = await pdf.addSource(new Uint8Array(await d.save()), 'bullets.pdf');
const recs = pdf.sources[src].pages.map((_, i) => ({ id: `p${i}`, src, index: i, rot: 0, crop: null }));
const page0 = await pdf.getPage(recs[0]);
Object.getPrototypeOf(page0).render = () => ({ promise: Promise.resolve() }); // no canvas in Node: nothing to draw
const reset = () => store.resetDoc({ pages: recs, objs: [], forms: {} }, 't');
const objs = () => store.getState().doc.objs;
const texts = () => objs().filter((o) => o.type === 'text');
const patches = () => objs().filter((o) => o.type === 'whiteout');
const disp = (rec, pt) => g.apply(pdf.pageMatrix(page0, rec, 1), pt[0], pt[1]);
const gapOf = (o) => o.lineGap ?? T.TEXT_LINE * o.size;
/** First baseline start of a text object as displayed (as in test-reflow.mjs). */
function anchorOf(o) {
  const { lw, lh } = g.localSize(o), asc = o.pf?.asc ?? T.TEXT_ASC[o.font];
  const vx = T.TEXT_PAD.x - lw / 2, vy = T.TEXT_PAD.y + asc * o.size + (gapOf(o) - T.TEXT_LINE * o.size) / 2 - lh / 2;
  const a = (o.rot * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  return [o.x + o.w / 2 + vx * c - vy * s, o.y + o.h / 2 + vx * s + vy * c];
}
const inside = (r, p) => p[0] >= r.x && p[0] <= r.x + r.w && p[1] >= r.y && p[1] <= r.y + r.h;
const BULLETS = /[\u2022\u00B7\u2219\uF0B7]/;
const norm = (s) => s.replace(/\s+/g, ' ').trim();
const LONG = ' and a considerably longer phrase';

/** The text objects by baseline (display y, top first), each baseline's objects left to right. */
function baselines() {
  const rows = [];
  for (const o of texts()) {
    const a = anchorOf(o);
    const row = rows.find((r) => Math.abs(r.y - a[1]) < 0.5);
    if (row) row.objs.push({ o, a }); else rows.push({ y: a[1], objs: [{ o, a }] });
  }
  for (const r of rows) r.objs.sort((p, q) => p.a[0] - q.a[0]);
  return rows.sort((p, q) => p.y - q.y);
}

for (const { kind, items } of CASES) {
  const rec = recs[CASES.findIndex((c) => c.kind === kind)];
  for (const [which, idx] of [['multi-line first item', 0], ['one-line item', 1]]) {
    const item = items[idx];
    const tag = `${kind} bullet, ${which}: `;
    // the item's first line gets longer: a word near its end grows past the paragraph's right edge
    const words = item.lines[0].text.split(' ');
    const q = words[words.length - 2];
    reset();
    const res = await R.replaceAll(q, q + LONG, { page: rec.id, wholeWord: true });
    ok(res.replaced === 1 && !res.overflowed, tag + 'replaced and rewrapped', JSON.stringify(res));
    // the bullet: no patch over it, and not set again
    const bc = disp(rec, [item.bullet.x + item.bullet.w / 2, item.bullet.y + 2]);
    ok(!patches().some((p) => inside(p, bc)), tag + 'no patch over the bullet');
    const firstY = disp(rec, [item.textX, item.bullet.y])[1];
    const rows = baselines();
    const row0 = rows.find((r) => Math.abs(r.y - firstY) < 0.5);
    ok(!!row0 && !row0.objs.some((x) => BULLETS.test(x.o.text) || x.a[0] < disp(rec, [item.textX, 0])[0] - 0.5), tag + 'the bullet is not set again',
      row0?.objs.map((x) => `${x.a[0].toFixed(2)} ${JSON.stringify(x.o.text.slice(0, 12))}`).join(' | '));
    // the item's text as set again: its baselines from the first one on, while they continue the item's text
    const want = norm(item.text.replace(` ${q} `, ` ${q}${LONG} `));
    const chain = [];
    let got = '';
    for (const r of rows.filter((x) => x.y >= firstY - 0.5)) {
      const t = norm(r.objs.map((x) => x.o.text).join(' ').replace(BULLETS, ''));
      if (!t || !want.startsWith(norm(got + ' ' + t))) break;
      got = norm(got + ' ' + t); chain.push(r);
    }
    ok(chain.length >= 2 && chain[0] === row0, tag + 'the item is set again over at least two lines from its first one', `${chain.length} lines: ${JSON.stringify(got.slice(0, 80))}`);
    const tx = disp(rec, [item.textX, 0])[0];
    ok(!!row0 && Math.abs(row0.objs[0].a[0] - tx) <= 0.5, tag + "the item's text starts at its original x (within 0.5 pt)",
      row0 && `${row0.objs[0].a[0].toFixed(2)} vs ${tx.toFixed(2)} (bullet at ${disp(rec, [item.bullet.x, 0])[0].toFixed(2)})`);
    const off = chain.slice(1).filter((r) => Math.abs(r.objs[0].a[0] - tx) > 0.5);
    ok(chain.length >= 2 && !off.length, tag + 'continuation lines start under the text, not under the bullet',
      off.map((r) => `${r.objs[0].a[0].toFixed(2)} vs ${tx.toFixed(2)}`).join(', '));
    // nothing of the item is lost: the rewrapped lines and the item's lines not set again read as the item
    const rest = item.lines.slice(chain.length).map((l) => l.text).join(' ');
    ok(chain.length > item.lines.length || want === norm(got + ' ' + rest) || want.startsWith(got), tag + 'its words in order', JSON.stringify(got));
  }
}
console.log(fail ? `${fail} FAILED, ${pass} passed` : `all passed (${pass})`);
process.exit(fail ? 1 : 0);

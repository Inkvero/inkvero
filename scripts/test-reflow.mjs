// Lift (edit the document's own text in place) and paragraph rewrap of cover-mode replace (packages/pdf-editor/src/replace.ts), in Node:
//   node scripts/test-reflow.mjs
// Fixtures are generated with pdf-lib. Node has no canvas: the page render is skipped and colour sampling reads a
// stub canvas that is white except for "ink" rectangles a test paints into it, so geometry and layout are exact
// and colours are the defaults (background white, ink #111111). Text measuring inside a fragment uses a stand-in
// proportional to the font size; advances in the document's font come from its real glyph widths.
// Also checks that with reflow off, and for replacements that fit, results equal the committed replace.ts
// (git show HEAD:packages/pdf-editor/src/replace.ts, copied to node_modules/.tmp/replace-head.ts).
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { committed } from './lib/git.mjs';
import { bashDoc } from './lib/tools.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = path.join(root, 'node_modules/.tmp');
mkdirSync(tmp, { recursive: true });
const headCopy = path.join(tmp, 'replace-head.ts');
const headSrc = committed(root, 'packages/pdf-editor/src/replace.ts');
if (headSrc) writeFileSync(headCopy, headSrc);
else console.log('SKIP  comparisons with the committed replace.ts (no commit in this repository yet)');
const legacy = pathToFileURL(path.join(root, 'node_modules/pdfjs-dist/legacy/build/pdf.mjs')).href;
const legacyWorker = pathToFileURL(path.join(root, 'node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs')).href;
const assets = path.join(root, 'node_modules/pdfjs-dist') + '/';
registerHooks({
  resolve(spec, ctx, next) {
    if (spec.endsWith('?url')) return { url: 'data:text/javascript,export default ' + encodeURIComponent(JSON.stringify(legacyWorker)), shortCircuit: true };
    if (spec === 'pdfjs-dist') return { url: legacy, shortCircuit: true };
    if (spec.startsWith('.') && !path.extname(spec) && ctx.parentURL?.endsWith('.ts')) {
      // the committed copy of replace.ts imports the live modules next to packages/pdf-editor/src/replace.ts
      const dir = ctx.parentURL === pathToFileURL(headCopy).href ? path.join(root, 'packages/pdf-editor/src') : path.dirname(fileURLToPath(ctx.parentURL));
      const f = path.resolve(dir, spec + '.ts');
      if (existsSync(f)) return { url: pathToFileURL(f).href, shortCircuit: true };
    }
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    // Node does not strip types under node_modules: do it for the committed copy
    if (url === pathToFileURL(headCopy).href) return { format: 'module', source: stripTypeScriptTypes(readFileSync(headCopy, 'utf8')), shortCircuit: true };
    const r = next(url, ctx);
    if (url.endsWith('/src/host.ts')) return { ...r, source: String(r.source).replace('resolveAssets();', `resolveAssets(${JSON.stringify({ pdfjs: assets, pdfjsWorker: legacyWorker })});`) };
    return r;
  },
});

const { PDFDocument, StandardFonts, degrees } = await import('pdf-lib');
const helvAfm = await (await PDFDocument.create()).embedFont(StandardFonts.Helvetica);
// ---- stub canvas -------------------------------------------------------------------------------------------
/** Ink rectangles in canvas pixels (display space x 2, the sampling scale), painted #000000 on white. */
const ink = [];
const pxOf = (font) => Number(/([\d.]+)px/.exec(font)?.[1] ?? 100);
function stubCtx(canvas) {
  return {
    canvas, font: '',
    // Helvetica's widths for every font (pdf-lib's AFM metrics): close to what a browser measures for Arial
    measureText(t) { return { width: helvAfm.widthOfTextAtSize(t.replace(/[^\x20-\x7e]/g, 'n'), pxOf(this.font)) }; },
    getImageData(x, y, w, h) {
      const data = new Uint8ClampedArray(w * h * 4).fill(255);
      for (const r of ink) for (let j = Math.max(0, r.y - y); j < Math.min(h, r.y + r.h - y); j++) for (let i = Math.max(0, r.x - x); i < Math.min(w, r.x + r.w - x); i++) {
        const k = (j * w + i) * 4; data[k] = data[k + 1] = data[k + 2] = 0;
      }
      return { data };
    },
  };
}
globalThis.document = { createElement: () => { const c = { width: 0, height: 0 }; c.getContext = () => stubCtx(c); return c; } };


const pdf = await import('../packages/pdf-editor/src/pdf.ts');
const store = await import('../packages/pdf-editor/src/store.ts');
const g = await import('../packages/pdf-editor/src/geom.ts');
const T = await import('../packages/pdf-editor/src/types.ts');
const R = await import('../packages/pdf-editor/src/replace.ts');
const OLD = headSrc ? await import(pathToFileURL(headCopy).href) : null;

let pass = 0, fail = 0;
const ok = (c, msg, extra = '') => { if (c) pass++; else { fail++; console.log('FAIL', msg, extra); } };
const near = (a, b, e = 1e-6) => Math.abs(a - b) <= e;

// ---- fixtures ----------------------------------------------------------------------------------------------
const LOREM = ('Proin vehicula dolor sit amet lectus pretium, a fermentum nisi varius. Curabitur blandit tempus porttitor, ' +
  'nulla vitae elit libero, a pharetra augue. Maecenas sed diam eget risus varius blandit sit amet non magna. ' +
  'Donec ullamcorper nulla non metus auctor fringilla. Vestibulum id ligula porta felis euismod semper. Cras justo ' +
  'odio, dapibus ac facilisis in, egestas eget quam. Integer posuere erat a ante venenatis dapibus posuere velit aliquet. ' +
  'Aenean lacinia bibendum nulla sed consectetur. Etiam porta sem malesuada magna mollis euismod.').split(' ');
/** Words from `from` on, broken greedily into lines of `width` (first line indented) and set justified: each word
 *  is its own drawText at its position. All lines but the last are justified; the last too with `full`.
 *  frame(u, v) maps paragraph coordinates (u along, v up from the first baseline) to the page, `rot` degrees. */
function para(pg, font, { x, y, width, size = 10, lead = 12, indent = 0, words, full = false, rot = 0 }) {
  const sp = font.widthOfTextAtSize(' ', size), wd = (w) => font.widthOfTextAtSize(w, size);
  const rows = [];
  let cur = [], curW = 0;
  for (const w of words) {
    const avail = width - (rows.length ? 0 : indent);
    if (cur.length && curW + sp + wd(w) > avail) { rows.push(cur); cur = []; curW = 0; }
    curW += (cur.length ? sp : 0) + wd(w); cur.push(w);
  }
  if (cur.length) rows.push(cur);
  // every line full: drop a last line that is not nearly full (justifying it would open gaps wider than a word space)
  if (full && rows.length > 1 && rows.at(-1).reduce((t, w) => t + wd(w) + sp, -sp) < 0.9 * width) rows.pop();
  const a = (rot * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  const at = (u, v) => [x + u * c - v * s, y + u * s + v * c];
  return rows.map((ws, i) => {
    const u0 = i ? 0 : indent, avail = width - u0, nat = ws.reduce((t, w) => t + wd(w), 0);
    const gap = (i < rows.length - 1 || full) && ws.length > 1 ? (avail - nat) / (ws.length - 1) : sp;
    let u = u0;
    for (const w of ws) { const [px, py] = at(u, -i * lead); pg.drawText(w, { x: px, y: py, size, font, rotate: degrees(rot) }); u += wd(w) + gap; }
    return { text: ws.join(' '), u0, u1: u - gap, v: -i * lead, at: (du = 0, dv = 0) => at(u0 + du, -i * lead + dv), end: at(u - gap, -i * lead) };
  });
}
const d = await PDFDocument.create();
const helv = await d.embedFont(StandardFonts.Helvetica), bold = await d.embedFont(StandardFonts.HelveticaBold);
// page 1: heading; P1 (indented) directly followed by P2 (indented); P3 at leading 14; P4 with free space below
const p1 = d.addPage([612, 792]);
p1.drawText('A heading', { x: 72, y: 740, size: 14, font: bold });
const P1 = para(p1, helv, { x: 72, y: 710, width: 300, indent: 18, words: LOREM.slice(0, 40) });
const P2 = para(p1, helv, { x: 72, y: 710 - P1.length * 12, width: 300, indent: 18, words: LOREM.slice(40, 70) });
const P3 = para(p1, helv, { x: 72, y: 500, width: 300, lead: 14, words: LOREM.slice(0, 30) });
const P4 = para(p1, helv, { x: 72, y: 400, width: 300, indent: 18, words: LOREM.slice(10, 46), full: true });
// page 2: two columns, 18 pt gutter, drawn row by row (left line, right line, next row ...)
const p2 = d.addPage([612, 792]);
const colL = [], colR = [];
// draw interleaved by hand: same greedy layout as para() but row by row
function rowsOf(words, width, size = 10) {
  const sp = helv.widthOfTextAtSize(' ', size), wd = (w) => helv.widthOfTextAtSize(w, size);
  const rows = []; let cur = [], curW = 0;
  for (const w of words) { if (cur.length && curW + sp + wd(w) > width) { rows.push(cur); cur = []; curW = 0; } curW += (cur.length ? sp : 0) + wd(w); cur.push(w); }
  if (cur.length) rows.push(cur);
  return rows;
}
{
  const left = rowsOf(LOREM.slice(0, 40), 220), right = rowsOf(LOREM.slice(20, 60), 220);
  for (let i = 0; i < Math.max(left.length, right.length); i++) for (const [rows, x, col] of [[left, 72, colL], [right, 310, colR]]) {
    const ws = rows[i]; if (!ws) continue;
    const y = 700 - i * 12, wd = (w) => helv.widthOfTextAtSize(w, 10), nat = ws.reduce((t, w) => t + wd(w), 0);
    const gap = i < rows.length - 1 && ws.length > 1 ? (220 - nat) / (ws.length - 1) : helv.widthOfTextAtSize(' ', 10);
    let u = x;
    for (const w of ws) { p2.drawText(w, { x: u, y, size: 10, font: helv }); u += wd(w) + gap; }
    col.push({ text: ws.join(' '), x, y });
  }
}
// page 3: a paragraph set at 3 degrees (a tilted scan's text layer)
const p3 = d.addPage([612, 792]);
const PT = para(p3, helv, { x: 72, y: 600, width: 300, words: LOREM.slice(0, 30), rot: 3 });
// page 4: P5 alone with free space below (every line full); P6 directly followed by P7; P8 at the foot of the page
const W2 = ('Sed posuere consectetur est at lobortis. Nullam quis risus eget urna mollis ornare vel eu leo. Morbi leo risus, ' +
  'porta ac consectetur ac, vestibulum at eros. Fusce dapibus, tellus ac cursus commodo, tortor mauris condimentum nibh, ' +
  'ut fermentum massa justo sit amet risus. Duis mollis, est non commodo luctus, nisi erat porttitor ligula, eget lacinia ' +
  'odio sem nec elit. Nullam id dolor id nibh ultricies vehicula ut id elit.').split(' ');
const p4 = d.addPage([612, 792]);
const P5 = para(p4, helv, { x: 72, y: 700, width: 300, indent: 18, words: W2.slice(0, 44), full: true });
const P6 = para(p4, helv, { x: 72, y: 450, width: 300, indent: 18, words: W2.slice(10, 50).map((w) => w + 'x'), full: true });
const P7 = para(p4, helv, { x: 72, y: 450 - P6.length * 12, width: 300, indent: 18, words: W2.slice(20, 40).map((w) => w + 'z') });
const P8 = para(p4, helv, { x: 72, y: 46 + (rowsOf(W2.slice(5, 45).map((w) => w + 'q'), 300).length - 1) * 12, width: 300, words: W2.slice(5, 45).map((w) => w + 'q'), full: true });
// page 5: a paragraph whose last line is short, a hyphen at a line end
const p5 = d.addPage([612, 792]);
const W9 = W2.slice(0, 36).map((w) => w + 'k');
const HY = rowsOf(W9, 300)[0].length - 1;
W9[HY] = W9[HY].replace(/k$/, 'i-'); // the first line ends with a hyphenated word
const P9 = para(p5, helv, { x: 72, y: 700, width: 300, words: W9 });
// P9b: the same with "...o-" at its first line's end, and that hyphenated word also set within a line further down
// (a real compound: its hyphen stays)
const W9b = W2.slice(0, 36).map((w) => w + 'b');
const HYb = rowsOf(W9b, 300)[0].length - 1;
W9b[HYb] = W9b[HYb].replace(/b$/, 'o-');
const P9b = para(p5, helv, { x: 72, y: 450, width: 300, words: W9b });
const COMPOUND = W9b[HYb] + P9b[1].text.split(' ')[0];
p5.drawText(`see the ${COMPOUND} compound here`, { x: 72, y: 200, size: 10, font: helv });
// page 6: a paragraph whose third line has a word a size smaller and one in Courier (separate pieces of the line)
const p6 = d.addPage([612, 792]);
const cour = await d.embedFont(StandardFonts.Courier);
const MX = [
  [[helv, 10, 'Gammaw deltaw epsilonw zetaw etaw thetaw iotaw kappaw lambdaw muw']],
  [[helv, 10, 'Nuw xiw omicronw piw rhow sigmaw tauw upsilonw phiw chiw psiw omegaw alphaw']],
  [[helv, 10, 'betaw and a '], [helv, 8, 'UNIX'], [helv, 10, ' command name ('], [cour, 10, 'del=rm'], [helv, 10, ') to expand a word']],
  [[helv, 10, 'into a longer one and so forth for every case it handles well']],
];
const MXrows = MX.map((parts, i) => {
  let x = 72 + (i ? 0 : 18);
  for (const [f, sz, t] of parts) { p6.drawText(t, { x, y: 700 - 12 * i, size: sz, font: f }); x += f.widthOfTextAtSize(t, sz); }
  return { text: parts.map((q) => q[2]).join(''), x0: 72 + (i ? 0 : 18), x1: x, y: 700 - 12 * i };
});
// page 7: leading 11.5 (P11); leading that drifts (12, 12, 12.9, 12.9: each gap close enough for one paragraph,
// but no even spacing puts every line within 0.05 x size of its baseline)
const p7 = d.addPage([612, 792]);
const P11 = para(p7, helv, { x: 72, y: 700, width: 300, lead: 11.5, words: W2.slice(0, 30).map((w) => w + 'j') });
const DRIFT = rowsOf(W2.slice(10, 40).map((w) => w + 'v'), 300).slice(0, 5).map((ws, i) => {
  const y = 500 - [0, 12, 24, 36.9, 49.8][i], text = ws.join(' ');
  let x = 72;
  for (const w of ws) { p7.drawText(w, { x, y, size: 10, font: helv }); x += helv.widthOfTextAtSize(w + ' ', 10); }
  return { text, at: () => [72, y] };
});
// page 8: paragraphs that mix fonts and sizes. Markup: *bold*, _italic_, `courier`, ^SMALL CAPS^ (8 pt), [raised]
// (6 pt, 4 pt up). A word may span runs: "(*ksh*)". M1 has free space below; M2 is followed directly by M3.
const p8 = d.addPage([612, 792]);
const obl = await d.embedFont(StandardFonts.HelveticaOblique);
const STY = { body: [helv, 10, 0], b: [bold, 10, 0], i: [obl, 10, 0], c: [cour, 10, 0], sc: [helv, 8, 0], sup: [helv, 6, 4] };
/** Styled words: each a list of [style, text] parts. */
function styled(src) {
  const out = [];
  let st = 'body';
  for (const raw of src.split(' ')) {
    const parts = [];
    for (const m of raw.matchAll(/([*_`^]|\[|\])|([^*_`^[\]]+)/g)) {
      if (m[1]) {
        const want = { '*': 'b', _: 'i', '`': 'c', '^': 'sc', '[': 'sup', ']': 'body' }[m[1]];
        st = st === want || m[1] === ']' ? 'body' : want;
      } else parts.push([st, m[2]]);
    }
    out.push(parts);
  }
  return out;
}
const wOf = (parts) => parts.reduce((t, [st, x]) => t + STY[st][0].widthOfTextAtSize(x, STY[st][1]), 0);
/** Greedy, ragged right, words a Helvetica space apart; returns per line its parts with positions. */
function mixedPara(pg, { x, y, width, indent = 18, lead = 12, words }) {
  const sp = helv.widthOfTextAtSize(' ', 10), rows = [];
  let cur = [], curW = 0;
  for (const w of words) {
    const avail = width - (rows.length ? 0 : indent);
    if (cur.length && curW + sp + wOf(w) > avail) { rows.push(cur); cur = []; curW = 0; }
    curW += (cur.length ? sp : 0) + wOf(w); cur.push(w);
  }
  if (cur.length) rows.push(cur);
  return rows.map((ws, i) => {
    let u = x + (i ? 0 : indent);
    const yy = y - i * lead;
    for (const w of ws) {
      for (const [st, t] of w) { const [f, sz, rise] = STY[st]; pg.drawText(t, { x: u, y: yy + rise, size: sz, font: f }); u += f.widthOfTextAtSize(t, sz); }
      u += sp;
    }
    return { words: ws, text: ws.map((w) => w.map((q) => q[1]).join('')).join(' '), x0: x + (i ? 0 : indent), x1: u - sp, y: yy, at: () => [x + (i ? 0 : indent), yy] };
  });
}
const MSRC = 'Inkvero sets the *eval* builtin and its friends with care, while _an italic phrase that runs on_ ' +
  'keeps its slant; the `getopts` word stays in Courier and ^UNIX^ in small capitals, a footnote mark sits up high[1] ' +
  'and the Korn shell (*ksh*) keeps its bold inside parentheses. Further words follow here so that every line is full ' +
  'and the *final* line holds a few of them at the end';
const M1 = mixedPara(p8, { x: 72, y: 720, width: 300, words: styled(MSRC) });
const M2 = mixedPara(p8, { x: 72, y: 450, width: 300, words: styled(MSRC.split(' ').map((w) => (/^[a-z]{4,}$/i.test(w) ? w + 'z' : w)).join(' ')) });
const M3 = para(p8, helv, { x: 72, y: 450 - M2.length * 12, width: 300, indent: 18, words: W2.slice(0, 20).map((w) => w + 'm') });
// page 9: Q1 directly followed by Q2 (mixed fonts and sizes, a raised mark) and Q3, then blank space: a line more
// for Q1 or Q3 moves what is below down
const p9 = d.addPage([612, 792]);
// (MARKER once in Q1's second line and once in Q3's third: one call replaces both)
const Q1 = para(p9, helv, { x: 72, y: 700, width: 300, indent: 18, words: W2.slice(0, 40).map((w, i) => (i === 10 ? 'MARKER' : w + 'g')), full: true });
const Q2 = mixedPara(p9, { x: 72, y: 700 - Q1.length * 12, width: 300, words: styled(MSRC.split(' ').map((w) => (/^[a-z]{4,}$/i.test(w) ? w + 'y' : w)).join(' ')) });
const Q3 = para(p9, helv, { x: 72, y: Q2.at(-1).y - 12, width: 300, indent: 18, words: W2.slice(8, 48).map((w, i) => (i === 22 ? 'MARKER' : w + 'h')), full: true });
// page 10: F1 directly followed by F2, blank space, then footnotes (8 pt) and a page number at the foot
const p10 = d.addPage([612, 792]);
const F1 = para(p10, helv, { x: 72, y: 700, width: 300, indent: 18, words: W2.slice(0, 40).map((w) => w + 'f'), full: true });
const F2 = para(p10, helv, { x: 72, y: 700 - F1.length * 12, width: 300, indent: 18, words: W2.slice(4, 30).map((w) => w + 'e') });
const FOOT = [['*Footnote text in small print that stays at the foot', 80], ['of the page whatever happens above it', 71]];
for (const [t, y] of FOOT) p10.drawText(t, { x: 72, y, size: 8, font: helv });
p10.drawText('- 10 -', { x: 210, y: 40, size: 10, font: helv });
const src = await pdf.addSource(new Uint8Array(await d.save()), 'reflow.pdf');
const recs = pdf.sources[src].pages.map((_, i) => ({ id: `p${i}`, src, index: i, rot: 0, crop: null }));
const page0 = await pdf.getPage(recs[0]);
Object.getPrototypeOf(page0).render = () => ({ promise: Promise.resolve() }); // no canvas in Node: nothing to draw
const disp = (rec, pt) => g.apply(pdf.pageMatrix(page0, rec, 1), pt[0], pt[1]);
const reset = (rec, objs = []) => store.resetDoc({ pages: recs.map((r) => (r.id === rec.id ? rec : r)), objs, forms: {} }, 't');
const objs = () => store.getState().doc.objs;
const texts = () => objs().filter((o) => o.type === 'text');
const patches = () => objs().filter((o) => o.type === 'whiteout');
/** Distance between a text object's baselines: Obj.lineGap, absent = TEXT_LINE x size. */
const gapOf = (o) => o.lineGap ?? T.TEXT_LINE * o.size;
/** First baseline start of a text object as displayed (inverse of the placement in replace.ts), by the documented
 *  model: box top = first baseline - TEXT_PAD.y - half-leading - ascent, the line box lineGap tall (pf.asc / TEXT_ASC
 *  being half-leading + ascent at the TEXT_LINE leading). */
function anchorOf(o) {
  const { lw, lh } = g.localSize(o), asc = o.pf?.asc ?? T.TEXT_ASC[o.font];
  const vx = T.TEXT_PAD.x - lw / 2, vy = T.TEXT_PAD.y + asc * o.size + (gapOf(o) - T.TEXT_LINE * o.size) / 2 - lh / 2;
  const a = (o.rot * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  return [o.x + o.w / 2 + vx * c - vy * s, o.y + o.h / 2 + vx * s + vy * c];
}
const advOf = (o) => (o.rot % 180 ? o.h : o.w) - 2 * T.TEXT_PAD.x;
const nearPt = (p, q, e = 0.02) => near(p[0], q[0], e) && near(p[1], q[1], e);
const inside = (r, p) => p[0] >= r.x && p[0] <= r.x + r.w && p[1] >= r.y && p[1] <= r.y + r.h;
const fmt = (p) => `[${p[0].toFixed(3)}, ${p[1].toFixed(3)}]`;
/** A word that occurs once in the whole document, from row i of paragraph P. */
const allText = [P1, P2, P3, P4, P5, P6, P7, P8, P9, PT].flat().map((r) => r.text).concat(colL.map((r) => r.text), colR.map((r) => r.text)).join(' ');
const words = allText.toLowerCase().split(/[^\p{L}]+/u);
const once = (P, i) => P[i].text.split(' ').find((w) => w.length > 3 && /^\p{L}+$/u.test(w) && words.filter((x) => x === w.toLowerCase()).length === 1);
const SLANT_RE = /slant/;

// ---- lift: one line, every page rotation, crop ---------------------------------------------------------
for (const rot of [0, 90, 180, 270]) for (const crop of [null, { x: 40, y: 30, w: 400, h: 600 }]) {
  const tag = `lift rot ${rot} crop ${!!crop}: `;
  const rec = { ...recs[0], rot, crop };
  reset(rec);
  const line = P1[1];
  const r = await R.liftTextAt(rec.id, ...disp(rec, line.at(40, 3)));
  ok(r.id && !r.reason, tag + 'lifted', JSON.stringify(r));
  const t = texts(), w = patches();
  ok(t.length === 1 && w.length === 1 && t[0].id === r.id, tag + 'one patch and one text object');
  ok(t[0]?.text === line.text, tag + 'the line under the point, whole and unchanged', t[0]?.text);
  ok(t[0]?.rot === rot && t[0]?.pf?.key, tag + 'reads as displayed, in the document font');
  ok(t[0] && nearPt(anchorOf(t[0]), disp(rec, line.at())), tag + 'first baseline where pageMatrix puts the line', t[0] && `${fmt(anchorOf(t[0]))} vs ${fmt(disp(rec, line.at()))}`);
  ok(w[0] && inside(w[0], disp(rec, line.at(5, 3))) && inside(w[0], disp(rec, [line.end[0] - 3, line.end[1] + 3])), tag + 'patch covers the line');
  ok(w[0] && !inside(w[0], disp(rec, P1[0].at(30, 3))) && !inside(w[0], disp(rec, P1[2].at(30, 3))), tag + 'patch leaves the lines above and below');
  // the same point again: already lifted (in the app the new text object takes the click first)
  const again = await R.liftTextAt(rec.id, ...disp(rec, line.at(40, 3)));
  ok(again.id === null && !!again.reason && objs().length === 2, tag + 'lifting the same line again adds nothing', JSON.stringify(again));
  // a point in the gap between two lines: the nearer baseline
  const between = await R.liftTextAt(rec.id, ...disp(rec, P1[2].at(40, -2.5)));
  ok(texts().find((o) => o.id === between.id)?.text === P1[2].text, tag + 'descender zone picks its own line');
  // nothing there
  const empty = await R.liftTextAt(rec.id, ...disp(rec, [500, 300]));
  ok(empty.id === null && !!empty.reason, tag + 'no text there: null with a reason');
}

// ---- lift: paragraphs ---------------------------------------------------------------------------------
for (const rot of [0, 90]) {
  const tag = `paragraph rot ${rot}: `;
  const rec = { ...recs[0], rot };
  reset(rec);
  const info1 = await R.lineInfoAt(rec.id, ...disp(rec, P1[2].at(20, 3)));
  ok(JSON.stringify(info1?.paragraph) === JSON.stringify(P1.map((l) => l.text)), tag + 'P1 extent: from its indented first line to the line before P2', JSON.stringify(info1?.paragraph));
  const info2 = await R.lineInfoAt(rec.id, ...disp(rec, P2[0].at(20, 3)));
  ok(JSON.stringify(info2?.paragraph) === JSON.stringify(P2.map((l) => l.text)), tag + 'P2 directly below P1 is its own paragraph (indent)', JSON.stringify(info2?.paragraph));
  ok(near(info1?.right, 372, 0.01) && near(info1?.left, 72, 0.01) && near(info1?.lead, 12, 1e-6), tag + 'left / right edge and leading');
  const r = await R.liftTextAt(rec.id, ...disp(rec, P1[2].at(20, 3)), 'paragraph');
  const t = texts(), w = patches();
  ok(t.length === 1 && t[0].id === r.id && w.length === P1.length, tag + 'leading 12 at 10 pt = TEXT_LINE: one object, one patch per line', `${t.length} texts ${w.length} patches`);
  const rows = t[0]?.text.split('\n') ?? [];
  ok(rows.length === P1.length && rows.slice(1).join('|') === P1.slice(1).map((l) => l.text).join('|'), tag + 'lines joined with \\n');
  // the fixture's words are drawn one by one, so the font has no space glyph: a space is the standard font's
  const space = helv.widthOfTextAtSize(' ', 10), n = Math.round(18 / space);
  ok(rows[0] === ' '.repeat(n) + P1[0].text, tag + `first-line indent as ${n} leading spaces`, JSON.stringify(rows[0]));
  ok(t[0] && nearPt(anchorOf(t[0]), disp(rec, P1[0].at(-18))), tag + 'object starts at the left edge on the first baseline');
  ok(t[0] && near(t[0].lineGap, 12, 1e-6), tag + 'leading 12: lineGap 12', t[0]?.lineGap);
  // any consistent leading lifts as one object, its lines lineGap apart, every baseline on the original one
  const down = [[0, 1], [-1, 0], [0, -1], [1, 0]][rot / 90];
  for (const [P, lead, pr] of [[P1, 12, rec], [P3, 14, rec], [P11, 11.5, { ...recs[6], rot }]]) {
    reset(pr);
    const rl = await R.liftTextAt(pr.id, ...disp(pr, P[1].at(20, 3)), 'paragraph');
    const tl = texts(), o = tl[0];
    ok(tl.length === 1 && o.id === rl.id && patches().length === P.length, tag + `leading ${lead}: one object, one patch per line`, `${tl.length} texts`);
    ok(o && near(o.lineGap, lead, 1e-6) && o.text.split('\n').length === P.length, tag + `leading ${lead}: lineGap ${lead}`, o?.lineGap);
    const a = o ? anchorOf(o) : [0, 0];
    const drift = P.map((l, i) => {
      const m = [a[0] + down[0] * i * gapOf(o), a[1] + down[1] * i * gapOf(o)], q = disp(pr, l.at());
      // across the baseline for every line; along it too where the line starts at the left edge (not the indented first)
      return Math.max(Math.abs((m[0] - q[0]) * down[0] + (m[1] - q[1]) * down[1]), l.u0 ? 0 : Math.hypot(m[0] - q[0], m[1] - q[1]));
    });
    ok(o && drift.every((e) => e <= 0.05), tag + `leading ${lead}: every baseline (from the model) within 0.05 pt of the original`, drift.map((e) => e.toFixed(3)).join(' '));
    // the model used here is the renderer's (types.ts baselineAt)
    const asc = o?.pf?.asc ?? T.TEXT_ASC[o?.font];
    ok(o && P.every((_, i) => near(T.baselineAt(o, i), T.TEXT_PAD.y + asc * o.size + (lead - T.TEXT_LINE * o.size) / 2 + i * lead, 1e-9)), tag + `leading ${lead}: same model as baselineAt`);
  }
  // leading that drifts (12, 12, 12.9, 12.9): one paragraph, but no even spacing fits it -> one object per line
  {
    const pr = { ...recs[6], rot };
    reset(pr);
    const info = await R.lineInfoAt(pr.id, ...disp(pr, DRIFT[1].at(20, 3)));
    ok(info?.paragraph.length === DRIFT.length, tag + 'drifting leading: still one paragraph', JSON.stringify(info?.paragraph));
    const r3 = await R.liftTextAt(pr.id, ...disp(pr, DRIFT[1].at(20, 3)), 'paragraph');
    const t3 = texts();
    ok(t3.length === DRIFT.length && patches().length === DRIFT.length, tag + 'drifting leading: one object per line', `${t3.length}`);
    ok(t3.find((o) => o.id === r3.id)?.text === DRIFT[1].text, tag + 'drifting leading: resolves to the clicked line');
    ok(DRIFT.every((l) => t3.some((o) => o.text === l.text && o.lineGap === undefined && nearPt(anchorOf(o), disp(pr, l.at())))), tag + 'drifting leading: every line on its own baseline');
  }
  // the heading (bold, 14 pt) is a paragraph of its own
  reset(rec);
  const h = await R.lineInfoAt(rec.id, ...disp(rec, [80, 743]));
  ok(JSON.stringify(h?.paragraph) === '["A heading"]', tag + 'heading is not merged with the body');
}

// ---- lift: two columns drawn row by row ---------------------------------------------------------------
{
  const rec = recs[1];
  reset(rec);
  const l = await R.lineInfoAt(rec.id, ...disp(rec, [colL[1].x + 30, colL[1].y + 3]));
  ok(l?.text === colL[1].text, 'columns: the left line alone, not merged with the right one', l?.text);
  ok(JSON.stringify(l?.paragraph) === JSON.stringify(colL.map((r) => r.text)), 'columns: left paragraph is the left column');
  const r = await R.lineInfoAt(rec.id, ...disp(rec, [colR[2].x + 30, colR[2].y + 3]));
  ok(JSON.stringify(r?.paragraph) === JSON.stringify(colR.map((x) => x.text)), 'columns: right paragraph is the right column');
  const lift = await R.liftTextAt(rec.id, ...disp(rec, [colR[2].x + 30, colR[2].y + 3]), 'paragraph');
  const t = texts();
  ok(t.length === 1 && t[0].id === lift.id && t[0].text === colR.map((x) => x.text).join('\n'), 'columns: right column lifted as one object');
  ok(nearPt(anchorOf(t[0]), disp(rec, [310, 700])), 'columns: at the right column\'s first baseline');
  ok(patches().every((p) => p.x >= 300), 'columns: no patch over the left column');
  const s = await (await import('../packages/pdf-editor/src/replace.ts')).findMatches('tempus varius', { page: rec.id });
  ok(s.count === 0, 'columns: a search does not run across the gutter');
}

// ---- lift: slanted and deskewed ----------------------------------------------------------------------
{
  const rec = recs[2];
  reset(rec);
  const r = await R.liftTextAt(rec.id, ...disp(rec, PT[1].at(40, 3)));
  ok(r.id === null && SLANT_RE.test(r.reason ?? '') && objs().length === 0, 'tilted text: left alone, with the reason', JSON.stringify(r));
  for (const rot of [0, 90]) {
    const sk = { ...rec, rot, skew: 3 };
    reset(sk);
    const info = await R.lineInfoAt(sk.id, ...disp(sk, PT[1].at(40, 3)));
    ok(info?.text === PT[1].text && JSON.stringify(info?.paragraph) === JSON.stringify(PT.map((l) => l.text)), `deskewed rot ${rot}: line and paragraph found`);
    const one = await R.liftTextAt(sk.id, ...disp(sk, PT[1].at(40, 3)));
    const t = texts()[0];
    ok(one.id && t?.text === PT[1].text && t.rot === rot, `deskewed rot ${rot}: lifted upright`, JSON.stringify(one));
    ok(t && nearPt(anchorOf(t), disp(sk, PT[1].at())), `deskewed rot ${rot}: on the straightened baseline`, t && `${fmt(anchorOf(t))} vs ${fmt(disp(sk, PT[1].at()))}`);
    reset(sk);
    const pr = await R.liftTextAt(sk.id, ...disp(sk, PT[0].at(40, 3)), 'paragraph');
    ok(pr.id && texts().length === 1 && texts()[0].text === PT.map((l) => l.text).join('\n'), `deskewed rot ${rot}: paragraph as one object`);
  }
}

// ---- reflow --------------------------------------------------------------------------------------------
const LONG = ' extraordinarily lengthy insertion that keeps on going for quite a while longer than anyone would expect here';
const norm = (s) => s.replace(/\s+/g, ' ').trim();
const byBaseline = (rec) => texts().map((o) => ({ o, a: anchorOf(o) })).sort((x, y) => (rec.rot === 90 ? y.a[0] - x.a[0] : x.a[1] - y.a[1]));
const byBaselineCount = (rec) => new Set(texts().map((o) => Math.round(anchorOf(o)[rec.rot === 90 ? 0 : 1]))).size;
const strip = (list) => JSON.stringify(list.map((o) => Object.fromEntries(Object.entries(o).filter(([k]) => k !== 'id').sort(([a], [b]) => (a < b ? -1 : 1)))));
/** The committed replace.ts (a) and the live one (b) on the same input; without a commit only b, and `same` null. */
async function both(rec, q, rep, o) {
  if (!OLD) { reset(rec); const b = await R.replaceAll(q, rep, { page: rec.id, wholeWord: true, ...o }); return { a: null, b, same: null }; }
  reset(rec); const a = await OLD.replaceAll(q, rep, { page: rec.id, wholeWord: true, ...o }); const ao = strip(objs());
  reset(rec); const b = await R.replaceAll(q, rep, { page: rec.id, wholeWord: true, ...o }); const bo = strip(objs());
  return { a, b, same: ao === bo && JSON.stringify(a) === JSON.stringify(b) };
}
for (const rot of [0, 90]) {
  const tag = `reflow rot ${rot}: `;
  const rec = { ...recs[3], rot };
  const q = once(P5, 1);
  reset(rec);
  const res = await R.replaceAll(q, q + LONG, { page: rec.id, wholeWord: true });
  ok(res.replaced === 1 && !res.overflowed, tag + 'replaced, nothing left running long', JSON.stringify(res));
  const rows = byBaseline(rec);
  ok(rows.length > P5.length - 1, tag + `rewrapped into more lines than before (${rows.length} for ${P5.length - 1})`);
  ok(norm(rows.map((r) => r.o.text).join(' ')) === norm(P5.slice(1).map((l) => l.text).join(' ').replace(q, q + LONG)), tag + 'the text from the line on, in order, nothing lost');
  ok(rows.every((r) => advOf(r.o) <= 300 + 0.01), tag + 'every line fits the paragraph width (300)', rows.map((r) => advOf(r.o).toFixed(1)).join(' '));
  ok(rows.slice(0, -1).every((r) => advOf(r.o) > 300 - 60), tag + 'lines are filled (ragged right, not short)');
  ok(nearPt(rows[0].a, disp(rec, P5[1].at())), tag + 'starts where the changed line started');
  const last = P5.at(-1);
  ok(rows.every((r, i) => nearPt(r.a, disp(rec, i < P5.length - 1 ? P5[i + 1].at() : [72, 700 + last.v - 12 * (i - P5.length + 2)]))), tag + 'original baselines, then the leading (12) for added lines');
  ok(patches().length === P5.length - 1 && !patches().some((p) => inside(p, disp(rec, P5[0].at(30, 3)))), tag + 'patches over the changed lines only');
  // the first line: indent kept
  reset(rec);
  const q0 = once(P5, 0);
  await R.replaceAll(q0, q0 + LONG, { page: rec.id, wholeWord: true });
  const r0 = byBaseline(rec);
  ok(nearPt(r0[0].a, disp(rec, P5[0].at())) && advOf(r0[0].o) <= 300 - 18 + 0.01, tag + 'first-line indent kept', fmt(r0[0].a));
  ok(r0.slice(1).every((r) => advOf(r.o) <= 300 + 0.01 && near(rot ? r.a[1] : r.a[0], disp(rec, [72, 0])[rot ? 1 : 0], 0.02)), tag + 'other lines at the left edge');
  // a paragraph followed directly by another: no room for another line -> left running long, counted
  const q6 = once(P6, 1);
  const c6 = await both(rec, q6, q6 + LONG, {});
  // (P7 below it would move down, and P8 below that, already at the foot of the page)
  ok(c6.b.overflowed === 1 && /1 replacement runs past the right margin because the page is full/.test(c6.b.overflowReason ?? '') && !c6.b.pushed, tag + 'page full: overflowed 1 with the reason', JSON.stringify(c6.b));
  if (OLD) ok(strip(objs()) === (reset(rec), await OLD.replaceAll(q6, q6 + LONG, { page: rec.id, wholeWord: true }), strip(objs())), tag + 'page full: set exactly as before (one long line)');
  // at the foot of the page: no room inside the margin
  reset(rec);
  const q8 = once(P8, 1);
  const r8 = await R.replaceAll(q8, q8 + LONG, { page: rec.id, wholeWord: true });
  ok(r8.overflowed === 1, tag + 'bottom margin: overflowed', JSON.stringify(r8));
  // something drawn in the space below (an image, a rule): no room
  reset(rec);
  const yb = disp(rec, [200, 700 + last.v - 12 + 3]);
  ink.push({ x: Math.round(yb[0] * 2) - 4, y: Math.round(yb[1] * 2) - 4, w: 8, h: 8 });
  const ri = await R.replaceAll(q, q + LONG, { page: rec.id, wholeWord: true });
  ink.length = 0;
  ok(ri.overflowed === 1 && texts().length === 1, tag + 'ink below the paragraph: no room, one long line', JSON.stringify(ri));
  // reflow off, and replacements that fit: exactly the committed behaviour
  for (const [qq, rep, o] of [[q, q + LONG, {}], [q0, q0 + LONG, {}], [q, q + LONG, { reflow: false }], [q6, q6 + LONG, { reflow: false }], [q, 'xy', {}], [q, q, {}], ['risus', 'RISUS', { reflow: false }], ['risus', 'risus and more', { reflow: false }], ['est', 'is', { wholeWord: true }]]) {
    const c = await both(rec, qq, rep, o);
    if (c.same === false && process.env.DIFF) { reset(rec); await OLD.replaceAll(qq, rep, { page: rec.id, wholeWord: true, ...o }); const A = JSON.parse(strip(objs())); reset(rec); await R.replaceAll(qq, rep, { page: rec.id, wholeWord: true, ...o }); const B = JSON.parse(strip(objs())); console.log(A.length, B.length, JSON.stringify(A.filter((x) => !B.some((y) => JSON.stringify(y) === JSON.stringify(x))).slice(0, 2)), JSON.stringify(B.filter((x) => !A.some((y) => JSON.stringify(y) === JSON.stringify(x))).slice(0, 2))); }
    if (c.same !== null) ok(c.same && c.a.replaced > 0, tag + `same as before: "${qq}" -> "${rep.slice(0, 16)}" ${JSON.stringify(o)}`, JSON.stringify([c.a, c.b]));
  }
}
// a second replacement on a line an earlier one already set again: only the still-visible part is set again and
// the earlier replacement's text moves along (it used to be drawn over)
{
  const rec = { ...recs[3], rot: 0 };
  const all = P5.flatMap((l) => l.text.split(' ').map((w) => w.replace(/[^a-z]/gi, '')));
  const uniq = (w) => w.length > 3 && all.filter((x) => x === w).length === 1 && !all.some((x) => x !== w && x.includes(w));
  const ws = P5[1].text.split(' ').map((w) => w.replace(/[^a-z]/gi, ''));
  const i1 = ws.findIndex(uniq), i2 = ws.findIndex((w, i) => i > i1 + 1 && uniq(w));
  ok(i1 >= 0 && i2 > i1, 'stacked: fixture, two words that occur once on one line', JSON.stringify(ws));
  reset(rec);
  const r1 = await R.replaceAll(ws[i2], ws[i2] + 'xx', { page: rec.id, wholeWord: true, reflow: false });
  const before = texts().map((o) => ({ ...o }));
  const r2 = await R.replaceAll(ws[i1], ws[i1] + ' grown a lot', { page: rec.id, wholeWord: true, reflow: false });
  ok(r1.replaced === 1 && r2.replaced === 1, 'stacked: both replaced once', JSON.stringify([r1, r2]));
  const row = texts().sort((a, b) => a.x - b.x);
  ok(row.length === 2 && row[0].text.includes('grown a lot') && !row[0].text.includes(ws[i2]), 'stacked: the second sets only the part that was still visible', JSON.stringify(row.map((o) => o.text)));
  ok(row.length === 2 && row[0].x + row[0].w - 2 * T.TEXT_PAD.x <= row[1].x + 0.05, 'stacked: nothing drawn over the earlier replacement', JSON.stringify(row.map((o) => [o.x, o.w])));
  const grown = helv.widthOfTextAtSize(' grown a lot', 10);
  ok(row.length === 2 && near(row[1].x - before[0].x, grown, 2) && near(row[1].y, before[0].y, 0.01), 'stacked: the earlier text moved along by what the line grew', `${row[1]?.x - before[0].x} vs ${grown}`);
  ok((await overprints(rec)).length === 0, 'stacked: no text over unpatched original text');
  // a third one, inside the earlier replacement's own text object, is still replaced in place
  const r3 = await R.replaceAll(ws[i2] + 'xx', 'zz', { page: rec.id, reflow: false });
  ok(r3.replaced === 1 && texts().length === 2, 'stacked: a match inside an earlier replacement is replaced in its object', JSON.stringify(r3));
  // a match inside the FIRST object grows it: its box is sized again and the object after it moves along
  const pre = texts().sort((a, b) => a.x - b.x).map((o) => ({ ...o }));
  const r4 = await R.replaceAll('grown a lot', 'grown a lot more', { page: rec.id, reflow: false });
  const aft = texts().sort((a, b) => a.x - b.x);
  const more = helv.widthOfTextAtSize(' more', 10);
  ok(r4.replaced === 1 && aft.length === 2 && !!pre[0].pf, 'stacked: replaced inside a replacement object', JSON.stringify(r4));
  ok(near(aft[0].x, pre[0].x, 0.01) && near(aft[0].y, pre[0].y, 0.01) && near(aft[0].w - pre[0].w, more, 1), 'stacked: the grown object keeps its start and is wider by the growth', `${aft[0].w - pre[0].w} vs ${more}`);
  ok(near(aft[1].x - pre[1].x, more, 1) && near(aft[1].y, pre[1].y, 0.01), 'stacked: the object after it moved along', `${aft[1].x - pre[1].x} vs ${more}`);
  ok(aft[0].x + aft[0].w - 2 * T.TEXT_PAD.x <= aft[1].x + 0.05, 'stacked: still nothing drawn over', JSON.stringify(aft.map((o) => [o.x, o.w])));
  const r5 = await R.replaceAll('grown a lot more', 'g', { page: rec.id, reflow: false });
  const sh = texts().sort((a, b) => a.x - b.x);
  ok(r5.replaced === 1 && sh[0].w < aft[0].w && near(sh[1].x, aft[1].x, 0.01), 'stacked: a shorter replacement narrows its box, the following object stays', JSON.stringify(sh.map((o) => [o.x, o.w])));
}
// a short last line takes the carried words: no line added, the lines above the change and nothing else touched
{
  const rec = recs[4];
  const k = P9.length - 2, q = once(P9, k), lastW = helv.widthOfTextAtSize(P9.at(-1).text, 10);
  reset(rec);
  const r = await R.replaceAll(q, q + ' abcdefghij', { page: rec.id, wholeWord: true });
  const rows = byBaseline(rec);
  ok(r.replaced === 1 && !r.overflowed && rows.length === 2 && patches().length === 2, 'short last line: two lines rewrapped, none added', JSON.stringify([r, rows.map((x) => x.o.text)]));
  ok(rows[1] && nearPt(rows[1].a, disp(rec, P9.at(-1).at())) && rows[1].o.text.endsWith(P9.at(-1).text) && advOf(rows[1].o) > lastW, 'short last line: carried words go in front of it');
  ok(norm(rows.map((x) => x.o.text).join(' ')) === norm(P9.slice(k).map((l) => l.text).join(' ').replace(q, q + ' abcdefghij')), 'short last line: text kept');
  // a shorter replacement never pulls words up from the next line
  reset(rec);
  await R.replaceAll(q, 'a', { page: rec.id, wholeWord: true });
  ok(texts().length === 1 && patches().length === 1, 'shorter: only its own line is set again');
}
// hyphen at a line end: the rewrapped text keeps the word together ("quisi-" + "risusk"); where the halves meet on
// one line the hyphen goes, as "quisi-risusk" appears nowhere within a line (a word break, not a compound)
{
  const rec = recs[4], hy = W9[HY];
  ok(P9[0].text.endsWith(hy) && /-$/.test(hy), 'fixture: the first line ends with a hyphen', JSON.stringify(P9[0].text));
  const q = once(P9, 0);
  reset(rec);
  await R.replaceAll(q, q + LONG, { page: rec.id, wholeWord: true });
  const all = byBaseline(rec).map((x) => x.o.text);
  const flat = all.join('\n');
  const next = P9[1].text.split(' ')[0];
  ok(flat.includes(hy.slice(0, -1) + next) || flat.includes(hy + '\n' + next), 'hyphen: a word break joins without its hyphen (or still breaks there)', JSON.stringify(all));
  ok(!flat.includes(hy + next), 'hyphen: no hyphen left mid-line');
  // a compound that appears within a line elsewhere keeps its hyphen
  ok(P9b[0].text.endsWith(W9b[HYb]), 'fixture: P9b\'s first line ends with a hyphen', JSON.stringify(P9b[0].text));
  const qb = P9b[0].text.split(' ').find((w) => /^\p{L}{4,}$/u.test(w) && !P9b.slice(1).some((l) => l.text.includes(w)) && !P9.some((l) => l.text.includes(w)));
  reset(rec);
  await R.replaceAll(qb, qb + LONG, { page: rec.id, wholeWord: true });
  const fb = byBaseline(rec).map((x) => x.o.text).join('\n');
  ok(fb.includes(COMPOUND) || fb.includes(W9b[HYb] + '\n' + P9b[1].text.split(' ')[0]), 'hyphen: a compound found within a line elsewhere keeps its hyphen', JSON.stringify(fb.slice(0, 300)));
}
// the hyphen rule's word list is read lazily: a rewrap with no line-end hyphen reads no other page's text; one
// whose hyphen is settled on the page itself (P9b's compound) reads only that page and its neighbours
{
  const pageProto = Object.getPrototypeOf(page0), orig = pageProto.getTextContent;
  const read = [];
  pageProto.getTextContent = function (...a) { read.push(this._pageIndex); return orig.apply(this, a); };
  try {
    const fresh = await pdf.addSource(new Uint8Array(await d.save()), 'reflow-fresh.pdf');
    const n = pdf.sources[fresh].pages.length;
    const rr = { id: 'fr3', src: fresh, index: 3, rot: 0, crop: null };
    store.resetDoc({ pages: [rr], objs: [], forms: {} }, 't');
    const q = once(P5, 1);
    const r = await R.replaceAll(q, q + LONG, { page: rr.id, wholeWord: true });
    ok(r.replaced === 1 && texts().length > 2, 'lazy words: the paragraph was rewrapped', JSON.stringify(r));
    ok(read.length > 0 && read.every((i) => i === 3), 'lazy words: no hyphen case, no other page\'s text read', JSON.stringify(read));
    read.length = 0;
    const rb = { id: 'fr4', src: fresh, index: 4, rot: 0, crop: null };
    store.resetDoc({ pages: [rb], objs: [], forms: {} }, 't');
    const qb = P9b[0].text.split(' ').find((w) => /^\p{L}{4,}$/u.test(w) && !P9b.slice(1).some((l) => l.text.includes(w)) && !P9.some((l) => l.text.includes(w)));
    await R.replaceAll(qb, qb + LONG, { page: rb.id, wholeWord: true });
    const fb = byBaseline(rb).map((x) => x.o.text).join('\n');
    ok(fb.includes(COMPOUND) || fb.includes(W9b[HYb] + '\n' + P9b[1].text.split(' ')[0]), 'lazy words: the compound keeps its hyphen', fb.slice(0, 200));
    ok(read.length > 0 && read.every((i) => i >= 3 && i <= 5) && n > 3, 'lazy words: a compound found on the page reads only it and its neighbours', JSON.stringify(read));
  } finally { pageProto.getTextContent = orig; }
}
// page 1 as well (several matches per page, across items)
for (const [qq, rep, o] of [['blandit', 'BLANDIT-LONGER-WORD', { reflow: false }], ['nulla vitae', 'nv', {}], ['a', 'the', { wholeWord: true, reflow: false }]]) {
  const c = await both(recs[0], qq, rep, o);
  if (c.same === false && process.env.DIFF) { reset(recs[0]); await OLD.replaceAll(qq, rep, { page: recs[0].id, wholeWord: true, ...o }); const A = JSON.parse(strip(objs())); reset(recs[0]); await R.replaceAll(qq, rep, { page: recs[0].id, wholeWord: true, ...o }); const B = JSON.parse(strip(objs())); console.log(A.length, B.length, JSON.stringify(A.filter((x) => !B.some((y) => JSON.stringify(y) === JSON.stringify(x))).slice(0, 2)), JSON.stringify(B.filter((x) => !A.some((y) => JSON.stringify(y) === JSON.stringify(x))).slice(0, 2))); }
  if (c.same !== null) ok(c.same && c.a.replaced > 1, `page 1 same as before: "${qq}" ${JSON.stringify(o)}`);
}
// a slanted line is still skipped, not rewrapped
{
  reset(recs[2]);
  const r = await R.replaceAll(PT[1].text.split(' ').slice(1, 3).join(' '), 'x' + LONG, { page: recs[2].id });
  ok(r.skipped === 1 && r.replaced === 0 && objs().length === 0, 'slanted: skipped as before');
}
// rewrite mode: no rewrap, but the result says how many lines now run past the edge (estimated before the rewrite)
{
  const rec = recs[3];
  reset(rec);
  const q = once(P5, 2);
  const r = await R.replaceAll(q, q + ' and a good deal more', { page: rec.id, wholeWord: true, mode: 'rewrite' });
  ok(r.replaced === 1 && r.overflowed === 1 && /1 replaced line now runs past/.test(r.overflowReason ?? ''), 'rewrite: overflow reported', JSON.stringify(r));
  reset(rec);
  const s = await R.replaceAll(q, q.slice(0, 2), { page: rec.id, wholeWord: true, mode: 'rewrite' });
  ok(s.replaced === 1 && !s.overflowed, 'rewrite: a shorter replacement reports nothing', JSON.stringify(s));
}
// ---- never set text over original text that is still showing ------------------------------------------
/** Every new text object, by its first line's baseline band (0.7 x size above it) and advance, must stay clear of
 *  every original text fragment (pdf.js items) whose centre is not under a patch. rot 0 pages only. */
async function overprints(rec) {
  const page = await pdf.getPage(rec), M = pdf.pageMatrix(page, rec, 1);
  const tc = await page.getTextContent();
  const w = patches(), bad = [];
  for (const it of tc.items) {
    if (!it.str?.trim()) continue;
    const h = it.height || Math.hypot(it.transform[2], it.transform[3]);
    const [X, y] = g.apply(M, it.transform[4], it.transform[5]);
    const W = (t) => helvAfm.widthOfTextAtSize(t.replace(/[^\x20-\x7e]/g, 'n'), 10), total = W(it.str) || 1;
    // character by character (positions estimated with Helvetica's proportions), inner 60% of each
    for (let k = 0; k < it.str.length; k++) {
    if (!it.str[k].trim()) continue;
    const a0 = X + (it.width * W(it.str.slice(0, k))) / total, a1 = X + (it.width * W(it.str.slice(0, k + 1))) / total;
    const x0 = a0 + 0.2 * (a1 - a0), x1 = a1 - 0.2 * (a1 - a0);
    const c = [(x0 + x1) / 2, y - 0.35 * h];
    if (w.some((p) => inside(p, c))) continue;
    for (const o of texts()) {
      const [ax, ay] = anchorOf(o);
      const rows = o.text.split('\n').length;
      const top = ay - 0.7 * o.size, bottom = ay + (rows - 1) * gapOf(o);
      const ox = Math.min(x1, ax + advOf(o)) - Math.max(x0, ax), oy = Math.min(y, bottom) - Math.max(y - 0.7 * h, top);
      if (ox > 0 && oy > 0.5) bad.push(`"${o.text.slice(0, 30)}" over "${it.str[k]}" of "${it.str.slice(0, 30)}"`);
    }
    }
  }
  return bad;
}
{
  const rec = recs[5];
  reset(rec);
  const info = await R.lineInfoAt(rec.id, 75, 792 - MXrows[2].y - 3);
  ok(info?.text.replace(/\s+/g, ' ') === MXrows[2].text.replace(/\s+/g, ' '), 'mixed line: its pieces make one line', JSON.stringify(info?.text));
  ok(info?.paragraph.length === 4, 'mixed line: still part of the paragraph (for its right edge)', JSON.stringify(info?.paragraph));
  const r = await R.replaceAll('omegaw', 'omegaw with a good many more words put in', { page: rec.id, wholeWord: true });
  const bad = await overprints(rec);
  ok(bad.length === 0, 'mixed third line: no text set over unpatched original text', JSON.stringify(bad.slice(0, 3)));
  ok(r.replaced === 1 && !r.overflowed, 'mixed third line: rewrapped, nothing left running long', JSON.stringify(r));
  const all = norm(byBaseline(rec).map((x) => x.o.text).join(' ')).replace(/ /g, '');
  ok(all === norm(MXrows.slice(1).map((l) => l.text).join(' ').replace('omegaw', 'omegaw with a good many more words put in')).replace(/ /g, ''), 'mixed third line: text kept in order', all);
  ok(texts().some((o) => o.text === 'UNIX' && o.size === 8) && texts().some((o) => o.text === 'del=rm'), 'mixed third line: the small-caps and Courier pieces are objects of their own', JSON.stringify(texts().map((o) => [o.text, o.size])));
  // lifting the mixed line takes all of it (one object per piece), nothing of it left showing
  reset(rec);
  const l = await R.liftTextAt(rec.id, 75, 792 - MXrows[2].y - 3);
  ok(l.id && texts().length >= 3 && (await overprints(rec)).length === 0 && patches().length >= 3, 'mixed line lift: every piece covered and set', JSON.stringify([l, texts().map((o) => o.text)]));
}
// ---- paragraphs that mix fonts and sizes (page 8) -------------------------------------------------------
{
  const rec = recs[7];
  const pageWords = (Ms) => Ms.flatMap((l) => l.words);
  const plainWord = (w) => w.length === 1 && w[0][0] === 'body' && /^\p{L}{4,}$/u.test(w[0][1]);
  /** A body word of line i of M1 that occurs once on the page. */
  const target = (i) => M1[i].words.find((w) => plainWord(w) &&
    [...pageWords(M1), ...pageWords(M2)].filter((x) => x.map((q) => q[1]).join('') === w[0][1]).length === 1 &&
    !M3.some((l) => l.text.split(' ').includes(w[0][1])))[0][1];
  const styleId = (o) => `${o.pf?.key ?? ''}|${o.size}|${o.font}|${o.bold}|${o.italic}`;
  /** The new objects as rows: by baseline (a raised object's baseline less its rise), left to right. */
  const rowsOf8 = () => {
    const out = [];
    for (const o of texts()) {
      const a = anchorOf(o), base = a[1] + (o.size === 6 ? 4 : 0);
      let row = out.find((r) => near(r.base, base, 0.05));
      if (!row) out.push(row = { base, objs: [] });
      row.objs.push({ o, a });
    }
    for (const r of out) r.objs.sort((x, y) => x.a[0] - y.a[0]);
    return out.sort((x, y) => x.base - y.base);
  };
  ok(M1.length >= 5 && M1.some((l) => l.words.some((w) => w.length > 1)), 'mixed fixture: several lines, a word spanning runs', M1.map((l) => l.text).join(' / '));
  for (const li of [0, 1]) {
    const tag = `mixed paragraph, line ${li}: `;
    reset(rec);
    const info = await R.lineInfoAt(rec.id, ...disp(rec, M1[li].at(5, 3)));
    ok(info?.paragraph.length === M1.length, tag + 'one paragraph', JSON.stringify(info?.paragraph));
    const right = info?.right ?? 0;
    const q = target(li);
    const r = await R.replaceAll(q, q + LONG, { page: rec.id, wholeWord: true });
    ok(r.replaced === 1 && !r.overflowed, tag + 'rewrapped, nothing left running long', JSON.stringify(r));
    const rows = rowsOf8();
    ok(rows.length > M1.length - li, tag + `more lines than before (${rows.length} for ${M1.length - li})`);
    ok(rows.every((row, j) => near(row.base, 792 - M1[li].y + 12 * j, 0.02)), tag + 'original baselines, then the leading (12)', rows.map((x) => x.base.toFixed(2)).join(' '));
    // every character in its own font and size: the styles of the original (and the replacement's: body) map one to
    // one onto the objects' fonts
    const want = M1.slice(li).flatMap((l) => l.words).flatMap((w) => (plainWord(w) && w[0][1] === q ? [[['body', q + LONG]]] : [w]))
      .flatMap((w) => w.flatMap(([st, t]) => [...t].filter((ch) => ch.trim()).map((ch) => [ch, st])));
    const got = rows.flatMap((row) => row.objs.flatMap(({ o }) => [...o.text].filter((ch) => ch.trim()).map((ch) => [ch, styleId(o)])));
    ok(want.map((x) => x[0]).join('') === got.map((x) => x[0]).join(''), tag + 'the text, in order, nothing lost', got.map((x) => x[0]).join('').slice(0, 80));
    const fwd = new Map(), back = new Map();
    const consistent = want.length === got.length && want.every(([, st], i) => {
      const id = got[i][1];
      if (!fwd.has(st)) fwd.set(st, id);
      if (!back.has(id)) back.set(id, st);
      return fwd.get(st) === id && back.get(id) === st;
    });
    ok(consistent && fwd.size === 6, tag + 'every character in its own font and size (6 styles, one to one)', JSON.stringify([...fwd]));
    ok([...fwd].every(([st, id]) => id.split('|')[1] === String(STY[st][1])), tag + 'sizes: 10, small caps 8, raised 6');
    // runs abut, left to right, nothing past the right edge
    const gaps = rows.flatMap((row) => row.objs.slice(1).map((x, i) => x.a[0] - (row.objs[i].a[0] + advOf(row.objs[i].o))));
    ok(gaps.every((e) => Math.abs(e) <= 0.05), tag + 'runs on a line abut (cursor = sum of measured advances)', gaps.map((e) => e.toFixed(3)).join(' '));
    ok(rows.every((row) => { const z = row.objs[row.objs.length - 1]; return z.a[0] + advOf(z.o) <= right + 0.5; }), tag + `nothing past the right edge (${right.toFixed(1)})`);
    ok(rows.some((row) => row.objs.length > 1), tag + 'several objects on a line');
    ok(near(rows[0].objs[0].a[0], li ? 72 : 90, 0.02) && rows.slice(1).every((row) => near(row.objs[0].a[0], 72, 0.02)), tag + (li ? 'starts where the line started' : 'first-line indent kept'));
    // a word spanning runs is never split; a raised mark sits 4 pt up, right after its word
    const rowText = rows.map((row) => row.objs.map((x) => x.o.text).join(''));
    ok(rowText.filter((t) => t.includes('(ksh)')).length === 1, tag + '"(ksh)" (bold inside) stays on one line, whole', JSON.stringify(rowText));
    ok(rowText.some((t) => t.includes('high1')) && rows.every((row) => row.objs.every((x) => x.o.size !== 6 || near(x.a[1], row.base - 4, 0.02))), tag + 'the raised mark: after its word, 4 pt up');
    const bad = await overprints(rec);
    ok(bad.length === 0, tag + 'no text set over unpatched original text', JSON.stringify(bad.slice(0, 3)));
    ok(patches().length === M1.length - li, tag + 'a patch per original line from the changed one on');
  }
  // the same paragraph directly followed by another (M3), blank space below that: M3 moves down by the added lines
  {
    // (M2's line 1 is mostly italic once its plain words grow a z: a line mostly in another font ends a paragraph)
    const q = M2[3].words.find((w) => plainWord(w) && w[0][1].endsWith('z'))[0][1];
    reset(rec);
    ok((await R.lineInfoAt(rec.id, ...disp(rec, M2[3].at(5, 3))))?.paragraph.length === M2.length - 2, 'mixed, push: fixture, lines 2 on are one paragraph');
    const r = await R.replaceAll(q, q + LONG + LONG, { page: rec.id, wholeWord: true }); // more than the ragged lines' slack
    ok(r.replaced === 1 && !r.overflowed && r.pushed === 1, 'mixed, push: rewrapped, the paragraph below moved down', JSON.stringify(r));
    const added = new Set(texts().filter((o) => o.size !== 6).map((o) => Math.round(anchorOf(o)[1] * 100))).size - (M2.length - 3) - M3.length;
    ok(added >= 1, `mixed, push: ${added} line(s) added`);
    ok(M3.every((l) => texts().some((o) => o.text === l.text && nearPt(anchorOf(o), disp(rec, l.at(0, -12 * added))))), 'mixed, push: every line of M3 whole, lower by exactly the added leading', JSON.stringify([added, M3.map((l) => fmt(disp(rec, l.at()))), texts().slice(-M3.length).map((o) => [o.text.slice(0, 12), fmt(anchorOf(o))])]));
    ok((await overprints(rec)).length === 0, 'mixed, push: no text set over unpatched original text');
    ok(patches().length === M2.length - 3 + M3.length, 'mixed, push: a patch per line set again or moved', String(patches().length));
  }
  // ... and with a picture under M3: no room for a line more -> one long line as before, counted with the reason
  {
    const q = M2[3].words.find((w) => plainWord(w) && w[0][1].endsWith('z'))[0][1];
    reset(rec);
    const yb = disp(rec, M3.at(-1).at(30, -6));
    ink.push({ x: Math.round(yb[0] * 2), y: Math.round(yb[1] * 2), w: 120, h: 80 });
    const r = await R.replaceAll(q, q + LONG + LONG, { page: rec.id, wholeWord: true });
    ink.length = 0;
    ok(r.replaced === 1 && r.overflowed === 1 && /picture or drawing below its paragraph/.test(r.overflowReason ?? '') && !r.pushed, 'mixed, picture below: overflowed 1 with the reason', JSON.stringify(r));
    // one long line, and the pieces of the line after the grown run (the raised mark and the rest) are set again
    // further along instead of being drawn over
    const B = texts();
    const grown = B.find((x) => x.text.includes(q + LONG + LONG));
    const after = B.filter((x) => x !== grown && x.x >= grown.x + grown.w - 2 * T.TEXT_PAD.x - 0.05);
    ok(!!grown && after.length >= 1 && B.length === after.length + 1, 'mixed, no room: one long line, the rest of the line moved along after it', JSON.stringify(B.map((x) => x.text)));
    ok((await overprints(rec)).length === 0, 'mixed, no room: no text set over unpatched original text');
  }
  // reflow off: exactly as before
  {
    const q = target(1);
    reset(rec);
    const r = await R.replaceAll(q, q + LONG, { page: rec.id, wholeWord: true, reflow: false });
    ok(r.replaced === 1, 'mixed, reflow off: replaced on its own line', JSON.stringify(r));
    ok(byBaselineCount(rec) === 1, 'mixed, reflow off: nothing rewrapped (one baseline)');
    ok((await overprints(rec)).length === 0, 'mixed, reflow off: the rest of the line moved along, nothing drawn over');
    const kinds = objs().map((x) => x.type);
    ok(kinds.lastIndexOf('whiteout') < kinds.indexOf('text'), 'mixed, reflow off: every patch lies under every new text (a moved piece\'s patch does not hide the grown text)', kinds.join(' '));
  }
  // the document's font is kept when the replacement needs a letter it lacks (the letter falls back, not the line)
  {
    const q = target(1);
    reset(rec);
    const r = await R.replaceAll(q, q + 'Q\u0416', { page: rec.id, wholeWord: true });
    const o = texts().find((x) => x.text.includes(q + 'Q\u0416'));
    ok(r.replaced === 1 && r.substituted === 1 && !!o?.pf, 'missing letter: still set in the document font, reported', JSON.stringify([r, o?.pf]));
  }
}

// ---- the text below moves down to make room (page 9: Q1, Q2 mixed, Q3; page 10: footnotes) ---------------
const pdfPt = (rec, p) => g.apply(g.invert(pdf.pageMatrix(page0, rec, 1)), p[0], p[1]);
/** The new text objects as rows by baseline in PDF space (a raised 6 pt run with its line), top to bottom. */
function pdfRows(rec) {
  const out = [];
  for (const o of texts()) {
    const [u, v0] = pdfPt(rec, anchorOf(o)), v = v0 - (o.size === 6 ? 4 : 0);
    let row = out.find((r) => near(r.v, v, 0.05));
    if (!row) out.push(row = { v, objs: [] });
    row.objs.push({ o, u });
  }
  for (const r of out) r.objs.sort((a, b) => a.u - b.u);
  return out.sort((a, b) => b.v - a.v);
}
const squash = (t) => t.replace(/\s+/g, '');
const rowSq = (r) => squash(r.objs.map((x) => x.o.text).join(''));
/** Lines given as { text, x, y } (PDF space): each is one row, text unchanged, lower by `by`, starting at x. */
const movedBy = (rows, ls, by) => ls.every((l) => rows.some((r) => near(r.v, l.y - by, 0.02) && rowSq(r) === squash(l.text) && near(r.objs[0].u, l.x, 0.02)));
const asLines = (P) => P.map((l) => ({ text: l.text, x: l.at()[0], y: l.at()[1] }));
const Q2L = Q2.map((l) => ({ text: l.text, x: l.x0, y: l.y })), Q3L = asLines(Q3);
/** No two objects of one row overlap. (0.5 pt: the fixture's Helvetica is not embedded, so its glyph widths come from
 *  pdf.js's stand-in metrics and differ a little from pdf-lib's, which placed the pieces of a mixed line.) */
const noOverlap = (rows) => rows.every((r) => r.objs.slice(1).every((x, i) => x.u >= r.objs[i].u + advOf(r.objs[i].o) - 0.5));
/** Every line (PDF space { x, y }) is under a patch. */
const patched = (rec, ls) => ls.every((l) => patches().some((p) => inside(p, disp(rec, [l.x + 3, l.y + 3]))));
/** A word of line i of P (letters only, 4 or more) that occurs once on its page. */
const onceIn = (P, i, page) => P[i].text.split(' ').find((w) => /^\p{L}{4,}$/u.test(w) && page.join(' ').split(/\s+/).filter((x) => x === w).length === 1);
const page9 = [...Q1, ...Q2, ...Q3].map((l) => l.text);
const addedAt = (rows, l) => { const r = rows.find((x) => rowSq(x) === squash(l.text)); return r ? (l.y - r.v) / 12 : NaN; };
for (const rot of [0, 90]) {
  const tag = `push rot ${rot}: `;
  const rec = { ...recs[8], rot };
  const q = onceIn(Q1, 1, page9);
  reset(rec);
  const r = await R.replaceAll(q, q + LONG, { page: rec.id, wholeWord: true });
  ok(r.replaced === 1 && !r.overflowed && r.pushed === 1, tag + 'rewrapped, the text below moved down, nothing running long', JSON.stringify(r));
  const rows = pdfRows(rec);
  const added = addedAt(rows, Q2L[0]);
  ok(added >= 1 && near(added, Math.round(added), 0.002), tag + `Q2 lower by a whole number of leadings (${added})`);
  ok(movedBy(rows, Q2L, 12 * added) && movedBy(rows, Q3L, 12 * added), tag + 'every line below: text and line breaks unchanged, indent kept, lower by exactly the added leading');
  const above = rows.filter((x) => x.v > Q2L[0].y - 12 * added + 6);
  ok(above.length === Q1.length - 1 + added && norm(above.map((x) => x.objs.map((y) => y.o.text).join('')).join(' ')) === norm(Q1.slice(1).map((l) => l.text).join(' ').replace(q, q + LONG)), tag + 'the paragraph itself: rewrapped into the added lines, text kept');
  ok(rows.every((x, i) => !i || near(rows[i - 1].v - x.v, 12, 0.02)), tag + 'one leading between every two rows (paragraph gaps kept)');
  ok(texts().some((o) => o.text === 'UNIX' && o.size === 8) && texts().some((o) => o.text === '1' && o.size === 6) && new Set(texts().map((o) => o.pf?.key)).size >= 4, tag + 'Q2 keeps its fonts, small caps and raised mark', JSON.stringify([...new Set(texts().map((o) => o.pf?.key))]));
  ok(patched(rec, [...asLines(Q1).slice(1), ...Q2L, ...Q3L]) && !patched(rec, asLines(Q1).slice(0, 1)), tag + 'every line set again or moved is patched, the first line not');
  ok(noOverlap(rows), tag + 'nothing drawn over anything on a line', JSON.stringify(rows.filter((r) => !noOverlap([r])).map((r) => r.objs.map((x) => [x.o.text, x.u.toFixed(2), advOf(x.o).toFixed(2)]))));
  if (rot) continue;
  ok((await overprints(rec)).length === 0, tag + 'no text over unpatched original text');
  // one undo step
  store.undo();
  ok(objs().length === 0, 'push: one undo step takes it all back', String(objs().length));
  store.redo();
  // search, Edit text and replace keep working on the page
  const w3 = onceIn(Q3, 1, page9);
  const f = await R.findMatches(w3, { page: rec.id, wholeWord: true });
  ok(f.count === 1 && f.hits.length === 0, 'push: search finds moved text (in its text object)', JSON.stringify(f));
  const r2 = await R.replaceAll(w3, 'zzz', { page: rec.id, wholeWord: true });
  ok(r2.replaced === 1 && texts().filter((o) => o.text.includes('zzz')).length === 1, 'push: a later replace changes moved text in place', JSON.stringify(r2));
  const l0 = await R.liftTextAt(rec.id, ...disp(rec, Q1[0].at(40, 3)));
  ok(!!l0.id && texts().find((o) => o.id === l0.id)?.text === Q1[0].text, 'push: Edit text on a line left in place still works', JSON.stringify(l0));
  ok((await overprints(rec)).length === 0, 'push: still no text over unpatched text');
}
// two replacements in two paragraphs, one call: the lower paragraph is rewrapped where the first moved it
{
  const rec = recs[8];
  const k3 = Q3.findIndex((l) => l.text.split(' ').includes('MARKER'));
  ok(Q1[1].text.split(' ').includes('MARKER') && k3 >= 2, 'two paragraphs: fixture, MARKER in Q1 line 1 and Q3 line ' + k3);
  reset(rec);
  const r = await R.replaceAll('MARKER', 'MARKER' + LONG, { page: rec.id, wholeWord: true, matchCase: true });
  // (the second has blank space below Q3 for its added lines)
  ok(r.replaced === 2 && !r.overflowed && r.pushed === 1, 'two paragraphs: both rewrapped, the first pushed', JSON.stringify(r));
  const rows = pdfRows(rec);
  const a1 = addedAt(rows, Q2L[0]);
  ok(a1 >= 1 && movedBy(rows, Q2L, 12 * a1) && movedBy(rows, Q3L.slice(0, k3), 12 * a1), `two paragraphs: Q2 and the start of Q3 lower by the first's added lines (${a1})`);
  const want = squash([...Q1.slice(1), ...Q2, ...Q3].map((l) => l.text).join(' ').replaceAll('MARKER', 'MARKER' + LONG));
  ok(squash(rows.map((x) => x.objs.map((y) => y.o.text).join('')).join('')) === want, 'two paragraphs: all the text once, in order');
  ok(rows.every((x, i) => !i || near(rows[i - 1].v - x.v, 12, 0.02)) && rows.length > Q1.length - 1 + Q2.length + Q3.length + a1, 'two paragraphs: one leading between rows, the second added lines too');
  const covers = patches().map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`);
  ok(new Set(covers).size === covers.length && texts().filter((o) => o.text === Q3[0].text).length === 1, 'two paragraphs: no line set twice', String(patches().length));
  ok(noOverlap(rows) && (await overprints(rec)).length === 0, 'two paragraphs: nothing drawn over anything');
}
// what is in the way: a rule, a picture (stub canvas ink), straight under Q3 or between Q2 and Q3; far enough below: fine
{
  const rec = recs[8];
  const q = onceIn(Q1, 1, page9);
  const cases = [
    ['rule under Q3', Q3.at(-1).at(0, -5), 600, 2, /a rule below its paragraph/],
    ['picture under Q3', Q3.at(-1).at(30, -5), 160, 120, /a picture or drawing below its paragraph/],
    ['rule between Q2 and Q3', [72, Q2.at(-1).y - 3.4], 600, 2, /a rule below its paragraph/],
    ['rule 60 pt under Q3', Q3.at(-1).at(0, -60), 600, 2, null],
  ];
  for (const [name, at, w, h, why] of cases) {
    reset(rec);
    const p = disp(rec, at);
    ink.push({ x: Math.round(p[0] * 2), y: Math.round(p[1] * 2), w, h });
    const r = await R.replaceAll(q, q + LONG, { page: rec.id, wholeWord: true });
    ink.length = 0;
    if (why) {
      ok(r.overflowed === 1 && why.test(r.overflowReason ?? '') && !r.pushed && patches().length === 1 && byBaselineCount(rec) === 1, `${name}: falls back to one long line, the reason names it`, JSON.stringify(r));
    } else ok(r.pushed === 1 && !r.overflowed, `${name}: blank space above it is used`, JSON.stringify(r));
    ok((await overprints(rec)).length === 0, `${name}: no text over unpatched text`);
  }
}
// footnotes and a page number at the foot stay where they are
{
  const rec = recs[9];
  const q = onceIn(F1, 1, [...F1, ...F2].map((l) => l.text));
  reset(rec);
  const r = await R.replaceAll(q, q + LONG, { page: rec.id, wholeWord: true });
  ok(r.replaced === 1 && !r.overflowed && r.pushed === 1, 'footnotes: the paragraph below moved down', JSON.stringify(r));
  const rows = pdfRows(rec), added = addedAt(rows, { text: F2[0].text, y: F2[0].at()[1] });
  ok(added >= 1 && movedBy(rows, asLines(F2), 12 * added), `footnotes: F2 lower by the added lines (${added})`);
  const fixed = [...FOOT.map(([t, y]) => [t, y, 72]), ['- 10 -', 40, 210]];
  ok(fixed.every(([, y, x]) => !patches().some((p) => inside(p, disp(rec, [x + 5, y + 3]))) && !texts().some((o) => near(pdfPt(rec, anchorOf(o))[1], y, 3))), 'footnotes: the footnotes and the page number are not touched');
  ok((await overprints(rec)).length === 0, 'footnotes: no text over unpatched text');
}
// a line an earlier replacement set again takes part in a rewrap: the earlier text objects are set again with it
{
  const rec = { ...recs[3], rot: 0 };
  const all = P5.flatMap((l) => l.text.split(' ').map((w) => w.replace(/[^a-z]/gi, '')));
  const uniq = (w) => w.length > 3 && all.filter((x) => x === w).length === 1 && !all.some((x) => x !== w && x.includes(w));
  const ws = P5[1].text.split(' ').map((w) => w.replace(/[^a-z]/gi, ''));
  const i1 = ws.findIndex(uniq), i2 = ws.findIndex((w, i) => i > i1 + 1 && uniq(w));
  reset(rec);
  await R.replaceAll(ws[i2], ws[i2] + 'xx', { page: rec.id, wholeWord: true, reflow: false });
  const first = texts().map((o) => o.id);
  const r = await R.replaceAll(ws[i1], ws[i1] + LONG, { page: rec.id, wholeWord: true });
  ok(r.replaced === 1 && !r.overflowed, 'stacked rewrap: replaced, nothing running long', JSON.stringify(r));
  ok(!texts().some((o) => first.includes(o.id)), 'stacked rewrap: the earlier replacement\'s object is set again with the line (removed)');
  const rows = byBaseline(rec);
  ok(norm(rows.map((x) => x.o.text).join(' ')) === norm(P5.slice(1).map((l) => l.text).join(' ').replace(ws[i2], ws[i2] + 'xx').replace(ws[i1], ws[i1] + LONG)), 'stacked rewrap: the text from the line on, both replacements, once, in order', JSON.stringify(rows.map((x) => x.o.text)));
  ok(rows.every((x) => advOf(x.o) <= 300 + 0.01) && nearPt(rows[0].a, disp(rec, P5[1].at())), 'stacked rewrap: every line fits the paragraph, starting where it started');
  ok((await overprints(rec)).length === 0, 'stacked rewrap: no text over unpatched text');
  store.undo();
  ok(texts().map((o) => o.id).join() === first.join(), 'stacked rewrap: one undo step brings the earlier object back');
}
// a line made editable (one object, nothing of the original showing) and a replace inside it that makes it too long
{
  const rec = { ...recs[3], rot: 0 };
  const q = once(P5, 1);
  reset(rec);
  const l = await R.liftTextAt(rec.id, ...disp(rec, P5[1].at(40, 3)));
  const r = await R.replaceAll(q, q + LONG, { page: rec.id, wholeWord: true });
  ok(!!l.id && r.replaced === 1 && !r.overflowed && !texts().some((o) => o.id === l.id), 'lifted line: a long replace inside it rewraps the paragraph (object taken in)', JSON.stringify(r));
  const rows = byBaseline(rec);
  ok(norm(rows.map((x) => x.o.text).join(' ')) === norm(P5.slice(1).map((x) => x.text).join(' ').replace(q, q + LONG)) && rows.every((x) => advOf(x.o) <= 300 + 0.01), 'lifted line: text in order, every line fits');
  ok((await overprints(rec)).length === 0, 'lifted line: no text over unpatched text');
  // where it cannot be rewrapped it is replaced in place as before, but reported
  const q6 = once(P6, 1);
  reset(rec);
  await R.liftTextAt(rec.id, ...disp(rec, P6[1].at(40, 3)));
  const r6 = await R.replaceAll(q6, q6 + LONG, { page: rec.id, wholeWord: true });
  ok(r6.replaced === 1 && r6.overflowed === 1 && /page is full/.test(r6.overflowReason ?? '') && texts().length === 1, 'lifted line, page full: replaced in place, reported', JSON.stringify(r6));
  // short enough to fit: replaced in place, as before
  reset(rec);
  await R.liftTextAt(rec.id, ...disp(rec, P5[1].at(40, 3)));
  const rs = await R.replaceAll(q, 'ab', { page: rec.id, wholeWord: true });
  ok(rs.replaced === 1 && !rs.overflowed && texts().length === 1 && patches().length === 1, 'lifted line, shorter: replaced in place');
}
// small caps: a lower-case letter the font lacks is set as a capital at 0.82 of the size (in the document's font
// when it has the capital, else in the standard look-alike), not as an ordinary lower-case letter
{
  const rec = recs[7];
  const q = M1[1].words.find((w) => w.length === 1 && w[0][0] === 'body' && /^\p{L}{4,}$/u.test(w[0][1]) && M1.flatMap((l) => l.text.split(' ')).filter((x) => x === w[0][1]).length === 1)[0][1];
  reset(rec);
  await R.replaceAll(q, q + 'x', { page: rec.id, wholeWord: true, reflow: false });
  const key = texts().find((o) => o.text.includes(q + 'x'))?.pf?.key;
  const fi = [...(await (await import('../packages/pdf-editor/src/pdftext.ts')).scanFonts(src)).values()].find((f) => f.css === key);
  const page = await pdf.getPage(rec), co = page.commonObjs, get0 = co.get;
  const vGlyph = fi?.glyphs.get('v');
  ok(!!fi && !!vGlyph && fi.glyphs.has('V') && !fi.glyphs.has('ж'), 'small caps: fixture, the font has v and V, not ж');
  fi.glyphs.delete('v'); // the subset lacks "v" (it has "V")
  co.get = () => ({ name: 'ABCDEF+CMCSC10' });
  try {
    reset(rec);
    const r = await R.replaceAll(q, q + 'vжs', { page: rec.id, wholeWord: true, reflow: false });
    const row = texts().map((o) => ({ o, a: anchorOf(o) })).filter((x) => near(x.a[1], 792 - M1[1].y, 0.05)).sort((x, y) => x.a[0] - y.a[0]);
    const V = row.find((x) => x.o.text === 'V'), ZH = row.find((x) => x.o.text === 'Ж');
    ok(r.replaced === 1 && r.substituted === 1, 'small caps: replaced, reported', JSON.stringify([r, q, texts().map((o) => o.text)]));
    ok(V && V.o.pf?.key === key && near(V.o.size, 8.2, 0.001), 'small caps: v set as V in the document font at 0.82 x 10', JSON.stringify(V?.o));
    ok(ZH && !ZH.o.pf && near(ZH.o.size, 8.2, 0.001), 'small caps: ж set as Ж in the standard font at 0.82 x 10', JSON.stringify(ZH?.o));
    const i = row.indexOf(V);
    ok(i > 0 && row[i - 1].o.text.endsWith(q) && row[i + 1] === ZH && row[i + 2]?.o.text.startsWith('s') && row[i + 2].o.size === 10, 'small caps: the word split around them, the rest in the document font', JSON.stringify(row.map((x) => x.o.text)));
    ok(row.slice(1).every((x, j) => near(x.a[0], row[j].a[0] + advOf(row[j].o), 0.05) || x.a[0] > row[j].a[0] + advOf(row[j].o)), 'small caps: pieces abut (measured as set)');
  } finally { co.get = get0; fi.glyphs.set('v', vGlyph); }
}

// ---- a real document: bash's article.pdf, page 2 (skipped where it is not installed) -----------------------
const ARTICLE = bashDoc('article.pdf');
if (existsSync(ARTICLE)) {
  const asrc = await pdf.addSource(new Uint8Array(readFileSync(ARTICLE)), 'article.pdf');
  const rec = { id: 'art2', src: asrc, index: 1, rot: 0, crop: null };
  store.resetDoc({ pages: [rec], objs: [], forms: {} }, 't');
  const r = await R.replaceAll('Bash', 'the Bourne-Again Shell', { page: rec.id, matchCase: true });
  const bad = await overprints(rec);
  ok(r.replaced === 17 && bad.length === 0, `article.pdf p2: ${r.replaced} replaced, ${r.overflowed ?? 0} overflowed, no text over unpatched text`, JSON.stringify(bad.slice(0, 4)));
  // at least 6 of the 17 end inside the margin (5 of them in 3 rewrapped paragraphs); the rest have no room below
  // page 2 is full down to its footnote rule: a paragraph that needs a line more cannot push the text below down
  ok(r.replaced - (r.overflowed ?? 0) >= 6 && /^\d+ replacements run past the right margin because the page is full: the text below their paragraph cannot move further down\.$/.test(r.overflowReason ?? ''), 'article.pdf p2: at least 6 not running long, the rest for want of room', JSON.stringify(r));
  // the new objects by line: none overlaps the next on its line; only lines left running long pass the right edge (504)
  const rows = [];
  for (const o of texts()) {
    const a = anchorOf(o);
    let row = rows.find((x) => Math.abs(x.y - a[1]) < 3); // a raised or lowered run stays with its line
    if (!row) rows.push(row = { y: a[1], objs: [] });
    row.objs.push({ o, a });
  }
  for (const row of rows) row.objs.sort((x, y) => x.a[0] - y.a[0]);
  const overlaps = rows.flatMap((row) => row.objs.slice(1).filter((x, i) => x.a[0] < row.objs[i].a[0] + advOf(row.objs[i].o) - 0.05).map((x) => x.o.text));
  ok(overlaps.length === 0, 'article.pdf p2: no two objects on a line overlap', JSON.stringify(overlaps.slice(0, 3)));
  const long = rows.filter((row) => row.objs.some((x) => x.a[0] + advOf(x.o) > 504 + 0.5));
  ok(long.length <= (r.overflowed ?? 0) && long.every((row) => row.objs.some((x) => x.o.text.includes('the Bourne-Again Shell'))), `article.pdf p2: only lines left running long pass the right edge (${long.length})`);
  const keys = new Set(texts().map((o) => o.pf?.key));
  ok(keys.size >= 3 && texts().every((o) => o.pf), 'article.pdf p2: italic and bold runs keep their own document fonts', JSON.stringify([...keys]));
  // every page: running long before (committed replace.ts) and now
  const counts = [];
  for (let i = 0; i < pdf.sources[asrc].pages.length; i++) {
    const rr = { id: `art${i}`, src: asrc, index: i, rot: 0, crop: null };
    store.resetDoc({ pages: [rr], objs: [], forms: {} }, 't');
    const a = OLD ? await OLD.replaceAll('Bash', 'the Bourne-Again Shell', { page: rr.id, matchCase: true }) : null;
    store.resetDoc({ pages: [rr], objs: [], forms: {} }, 't');
    const b = await R.replaceAll('Bash', 'the Bourne-Again Shell', { page: rr.id, matchCase: true });
    const bad = await overprints(rr);
    counts.push(`p${i + 1} ${b.replaced}: ${a?.overflowed ?? '?'} -> ${b.overflowed ?? 0}${b.pushed ? ` (${b.pushed} pushed)` : ''}`);
    if (process.env.WHY) console.log(i + 1, b.overflowReason);
    ok((!a || (a.replaced === b.replaced && (b.overflowed ?? 0) <= (a.overflowed ?? 0))) && bad.length === 0, `article.pdf p${i + 1}: ${a ? 'no more running long than before, ' : ''}no text over unpatched text`, JSON.stringify([a, b, bad.slice(0, 3)]));
  }
  console.log('article.pdf, "Bash" -> "the Bourne-Again Shell", replaced: running long before -> now:', counts.join(', '));
  // page 11: a line an earlier edit set again WHOLE (Edit text, or a rewrap that kept it on one line) and a later
  // replace inside that object that makes it too long: the paragraph is rewrapped with the object taken in
  {
    const rr = { id: 'art11', src: asrc, index: 10, rot: 0, crop: null };
    const pg = await pdf.getPage(rr), M = pdf.pageMatrix(pg, rr, 1);
    const it = (await pg.getTextContent()).items.find((x) => x.str?.includes('The Linux distribution'));
    const pt = g.apply(M, it.transform[4] + 40, it.transform[5] + 3);
    const LONG2 = 'The Linux distribution, which this second replacement makes a good deal longer than it was,';
    for (const first of ['lift', 'replace']) {
      store.resetDoc({ pages: [rr], objs: [], forms: {} }, 't');
      if (first === 'lift') ok(!!(await R.liftTextAt(rr.id, ...pt)).id, 'article.pdf p11: line made editable first');
      else await R.replaceAll('special mention', 'a special mention', { page: rr.id });
      const before = texts().map((o) => o.id);
      const r = await R.replaceAll('The Linux distribution', LONG2, { page: rr.id });
      ok(r.replaced === 1 && !r.overflowed, `article.pdf p11 (${first} first): replaced, nothing running long`, JSON.stringify(r));
      ok(!texts().some((o) => before.includes(o.id)), `article.pdf p11 (${first} first): the earlier object is set again with the paragraph`);
      const ends = texts().map((o) => anchorOf(o)[0] + advOf(o));
      ok(Math.max(...ends) <= 504 + 0.5, `article.pdf p11 (${first} first): every line inside the right edge`, Math.max(...ends).toFixed(1));
      const flat = norm(byBaseline(rr).map((x) => x.o.text).join(' '));
      ok(flat.startsWith(LONG2 + ' deserves ' + (first === 'lift' ? '' : 'a ') + 'special mention.') && flat.split(LONG2).length === 2, `article.pdf p11 (${first} first): text in order, once`, flat.slice(0, 160));
      ok((await overprints(rr)).length === 0, `article.pdf p11 (${first} first): no text over unpatched text`);
      // the lines only moved down read as ragged-right lines: a piece after a justified stretch follows it
      const gaps = pdfRows(rr).flatMap((row) => row.objs.slice(1).map((x, i) => ({ g: x.u - (row.objs[i].u + advOf(row.objs[i].o)), size: row.objs[i].o.size, t: x.o.text.slice(0, 12) })));
      const worst = gaps.reduce((a, b) => (b.g / b.size > a.g / a.size ? b : a), { g: 0, size: 1, t: '' });
      ok(gaps.length > 0 && gaps.every((x) => x.g <= 1.5 * 0.25 * x.size + 0.05 && x.g >= -0.5), `article.pdf p11 (${first} first): no hole or overlap between the pieces of a line (worst ${worst.g.toFixed(2)} before "${worst.t}")`);
      ok(/\bstandard Bash distribution/.test(flat) && !flat.includes('stan-dard'), `article.pdf p11 (${first} first): "stan-" + "dard" joined as "standard"`, flat.slice(0, 300));
    }
  }
} else console.log('SKIP  real-document checks (missing: article.pdf)');
console.log(fail ? `${fail} FAILED, ${pass} passed` : `all passed (${pass})`);
process.exit(fail ? 1 : 0);

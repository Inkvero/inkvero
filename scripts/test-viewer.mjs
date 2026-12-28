// The viewer's document logic (packages/pdf-viewer/src/doc.ts) in Node:  node scripts/test-viewer.mjs
// Loading with and without a password, page sizes, search matches and their boxes, bookmarks, comments with
// replies, and links, on fixtures built with pdf-lib (and encrypted with the editor's crypt.ts). pdf.js runs its
// legacy Node build here; the viewer's React components are covered by the smoke test in packages/pdf-viewer/test.
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const legacy = pathToFileURL(path.join(root, 'node_modules/pdfjs-dist/legacy/build/pdf.mjs')).href;
const legacyWorker = pathToFileURL(path.join(root, 'node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs')).href;
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'pdfjs-dist') return { url: legacy, shortCircuit: true };
    if (spec.startsWith('.') && !path.extname(spec) && ctx.parentURL?.endsWith('.ts')) {
      const f = path.resolve(path.dirname(fileURLToPath(ctx.parentURL)), spec + '.ts');
      if (existsSync(f)) return { url: pathToFileURL(f).href, shortCircuit: true };
    }
    return next(spec, ctx);
  },
});

const { PDFDocument, PDFName, PDFHexString, PDFString, StandardFonts } = await import('pdf-lib');
const D = await import('../packages/pdf-viewer/src/doc.ts');
const { resolveAssets } = await import('../packages/core/src/assets.ts');
const { encryptPdf } = await import('../packages/pdf-editor/src/crypt.ts');
const { buildFixture } = await import('./annots-fixture.mjs');

let pass = 0, fail = 0;
const ok = (cond, msg, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}${extra ? '  ' + extra : ''}`); if (cond) pass++; else fail++; };
const near = (a, b, eps = 1) => Math.abs(a - b) <= eps;
const assets = resolveAssets({ pdfjs: path.join(root, 'node_modules/pdfjs-dist') + '/', pdfjsWorker: legacyWorker });
const never = () => Promise.reject(new Error('no password expected'));
const open = (bytes, ask = never) => D.openDocument(bytes, assets, true, ask, new AbortController().signal);
const quiet = async (fn) => { const w = console.warn; console.warn = () => {}; try { return await fn(); } finally { console.warn = w; } };

// ---- fixture: text on three pages (one turned by /Rotate), an outline, links ----------------------------------
const d = await PDFDocument.create();
const font = await d.embedFont(StandardFonts.Helvetica);
const p1 = d.addPage([600, 800]), p2 = d.addPage([600, 800]), p3 = d.addPage([400, 300]);
p1.drawText('Hello brave new world', { x: 50, y: 700, size: 20, font });
p1.drawText('second line says hello', { x: 50, y: 650, size: 20, font });
p2.drawText('Hello again', { x: 100, y: 400, size: 10, font });
p3.drawText('turned hello', { x: 20, y: 250, size: 12, font });
p3.setRotation({ type: 'degrees', angle: 90 });
const c = d.context;
const T = (s) => PDFHexString.fromText(s);
// outline: Chapter 1 -> page 1 at y 700 (XYZ), with a child -> page 2 (Fit); Chapter 2 -> page 3
const outlines = c.nextRef(), b1 = c.nextRef(), b11 = c.nextRef(), b2 = c.nextRef();
c.assign(b11, c.obj({ Title: T('Section 1.1'), Parent: b1, Dest: [p2.ref, 'Fit'] }));
c.assign(b1, c.obj({ Title: T('Chapter 1'), Parent: outlines, Next: b2, First: b11, Last: b11, Count: 1, Dest: [p1.ref, 'XYZ', 0, 700, null] }));
c.assign(b2, c.obj({ Title: T('Chapter 2'), Parent: outlines, Prev: b1, Dest: [p3.ref, 'Fit'], F: 2 }));
c.assign(outlines, c.obj({ Type: 'Outlines', First: b1, Last: b2, Count: 2 }));
d.catalog.set(PDFName.of('Outlines'), outlines);
const link = (page, rect, extra) => page.node.addAnnot(c.register(c.obj({ Type: 'Annot', Subtype: 'Link', Rect: rect, Border: [0, 0, 0], ...extra })));
link(p1, [50, 600, 200, 620], { A: { S: 'URI', URI: PDFString.of('https://example.org/') } });
link(p1, [50, 560, 200, 580], { Dest: [p2.ref, 'XYZ', 0, 400, null] });
const bytes = await d.save();

// ---- open, sizes ---------------------------------------------------------------------------------------------
const pdf = await quiet(() => open(bytes));
ok(pdf.numPages === 3, 'opens: three pages');
const sizes = await D.pageSizes(pdf);
ok(JSON.stringify(sizes) === JSON.stringify([{ w: 600, h: 800 }, { w: 600, h: 800 }, { w: 300, h: 400 }]), 'page sizes as shown (the /Rotate 90 page is turned)', JSON.stringify(sizes));
ok(await D.documentTitle(pdf) === undefined, 'no title: undefined');

// ---- search --------------------------------------------------------------------------------------------------
const texts = [];
for (let i = 1; i <= 3; i++) {
  const page = await pdf.getPage(i);
  texts.push({ t: D.pageText(await D.textContent(page)), vp: page.getViewport({ scale: 1 }) });
}
const find = (q) => texts.map(({ t, vp }) => D.findInPage(t, q, vp));
const hello = find('HELLO');
ok(hello.map((h) => h.length).join() === '2,1,1', 'search is case-insensitive: hello on every page, twice on page 1', hello.map((h) => h.length).join());
const [h0] = hello[0];
ok(h0.length === 1 && near(h0[0].x, 50) && near(h0[0].y + h0[0].h, 100 + 20 * 0.2, 2) && near(h0[0].h, 22, 2), 'match box: at the drawn text (x 50, baseline 100 from the top)', JSON.stringify(h0));
const w5 = font.widthOfTextAtSize('Hello', 20);
ok(near(h0[0].w, w5, 6), 'match box: about as wide as the word', `${h0[0].w.toFixed(1)} vs ${w5.toFixed(1)}`);
const later = hello[0][1][0];
ok(later.x > 200 && near(later.y + later.h, 150 + 4, 2), 'second match on page 1: at the end of the second line', JSON.stringify(later));
const turned = hello[2][0][0];
ok(turned.h > turned.w, 'match on the turned page: a vertical box (text runs down the shown page)', JSON.stringify(turned));
ok(find('brave   new').flat().length === 1 && find('brave\nnew').flat().length === 1, 'white space in the query matches any white space');
ok(find('hello brave new world')[0].length === 1, 'a match over several words');
ok(find('says hello').flat().length === 1 && find('world second').flat().length === 1, 'a match across a line break');
ok(find('   ').flat().length === 0 && find('').flat().length === 0, 'an empty query finds nothing');
ok(find('zebra').flat().length === 0, 'no match: nothing');

// ---- bookmarks -----------------------------------------------------------------------------------------------
const marks = await D.loadBookmarks(pdf);
ok(marks.length === 2 && marks[0].title === 'Chapter 1' && marks[1].title === 'Chapter 2', 'bookmarks: two top-level entries', JSON.stringify(marks.map((m) => m.title)));
ok(marks[0].page === 0 && near(marks[0].top, 100), 'XYZ destination: page 1, 100 pt from the top', JSON.stringify([marks[0].page, marks[0].top]));
ok(marks[0].items.length === 1 && marks[0].items[0].title === 'Section 1.1' && marks[0].items[0].page === 1 && marks[0].items[0].top === null, 'child bookmark: page 2, no position (Fit)');
ok(marks[1].page === 2 && marks[1].bold && !marks[1].italic, 'bold flag read (/F 2)');

// ---- links ---------------------------------------------------------------------------------------------------
const links = await D.pageLinks(await pdf.getPage(1));
ok(links.length === 2, 'two links on page 1');
const web = links.find((l) => l.url), inner = links.find((l) => !l.url);
ok(web?.url === 'https://example.org/' && near(web.box.x, 50) && near(web.box.y, 180) && near(web.box.w, 150) && near(web.box.h, 20), 'web link: address and box (display space)', JSON.stringify(web));
const dest = inner && await D.resolveDest(pdf, inner.dest);
ok(dest?.page === 1 && near(dest.top, 400), 'internal link: resolves to page 2, 400 pt from the top', JSON.stringify(dest));

// ---- comments ------------------------------------------------------------------------------------------------
{
  const fx = await buildFixture();
  const fb = fx.bytes ?? fx;
  const f = await quiet(() => open(fb));
  const all = [];
  for (let i = 1; i <= f.numPages; i++) all.push(...await D.pageComments(await f.getPage(i)));
  const hl = all.find((x) => x.kind === 'Highlight');
  ok(!!hl && hl.author === 'Alice' && hl.text === 'Highlighted note' && hl.label === 'kindHighlight' && hl.page === 0, 'comment: kind, author, text, page', JSON.stringify(hl && { ...hl, replies: hl.replies.length }));
  ok(hl && near(hl.box.x, 100) && near(hl.box.y, 792 - 640) && near(hl.box.w, 200), 'comment box in display space', JSON.stringify(hl?.box));
  ok(all.every((x) => x.kind !== 'Link' && x.kind !== 'Popup' && x.kind !== 'Widget'), 'links, pop-ups and fields are not comments');
  const replies = all.flatMap((x) => x.replies);
  ok(all.length > 3, `comments of every kind are listed (${all.length} top level, ${replies.length} replies)`, [...new Set(all.map((x) => x.kind))].join(','));
  ok(replies.every((r) => !all.includes(r)), 'replies sit under their comment, not at the top level');
}
{
  // a reply chain made here: a note with two replies
  const r = await PDFDocument.create();
  const pg = r.addPage([300, 300]);
  const rc = r.context;
  const note = rc.register(rc.obj({ Type: 'Annot', Subtype: 'Text', Rect: [10, 10, 30, 30], Contents: T('Question?'), T: T('Ann'), M: PDFString.of('D:20240131120000Z') }));
  const rep1 = rc.register(rc.obj({ Type: 'Annot', Subtype: 'Text', Rect: [10, 10, 30, 30], Contents: T('Answer.'), T: T('Bob'), IRT: note }));
  const rep2 = rc.register(rc.obj({ Type: 'Annot', Subtype: 'Text', Rect: [10, 10, 30, 30], Contents: T('Thanks'), T: T('Ann'), IRT: note }));
  for (const a of [note, rep1, rep2]) pg.node.addAnnot(a);
  const saved = await r.save();
  const f = await quiet(() => open(saved));
  const list = await D.pageComments(await f.getPage(1));
  ok(list.length === 1 && list[0].replies.map((x) => x.text).join('|') === 'Answer.|Thanks', 'a note with two replies: one entry, replies in order', JSON.stringify(list.map((x) => [x.text, x.replies.map((y) => y.text)])));
  ok(typeof list[0].time === 'number' && new Date(list[0].time).getUTCFullYear() === 2024, 'the date is read (as a time)', String(list[0].time));
}

// ---- passwords -----------------------------------------------------------------------------------------------
{
  const locked = await encryptPdf(bytes, 'secret');
  const asked = [];
  const answers = ['wrong', 'secret'];
  const f = await quiet(() => open(locked, async (wrong) => { asked.push(wrong); return answers.shift(); }));
  ok(f.numPages === 3, 'protected file: opens with the password');
  ok(JSON.stringify(asked) === '[false,true]', 'asked twice: first plainly, then as a wrong password', JSON.stringify(asked));
  let err = null;
  try { await quiet(() => open(locked, async () => null)); } catch (e) { err = e; }
  ok(err instanceof D.PasswordCancelled, 'cancelled: PasswordCancelled', String(err));
  err = null;
  try { await quiet(() => open(new TextEncoder().encode('not a pdf at all'))); } catch (e) { err = e; }
  ok(err instanceof D.Unreadable && err.original?.name === 'InvalidPDFException' && !err.message, 'not a PDF: Unreadable, pdf.js\'s exception kept, no text made here', String(err?.original?.name));
}

// ---- input helpers (core/files.ts) ---------------------------------------------------------------------------
{
  const F = await import('../packages/core/src/files.ts');
  const u8 = new Uint8Array([1, 2, 3, 4]);
  ok((await F.readInput(u8.subarray(1, 3))).join() === '2,3', 'readInput: a typed-array view gives just its bytes');
  ok((await F.readInput(u8.buffer)).join() === '1,2,3,4', 'readInput: an ArrayBuffer');
  ok((await F.readInput(new Blob([u8]))).join() === '1,2,3,4', 'readInput: a Blob');
  ok(F.nameOf('https://x.org/docs/report%202024.pdf?x=1') === 'report 2024.pdf' && F.nameOf(u8) === 'document.pdf', 'nameOf: from a URL, or the fallback');
  const A = resolveAssets('/static/inkvero');
  ok(A.pdfjs === '/static/inkvero/pdfjs/' && A.pdfjsWorker === '/static/inkvero/pdfjs/pdf.worker.min.mjs' && A.fonts === '/static/inkvero/fonts/' && A.ocr === '/static/inkvero/ocr/', 'resolveAssets: a base folder (no page: left as given)', JSON.stringify(A));
  const B = resolveAssets({ pdfjs: 'https://cdn.example/pdfjs', ocr: '/ocr' });
  ok(B.pdfjs === 'https://cdn.example/pdfjs/' && B.pdfjsWorker === 'https://cdn.example/pdfjs/pdf.worker.min.mjs' && B.fonts === 'inkvero/fonts/' && B.ocr === '/ocr/', 'resolveAssets: single locations override the base', JSON.stringify(B));
}

// ---- search on generated documents: every hit at its planted word, in order --------------------------------
{
  const G = await import('./search-test-documents.mjs');
  const pdflib = await import('pdf-lib');
  const measure = await (await pdflib.PDFDocument.create()).embedFont(pdflib.StandardFonts.Helvetica);
  const ASCENT = 0.718, DESCENT = 0.207; // Helvetica, in em
  for (const pages of [3, 50, 500]) {
    const layout = G.searchLayout(pages, 7 + pages);
    const pdfBytes = await G.drawSearchDocument(pdflib, layout);
    const f = await quiet(() => open(pdfBytes));
    const read = [];
    for (let i = 1; i <= f.numPages; i++) {
      const page = await f.getPage(i);
      read.push({ t: D.pageText(await D.textContent(page)), vp: page.getViewport({ scale: 1 }) });
    }
    const queries = [...Object.entries(G.SEARCH_VOCABULARY), ['first word', 'jigsaw'], ['last word', 'zigzag'], ...G.RANDOM_WORDS.map((w) => [w, w])];
    for (const [role, query] of queries) {
      const want = G.expectedHits(layout, query);
      const got = query.length > G.QUERY_CAP ? [] : read.flatMap(({ t, vp }, page) => D.findInPage(t, query, vp).map((boxes) => ({ page, boxes })));
      const bad = [];
      if (got.length !== want.length) bad.push(`count ${got.length}, expected ${want.length}`);
      for (let k = 0; k < Math.min(got.length, want.length) && bad.length < 5; k++) {
        const g = got[k], w = want[k];
        if (g.page !== w.page) { bad.push(`hit ${k}: page ${g.page + 1}, expected ${w.page + 1}`); continue; }
        // the planted word's rectangle in the page's display space
        const it = w.item, wd = measure.widthOfTextAtSize(it.str, it.size), vp = read[w.page].vp;
        const corners = [[it.x, it.y - DESCENT * it.size], [it.x + wd, it.y - DESCENT * it.size], [it.x + wd, it.y + ASCENT * it.size], [it.x, it.y + ASCENT * it.size]]
          .map(([x, y]) => vp.convertToViewportPoint(x, y));
        const r = { x0: Math.min(...corners.map((c) => c[0])), y0: Math.min(...corners.map((c) => c[1])), x1: Math.max(...corners.map((c) => c[0])), y1: Math.max(...corners.map((c) => c[1])) };
        const u = { x0: Math.min(...g.boxes.map((b) => b.x)), y0: Math.min(...g.boxes.map((b) => b.y)), x1: Math.max(...g.boxes.map((b) => b.x + b.w)), y1: Math.max(...g.boxes.map((b) => b.y + b.h)) };
        const covers = u.x0 <= r.x0 + 0.5 && u.y0 <= r.y0 + 0.5 && u.x1 >= r.x1 - 0.5 && u.y1 >= r.y1 - 0.5;
        const half = it.size / 2;
        const tight = u.x0 >= r.x0 - half && u.y0 >= r.y0 - half && u.x1 <= r.x1 + half && u.y1 <= r.y1 + half;
        if (!covers || !tight) bad.push(`hit ${k} (${it.str}, page ${w.page + 1}): box ${JSON.stringify(u)} for the word at ${JSON.stringify(r)}`);
      }
      ok(bad.length === 0, `search on a generated ${pages}-page document, ${role} query: ${want.length} hit(s) in order, each box on its word`, bad.join('; '));
    }
  }
}

console.log(fail ? `${fail} FAILED, ${pass} passed` : `all passed (${pass})`);
process.exit(fail ? 1 : 0);

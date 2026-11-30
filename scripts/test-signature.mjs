// Signature helper: pixels, strokes, faces, placing and the saved list (packages/pdf-editor/src/signature.ts), and placing on a page
// (packages/pdf-editor/src/signatureActions.ts):  node scripts/test-signature.mjs
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const legacy = pathToFileURL(path.join(root, 'node_modules/pdfjs-dist/legacy/build/pdf.mjs')).href;
const legacyWorker = pathToFileURL(path.join(root, 'node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs')).href;
const assets = pathToFileURL(path.join(root, 'node_modules/pdfjs-dist/')).href;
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

const s = await import('../packages/pdf-editor/src/signature.ts');

let pass = 0, fail = 0;
const ok = (c, msg) => { if (c) pass++; else { fail++; console.log('FAIL', msg); } };
const near = (a, b, e = 1e-9) => Math.abs(a - b) <= e;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---- cropping -----------------------------------------------------------------
const bitmap = (width, height, pixels = []) => {
  const data = new Uint8ClampedArray(width * height * 4);
  for (const [x, y, rgba] of pixels) data.set(rgba, (y * width + x) * 4);
  return { data, width, height };
};
const px = (b, x, y) => Array.from(b.data.subarray((y * b.width + x) * 4, (y * b.width + x) * 4 + 4));
const INK = [10, 20, 30, 255], RED = [200, 0, 0, 128];

ok(s.alphaBounds(bitmap(5, 4)) === null && s.tightCrop(bitmap(5, 4)) === null, 'an empty image has no bounds');
{
  const b = bitmap(10, 8, [[3, 2, INK], [6, 5, RED]]);
  ok(same(s.alphaBounds(b), { x: 3, y: 2, w: 4, h: 4 }), 'bounds span the visible pixels');
  ok(same(s.alphaBounds(b, 1), { x: 2, y: 1, w: 6, h: 6 }), 'padding widens them');
  ok(same(s.alphaBounds(b, 100), { x: 0, y: 0, w: 10, h: 8 }), 'padding stops at the image edge');
  const c = s.tightCrop(b);
  ok(c.width === 4 && c.height === 4 && c.data.length === 64, 'crop size');
  ok(same(px(c, 0, 0), INK) && same(px(c, 3, 3), RED) && same(px(c, 1, 1), [0, 0, 0, 0]), 'cropped pixels are in place');
  ok(same(px(b, 3, 2), INK) && b.width === 10, 'the source is untouched');
}
{
  const corners = bitmap(4, 3, [[0, 0, INK], [3, 2, INK]]);
  ok(same(s.alphaBounds(corners), { x: 0, y: 0, w: 4, h: 3 }), 'pixels in the corners');
  ok(same(s.alphaBounds(bitmap(7, 7, [[4, 5, INK]])), { x: 4, y: 5, w: 1, h: 1 }), 'a single pixel');
  const faint = bitmap(6, 6, [[0, 0, [0, 0, 0, s.MIN_ALPHA - 1]], [2, 2, [0, 0, 0, s.MIN_ALPHA]]]);
  ok(same(s.alphaBounds(faint), { x: 2, y: 2, w: 1, h: 1 }), 'pixels below the alpha threshold are ignored');
}

// ---- white to transparent -----------------------------------------------------
{
  const px4 = [
    [255, 255, 255, 255], [s.WHITE, 240, 250, 255], [0, 0, 0, 255], [150, 180, 240, 255],
    [255, 255, 60, 255], [s.FADE, 255, 255, 255], [(s.WHITE + s.FADE) / 2, 230, 230, 255], [255, 255, 255, 0],
  ];
  const data = new Uint8ClampedArray(px4.flat());
  s.whiteToTransparent(data);
  const a = (i) => data[i * 4 + 3];
  ok(a(0) === 0, 'white becomes transparent');
  ok(a(1) === 0, 'near-white becomes transparent');
  ok(a(2) === 255, 'black ink stays');
  ok(a(3) === 255, 'light blue ink stays');
  ok(a(4) === 255, 'a saturated light colour stays');
  ok(a(5) === 255, 'the lower end of the fade stays opaque');
  ok(a(6) === 128, 'halfway through the fade is half transparent');
  ok(a(7) === 0, 'already transparent stays so');
  ok(px4.every((p, i) => same(Array.from(data.subarray(i * 4, i * 4 + 3)), p.slice(0, 3).map(Math.round))), 'colours are not changed');

  // paper with a dark mark: after white removal the crop is the mark
  const paper = bitmap(9, 9);
  paper.data.fill(250);
  paper.data.set(INK, (4 * 9 + 2) * 4);
  paper.data.set(INK, (6 * 9 + 5) * 4);
  s.whiteToTransparent(paper.data);
  ok(same(s.alphaBounds(paper), { x: 2, y: 4, w: 4, h: 3 }), 'white removal then crop finds the mark');
}

// ---- paper level of photos (paperWhite / removeBackground) ----------------------
{
  // a greyish phone photo: paper about 175 with noise and a darker corner (vignetting), a dark stroke
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const photo = (W, H, paper, ink) => {
    const b = bitmap(W, H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const vig = Math.hypot(x / W - 0.5, y / H - 0.5) * 30; // up to ~21 darker in the corners
      const v = Math.round(paper - vig + (rnd() - 0.5) * 12);
      const onInk = Math.abs(y - H / 2 - Math.sin(x / 6) * 6) < 2 && x > W * 0.15 && x < W * 0.85;
      b.data.set(onInk ? [ink, ink, ink + 20, 255] : [v + 6, v + 3, v, 255], (y * W + x) * 4);
    }
    return b;
  };
  const grey = photo(120, 60, 180, 45);
  const level = s.paperWhite(grey.data);
  let lowest = 255; for (let i = 0; i < grey.data.length; i += 4) if (grey.data[i + 2] > 100) lowest = Math.min(lowest, grey.data[i + 2]);
  ok(level > 100 && level <= lowest + 3, 'greyish photo: paper level at the bottom of the paper tones, far above the ink', `${level} vs paper from ${lowest}`);
  const fixed = new Uint8ClampedArray(grey.data);
  s.whiteToTransparent(fixed);
  const alphaOf = (d, pred) => { const r = []; for (let i = 0; i < d.length; i += 4) if (pred(grey.data[i + 2])) r.push(d[i + 3]); return r; };
  ok(alphaOf(fixed, (b) => b > 100).every((a) => a === 255), 'the fixed threshold keeps all of that paper (the old behaviour)');
  const keyed = new Uint8ClampedArray(grey.data);
  s.removeBackground(keyed, level);
  const paperA = alphaOf(keyed, (b) => b > 100), inkA = alphaOf(keyed, (b) => b < 100);
  ok(paperA.filter((a) => a === 0).length / paperA.length > 0.97, 'keyed on the estimate: the paper goes, corners included', String(paperA.filter((a) => a > 0).length));
  ok(inkA.length > 50 && inkA.every((a) => a === 255), 'keyed on the estimate: the ink stays opaque');
  ok(same(s.alphaBounds({ data: keyed, width: 120, height: 60 }).x > 10, true), 'keyed: the crop is the stroke, not the page');
  // white paper: the estimate is the fixed default, so scans behave as before
  const white = bitmap(50, 50); white.data.fill(252); white.data.set(INK, (25 * 50 + 25) * 4);
  ok(s.paperWhite(white.data) === s.WHITE && s.fadeFor(s.WHITE) === s.FADE, 'white paper: the default levels');
  // darker paper is never taken lower than WHITE_MIN; transparent pixels are not counted; nothing opaque: default
  const dark = bitmap(20, 20); for (let i = 0; i < 400; i++) dark.data.set([60, 60, 60, 255], i * 4);
  ok(s.paperWhite(dark.data) === s.WHITE_MIN, 'dark picture: clamped to WHITE_MIN');
  ok(s.paperWhite(bitmap(10, 10).data) === s.WHITE, 'fully transparent: the default');
  // a stronger setting (lower level) removes more, a weaker one less
  const weak = new Uint8ClampedArray(grey.data); s.removeBackground(weak, 250);
  ok(alphaOf(weak, (b) => b > 100).every((a) => a === 255), 'a weak setting keeps the grey paper');
}

ok(same(s.fitWithin(2400, 600, 1200, 600), { w: 1200, h: 300 }), 'fitWithin by width');
ok(same(s.fitWithin(400, 1200, 1200, 600), { w: 200, h: 600 }), 'fitWithin by height');
ok(same(s.fitWithin(100, 50, 1200, 600), { w: 100, h: 50 }), 'fitWithin never enlarges');
ok(same(s.fitWithin(100000, 3, 1200, 600), { w: 1200, h: 1 }), 'fitWithin keeps at least one pixel');

// ---- strokes ------------------------------------------------------------------
const P = (x, y, p = 0.5) => ({ x, y, p });
{
  ok(s.smoothStroke([]).length === 0 && s.strokeSegments([], 3).length === 0, 'an empty stroke');
  const line = [P(0, 0), P(1, 1), P(2, 2), P(3, 3)];
  ok(same(s.smoothStroke(line), line), 'a straight, evenly sampled line is unchanged');
  const jag = [P(0, 0), P(1, 4), P(2, -4), P(3, 4), P(4, -4), P(5, 0)];
  const before = JSON.stringify(jag);
  const out = s.smoothStroke(jag);
  const wiggle = (a) => a.slice(1).reduce((sum, q, i) => sum + Math.abs(q.y - a[i].y), 0);
  ok(out.length === jag.length, 'smoothing keeps the number of points');
  ok(same(out[0], jag[0]) && same(out.at(-1), jag.at(-1)), 'smoothing keeps both ends');
  ok(wiggle(out) < wiggle(jag) / 2, 'smoothing reduces jitter');
  ok(JSON.stringify(jag) === before, 'the input is not modified');
  ok(same(s.smoothStroke(jag, 0), jag), 'no passes, no change');
  const one = s.smoothStroke([P(0, 0, 0.2), P(2, 4, 1), P(4, 0, 0.2)], 1)[1];
  ok(near(one.x, 2) && near(one.y, 2) && near(one.p, 0.6), '1-2-1 weights, pressure included');

  ok(near(s.pressureWidth(3, 0.5), 3) && near(s.pressureWidth(3, 0), 1.5) && near(s.pressureWidth(3, 1), 4.5), 'width by pressure');
  ok(s.pressureOf('mouse', 0.9) === 0.5, 'a mouse has no pressure');
  ok(s.pressureOf('pen', 0.8) === 0.8 && s.pressureOf('touch', 0.3) === 0.3, 'pen and touch pressure is used');
  ok(s.pressureOf('touch', 0) === 0.5 && s.pressureOf('touch', 1) === 0.5, 'a screen that reports no real pressure');

  const dot = s.strokeSegments([P(5, 6)], 3);
  ok(dot.length === 1 && dot[0].x0 === 5 && dot[0].x1 === 5 && dot[0].y1 === 6 && dot[0].w === 3, 'a tap draws a dot');
  const two = s.strokeSegments([P(0, 0), P(10, 0)], 2);
  ok(two.length === 1 && two[0].x0 === 0 && two[0].x1 === 10 && two[0].cx === 5, 'two points: a straight piece');
  const segs = s.strokeSegments(out, 3);
  ok(segs[0].x0 === 0 && segs[0].y0 === 0 && segs.at(-1).x1 === 5 && segs.at(-1).y1 === 0, 'segments run from first to last point');
  ok(segs.slice(1).every((g, i) => near(g.x0, segs[i].x1) && near(g.y0, segs[i].y1)), 'segments join without gaps');
  ok(segs.length === out.length, 'one curve per inner point plus the two ends');
  ok(segs.every((g) => Object.values(g).every(Number.isFinite) && g.w > 0), 'all segments are drawable');
  // tangents meet: the control points on both sides of a joint are in line with it
  ok(segs.slice(1).every((g, i) => near((g.cx - g.x0) * (segs[i].y1 - segs[i].cy) - (g.cy - g.y0) * (segs[i].x1 - segs[i].cx), 0)), 'no corners at the joints');
}

// ---- faces --------------------------------------------------------------------
{
  // a stand-in browser: installed faces have their own width, the rest measure like the generic after them
  const fake = (installed) => (font) => {
    const name = /"([^"]+)"/.exec(font)?.[1];
    if (name && name in installed) return installed[name];
    return font.endsWith('monospace') ? 600 : 480;
  };
  const none = s.availableFaces(fake({}));
  ok(same(none, [{ label: 'Cursive', family: 'cursive' }]), 'no script faces: the generic cursive');
  const all = s.availableFaces(fake(Object.fromEntries(s.SCRIPT_FACES.map((n, i) => [n, 100 + i]))));
  ok(all.length === 4 && same(all.map((f) => f.label), s.SCRIPT_FACES.slice(0, 4)), 'at most four, in order of preference');
  ok(all.every((f) => f.family === `"${f.label}", cursive`), 'cursive comes last in every stack');
  const two = s.availableFaces(fake({ 'Segoe Script': 300, Z003: 310 }));
  ok(same(two.map((f) => f.label), ['Segoe Script', 'Z003', 'Cursive']), 'fewer than three: cursive is added');
  const three = s.availableFaces(fake({ 'Segoe Script': 300, 'Ink Free': 310, Z003: 320 }));
  ok(same(three.map((f) => f.label), ['Segoe Script', 'Ink Free', 'Z003']), 'three need no filler');
  const twins = s.availableFaces(fake({ Z003: 300, 'URW Chancery L': 300 }));
  ok(same(twins.map((f) => f.label), ['Z003', 'Cursive']), 'two names for one design are offered once');
  ok(s.availableFaces(fake({ 'Bradley Hand': 480 })).some((f) => f.label === 'Bradley Hand'), 'a face as wide as one generic is still found');
}

// ---- placing ------------------------------------------------------------------
const page = { w: 595, h: 842 };
{
  const view = { left: 0, top: 100, right: 800, bottom: 700 };
  // the page shown at 200%, scrolled so that its top is 1000 client pixels above the viewer's
  const shown = { left: -190, top: -900, right: 1000, bottom: 784 };
  const c = s.visibleCentre(shown, view, page);
  ok(near(c.x, (400 + 190) / 2) && near(c.y, (400 + 900) / 2), 'the middle of the visible part, in page points');
  ok(same(s.visibleCentre({ left: 100, top: 900, right: 700, bottom: 1700 }, view, page), { x: 297.5, y: 421 }), 'page out of view: its middle');
  ok(same(s.visibleCentre(undefined, view, page), { x: 297.5, y: 421 }), 'no page element: its middle');

  const b = s.signatureBox(page, { w: 800, h: 200 }, { x: 300, y: 400 });
  ok(same(b, { x: 220, y: 380, w: 160, h: 40 }), '160 pt wide, centred, aspect kept');
  const tall = s.signatureBox(page, { w: 300, h: 600 }, { x: 300, y: 400 });
  ok(near(tall.h, s.PLACED_MAX_HEIGHT) && near(tall.w, 60), 'a tall picture is limited by height');
  const edge = s.signatureBox(page, { w: 800, h: 200 }, { x: 590, y: 2 });
  ok(near(edge.x, 595 - 160) && edge.y === 0, 'kept on the page');
  const small = s.signatureBox({ w: 100, h: 60 }, { w: 800, h: 200 }, { x: 50, y: 30 });
  ok(near(small.w, 90) && near(small.h, 22.5) && small.x >= 0 && small.x + small.w <= 100, 'a small page gets a smaller signature');
}

// ---- the saved list -----------------------------------------------------------
const stub = (initial) => {
  const m = new Map(initial === undefined ? [] : [[s.SIGNATURE_KEY, initial]]);
  return {
    m, limit: Infinity,
    getItem(k) { return m.has(k) ? m.get(k) : null; },
    setItem(k, v) {
      if (v.length > this.limit) throw Object.assign(new Error('full'), { name: 'QuotaExceededError' });
      m.set(k, v);
    },
    removeItem(k) { m.delete(k); },
  };
};
const sig = (n, extra = '') => ({ id: 'id' + n, src: 'data:image/png;base64,AAA' + n + extra, w: 100, h: 40 });
const ids = (l) => l.map((x) => x.id);
{
  const st = stub();
  ok(same(s.loadSignatures(st), []), 'nothing saved yet');
  let r = s.saveSignature(sig(1), st);
  ok(r.error === '' && same(ids(r.list), ['id1']), 'save one');
  r = s.saveSignature(sig(2), st);
  ok(same(ids(r.list), ['id2', 'id1']) && same(s.loadSignatures(st), r.list), 'newest first, and stored');
  r = s.saveSignature({ ...sig(1), id: 'again' }, st);
  ok(same(ids(r.list), ['again', 'id2']), 'the same picture is kept once');
  for (let n = 3; n <= 14; n++) r = s.saveSignature(sig(n), st);
  ok(r.list.length === s.SIGNATURE_CAP && s.SIGNATURE_CAP === 10, 'capped at ten');
  ok(r.list[0].id === 'id14' && r.list.at(-1).id === 'id5', 'the oldest make way');
  r = s.deleteSignature('id10', st);
  ok(r.error === '' && r.list.length === 9 && !ids(r.list).includes('id10') && same(s.loadSignatures(st), r.list), 'delete one');
  ok(s.deleteSignature('nope', st).list.length === 9, 'deleting an unknown id changes nothing');
  for (const x of s.loadSignatures(st)) r = s.deleteSignature(x.id, st);
  ok(r.list.length === 0 && !st.m.has(s.SIGNATURE_KEY), 'the last delete removes the key');
}
{
  for (const bad of ['{not json', '"text"', '42', 'null', '{"a":1}', '']) {
    ok(same(s.loadSignatures(stub(bad)), []), `corrupt contents ${JSON.stringify(bad)} read as nothing`);
  }
  const st = stub('{not json');
  ok(same(ids(s.saveSignature(sig(1), st).list), ['id1']) && s.loadSignatures(st).length === 1, 'saving replaces corrupt contents');
  const mixed = JSON.stringify([
    null, 3, sig(1), { id: 'x' }, { ...sig(2), src: 'https://example.com/a.png' }, { ...sig(3), w: 0 },
    { ...sig(4), h: '40' }, { ...sig(5), id: 7 }, sig(6),
  ]);
  ok(same(ids(s.loadSignatures(stub(mixed))), ['id1', 'id6']), 'bad entries are dropped, good ones kept');
  ok(s.loadSignatures(stub(JSON.stringify(Array.from({ length: 25 }, (_, n) => sig(n))))).length === 10, 'an over-long list is cut to the cap');
}
{
  const st = stub();
  s.saveSignature(sig(1), st);
  st.limit = st.m.get(s.SIGNATURE_KEY).length + 10;
  const r = s.saveSignature(sig(2, 'x'.repeat(200)), st);
  ok(r.error === 'full', 'a quota error is reported');
  ok(same(ids(r.list), ['id1']) && same(ids(s.loadSignatures(st)), ['id1']), 'and the saved ones survive');
  ok(s.deleteSignature('id1', st).error === '', 'deleting still works when full');
}
{
  const blocked = {
    getItem() { throw Object.assign(new Error('no'), { name: 'SecurityError' }); },
    setItem() { throw Object.assign(new Error('no'), { name: 'SecurityError' }); },
    removeItem() { throw Object.assign(new Error('no'), { name: 'SecurityError' }); },
  };
  ok(same(s.loadSignatures(blocked), []), 'blocked storage reads as empty');
  ok(s.saveSignature(sig(1), blocked).error === 'blocked', 'saving to blocked storage reports it');
  ok(s.deleteSignature('id1', blocked).error === 'blocked', 'so does deleting');
  ok(same(s.loadSignatures(null), []) && s.saveSignature(sig(1), null).error === 'blocked', 'no storage at all');
  const readOnly = stub(JSON.stringify([sig(1)]));
  readOnly.removeItem = blocked.removeItem;
  const r = s.deleteSignature('id1', readOnly);
  ok(r.error === 'blocked' && same(ids(r.list), ['id1']), 'a failed delete keeps showing what is still stored');

  const had = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('SecurityError'); } });
  ok(s.signatureStorage() === null && same(s.loadSignatures(), []), 'a throwing localStorage property is survived');
  const good = stub();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: good });
  ok(s.signatureStorage() === good && s.saveSignature(sig(1)).error === '' && good.m.has('inkvero-signatures'), 'localStorage under the key inkvero-signatures');
  if (had) Object.defineProperty(globalThis, 'localStorage', had); else delete globalThis.localStorage;
}

// ---- on a page ----------------------------------------------------------------
{
  const store = await import('../packages/pdf-editor/src/store.ts');
  const ops = await import('../packages/pdf-editor/src/ops.ts');
  const pdf = await import('../packages/pdf-editor/src/pdf.ts');
  const act = await import('../packages/pdf-editor/src/signatureActions.ts');
  globalThis.document = { getElementById: () => null, activeElement: null };
  const src = await pdf.addBlankSource(595, 842);
  store.resetDoc({ pages: ops.pagesOfSource(src), objs: [], forms: {} }, 'a.pdf');
  store.setUI({ tool: 'rect' });
  let told = 0;
  const off = act.subscribeSignature(() => told++);
  act.openSignature();
  ok(act.signatureOpen() && told === 1, 'the tool opens the dialog');
  act.closeSignature();
  ok(!act.signatureOpen() && told === 2, 'and it closes');
  off();
  act.placeSignature({ src: 'data:image/png;base64,AAAA', w: 800, h: 200 });
  const { doc, ui } = store.getState();
  const o = doc.objs[0];
  ok(doc.objs.length === 1 && o.type === 'image' && o.src === 'data:image/png;base64,AAAA' && o.rot === 0, 'an ordinary image object');
  ok(o.page === doc.pages[0].id && near(o.w, 160) && near(o.h, 40) && near(o.x, 217.5) && near(o.y, 401), 'size and position');
  ok(ui.sel === o.id && ui.tool === 'select' && ui.editing === null, 'selected, with the Select tool');
  store.undo();
  ok(store.getState().doc.objs.length === 0, 'one undo step removes it');
}

console.log(fail ? `${fail} failed, ${pass} passed` : `all passed (${pass})`);
process.exit(fail ? 1 : 0);

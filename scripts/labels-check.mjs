// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0
//
// Checks in Chromium that every text of the viewer comes from its labels, and that without labels the viewer shows
// and announces what the released version does. The viewer, as built in packages/pdf-viewer/dist, is mounted in a
// host page (scripts/labels-host/) served with the strict policy of scripts/csp-policy.mjs, and walked through every
// state on documents this script generates.
//
//   npm run build:packages
//   npm run check:labels
//   node scripts/labels-check.mjs --base 0.3.0 --work <dir> --platforms apple,other --self-check
//
//   --base <version>     the released @inkvero/pdf-viewer to compare with (default 0.3.0; fetched with npm pack)
//   --base-dist <dir>    use this dist/ folder as the released build instead of fetching it
//   --work <dir>         working folder (default node_modules/.tmp/labels-check); the report is report.json in it
//   --platforms a,b      apple and/or other (default both): navigator.platform as an Apple device or not
//   --self-check         also run the marker walk on the released build, which ignores labels: every state must show
//                        a text outside a marker there, and keys must be missing, or the check proves nothing
//   --only a,b           only these states
//
// What it checks:
//   texts    With a label set in which every text is a marker (⟦k:<key>⟧, functions ⟦k:<key>|<args>⟧), no text holds
//            a letter once the markers are removed: text and shown attributes ever written under the root, the
//            accessibility tree (adjacent text joined), live-region texts, and the messages given to onError.
//            Document data in the generated documents is written as markers too (⟦d:…⟧). Excepted by place: the
//            page's own text (.textLayer), a web link's address, and the text typed into the two search fields.
//   keys     Every key's marker is seen at least once (two keys are reached only in the component tests:
//            errorPrintNotLoaded and errorRender).
//   errors   Every error given to onError has a code, details with closed values only, and a cause where something
//            was thrown; none is given while the password prompt is open.
//   relabel  Labels changed while mounted show everywhere after the next render.
//   same     Without labels, every state shows and announces what the released build does: each element's tag,
//            role, shown attributes and text, the accessibility tree, the live-region texts, and the errors (count,
//            message, name, instanceof Error). Allowed: how text is split into text nodes; the new code, details and
//            cause; the new PASSWORD_REQUIRED and RENDER_FAILED calls; a network failure's TypeError becoming an
//            Error; with the search box hidden, the search status in a hidden live region; with hits shown, hit boxes
//            only on the pages near the view (fewer of them, never more of any kind than the released build).
//   axe      With a German label set, axe-core finds no violation that the released build without labels does not
//            have.
//   types    dist/index.d.ts exports ViewerLabels, defaultViewerLabels, ViewerError and ViewerErrorCode.
import { build } from 'vite';
import { chromium } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, PDFHexString, PDFName, PDFString, StandardFonts } from 'pdf-lib';
import { POLICY } from './csp-policy.mjs';
import { writeTestDocuments } from './csp-test-documents.mjs';
import { de } from './labels-host/de.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { defaultViewerLabels: DEFAULTS } = await import('../packages/pdf-viewer/src/labels.ts');
const KEYS = Object.keys(DEFAULTS);
const JSDOM_KEYS = ['errorPrintNotLoaded', 'errorRender'];

const argv = process.argv.slice(2);
const option = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : fallback; };
const baseVersion = option('--base', '0.3.0');
const work = path.resolve(option('--work', path.join(root, 'node_modules/.tmp/labels-check')));
const platforms = option('--platforms', 'apple,other').split(',');
const selfCheck = argv.includes('--self-check');
const only = option('--only')?.split(',');
mkdirSync(work, { recursive: true });
const logFile = path.join(work, 'log.txt');
writeFileSync(logFile, '');
const log = (...a) => { const s = a.join(' '); console.log(s); writeFileSync(logFile, s + '\n', { flag: 'a' }); };

const WEB_URL = 'https://example.com/linked';
const LETTER = /\p{L}/u;
const strip = (s) => { let t = String(s), prev; do { prev = t; t = t.replace(/⟦[^⟦⟧]*⟧/g, ''); } while (t !== prev); return t; };

// ---- the builds -------------------------------------------------------------------------------------------------
function baseDist() {
  if (option('--base-dist')) return path.resolve(option('--base-dist'));
  const dir = path.join(work, `base-${baseVersion}`);
  const dist = path.join(dir, 'package/dist');
  if (!existsSync(path.join(dist, 'index.js'))) {
    mkdirSync(dir, { recursive: true });
    const tgz = execFileSync('npm', ['pack', `@inkvero/pdf-viewer@${baseVersion}`, '--pack-destination', dir, '--silent'], { cwd: dir, encoding: 'utf8' }).trim().split('\n').pop();
    execFileSync('tar', ['-xzf', path.join(dir, tgz), '-C', dir]);
  }
  return dist;
}
const headDist = path.join(root, 'packages/pdf-viewer/dist');
if (!existsSync(path.join(headDist, 'index.js'))) { console.error('packages/pdf-viewer/dist is missing: run npm run build:packages'); process.exit(2); }

async function site(name, dist) {
  const out = path.join(work, 'sites', name);
  await build({
    root: path.join(root, 'scripts/labels-host'), base: './', logLevel: 'warn', cacheDir: path.join(work, 'vite-cache', name),
    resolve: {
      alias: [
        { find: /^@inkvero\/pdf-viewer\/style\.css$/, replacement: path.join(dist, 'style.css') },
        { find: /^@inkvero\/pdf-viewer$/, replacement: path.join(dist, 'index.js') },
      ],
      dedupe: ['react', 'react-dom', 'pdfjs-dist'],
    },
    build: { outDir: out, emptyOutDir: true, target: 'esnext', sourcemap: false },
  });
  execFileSync(process.execPath, [path.join(root, 'packages/pdf-viewer/bin/copy-assets.mjs'), path.join(out, 'inkvero'), '--no-ocr'], { stdio: 'ignore' });
  return out;
}

// ---- the documents ----------------------------------------------------------------------------------------------
const text = (s) => PDFHexString.fromText(s);
async function documents(dir) {
  mkdirSync(dir, { recursive: true });
  await writeTestDocuments(dir, ['encrypted']);
  // 100 pages: "needle" on every page, "unique" on page 1 only; two links and two bookmarks
  {
    const d = await PDFDocument.create();
    const f = await d.embedFont(StandardFonts.Helvetica);
    const c = d.context;
    const pages = [];
    for (let n = 1; n <= 100; n++) {
      const p = d.addPage([595, 842]);
      for (let l = 0; l < 25; l++) p.drawText(`needle ${n} haystack ${l} ${n === 1 && l === 0 ? 'unique' : 'plain'}`, { x: 50, y: 780 - l * 24, size: 12, font: f });
      pages.push(p);
    }
    const web = c.register(c.obj({ Type: 'Annot', Subtype: 'Link', Rect: [50, 100, 250, 130], Border: [0, 0, 0], A: { Type: 'Action', S: 'URI', URI: PDFString.of(WEB_URL) } }));
    const jump = c.register(c.obj({ Type: 'Annot', Subtype: 'Link', Rect: [50, 150, 250, 180], Border: [0, 0, 0], Dest: [pages[2].ref, PDFName.of('XYZ'), 0, 800, null] }));
    pages[0].node.set(PDFName.of('Annots'), c.obj([web, jump]));
    const [o1, o2, outline] = [c.nextRef(), c.nextRef(), c.nextRef()];
    c.assign(o1, c.obj({ Title: text('⟦d:first bookmark⟧'), Parent: outline, Next: o2, Dest: [pages[0].ref, PDFName.of('Fit')] }));
    c.assign(o2, c.obj({ Title: text('⟦d:second bookmark⟧'), Parent: outline, Prev: o1, Dest: [pages[49].ref, PDFName.of('Fit')] }));
    c.assign(outline, c.obj({ Type: 'Outlines', First: o1, Last: o2, Count: 2 }));
    d.catalog.set(PDFName.of('Outlines'), outline);
    writeFileSync(path.join(dir, 'big.pdf'), await d.save({ useObjectStreams: false }));
  }
  // comments: the 16 kinds without author or text, with dates, a comment with a reply, on two pages
  {
    const d = await PDFDocument.create();
    const f = await d.embedFont(StandardFonts.Helvetica);
    const c = d.context;
    const p0 = d.addPage([600, 800]), p1 = d.addPage([600, 800]);
    p0.drawText('first', { x: 40, y: 760, size: 12, font: f });
    p1.drawText('second', { x: 40, y: 760, size: 12, font: f });
    const kinds = ['Text', 'FreeText', 'Highlight', 'Underline', 'StrikeOut', 'Squiggly', 'Square', 'Circle', 'Line', 'Ink', 'Polygon', 'PolyLine', 'Stamp', 'Caret', 'FileAttachment', 'Sound'];
    const refs = kinds.map((k, i) => {
      const y = 700 - i * 40;
      const quad = { QuadPoints: [40, y + 20, 140, y + 20, 40, y, 140, y] };
      const extra = { Line: { L: [40, y, 140, y + 20] }, Ink: { InkList: [[40, y, 80, y + 20, 120, y]] }, Polygon: { Vertices: [40, y, 80, y + 20, 120, y] },
        PolyLine: { Vertices: [40, y, 80, y + 20, 120, y] }, Highlight: quad, Underline: quad, StrikeOut: quad, Squiggly: quad,
        FreeText: { DA: PDFString.of('/Helv 10 Tf 0 g') } }[k] ?? {};
      return c.register(c.obj({ Type: 'Annot', Subtype: k, Rect: [40, y, 140, y + 20], M: PDFString.of('D:20261203120000Z'), F: 4, C: [1, 0.8, 0], ...extra }));
    });
    const authored = c.register(c.obj({ Type: 'Annot', Subtype: 'Text', Rect: [300, 700, 320, 720], T: text('⟦d:author⟧'), Contents: text('⟦d:comment⟧'), M: PDFString.of('D:20261203120000Z') }));
    const reply = c.register(c.obj({ Type: 'Annot', Subtype: 'Text', Rect: [300, 700, 320, 720], IRT: authored, T: text('⟦d:replier⟧'), Contents: text('⟦d:reply⟧'), M: PDFString.of('D:20261204120000Z') }));
    p0.node.set(PDFName.of('Annots'), c.obj([...refs, authored, reply]));
    p1.node.set(PDFName.of('Annots'), c.obj([c.register(c.obj({ Type: 'Annot', Subtype: 'Text', Rect: [300, 700, 320, 720], T: text('⟦d:second author⟧'), Contents: text('⟦d:on page two⟧') }))]));
    writeFileSync(path.join(dir, 'comments.pdf'), await d.save({ useObjectStreams: false }));
  }
  // one comment; and a plain page (no bookmarks, no comments)
  for (const [name, annot] of [['onecomment', true], ['plain', false]]) {
    const d = await PDFDocument.create();
    const p = d.addPage([600, 800]);
    p.drawText('alpha', { x: 40, y: 760, size: 12, font: await d.embedFont(StandardFonts.Helvetica) });
    if (annot) p.node.set(PDFName.of('Annots'), d.context.obj([d.context.register(d.context.obj({ Type: 'Annot', Subtype: 'Text', Rect: [300, 700, 320, 720], T: text('⟦d:one⟧'), Contents: text('⟦d:only⟧') }))]));
    writeFileSync(path.join(dir, `${name}.pdf`), await d.save({ useObjectStreams: false }));
  }
}

// ---- the server -------------------------------------------------------------------------------------------------
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.wasm': 'application/wasm', '.pdf': 'application/pdf', '.json': 'application/json', '.ttf': 'font/ttf', '.otf': 'font/otf' };
const held = [];
const releaseAll = () => { while (held.length) held.shift()(); };
function startServer(sites, docs) {
  // /<strict|plain>/<site>/<path>; <path> may start with hold/ (answered when released) or be destroy/… (the socket is
  // destroyed: a network failure); docs/ is shared by the sites
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const [, mode, name, ...rest] = url.pathname.split('/');
    if (rest[0] === 'destroy') { req.socket.destroy(); return; }
    const hold = rest[0] === 'hold';
    const parts = hold ? rest.slice(1) : rest;
    const base = parts[0] === 'docs' ? path.dirname(docs) : sites[name];
    const file = base && path.join(base, path.normalize(decodeURIComponent(parts.join('/'))).replace(/^(\.\.[/\\])+/, ''));
    let body;
    try { if (!statSync(file).isFile()) throw new Error(); body = readFileSync(file); } catch { res.writeHead(404).end('not found'); return; }
    const headers = { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' };
    if (mode === 'strict') headers['Content-Security-Policy'] = POLICY;
    if (hold) held.push(() => res.writeHead(200, headers).end(body)); else res.writeHead(200, headers).end(body);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port })));
}

// ---- one run: a build, a label set and a platform ---------------------------------------------------------------
/** The text a key has in this run (only used to find and wait for things, never to judge them). */
const textOf = (run, key) => (run.build === 'base' || run.set === 'none' ? DEFAULTS[key] : run.set === 'markers' ? `⟦k:${key}⟧` : de[key]);

let browser, server, port, closedPort, axeSource;
async function open(run, query, mode = 'strict') {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  await context.addInitScript({ content: `Object.defineProperty(Navigator.prototype, 'platform', { get: () => ${JSON.stringify(run.platform === 'apple' ? 'MacIntel' : 'Linux x86_64')} });` });
  const page = await context.newPage();
  const S = { context, page, run, typed: [], errorsBeforeCancel: null };
  await page.goto(`http://127.0.0.1:${port}/${mode}/${run.build}/index.html?labels=${run.set}&${query}`, { waitUntil: 'load' });
  return S;
}
const settle = (S, ms = 400) => S.page.waitForTimeout(ms);
const until = (S, fn, arg) => S.page.waitForFunction(fn, arg, { timeout: 30000 });
const loadedOrError = (S) => until(S, () => window.__rec.loads.length || window.__rec.errors.length || document.querySelector('.ui-viewer-empty'));
const searchDone = (S) => until(S, (busy) => { const t = document.querySelector('.ui-search-status')?.textContent ?? ''; return t !== '' && t !== busy; }, textOf(S.run, 'searching'));
const type = async (S, sel, value) => { S.typed.push(value); await S.page.fill(sel, value); };
const SEL = {
  sidebar: 'button[aria-pressed]',
  zoomOut: '.ui-group:has(> .ui-zoom) > button:nth-child(1)', zoomIn: '.ui-group:has(> .ui-zoom) > button:nth-child(3)',
  fit: '.ui-group:has(> .ui-zoom) > button:nth-child(4)',
  prevPage: '.ui-group:has(> .ui-pagenum) > button:first-child', nextPage: '.ui-group:has(> .ui-pagenum) > button:last-child',
  search: '.ui-search input', prevMatch: '.ui-search > button:nth-of-type(1)', nextMatch: '.ui-search > button:nth-of-type(2)',
  clear: '.ui-search > button:nth-of-type(3)', print: '.ui-topbar > button:nth-last-child(2)',
  password: '.ui-password input', cancel: '.ui-password button[type=button]', filter: '.ui-comments-bar input',
};

const STATES = {
  empty: async (R) => { const S = await open(R, ''); await settle(S, 800); return S; },
  loading: async (R) => {
    const S = await open(R, 'file=url:hold/docs/big.pdf&name=⟦d:big.pdf⟧');
    await until(S, () => /\S/.test(document.querySelector('.ui-busy')?.textContent ?? ''));
    await settle(S, 200); releaseAll(); await loadedOrError(S); await settle(S); return S;
  },
  password_cancel: async (R) => {
    const S = await open(R, 'file=url:docs/encrypted.pdf&name=⟦d:locked.pdf⟧');
    await S.page.waitForSelector(SEL.password, { timeout: 30000 });
    await S.page.fill(SEL.password, 'wrong'); await S.page.press(SEL.password, 'Enter');
    await until(S, () => /\S/.test(document.querySelector('.ui-password [role=status]')?.textContent ?? ''));
    await settle(S, 300);
    S.errorsBeforeCancel = await S.page.evaluate(() => window.__rec.errors.length);
    await S.page.click(SEL.cancel);
    await S.page.waitForSelector('.ui-viewer-empty', { timeout: 30000 }); await settle(S); return S;
  },
  password_escape: async (R) => {
    const S = await open(R, 'file=url:docs/encrypted.pdf&name=⟦d:locked.pdf⟧');
    await S.page.waitForSelector(SEL.password, { timeout: 30000 }); await settle(S, 300);
    S.errorsBeforeCancel = await S.page.evaluate(() => window.__rec.errors.length);
    await S.page.press(SEL.password, 'Escape');
    await S.page.waitForSelector('.ui-viewer-empty', { timeout: 30000 }); await settle(S); return S;
  },
  http404: async (R) => { const S = await open(R, 'file=url:docs/missing.pdf'); await loadedOrError(S); await settle(S); return S; },
  network_destroyed: async (R) => { const S = await open(R, 'file=url:destroy/x.pdf'); await loadedOrError(S); await settle(S); return S; },
  network_closed_port: async (R) => {
    const S = await open(R, `file=abs:${encodeURIComponent(`http://127.0.0.1:${closedPort}/x.pdf`)}`, 'plain');
    await loadedOrError(S); await settle(S); return S;
  },
  unsupported: async (R) => { const S = await open(R, 'file=obj'); await loadedOrError(S); await settle(S); return S; },
  unreadable: async (R) => { const S = await open(R, 'file=notpdf'); await loadedOrError(S); await settle(S); return S; },
  empty_bytes: async (R) => { const S = await open(R, 'file=empty'); await loadedOrError(S); await settle(S); return S; },
  blob_rejects: async (R) => { const S = await open(R, 'file=blobreject'); await loadedOrError(S); await settle(S); return S; },
  untitled: async (R) => { const S = await open(R, 'file=bytes:plain&sidebar=off'); await loadedOrError(S); await settle(S, 1000); return S; },
  // a search through the ref with the toolbar's search box hidden: the status is announced in a hidden live region
  hidden_status_hits: async (R) => {
    const S = await open(R, `file=url:docs/big.pdf&name=⟦d:big.pdf⟧&toolbar=${encodeURIComponent('["pages","zoom"]')}&sidebar=off`);
    await loadedOrError(S); await settle(S, 800);
    await S.page.evaluate(() => window.__viewer.search('needle')); await settle(S, 800); return S;
  },
  hidden_status_none: async (R) => {
    const S = await open(R, `file=url:docs/big.pdf&name=⟦d:big.pdf⟧&toolbar=${encodeURIComponent('["pages","zoom"]')}&sidebar=off`);
    await loadedOrError(S); await settle(S, 800);
    await S.page.evaluate(() => window.__viewer.search('zzqqxx')); await settle(S, 800); return S;
  },
  toolbar: async (R) => {
    const S = await open(R, 'file=url:docs/big.pdf&name=⟦d:big.pdf⟧'); const p = S.page;
    await loadedOrError(S); await settle(S, 1200);
    await p.click(SEL.sidebar); await settle(S); await p.click(SEL.sidebar); await settle(S);
    for (let i = 0; i < 20 && await p.isEnabled(SEL.zoomOut); i++) { await p.click(SEL.zoomOut); await settle(S, 120); }
    for (let i = 0; i < 20 && await p.isEnabled(SEL.zoomIn); i++) { await p.click(SEL.zoomIn); await settle(S, 120); }
    await p.click(SEL.fit); await settle(S);
    await p.click(SEL.nextPage); await settle(S); await p.click(SEL.prevPage);
    await p.waitForSelector('.page a.link', { timeout: 30000 }); await settle(S, 800);
    return S;
  },
  toolbar_subset: async (R) => {
    const S = await open(R, `file=url:docs/plain.pdf&name=⟦d:plain.pdf⟧&toolbar=${encodeURIComponent('["search","print"]')}&sidebar=off`);
    await loadedOrError(S); await settle(S, 800); return S;
  },
  search: async (R) => {
    const S = await open(R, 'file=url:docs/big.pdf&name=⟦d:big.pdf⟧&sidebar=off'); const p = S.page;
    await loadedOrError(S); await settle(S, 1000);
    await type(S, SEL.search, 'needle'); await p.press(SEL.search, 'Enter'); await searchDone(S);
    await p.press(SEL.search, 'Enter'); await p.press(SEL.search, 'Shift+Enter'); await p.click(SEL.nextMatch); await p.click(SEL.prevMatch);
    await p.click(SEL.clear); await settle(S);
    await type(S, SEL.search, 'unique'); await p.press(SEL.search, 'Enter'); await searchDone(S);
    await p.press(SEL.search, 'Escape'); await settle(S);
    await type(S, SEL.search, 'zzqqxx'); await p.press(SEL.search, 'Enter'); await searchDone(S); await settle(S);
    return S;
  },
  bookmarks: async (R) => {
    const S = await open(R, 'file=url:docs/big.pdf&name=⟦d:big.pdf⟧&sidebar=bookmarks');
    await loadedOrError(S); await S.page.waitForSelector('.ui-outline', { timeout: 30000 }); await settle(S); return S;
  },
  no_bookmarks: async (R) => {
    const S = await open(R, 'file=url:docs/plain.pdf&name=⟦d:plain.pdf⟧&sidebar=bookmarks');
    await loadedOrError(S); await until(S, (t) => { const e = document.querySelector('.ui-outline-empty'); return e && e.textContent !== t; }, textOf(R, 'readingBookmarks'));
    await settle(S); return S;
  },
  comments: async (R) => {
    const S = await open(R, 'file=url:docs/comments.pdf&name=⟦d:comments.pdf⟧&sidebar=comments'); const p = S.page;
    await loadedOrError(S); await p.waitForSelector('.ui-comments-bar', { timeout: 30000 }); await settle(S);
    await type(S, SEL.filter, R.set === 'markers' && R.build === 'head' ? 'kindNote' : textOf(R, 'kindNote')); await settle(S);
    await type(S, SEL.filter, 'zzqq'); await p.waitForSelector('.ui-comments .ui-comments-empty', { timeout: 30000 });
    await p.fill(SEL.filter, ''); await settle(S); return S;
  },
  one_comment: async (R) => {
    const S = await open(R, 'file=url:docs/onecomment.pdf&name=⟦d:one.pdf⟧&sidebar=comments');
    await loadedOrError(S); await S.page.waitForSelector('.ui-comments-bar', { timeout: 30000 }); await settle(S); return S;
  },
  no_comments: async (R) => {
    const S = await open(R, 'file=url:docs/plain.pdf&name=⟦d:plain.pdf⟧&sidebar=comments');
    await loadedOrError(S); await S.page.waitForSelector('.ui-comments-bar', { timeout: 30000 }); await settle(S); return S;
  },
  thumbnails: async (R) => {
    const S = await open(R, 'file=url:docs/big.pdf&name=⟦d:big.pdf⟧&sidebar=thumbnails');
    await loadedOrError(S); await S.page.waitForSelector('.ui-thumbs', { timeout: 30000 }); await settle(S, 1200); return S;
  },
  print: async (R) => {
    const S = await open(R, 'file=url:docs/plain.pdf&name=⟦d:plain.pdf⟧&sidebar=off');
    await loadedOrError(S); await settle(S, 800);
    await S.page.click(SEL.print);
    await until(S, () => window.__rec.errors.length).catch(() => {});
    await settle(S, 500); return S;
  },
};
// labels changed while mounted (only with markers on the current build): every place shows the second set
const RELABEL = {
  relabel_document: async (R) => {
    const S = await open(R, 'file=url:docs/comments.pdf&name=⟦d:comments.pdf⟧&sidebar=comments'); const p = S.page;
    await loadedOrError(S); await p.waitForSelector('.ui-comments-bar', { timeout: 30000 }); await settle(S);
    await type(S, SEL.search, 'first'); await p.press(SEL.search, 'Enter'); await searchDone(S);
    await p.evaluate(() => window.__setLabels('markers2')); await settle(S, 600); return S;
  },
  relabel_password: async (R) => {
    const S = await open(R, 'file=url:docs/encrypted.pdf&name=⟦d:locked.pdf⟧');
    await S.page.waitForSelector(SEL.password, { timeout: 30000 });
    await S.page.fill(SEL.password, 'wrong'); await S.page.press(SEL.password, 'Enter');
    await until(S, () => /\S/.test(document.querySelector('.ui-password [role=status]')?.textContent ?? ''));
    await S.page.evaluate(() => window.__setLabels('markers2')); await settle(S, 600); return S;
  },
  relabel_error: async (R) => {
    const S = await open(R, 'file=url:docs/missing.pdf'); await loadedOrError(S);
    await S.page.evaluate(() => window.__setLabels('markers2')); await settle(S, 600); return S;
  },
};

// ---- what a state shows -----------------------------------------------------------------------------------------
/** The elements under the root and the accessibility tree, as compared lines; and every spoken string with its place. */
async function snapshot(S) {
  const dom = await S.page.evaluate(() => {
    const A = ['title', 'placeholder', 'alt'];
    const out = [];
    for (const el of document.getElementById('root').querySelectorAll('*')) {
      if (el.closest('.textLayer')) continue;
      const attrs = Array.from(el.attributes).filter((a) => A.includes(a.name) || a.name.startsWith('aria-') || a.name === 'role')
        .map((a) => `${a.name}=${a.value}`).sort().join(' ');
      const t = Array.from(el.childNodes).filter((n) => n.nodeType === 3).map((n) => n.data).join('');
      out.push(`${el.tagName.toLowerCase()} [${attrs}] ${JSON.stringify(t)}`);
    }
    return out;
  });
  const cdp = await S.context.newCDPSession(S.page);
  // the page's own text: every node under a .textLayer
  const { root: doc } = await cdp.send('DOM.getDocument', { depth: -1, pierce: false });
  const textLayer = new Set();
  const walk = (n, inside) => {
    const cls = (n.attributes ?? []).reduce((acc, v, i, arr) => (i % 2 === 0 && v === 'class' ? arr[i + 1] : acc), '');
    const here = inside || /(^|\s)textLayer(\s|$)/.test(cls);
    if (here) textLayer.add(n.backendNodeId);
    for (const c of n.children ?? []) walk(c, here);
  };
  walk(doc, false);
  const { nodes } = await cdp.send('Accessibility.getFullAXTree');
  await cdp.detach();
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const parent = new Map();
  for (const n of nodes) for (const c of n.childIds ?? []) parent.set(c, n.nodeId);
  const excluded = (n) => n.backendDOMNodeId !== undefined && textLayer.has(n.backendDOMNodeId);
  const inField = (n) => { for (let p = parent.get(n.nodeId); p; p = parent.get(p)) { const r = byId.get(p)?.role?.value; if (r === 'textbox' || r === 'searchbox') return true; } return false; };
  // the page's address (it names the build) and focus (it moves with timing) are not compared
  const props = (n) => (n.properties ?? []).filter((p) => p.name !== 'focused' && p.name !== 'url').map((p) => `${p.name}=${JSON.stringify(p.value?.value)}`).sort().join(',');
  const ax = [], spoken = [];
  const visit = (id) => {
    const n = byId.get(id);
    if (!n) return;
    const kids = n.childIds ?? [];
    if (!n.ignored && n.role?.value !== 'InlineTextBox' && n.role?.value !== 'StaticText' && !excluded(n)) {
      const role = n.role?.value ?? '', name = n.name?.value ?? '', description = n.description?.value ?? '', value = n.value?.value ?? '';
      ax.push(`${role}|${name}|${description}|${value}|${props(n)}`);
      for (const [field, v] of [['name', name], ['description', description], ['value', value]]) {
        if (/\S/.test(String(v))) spoken.push({ where: `ax:${role}:${field}`, v: String(v), field: role === 'textbox' || role === 'searchbox' ? field : '', link: role === 'link' });
      }
    }
    // adjacent text joined
    let run = [];
    const flush = () => {
      if (!run.length) return;
      const joined = run.map((r) => r.name?.value ?? '').join('');
      ax.push(`StaticText|${joined}`);
      if (/\S/.test(joined)) spoken.push({ where: 'ax:StaticText', v: joined, inField: inField(run[0]) });
      run = [];
    };
    for (const cid of kids) {
      const c = byId.get(cid);
      if (c && !c.ignored && c.role?.value === 'StaticText' && !excluded(c)) { run.push(c); continue; }
      flush();
      visit(cid);
    }
    flush();
  };
  const top = nodes.find((n) => !parent.has(n.nodeId));
  if (top) visit(top.nodeId);
  const rec = await S.page.evaluate(() => ({ seen: window.__rec.seen, live: window.__rec.live, errors: window.__rec.errors }));
  return { dom, ax, spoken, ...rec };
}
/** The current DOM's texts and shown attributes under the root, without the page's own text. */
const currentTexts = (S) => S.page.evaluate(() => {
  const out = [];
  const A = ['title', 'placeholder', 'aria-label', 'aria-description', 'aria-roledescription', 'aria-valuetext', 'alt'];
  for (const el of document.getElementById('root').querySelectorAll('*')) {
    if (el.closest('.textLayer')) continue;
    for (const a of A) if (el.hasAttribute(a)) out.push(el.getAttribute(a));
    const t = Array.from(el.childNodes).filter((n) => n.nodeType === 3).map((n) => n.data).join('');
    if (/\S/.test(t)) out.push(t);
  }
  return out;
});

/** Texts holding a letter outside a marker, with the exceptions by place. */
function leftovers(snap, typed) {
  const out = [];
  for (const s of snap.seen) {
    if (s.where === 'attr:title' && s.tag === 'a' && s.target === '_blank' && s.v === WEB_URL) continue; // a web link's address
    if (LETTER.test(strip(s.v))) out.push(`${s.where} ${JSON.stringify(s.v)}`);
  }
  for (const s of snap.spoken) {
    if (s.link && s.v === WEB_URL) continue;
    if ((s.field === 'value' || s.inField) && typed.includes(s.v)) continue; // what the test typed into a search field
    if (s.where === 'ax:RootWebArea:name' && s.v === '⟦d:host⟧') continue;
    if (LETTER.test(strip(s.v))) out.push(`${s.where} ${JSON.stringify(s.v)}`);
  }
  for (const t of snap.live) if (LETTER.test(strip(t))) out.push(`live ${JSON.stringify(t)}`);
  for (const e of snap.errors) if (LETTER.test(strip(e.message))) out.push(`onError ${JSON.stringify(e.message)}`);
  return [...new Set(out)];
}
const keysIn = (snap) => {
  const all = [...snap.seen.map((s) => s.v), ...snap.spoken.map((s) => s.v), ...snap.live, ...snap.errors.map((e) => e.message)];
  return new Set(all.flatMap((v) => [...String(v).matchAll(/⟦k:([A-Za-z]+)/g)].map((m) => m[1])));
};
/** Problems with the errors of a state (code, details, cause, the password prompt). */
function errorProblems(name, S, snap) {
  const out = [];
  for (const e of snap.errors) {
    if (!e.code) out.push(`no code: ${e.message}`);
    if (!e.detailsKeys) { out.push(`no details: ${e.code}`); continue; }
    for (const k of e.detailsKeys) if (!['status', 'page', 'reason'].includes(k)) out.push(`details key ${k}`);
    const d = e.details ?? {};
    if ('status' in d && typeof d.status !== 'number') out.push('status not a number');
    if ('page' in d && typeof d.page !== 'number') out.push('page not a number');
    if ('reason' in d && !['input', 'not-loaded', 'failed'].includes(d.reason)) out.push(`reason ${d.reason}`);
    const free = e.cause?.message ?? e.cause?.value;
    if (free && JSON.stringify(d).includes(free)) out.push('free text in details');
    if (e.code !== 'PASSWORD_REQUIRED' && !e.hasCause) out.push(`no cause: ${e.code}`);
    if (e.name !== 'Error' || !e.isError) out.push(`name ${e.name}, instanceof Error ${e.isError}`);
  }
  if (S.errorsBeforeCancel) out.push(`${S.errorsBeforeCancel} error(s) while the password prompt was open`);
  const want = { password_cancel: 'PASSWORD_REQUIRED', password_escape: 'PASSWORD_REQUIRED', http404: 'LOAD_FAILED', network_destroyed: 'LOAD_FAILED',
    network_closed_port: 'LOAD_FAILED', unsupported: 'LOAD_FAILED', unreadable: 'INVALID_PDF', empty_bytes: 'INVALID_PDF', blob_rejects: 'LOAD_FAILED', print: 'PRINT_BLOCKED' }[name];
  if (want && !snap.errors.some((e) => e.code === want)) out.push(`expected ${want}, got ${snap.errors.map((e) => e.code).join(',') || 'none'}`);
  return out;
}

async function axe(S) {
  await S.page.evaluate(axeSource);
  return S.page.evaluate(async () => {
    const r = await window.axe.run(document.getElementById('root'));
    return r.violations.flatMap((v) => v.nodes.map((n) => `${v.id} ${n.target.join(' ')}`));
  });
}

/** Walk every state of `states` for one run; returns { name: result }. */
async function walk(run, states, extra = async () => ({})) {
  const out = {};
  for (const [name, fn] of Object.entries(states)) {
    if (only && !only.includes(name)) continue;
    let S;
    try {
      S = await fn(run);
      const snap = await snapshot(S);
      out[name] = { ok: true, snap, typed: S.typed, S: { errorsBeforeCancel: S.errorsBeforeCancel }, ...(await extra(S, name)) };
    } catch (e) {
      out[name] = { ok: false, error: String(e).split('\n')[0] };
      log(`  ${run.id} ${name}: could not be reached: ${out[name].error}`);
    } finally {
      releaseAll();
      await S?.context.close();
    }
  }
  return out;
}

// ---- main -------------------------------------------------------------------------------------------------------
const report = { policy: POLICY, base: baseVersion, platforms, results: {} };
const failures = [];
const verdict = (name, ok, detail) => { log(`${ok ? 'PASS' : 'FAIL'}  ${name}: ${detail}`); if (!ok) failures.push(name); report.results[name] = { ok, detail }; };

const docs = path.join(work, 'docs');
rmSync(path.join(work, 'sites'), { recursive: true, force: true });
await documents(docs);
const sites = { head: await site('head', headDist), base: await site('base', baseDist()) };
({ server, port } = await startServer(sites, docs));
closedPort = await new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
axeSource = readFileSync(path.join(root, 'node_modules/axe-core/axe.min.js'), 'utf8');
browser = await chromium.launch();
log(`Chromium ${browser.version()}; released build ${baseVersion}; platforms ${platforms.join(', ')}; work ${work}`);

// types
{
  const dts = readFileSync(path.join(headDist, 'index.d.ts'), 'utf8');
  const exported = new Set([
    ...[...dts.matchAll(/export\s+(?:type\s+)?\{([^}]*)\}/g)].flatMap((m) => m[1].split(',').map((x) => x.trim().split(/\s+as\s+/).pop().replace(/^type\s+/, ''))),
    ...[...dts.matchAll(/export\s+declare\s+(?:const|class|function)\s+(\w+)/g)].map((m) => m[1]),
  ]);
  const missing = ['ViewerLabels', 'defaultViewerLabels', 'ViewerError', 'ViewerErrorCode'].filter((n) => !exported.has(n));
  verdict('types', missing.length === 0, missing.length ? `missing from dist/index.d.ts: ${missing.join(', ')}` : 'dist/index.d.ts exports ViewerLabels, defaultViewerLabels, ViewerError, ViewerErrorCode');
}

const H = { markers: {}, none: {}, base: {}, de: {}, relabel: {}, self: {} };
for (const platform of platforms) {
  const R = (build, set) => ({ build, set, platform, id: `${build}/${set}/${platform}` });
  log(`walking ${platform}: markers on the current build`);
  H.markers[platform] = await walk(R('head', 'markers'), STATES);
  H.relabel[platform] = await walk(R('head', 'markers'), RELABEL, async (S) => ({ current: await currentTexts(S) }));
  log(`walking ${platform}: no labels, current and released build`);
  H.none[platform] = await walk(R('head', 'none'), STATES);
  H.base[platform] = await walk(R('base', 'none'), STATES, async (S) => ({ axe: await axe(S) }));
  log(`walking ${platform}: German labels on the current build`);
  H.de[platform] = await walk(R('head', 'de'), STATES, async (S) => ({ axe: await axe(S) }));
  if (selfCheck) { log(`walking ${platform}: markers on the released build (self-check)`); H.self[platform] = await walk(R('base', 'markers'), STATES); }
}
await browser.close();

const reached = (set) => Object.entries(set).flatMap(([pf, states]) => Object.entries(states).map(([n, r]) => ({ pf, n, r })));
// every state reached in every walk
{
  const missed = Object.entries(H).flatMap(([walkName, set]) => reached(set).filter((x) => !x.r.ok).map((x) => `${walkName}/${x.pf}/${x.n}: ${x.r.error}`));
  verdict('reach', missed.length === 0, missed.length ? missed.join('; ') : `every state reached in every walk (${Object.keys(STATES).length} states, ${platforms.length} platforms)`);
}
// texts
{
  const flags = reached(H.markers).filter((x) => x.r.ok).flatMap((x) => leftovers(x.r.snap, x.r.typed).map((l) => `${x.pf}/${x.n}: ${l}`));
  report.texts = flags;
  verdict('texts', flags.length === 0, flags.length ? `${flags.length} text(s) with a letter outside a marker:\n    ${flags.slice(0, 40).join('\n    ')}` : `no text outside a marker in ${reached(H.markers).length} state walks`);
}
// keys
{
  const seen = new Set(reached(H.markers).filter((x) => x.r.ok).flatMap((x) => [...keysIn(x.r.snap)]));
  const missing = KEYS.filter((k) => !seen.has(k) && !JSDOM_KEYS.includes(k));
  report.keysSeen = [...seen].sort();
  verdict('keys', missing.length === 0, `${seen.size} of ${KEYS.length} keys seen in Chromium${missing.length ? `; never seen: ${missing.join(', ')}` : ''}; left to the component tests: ${JSDOM_KEYS.filter((k) => !seen.has(k)).join(', ') || 'none'}`);
}
// errors
{
  const problems = [...reached(H.markers), ...reached(H.none)].filter((x) => x.r.ok).flatMap((x) => errorProblems(x.n, x.r.S, x.r.snap).map((p) => `${x.pf}/${x.n}: ${p}`));
  const count = [...reached(H.markers), ...reached(H.none)].filter((x) => x.r.ok).reduce((a, x) => a + x.r.snap.errors.length, 0);
  verdict('errors', problems.length === 0, problems.length ? problems.join('; ') : `${count} errors given to onError, each with a code, closed details and a cause where something was thrown; none while the password prompt was open`);
}
// relabel
{
  const problems = reached(H.relabel).filter((x) => x.r.ok).flatMap((x) => x.r.current.filter((t) => t.includes('⟦k:') || LETTER.test(strip(t))).map((t) => `${x.pf}/${x.n}: ${JSON.stringify(t)}`));
  const seen2 = reached(H.relabel).filter((x) => x.r.ok).every((x) => x.r.current.some((t) => t.includes('⟦k2:')));
  verdict('relabel', problems.length === 0 && seen2, problems.length ? problems.join('; ') : `after a change of labels every place shows the second set (${Object.keys(RELABEL).join(', ')})`);
}
// same as the released build without labels
{
  const diffs = [];
  for (const platform of platforms) {
    for (const name of Object.keys(STATES)) {
      const a = H.base[platform]?.[name], b = H.none[platform]?.[name];
      if (!a?.ok || !b?.ok) continue;
      // allowed: with the search box hidden, the current build announces the search status in a hidden live region
      const status = (t) => t === DEFAULTS.searching || t === DEFAULTS.noMatches || /^\d+ of \d+$/.test(t);
      const hiddenRegion = (k, x) => (k === 'dom' ? /^span \[aria-live=polite\] "(.*)"$/.test(x) && status(JSON.parse(x.slice(x.indexOf('"'))))
        : k === 'ax' ? x.startsWith('generic||||atomic=false,live="polite"') || (x.startsWith('StaticText|') && status(x.slice(11)))
          : status(x));
      for (const k of ['dom', 'ax', 'live']) {
        const A = a.snap[k];
        const B = name.startsWith('hidden_status_') ? b.snap[k].filter((x) => !(hiddenRegion(k, x) && !A.includes(x))) : b.snap[k];
        if (JSON.stringify(A) === JSON.stringify(B)) continue;
        const sa = new Set(A), sb = new Set(B);
        // allowed: hit boxes only on the pages near the view, so with hits shown the same kinds of element, fewer of
        // them; no kind may appear more often than in the released build (more boxes fail)
        const counts = (list) => list.reduce((c, x) => c.set(x, (c.get(x) ?? 0) + 1), new Map());
        const ca = counts(A), cb = counts(B);
        if (name === 'hidden_status_hits' && k !== 'live' && sa.size === sb.size && [...sa].every((x) => sb.has(x)) && [...cb].every(([x, n]) => n <= ca.get(x))) continue;
        diffs.push(`${platform}/${name} ${k}: released only ${JSON.stringify([...sa].filter((x) => !sb.has(x)).slice(0, 4))}, current only ${JSON.stringify([...sb].filter((x) => !sa.has(x)).slice(0, 4))}`);
      }
      // errors: the new PASSWORD_REQUIRED and RENDER_FAILED calls are allowed; a network failure's TypeError becomes an Error
      const network = name.startsWith('network_');
      const ea = a.snap.errors.map((e) => ({ message: e.message, name: e.name, isError: e.isError }));
      const eb = b.snap.errors.filter((e) => e.code !== 'PASSWORD_REQUIRED' && e.code !== 'RENDER_FAILED')
        .map((e, i) => ({ message: e.message, name: network && e.code === 'LOAD_FAILED' && e.name === 'Error' && ea[i]?.name === 'TypeError' ? 'TypeError' : e.name, isError: e.isError }));
      if (JSON.stringify(ea) !== JSON.stringify(eb)) diffs.push(`${platform}/${name} errors: released ${JSON.stringify(ea)}, current ${JSON.stringify(eb)}`);
    }
  }
  report.same = diffs;
  verdict('same', diffs.length === 0, diffs.length ? `${diffs.length} difference(s):\n    ${diffs.slice(0, 30).join('\n    ')}` : `no difference from ${baseVersion} in ${Object.keys(STATES).length} states on ${platforms.length} platform(s), beyond the allowed ones`);
}
// axe
{
  const fresh = [];
  for (const platform of platforms) {
    for (const name of Object.keys(STATES)) {
      const a = H.base[platform]?.[name], b = H.de[platform]?.[name];
      if (!a?.ok || !b?.ok) continue;
      const known = new Set(a.axe);
      for (const v of b.axe) if (!known.has(v)) fresh.push(`${platform}/${name}: ${v}`);
    }
  }
  const baseline = new Set(reached(H.base).filter((x) => x.r.ok).flatMap((x) => x.r.axe.map((v) => v.split(' ')[0])));
  report.axe = { fresh, baseline: [...baseline] };
  verdict('axe', fresh.length === 0, fresh.length ? `${fresh.length} new violation(s): ${fresh.slice(0, 20).join('; ')}` : `no violation with German labels that ${baseVersion} without labels does not have (its own: ${[...baseline].join(', ') || 'none'})`);
}
// self-check: the released build ignores labels, so the marker walk must find texts in every state and miss keys
if (selfCheck) {
  const silent = reached(H.self).filter((x) => x.r.ok && leftovers(x.r.snap, x.r.typed).length === 0).map((x) => `${x.pf}/${x.n}`);
  const seen = new Set(reached(H.self).filter((x) => x.r.ok).flatMap((x) => [...keysIn(x.r.snap)]));
  const missingKeys = KEYS.filter((k) => !seen.has(k)).length;
  const unreached = reached(H.self).filter((x) => !x.r.ok).length;
  verdict('self-check', silent.length === 0 && missingKeys > 0 && unreached === 0,
    `on ${baseVersion} the marker walk flags a text in ${reached(H.self).length - silent.length - unreached} of ${reached(H.self).length} states${silent.length ? ` (none in ${silent.join(', ')})` : ''}; ${missingKeys} keys missing, so the key check fails there as it must`);
}

const strip2 = (set) => Object.fromEntries(Object.entries(set).map(([pf, st]) => [pf, Object.fromEntries(Object.entries(st).map(([n, r]) => [n, r.ok ? { errors: r.snap.errors, live: r.snap.live, axe: r.axe } : r]))]));
report.walks = Object.fromEntries(Object.entries(H).map(([k, v]) => [k, strip2(v)]));
writeFileSync(path.join(work, 'report.json'), JSON.stringify(report, null, 1));
server.close();
log(failures.length ? `\n${failures.length} check(s) FAILED: ${failures.join(', ')}` : '\nall checks passed');
process.exit(failures.length ? 1 : 0);

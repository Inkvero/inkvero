// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0
//
// Checks the viewer's search and zoom state in Chromium. The viewer, as built in packages/pdf-viewer/dist, is mounted
// in a host page (scripts/search-host/) served with the strict policy of scripts/csp-policy.mjs, on documents with
// known hits (scripts/search-test-documents.mjs).
//
//   npm run build:packages
//   npm run check:search
//   node scripts/search-check.mjs --sequences 200 --seed 7 --work <dir>
//
//   --sequences <n>      random sequences of ref calls, box input and document changes (default 30); 90 % of them
//                        on the 3- and 50-page documents, the rest on the 500-page one
//   --seed <n>           first seed of the sequences (default 1)
//   --base <version>     the released @inkvero/pdf-viewer to compare with (default 0.3.0; fetched with npm pack)
//   --base-dist <dir>    use this dist/ folder as the released build instead of fetching it
//   --no-compare         skip the comparison with the released build
//   --target base        run the sequences on the released build instead (it must fail: its box does not show a
//                        search made through the ref)
//   --work <dir>         working folder (default node_modules/.tmp/search-check); the report is report.json in it
//
// What it checks:
//   model     After every event of a sequence: getSearchState(), the numbers searchNext()/searchPrevious() return,
//             the counts search() resolves with and every onSearchChange call equal a reference model of the search.
//   view      After a step or a finished search with hits, the current highlight lies wholly inside the scroll
//             area's visible part (at fit-width, and at zoom 4 with the hit near the right edge of a page).
//   announce  One search live region; every status is one of the labels' texts (searching, "n of m" counted from 1,
//             no matches). Checked per write: every write is the next status, in order, that differs from the one
//             shown; a write that repeats the previous text, comes out of order or with no state change fails; an
//             unchanged status (the result of a finished search included) is not written again; the event's last
//             status is written once when it differs from the one shown. Allowed: a search that finishes within one
//             render is announced by its result only, without "Searching…"; the harness takes "within one render" as
//             "no page text that was not read before in this document was asked from the pdf.js worker between the
//             call and the result's write (its onSearchChange call when an unchanged result is not written)". A
//             search replaced before any render showed it owes no "Searching…" (the replacing call came before the
//             first render after the replaced one). Any other missing "Searching…" fails. Also allowed: an
//             intermediate status other than "Searching…" may be skipped (for example the empty status after typing,
//             before Enter, in one "type + Enter" event). onSearchChange reports the running state (searching: true)
//             before the done state in every case, the quick one included.
//   zoom during search  A zoom change (setZoom) while a search runs: the found hit is in view at the new zoom
//             (in the sequences, and as a fixed case: search('zigzag') on 50 and 500 pages, setZoom(4) 30 ms later).
//   box       The box's status is the state's, its previous/next buttons are enabled exactly when there are matches,
//             it shows the query, and the current highlight is on the current hit's page.
//   focus     A host button that calls the ref keeps the focus (at once and 500 ms later); the page does not scroll.
//   compare   A host that only calls search(query) sees the released build's count, first hit (page and box),
//             scroll position and current page, toolbar on and off, from page 1 and from a middle page.
//   keys      Ctrl/Cmd+F with the search box: prevented, the box focused; without the box: not prevented, it reaches
//             a listener of the host page.
//   reopen    A file cleared and then given again opens again (onDocumentLoad, no page error, the viewer still
//             mounted), another file after clearing opens, with and without React's StrictMode; runs on --target too.
//   zoom      getZoom() equals the last onZoomChange call; each change of mode or scale is reported once, none
//             without a change; the scale is the percentage shown and the pages' drawn size.
import { build } from 'vite';
import { chromium } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as pdflib from 'pdf-lib';
import { POLICY } from './csp-policy.mjs';
import { drawSearchDocument, expectedHits, PAGE_W, RANDOM_WORDS, rng, SEARCH_VOCABULARY, searchLayout } from './search-test-documents.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { defaultViewerLabels: L } = await import('../packages/pdf-viewer/src/labels.ts');
const argv = process.argv.slice(2);
const option = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : fallback; };
const SEQUENCES = Number(option('--sequences', 30));
const SEED = Number(option('--seed', 1));
const baseVersion = option('--base', '0.3.0');
const compare = !argv.includes('--no-compare');
const target = option('--target', 'head');
const work = path.resolve(option('--work', path.join(root, 'node_modules/.tmp/search-check')));
mkdirSync(work, { recursive: true });
const logFile = path.join(work, 'log.txt');
writeFileSync(logFile, '');
const log = (...a) => { const s = a.join(' '); console.log(s); writeFileSync(logFile, s + '\n', { flag: 'a' }); };

// ---- builds and documents ---------------------------------------------------------------------------------------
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
    root: path.join(root, 'scripts/search-host'), base: './', logLevel: 'warn', cacheDir: path.join(work, 'vite-cache', name),
    resolve: {
      alias: [
        { find: /^@inkvero\/pdf-viewer\/style\.css$/, replacement: path.join(dist, 'style.css') },
        { find: /^@inkvero\/pdf-viewer$/, replacement: path.join(dist, 'index.js') },
      ],
      dedupe: ['react', 'react-dom', 'pdfjs-dist'],
    },
    build: { outDir: out, emptyOutDir: true, target: 'esnext', sourcemap: false, chunkSizeWarningLimit: 8000 },
  });
  execFileSync(process.execPath, [path.join(root, 'packages/pdf-viewer/bin/copy-assets.mjs'), path.join(out, 'inkvero'), '--no-ocr'], { stdio: 'ignore' });
  return out;
}

const DOCS = { d3: searchLayout(3, 31), d50: searchLayout(50, 32), d500: searchLayout(500, 33), e3: searchLayout(3, 34) };
const docsDir = path.join(work, 'docs');
mkdirSync(docsDir, { recursive: true });
for (const [name, layout] of Object.entries(DOCS)) writeFileSync(path.join(docsDir, `${name}.pdf`), await drawSearchDocument(pdflib, layout));
const pageCount = (name) => DOCS[name]?.pages.length ?? 0;

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.wasm': 'application/wasm', '.pdf': 'application/pdf', '.json': 'application/json', '.ttf': 'font/ttf', '.otf': 'font/otf', '.bcmap': 'application/octet-stream' };
function startServer(sites) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const [, name, ...rest] = url.pathname.split('/');
    const base = rest[0] === 'docs' ? work : sites[name];
    const file = base && path.join(base, path.normalize(decodeURIComponent(rest.join('/'))).replace(/^(\.\.[/\\])+/, ''));
    let body;
    try { if (!statSync(file).isFile()) throw new Error(); body = readFileSync(file); } catch { res.writeHead(404).end('not found'); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store', 'Content-Security-Policy': POLICY }).end(body);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port })));
}

// ---- the page -----------------------------------------------------------------------------------------------------
let browser, port;
async function open(build, file, toolbar, extra = '') {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`http://127.0.0.1:${port}/${build}/index.html?file=${file}&toolbar=${toolbar}${extra}`, { waitUntil: 'load' });
  const P = { context, page, errors, build, file, toolbar };
  if (file !== 'none') await loaded(P, 1);
  return P;
}
const loaded = (P, n) => P.page.waitForFunction((n) => window.__rec.loads + window.__rec.errors >= n, n, { timeout: 30000 });
/** Wait until the viewer is idle: no search running, and the main thread quiet for a moment. */
async function settle(P, { hit = false } = {}) {
  await P.page.waitForFunction(() => {
    const v = window.__viewer;
    const s = v?.getSearchState?.();
    if (s) return !s.searching;
    const st = document.querySelector('.ui-search-status')?.textContent;
    return st !== 'Searching…';
  }, null, { timeout: 60000 });
  if (hit) await P.page.waitForSelector('.search-hit.on', { timeout: 10000 }).catch(() => {});
  await P.page.waitForTimeout(250);
}

/** What the viewer shows now, for the checks. */
const view = (P) => P.page.evaluate(() => {
  const v = window.__viewer;
  const sc = document.querySelector('.ui-viewer-scroll');
  const r = sc.getBoundingClientRect();
  const vis = { left: r.left + sc.clientLeft, top: r.top + sc.clientTop, right: r.left + sc.clientLeft + sc.clientWidth, bottom: r.top + sc.clientTop + sc.clientHeight };
  const on = [...document.querySelectorAll('.search-hit.on')].map((e) => {
    const b = e.getBoundingClientRect(), pg = e.closest('.page'), pr = pg.getBoundingClientRect();
    return { page: Number(pg.dataset.pageNumber), left: b.left, top: b.top, right: b.right, bottom: b.bottom, inPage: { x: b.left - pr.left, y: b.top - pr.top, w: b.width, h: b.height } };
  });
  const input = document.querySelector('.ui-search input');
  const buttons = [...document.querySelectorAll('.ui-search > button')].map((b) => b.disabled);
  const regions = [...document.querySelectorAll('[aria-live]')].filter((e) => e.matches('.ui-search-status, .ui-live-hidden'));
  return {
    state: v.getSearchState ? v.getSearchState() : null,
    page: v.getCurrentPage(), scrollTop: sc.scrollTop, scrollLeft: sc.scrollLeft, vis, on,
    box: input ? { value: input.value, buttons } : null,
    regions: regions.map((e) => e.textContent),
    active: document.activeElement?.id || document.activeElement?.className || document.activeElement?.tagName,
    scrollX, scrollY,
    writes: window.__rec.writes.length, reports: window.__rec.search.length,
  };
});

// ---- the reference model (the table of the search; it reads the start page and the generator's hits) ------------
const pub = (s) => (s.kind === 'idle' ? { query: '', count: 0, index: -1, searching: false }
  : s.kind === 'running' ? { query: s.query, count: 0, index: -1, searching: true }
    : { query: s.query, count: s.pages.length, index: s.index, searching: false });
const same = (a, b) => a.query === b.query && a.count === b.count && a.index === b.index && a.searching === b.searching;
const statusOf = (s) => (s.kind === 'running' ? L.searching : s.kind === 'done' ? (s.pages.length ? L.searchStatus(s.index + 1, s.pages.length) : L.noMatches) : '');
class Model {
  constructor(doc) { this.doc = doc; this.s = { kind: 'idle' }; this.draft = ''; this.reports = []; }
  set(s) { if (!same(pub(s), pub(this.s))) this.reports.push(pub(s)); this.s = s; }
  /** search(q) started on `start`; the scan runs to its end before the next event unless `interrupted`. */
  search(q, start, interrupted = false) {
    this.draft = q;
    if (!this.doc || !q.trim()) { this.set({ kind: 'idle' }); return 0; }
    if (q.length > 1000) { this.set({ kind: 'done', query: q, pages: [], index: -1 }); return 0; }
    this.set({ kind: 'running', query: q });
    if (interrupted) return 0;
    const pages = expectedHits(DOCS[this.doc], q).map((h) => h.page);
    const index = pages.length ? Math.max(0, pages.findIndex((p) => p >= start)) : -1;
    this.set({ kind: 'done', query: q, pages, index });
    return pages.length;
  }
  step(d) {
    const s = this.s;
    if (s.kind !== 'done' || !s.pages.length) return -1;
    const n = s.pages.length, next = (s.index + d + n) % n;
    if (next !== s.index) this.set({ ...s, index: next });
    return next;
  }
  clear() { this.draft = ''; this.set({ kind: 'idle' }); }
  edit(t) { this.draft = t; if (this.s.kind !== 'idle') this.set({ kind: 'idle' }); }
  document(d) { this.set({ kind: 'idle' }); this.doc = DOCS[d] ? d : null; }
}

/** The checks after an event. `before` is the view before it, `stepOrHit` whether a hit must be in view now. */
function checkView(P, m, before, now, stepOrHit, label) {
  const bad = [];
  const want = pub(m.s);
  if (P.build === 'head') {
    if (!same(now.state, want)) bad.push(`model: getSearchState ${JSON.stringify(now.state)}, expected ${JSON.stringify(want)}`);
  }
  // announce
  if (m.doc && now.regions.length !== 1) bad.push(`announce: ${now.regions.length} search live regions`);
  const status = now.regions[0] ?? '';
  const allowed = status === '' || status === L.searching || status === L.noMatches || /^(\d+) of (\d+)$/.test(status) && +status.split(' ')[0] >= 1;
  if (!allowed) bad.push(`announce: status "${status}" is not a labels text`);
  if (m.doc && status !== statusOf(m.s)) bad.push(`box: status "${status}", the state's "${statusOf(m.s)}"`);
  // box
  if (now.box) {
    const count = want.count;
    if (now.box.buttons[0] !== !count || now.box.buttons[1] !== !count) bad.push(`box: buttons disabled ${now.box.buttons} with ${count} matches`);
    if (want.query && now.box.value !== want.query) bad.push(`box: shows "${now.box.value.slice(0, 20)}", query "${want.query.slice(0, 20)}"`);
  }
  const hitPage = m.s.kind === 'done' && m.s.index >= 0 ? m.s.pages[m.s.index] + 1 : 0;
  for (const o of now.on) if (o.page !== hitPage) bad.push(`box: current highlight on page ${o.page}, the hit is on ${hitPage}`);
  // view
  if (stepOrHit && hitPage) {
    if (!now.on.length) bad.push(`view: no current highlight in the DOM (hit on page ${hitPage})`);
    for (const o of now.on) {
      if (o.left < now.vis.left - 0.5 || o.right > now.vis.right + 0.5 || o.top < now.vis.top - 0.5 || o.bottom > now.vis.bottom + 0.5) {
        bad.push(`view: the current highlight ${JSON.stringify([o.left, o.top, o.right, o.bottom].map(Math.round))} is outside the visible area ${JSON.stringify(Object.values(now.vis).map(Math.round))}`);
      }
    }
  }
  return bad.map((b) => `${label}: ${b}`);
}

/** Every live-region write since `from`: a changed status written once, an unchanged one never. */
async function checkWrites(P, from, prevStatus, label) {
  const writes = await P.page.evaluate((from) => window.__rec.writes.slice(from), from);
  const bad = [];
  let prev = prevStatus;
  for (const w of writes) {
    if (w.text === prev) bad.push(`announce: "${w.text}" written again`);
    prev = w.text;
  }
  return { bad: bad.map((b) => `${label}: ${b}`), last: prev, count: writes.length, writes };
}

// ---- sequences ----------------------------------------------------------------------------------------------------
const VOCAB = [...Object.values(SEARCH_VOCABULARY), ...RANDOM_WORDS, 'jigsaw', 'zigzag'];
async function sequence(build, seed, big) {
  const r = rng(seed);
  const pick = (a) => a[Math.floor(r() * a.length)];
  const toolbar = pick(['all', 'all', 'nobox', 'off']);
  const doc = big ? 'd500' : pick(['d3', 'd3', 'd50']);
  const P = await open(build, doc, toolbar);
  const m = new Model(doc);
  let current = doc;
  const problems = [];
  const labels = [];
  const promises = [];
  let status = '';
  let writesSeen = await P.page.evaluate(() => window.__rec.writes.length);
  let searchSeen = await P.page.evaluate(() => window.__rec.search.length);
  status = (await view(P)).regions[0] ?? '';
  // through the host button, so that it has focus (the action is a closure made here; the page allows no eval)
  const viaButton = async (name, arg) => {
    await P.page.evaluate(([name, arg]) => {
      window.__action = () => {
        const v = window.__viewer;
        window.__pending = window.__pending ?? [];
        const keep = (promise) => {
          const k = window.__pending.length;
          window.__pending.push('pending');
          promise.then((x) => { window.__pending[k] = x; }, () => { window.__pending[k] = 'rejected'; });
          return k;
        };
        // twice: did a render come between the two calls? (a DOM change in the viewer, or an onSearchChange call)
        let first, between;
        if (name === 'twice') {
          const mo = new MutationObserver(() => {});
          mo.observe(document.getElementById('root'), { subtree: true, childList: true, characterData: true, attributes: true });
          const n0 = window.__rec.search.length;
          first = keep(v.search(arg[0])); // the superseded search must resolve 0
          between = mo.takeRecords().length + window.__rec.search.length - n0;
          mo.disconnect();
        }
        const out = name === 'search' ? v.search(arg) : name === 'twice' ? v.search(arg[1])
          : name === 'next' ? v.searchNext() : name === 'previous' ? v.searchPrevious() : name === 'clear' ? v.clearSearch()
            : name === 'goTo' ? v.goToPage(arg) : undefined;
        window.__result = out && typeof out.then === 'function' ? { promise: keep(out), first, between } : { value: out };
      };
    }, [name, arg]);
    const sy = await P.page.evaluate(() => [scrollX, scrollY]);
    await P.page.click('#host-button');
    const res = await P.page.evaluate(() => window.__result);
    const a1 = await P.page.evaluate(() => document.activeElement?.id);
    return { res, a1, sy };
  };
  const focusChecks = async (label, a1, sy) => {
    await P.page.waitForTimeout(500);
    const a2 = await P.page.evaluate(() => document.activeElement?.id);
    const sy2 = await P.page.evaluate(() => [scrollX, scrollY]);
    const bad = [];
    if (a1 !== 'host-button' || a2 !== 'host-button') bad.push(`focus: moved (${a1}, then ${a2})`);
    if (sy2[0] !== sy[0] || sy2[1] !== sy[1]) bad.push(`focus: the host page scrolled (scrollX, scrollY ${sy} to ${sy2})`);
    return bad.map((b) => `${label}: ${b}`);
  };
  const n = 1 + Math.floor(r() * 25);
  try {
    for (let e = 0; e < n && problems.length === 0; e++) {
      const before = await view(P);
      const start = before.page - 1;
      const reportsBefore = m.reports.length;
      const t0 = await P.page.evaluate(() => performance.now());
      let replacedUnseen = false;
      const k = r();
      let label = '', hitCheck = false, focus = null;
      const hasBox = toolbar === 'all' && m.doc;
      if (k < 0.25) {
        const q = pick(VOCAB);
        label = `search(${JSON.stringify(q.slice(0, 12))}${q.length > 12 ? '…' + q.length : ''})`;
        const want = m.search(q, start);
        const { res, a1, sy } = await viaButton('search', q);
        promises.push({ k: res.promise, want, label });
        await settle(P, { hit: want > 0 });
        hitCheck = want > 0;
        focus = await focusChecks(label, a1, sy);
      } else if (k < 0.35 && build === 'head') {
        const d = r() < 0.5 ? 1 : -1;
        label = d > 0 ? 'searchNext()' : 'searchPrevious()';
        const want = m.step(d);
        const { res, a1, sy } = await viaButton(d > 0 ? 'next' : 'previous');
        if (res.value !== want) problems.push(`${label}: returned ${res.value}, model ${want}`);
        await settle(P, { hit: want >= 0 });
        hitCheck = want >= 0;
        focus = await focusChecks(label, a1, sy);
      } else if (k < 0.4 && build === 'head') {
        label = 'clearSearch()';
        m.clear();
        const { a1, sy } = await viaButton('clear');
        await settle(P);
        focus = await focusChecks(label, a1, sy);
      } else if (k < 0.45) {
        const [q1, q2] = [pick(VOCAB.slice(0, 2)), pick(VOCAB)];
        label = `search(${q1.slice(0, 8)}) then search(${q2.slice(0, 8)}) at once`;
        m.search(q1, start, true);
        const want = m.search(q2, start);
        const { res } = await viaButton('twice', [q1, q2]);
        replacedUnseen = res.between === 0; // the replacing call came before the first render after the replaced one
        promises.push({ k: res.first, want: 0, label: `${label}, the first search` });
        promises.push({ k: res.promise, want, label });
        await settle(P, { hit: want > 0 });
        hitCheck = want > 0;
      } else if (k < 0.55 && hasBox) {
        const t = pick(VOCAB.filter((q) => q.length < 40 && q.trim()));
        label = `type "${t.trim()}" + Enter`;
        if (t !== (before.box?.value ?? '')) m.edit(t);
        await P.page.fill('.ui-search input', t);
        const s = m.s;
        if (s.kind === 'done' && s.query === m.draft && s.pages.length) m.step(1); else m.search(t, start);
        await P.page.press('.ui-search input', 'Enter');
        await settle(P, { hit: pub(m.s).count > 0 });
        hitCheck = pub(m.s).count > 0;
      } else if (k < 0.65 && hasBox) {
        const which = Math.floor(r() * 4);
        label = ['Enter', 'Shift+Enter', 'next button', 'previous button'][which];
        const s = m.s;
        if (which < 2) {
          if (m.draft.trim() && s.kind !== 'running') {
            if (s.kind === 'done' && s.query === m.draft && s.pages.length) m.step(which ? -1 : 1); else m.search(m.draft, start);
          }
          await P.page.press('.ui-search input', which ? 'Shift+Enter' : 'Enter');
        } else {
          if (pub(m.s).count) m.step(which === 2 ? 1 : -1);
          await P.page.click(`.ui-search > button:nth-of-type(${which === 2 ? 2 : 1})`, { force: true }).catch(() => {});
        }
        await settle(P, { hit: pub(m.s).count > 0 });
        hitCheck = pub(m.s).count > 0;
      } else if (k < 0.7 && hasBox) {
        label = r() < 0.5 ? 'Escape' : 'clear button';
        if (label === 'Escape' || m.draft) m.clear();
        if (label === 'Escape') await P.page.press('.ui-search input', 'Escape');
        else await P.page.click('.ui-search > button:nth-of-type(3)', { force: true }).catch(() => {});
        await settle(P);
      } else if (k < 0.8) {
        const p = 1 + Math.floor(r() * Math.max(1, pageCount(m.doc)));
        label = `goToPage(${p})`;
        const { a1, sy } = await viaButton('goTo', p);
        await settle(P);
        focus = await focusChecks(label, a1, sy);
      } else if (k < 0.85) {
        label = "search('')";
        m.search('', start);
        const { res } = await viaButton('search', '');
        promises.push({ k: res.promise, want: 0, label });
        await settle(P);
      } else if (k < 0.9) {
        const d = pick(['d3', 'd50', 'e3', 'none', 'notpdf']);
        label = `document ${d}`;
        const reload = d !== current || d === 'notpdf'; // the same address again is no new document
        if (reload) m.document(d);
        const before2 = await P.page.evaluate(() => window.__rec.loads + window.__rec.errors);
        await P.page.evaluate((d) => window.__open(d), d);
        if (reload && d !== 'none') await loaded(P, before2 + 1);
        current = d;
        await settle(P);
      } else if (k >= 0.95 && m.doc && build === 'head') {
        const q = pick(VOCAB.filter((x) => x.trim() && x.length <= 1000));
        const z = pick([4, 4, 2, 0.5, 'fit-page', 'fit-width']);
        const delay = pick([0, 30, 30, 120]);
        label = `search(${JSON.stringify(q.slice(0, 12))}) and setZoom(${JSON.stringify(z)}) ${delay} ms later`;
        const want = m.search(q, start);
        const res = await zoomDuring(P, q, z, delay);
        promises.push({ k: res.k, want, label });
        await settle(P, { hit: want > 0 });
        hitCheck = want > 0 && res.running; // a zoom after the search ended keeps the place, not the hit
      } else {
        label = 'wait';
        await settle(P);
      }
      labels.push(label);
      const now = await view(P);
      if (focus) problems.push(...focus);
      problems.push(...checkView(P, m, before, now, hitCheck, `event ${e + 1} (${label})`));
      const w = await checkWrites(P, writesSeen, status, `event ${e + 1} (${label})`);
      problems.push(...w.bad);
      const newStatus = now.regions[0] ?? '';
      const ev = `event ${e + 1} (${label})`;
      // Per write: the statuses the model passed through in this event (repeats of the same text folded into one) are
      // matched in order against the live-region writes. Every write must be the next status that differs from the one
      // shown: a write out of order, a write that repeats the previous text, or a write left over (no state change)
      // fails. A status may be missing only if (a) it is "Searching…" of a search that finished within one render,
      // taken as "no page text not read before in this document asked from the pdf.js worker between the event's
      // start and the result's write" (for an unchanged result, which is not written, the result's onSearchChange
      // call), or (1a) it is "Searching…" of a search replaced before any render showed it (the replacing call came
      // before the first render after the replaced one: no DOM change in the viewer and no onSearchChange call between
      // the two calls), or (b) it is an intermediate status other than "Searching…" (for
      // example the empty status after typing a new text, before Enter, in one "type + Enter" event; plan, fix
      // round, item 5). The event's last status, when it differs from the one shown, must be written.
      const mr = m.reports.slice(reportsBefore);
      const textOf = (st) => statusOf(st.searching ? { kind: 'running' } : st.query ? { kind: 'done', pages: Array(st.count), index: st.index } : { kind: 'idle' });
      const fin = mr.findLastIndex((st, j) => !st.searching && j > 0 && mr[j - 1].searching);
      const got = P.build === 'head' ? await P.page.evaluate((from) => ({ s: window.__rec.search.slice(from), t: window.__rec.searchT.slice(from) }), searchSeen) : null;
      if (m.doc) {
        const path = [];
        mr.forEach((st, j) => { const t = textOf(st); if (path.length && path[path.length - 1].t === t) path[path.length - 1].j = j; else path.push({ t, j }); });
        const ws = w.writes;
        let shown = status, wi = 0;
        for (let i = 0; i < path.length; i++) {
          const { t, j } = path[i];
          if (t === shown) continue;
          if (wi < ws.length && ws[wi].text === t) { shown = t; wi++; continue; }
          const next = path[i + 1] && mr[path[i + 1].j];
          if (t === L.searching && next && !next.searching && next.query) {
            // the window ends at the result's write; only a result that is unchanged, and so not written, ends it at its
            // onSearchChange call (M2, 29 Dec 15:07)
            const resultWrite = ws.slice(wi).find((x) => x.text === path[i + 1].t);
            const sameCalls = got && JSON.stringify(got.s) === JSON.stringify(mr);
            const end = resultWrite ? resultWrite.t : sameCalls ? got.t[path[i + 1].j] : await P.page.evaluate(() => performance.now());
            // a page text counts as the search's only if that page's text was not read before in this document (M2, 29 Dec
            // 16:42); the viewer's own state is not used
            const reads = await P.page.evaluate(([a, b]) => {
              const { reads, opens } = window.__rec;
              const docStart = (t) => Math.max(...opens.filter((o) => o <= t));
              return reads.filter((x) => x.t >= a && x.t <= b && !reads.some((y) => y.page === x.page && y.t < x.t && y.t >= docStart(x.t))).length;
            }, [t0, end]);
            if (reads) problems.push(`${ev}: announce: "Searching…" not written, though the search asked the worker for ${reads} page text(s) not read before in this document, before its result`);
            continue;
          }
          // (1a) a search replaced before any render showed it owes no "Searching…" (M2, 29 Dec 16:42): the replacing call
          // came before the first render after the replaced one; the final state is still checked below
          if (t === L.searching && replacedUnseen && next && !next.searching) continue;
          if (t !== L.searching && i < path.length - 1) continue; // (b) an intermediate status, skipped
          problems.push(`${ev}: announce: status "${t}" (state ${j + 1} of the event) not written; the next write is ${wi < ws.length ? JSON.stringify(ws[wi].text) : 'none'}`);
          break;
        }
        if (!problems.length && wi < ws.length) problems.push(`${ev}: announce: write(s) with no state change: ${JSON.stringify(ws.slice(wi).map((x) => x.text))}`);
      }
      // onSearchChange: this event's calls are the model's, so the running state comes before the done state
      if (got) {
        if (fin > 0 && !got.s.some((st) => st.searching)) problems.push(`${ev}: model: onSearchChange gave no running state before the done state (${JSON.stringify(got.s)})`);
        else if (JSON.stringify(got.s) !== JSON.stringify(mr)) problems.push(`${ev}: model: onSearchChange calls ${JSON.stringify(got.s)}, model ${JSON.stringify(mr)}`);
        searchSeen += got.s.length;
      }
      writesSeen += w.count;
      status = newStatus;
    }
  } catch (e) {
    problems.push(`event ${labels.length + 1} (after ${labels[labels.length - 1] ?? 'opening'}): ${String(e).split('\n')[0]}`);
  }
  if (!problems.length && P.build === 'head') {
    const reports = await P.page.evaluate(() => window.__rec.search);
    if (JSON.stringify(reports) !== JSON.stringify(m.reports)) problems.push(`model: onSearchChange calls ${JSON.stringify(reports.slice(-3))} (${reports.length}), model ${JSON.stringify(m.reports.slice(-3))} (${m.reports.length})`);
    const results = await P.page.evaluate(() => window.__pending ?? []);
    for (const p of promises) if (results[p.k] !== p.want) problems.push(`model: ${p.label} resolved ${results[p.k]}, model ${p.want}`);
  }
  if (P.errors.length) problems.push(`page errors: ${P.errors.slice(0, 3).join('; ')}`);
  await P.context.close();
  return problems.length ? [`seed ${seed} (${build}, ${doc}, toolbar ${toolbar}): ${labels.join(', ')}`, ...problems.slice(0, 6)] : [];
}

// ---- horizontal reach: a hit near the right edge of a page at zoom 4 --------------------------------------------
async function zoomedHit(build) {
  const P = await open(build, 'd3', 'all');
  await P.page.evaluate(() => window.__viewer.setZoom(4));
  await P.page.waitForTimeout(400);
  await P.page.evaluate(() => window.__viewer.search('zephyr'));
  await settle(P, { hit: true });
  const now = await view(P);
  const m = new Model('d3');
  m.search('zephyr', 0);
  const bad = checkView(P, m, now, now, true, 'zoom 4, a hit at the right edge');
  await P.context.close();
  return bad;
}

// ---- a zoom change while a search runs ----------------------------------------------------------------------------
/** search(q), then setZoom(z) `delay` ms later; whether the search was still running when the zoom changed. */
const zoomDuring = (P, q, z, delay) => P.page.evaluate(([q, z, delay]) => new Promise((resolve) => {
  const v = window.__viewer;
  window.__pending = window.__pending ?? [];
  const k = window.__pending.length;
  window.__pending.push('pending');
  v.search(q).then((x) => { window.__pending[k] = x; }, () => { window.__pending[k] = 'rejected'; });
  setTimeout(() => { const running = v.getSearchState().searching; v.setZoom(z); resolve({ k, running }); }, delay);
}), [q, z, delay]);
async function zoomDuringSearch(build) {
  const bad = [];
  for (const doc of ['d50', 'd500']) {
    const P = await open(build, doc, 'all');
    const before = await view(P);
    const m = new Model(doc);
    const want = m.search('zigzag', before.page - 1);
    const res = await zoomDuring(P, 'zigzag', 4, 30);
    await settle(P, { hit: want > 0 });
    const now = await view(P);
    if (!res.running) bad.push(`${doc}: the search had ended before the zoom changed (the case is not tested)`);
    bad.push(...checkView(P, m, before, now, true, `${doc}, search('zigzag') then setZoom(4) 30 ms later`));
    await P.context.close();
  }
  return bad;
}

// ---- a file cleared and given again ------------------------------------------------------------------------------
async function reopen(build) {
  const bad = [];
  for (const strict of [false, true]) {
    for (const [again, pages] of [['d3', 3], ['d50', 50]]) {
      const name = `d3, none, ${again}${strict ? ' (StrictMode)' : ''}`;
      const P = await open(build, 'd3', 'all', strict ? '&strict=1' : '');
      await P.page.evaluate(() => window.__open('none'));
      await P.page.waitForTimeout(300);
      await P.page.evaluate((d) => window.__open(d), again);
      const ok = await loaded(P, 2).then(() => true, () => false);
      await P.page.waitForTimeout(300);
      const r = await P.page.evaluate(() => ({ loads: window.__rec.loads, errors: window.__rec.errors, mounted: !!document.querySelector('.inkvero-viewer') && !!window.__viewer, count: window.__viewer?.getPageCount?.() }));
      if (!ok || r.loads !== 2 || r.errors || !r.mounted || r.count !== pages || P.errors.length) {
        bad.push(`${name}: ${ok ? '' : 'no load within 30 s, '}loads ${r.loads}, errors ${r.errors}, mounted ${r.mounted}, pages ${r.count}${P.errors.length ? `, page errors: ${P.errors.slice(0, 2).join('; ')}` : ''}`);
      }
      await P.context.close();
    }
  }
  return bad;
}

// ---- Ctrl/Cmd+F ---------------------------------------------------------------------------------------------------
async function keys(build) {
  const bad = [];
  for (const toolbar of ['all', 'nobox', 'off']) {
    const P = await open(build, 'd3', toolbar);
    await P.page.evaluate(() => { window.__keys = []; document.addEventListener('keydown', (e) => { if (e.key === 'f') window.__keys.push(e.defaultPrevented); }); });
    await P.page.focus('.ui-viewer-scroll');
    await P.page.keyboard.press('Control+f');
    const r = await P.page.evaluate(() => ({ keys: window.__keys, active: document.activeElement?.matches('.ui-search input') ? 'box' : document.activeElement?.className }));
    if (toolbar === 'all' && !(r.keys.length === 1 && r.keys[0] === true && r.active === 'box')) bad.push(`with the box: ${JSON.stringify(r)}`);
    if (toolbar !== 'all' && !(r.keys.length === 1 && r.keys[0] === false)) bad.push(`toolbar ${toolbar}: ${JSON.stringify(r)}`);
    await P.context.close();
  }
  return bad;
}

// ---- a host that only calls search(query): head against the released build --------------------------------------
async function searchOnly(build, doc, toolbar, start, q) {
  const P = await open(build, doc, toolbar);
  if (start > 1) { await P.page.evaluate((p) => window.__viewer.goToPage(p), start); await P.page.waitForTimeout(400); }
  const n = await P.page.evaluate((q) => window.__viewer.search(q), q);
  await settle(P, { hit: n > 0 });
  const v = await view(P);
  await P.context.close();
  const on = v.on[0];
  return { n, page: v.page, scrollTop: v.scrollTop, hit: on ? { page: on.page, ...on.inPage } : null };
}
async function compareWithBase() {
  const bad = [];
  let cases = 0;
  for (const doc of ['d3', 'd50', 'd500']) {
    for (const toolbar of ['off', 'all']) {
      for (const start of [1, Math.ceil(pageCount(doc) / 2)]) {
        for (const q of Object.values(SEARCH_VOCABULARY)) {
          const where = `${doc}, toolbar ${toolbar}, from page ${start}, ${JSON.stringify(q.slice(0, 12))}`;
          let a, b;
          try {
            a = await searchOnly('base', doc, toolbar, start, q);
            b = await searchOnly('head', doc, toolbar, start, q);
          } catch (e) {
            bad.push(`${where}: ${String(e).split('\n')[0]}`);
            if (!browser.isConnected()) browser = await chromium.launch();
            continue;
          }
          cases++;
          if (a.n !== b.n) bad.push(`${where}: count ${b.n}, released ${a.n}`);
          if (a.page !== b.page) bad.push(`${where}: current page ${b.page}, released ${a.page}`);
          if (Math.abs(a.scrollTop - b.scrollTop) > 1) bad.push(`${where}: scrollTop ${b.scrollTop}, released ${a.scrollTop}`);
          const hitDiff = !a.hit !== !b.hit || (a.hit && (a.hit.page !== b.hit.page || ['x', 'y', 'w', 'h'].some((k) => Math.abs(a.hit[k] - b.hit[k]) > 1)));
          if (hitDiff) bad.push(`${where}: first hit ${JSON.stringify(b.hit)}, released ${JSON.stringify(a.hit)}`);
        }
      }
    }
  }
  return { bad, cases };
}

// ---- zoom ---------------------------------------------------------------------------------------------------------
async function zoomSequence() {
  const P = await open('head', 'd3', 'all');
  const bad = [];
  const shown = () => P.page.evaluate((w) => {
    const z = document.querySelector('.ui-zoom')?.textContent ?? '';
    const pg = document.querySelector('.page');
    return { zoom: window.__viewer.getZoom(), calls: window.__rec.zoom.slice(), percent: parseInt(z, 10), ratio: pg.getBoundingClientRect().width / w };
  }, PAGE_W);
  let prev = await shown();
  if (prev.calls.length !== 1) bad.push(`opening at fit-width: ${prev.calls.length} calls (${JSON.stringify(prev.calls)})`);
  const steps = [
    ['setZoom(2)', () => P.page.evaluate(() => window.__viewer.setZoom(2))],
    ['setZoom(2) again', () => P.page.evaluate(() => window.__viewer.setZoom(2))],
    ["setZoom('fit-page')", () => P.page.evaluate(() => window.__viewer.setZoom('fit-page'))],
    ['zoom in', () => P.page.click('.ui-group:has(> .ui-zoom) > button:nth-child(3)')],
    ['zoom out', () => P.page.click('.ui-group:has(> .ui-zoom) > button:nth-child(1)')],
    ['fit width', () => P.page.click('.ui-group:has(> .ui-zoom) > button:nth-child(4)')],
    ...[1, 2, 3].map((i) => [`Ctrl+wheel ${i}`, async () => {
      const b = await P.page.locator('.ui-viewer-scroll').boundingBox();
      await P.page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
      await P.page.keyboard.down('Control'); await P.page.mouse.wheel(0, -100); await P.page.keyboard.up('Control');
    }]),
    ['fit width again', () => P.page.click('.ui-group:has(> .ui-zoom) > button:nth-child(4)')],
    ['host element resized', () => P.page.evaluate(() => document.getElementById('frame').classList.add('narrow'))],
    ['another document', async () => { await P.page.evaluate(() => window.__open('d50')); await loaded(P, 2); }],
  ];
  for (const [label, act] of steps) {
    await act();
    await P.page.waitForTimeout(500);
    const now = await shown();
    const added = now.calls.slice(prev.calls.length);
    const changed = now.zoom.zoom !== prev.zoom.zoom || now.zoom.scale !== prev.zoom.scale;
    if (added.length !== (changed ? 1 : 0)) bad.push(`${label}: ${added.length} calls for ${changed ? 'a change' : 'no change'} (${JSON.stringify(added)})`);
    const lastCall = now.calls[now.calls.length - 1];
    if (lastCall && (lastCall[0] !== now.zoom.zoom || lastCall[1] !== now.zoom.scale)) bad.push(`${label}: getZoom ${JSON.stringify(now.zoom)}, last call ${JSON.stringify(lastCall)}`);
    if (now.percent !== Math.round(now.zoom.scale * 100)) bad.push(`${label}: shows ${now.percent}%, scale ${now.zoom.scale}`);
    if (Math.abs(now.ratio / now.zoom.scale - 1) > 0.005) bad.push(`${label}: pages drawn at ${now.ratio.toFixed(4)}, scale ${now.zoom.scale}`);
    prev = now;
  }
  await P.context.close();
  return bad;
}

// ---- run ----------------------------------------------------------------------------------------------------------
const sites = { head: await site('head', headDist) };
if (compare || target === 'base') sites.base = await site('base', baseDist());
const { server, port: p } = await startServer(sites);
port = p;
browser = await chromium.launch();
const report = { sequences: SEQUENCES, seed: SEED, target, base: baseVersion, verdicts: {} };
let failed = 0;
const verdict = (name, ok, text) => { report.verdicts[name] = { ok, text }; if (!ok) failed++; log(`${ok ? 'PASS' : 'FAIL'}  ${name}: ${text}`); };

// the types the docs name are exported from the built package
{
  const dts = readFileSync(path.join(headDist, 'index.d.ts'), 'utf8');
  const exported = /export\s*(type\s*)?\{[^}]*\bSearchState\b[^}]*\}/.test(dts) || /export (interface|type) SearchState\b/.test(dts);
  const members = ['searchNext', 'searchPrevious', 'clearSearch', 'getSearchState', 'getZoom', 'onSearchChange', 'onZoomChange'].filter((k) => !dts.includes(k));
  verdict('types', exported && !members.length, exported && !members.length ? 'dist/index.d.ts exports SearchState and names every new method and prop' : `SearchState exported: ${exported}; missing: ${members.join(', ')}`);
}
const failures = [];
const big = Math.round(SEQUENCES / 10);
for (let i = 0; i < SEQUENCES; i++) {
  const f = await sequence(target, SEED + i, i >= SEQUENCES - big).catch((e) => [`seed ${SEED + i}: ${String(e).split('\n')[0]}`]);
  if (f.length) { failures.push(f); log(f.join('\n    ')); }
  if (failures.length >= 5) break;
}
{
  const r = await reopen(target);
  verdict('reopen', r.length === 0, r.length ? r.join('; ') : 'a file cleared and given again opens again, another file after clearing opens (with and without StrictMode)');
}
verdict('sequences', failures.length === 0, failures.length ? `${failures.length} sequence(s) failed (first: ${failures[0][0]})` : `${SEQUENCES} sequences (${SEQUENCES - big} on 3 and 50 pages, ${big} on 500), every event agrees with the model, in view, announced once, box and ref agree, focus and page kept`);
if (target === 'head') {
  const z4 = await zoomedHit('head');
  verdict('view at zoom 4', z4.length === 0, z4.length ? z4.join('; ') : 'a hit near the right edge of a page is brought into view');
  const k = await keys('head');
  verdict('keys', k.length === 0, k.length ? k.join('; ') : 'Ctrl+F prevented with the box (box focused), not prevented without it (toolbar list without "search", and no toolbar)');
  const zd = await zoomDuringSearch('head');
  verdict('zoom during search', zd.length === 0, zd.length ? zd.join('; ') : "search('zigzag') on 50 and 500 pages, setZoom(4) 30 ms later: the hit is in view at the new zoom");
  const z = await zoomSequence();
  verdict('zoom', z.length === 0, z.length ? z.join('; ') : 'getZoom equals the last onZoomChange; one call per change, none without; scale is the percentage and the drawn size');
  if (compare) {
    const c = await compareWithBase();
    verdict('compare', c.bad.length === 0, c.bad.length ? `${c.bad.length} difference(s):\n    ${c.bad.slice(0, 20).join('\n    ')}` : `${c.cases} search-only cases: count, first hit, scrollTop and current page as in ${baseVersion}`);
  }
}
writeFileSync(path.join(work, 'report.json'), JSON.stringify({ ...report, failures }, null, 1));
await browser.close();
server.close();
log(failed ? `\n${failed} check(s) FAILED` : '\nall checks passed');
process.exit(failed ? 1 : 0);

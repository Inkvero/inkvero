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
//   --part <k>/<n>       run only the k-th of n equal parts of those sequences, each exactly as in the whole run
//                        (for parallel jobs whose union is the whole run)
//   --base <version>     the released @inkvero/pdf-viewer to compare with (default 0.4.2; fetched with npm pack)
//   --base-dist <dir>    use this dist/ folder as the released build instead of fetching it
//   --no-compare         skip the comparison with the released build
//   --target base        run the sequences on the released build instead (it must fail: its box does not show a
//                        search made through the ref)
//   --head-dist <dir>    the build under test (default packages/pdf-viewer/dist)
//   --only <names>       run only these verdicts (comma-separated, for example "scroll during zoom")
//   --events <n>         run the fixed events of "scroll during zoom" n times (default 1)
//   --resize-rounds <n>  run the cases of "scroll during resize" n times (default 1)
//   --resize-on base     run "scroll during resize" on the released build (--base) instead of the build under test
//   --resize-cases <t>   run only the cases of "scroll during resize" whose name contains <t> (alternatives: a|b)
//   --jump-rounds <n>    run the cases of "zoom after a jump" n times (default 1)
//   --jump-on base       run "zoom after a jump" on the released build (--base): the rows marked as failing there must
//                        fail, the others pass (on 0.4.2 the rows with one zoom in the jump's task; on 0.5.0 and later
//                        the rows with several, whose zoom reports must also be as many as measured there)
//   --jump-cases <t>     run only the cases of "zoom after a jump" whose name contains <t> (alternatives: a|b)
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
//   scroll during zoom  A zoom change stores the reading place and puts it back once the new zoom is drawn. An
//             explicit scroll (a hit, goToPage(), a link, a click in the sidebar) made after the zoom call and before
//             that draw is shown at the new zoom: a hit wholly in view, a page at the top of the scroll area, a place
//             (bookmark, link, comment) inside it. A zoom with no explicit scroll before its draw, and an explicit
//             scroll followed by a zoom in the same task, keep the reading place. A Ctrl/Cmd + wheel step that cannot
//             change the zoom leaves no stored place behind (and keeps a fit mode). Fixed events on the 50-page
//             document (and 3 and 500 pages), and the sequences' "zoomThen", "thenZoom" and width events. After a
//             jump whose scroll stopped at the end of the range, with nothing scrolled since, a zoom shows the jump's
//             target instead (see "zoom after a jump"); the sequences follow the same rule.
//             The reading place: the page at the reading line (30 % down the scroll area; at the end of the scroll
//             range, just above its bottom, as the viewer's current page) and the scroll area's top edge as a fraction
//             of that page's height, which must differ by less than 0.01 after the zoom. Where the scroll range ends
//             before a page or a place can reach the wanted position, the scroll must be at that end with the page in
//             view (and the current page is not compared).
//   scroll during resize  A fit mode follows the viewer's width, and the new zoom is drawn a frame later. A scroll
//             target set in the same task as the width change is shown once that zoom is drawn: the width changed by
//             the built-in sidebar (opened, closed: its button) and by the host's container (wider, narrower, also in
//             8 steps over 200 ms), at fit-width and at fit-page (where the width limits it); targets goToPage(40) and
//             goToPage(50), a search to the hit on page 50 and a step forward or back to a mid hit, a thumbnail and a
//             bookmark click (pages 40 and 50; with the sidebar opening, the click comes before the zoom is reported,
//             except a bookmark's: the outline is read again each time), and a comment and a link click (page 50); a hit
//             at a page's right edge below the smallest zoom, where the page is wider than the scroll area. A page at
//             the top of the scroll area (or the scroll at the end with it in view), a place or a hit inside the area,
//             both ways; the zoom reported once per change. A width change with no explicit scroll since the last one,
//             or after a user scroll, a setZoom or a document change keeps the reading place.
//   zoom after a jump  A jump near the end of the document (goToPage(50), a thumbnail, a bookmark, a search hit on page
//             50) stops at the end of the scroll range. A zoom before the user scrolls (setZoom in the same task or
//             later, Zoom in and out, Ctrl/Cmd + and -, Ctrl/Cmd + wheel; one step, several, out and back in, past the
//             smallest zoom) leaves the jump's target in view: a page at the top or the scroll at the end with it in
//             view, a place or a hit inside the area; one onZoomChange per change. A scroll by the user before the
//             zoom, a jump that did not stop at the end, and a document change keep the reading place. Several
//             zooms in one task (setZoom calls, Ctrl+wheel events, a call while a resize is pending) keep the target
//             as well, with at most as many zoom reports as the released 0.5.0 made. With --jump-on base, the rows
//             that fail on the released build must fail there and the rest pass.
import { chromium } from 'playwright-core';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as pdflib from 'pdf-lib';
import { END, hostSite, NAV, releasedDist, startServer, writeNavDocument } from './lib/viewer-host.mjs';
import { drawSearchDocument, expectedHits, PAGE_W, RANDOM_WORDS, rng, SEARCH_VOCABULARY, searchLayout } from './search-test-documents.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { defaultViewerLabels: L } = await import('../packages/pdf-viewer/src/labels.ts');
const argv = process.argv.slice(2);
const option = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : fallback; };
// The rounding margin, in px, on every edge comparison of a box or a page against the scroll area.
const EDGE = 0.5;
const SEQUENCES = Number(option('--sequences', 30));
const SEED = Number(option('--seed', 1));
const [PART, PARTS] = option('--part', '1/1').split('/').map(Number);
const FROM = Math.floor(((PART - 1) * SEQUENCES) / PARTS), TO = Math.floor((PART * SEQUENCES) / PARTS);
const baseVersion = option('--base', '0.4.2');
const compare = !argv.includes('--no-compare');
const ONLY = option('--only', '') ? option('--only').split(',') : null;
const wanted = (name) => !ONLY || ONLY.includes(name);
const EVENT_ROUNDS = Number(option('--events', 1));
const target = option('--target', 'head');
const work = path.resolve(option('--work', path.join(root, 'node_modules/.tmp/search-check')));
mkdirSync(work, { recursive: true });
const logFile = path.join(work, 'log.txt');
writeFileSync(logFile, '');
const log = (...a) => { const s = a.join(' '); console.log(s); writeFileSync(logFile, s + '\n', { flag: 'a' }); };

// ---- builds and documents ---------------------------------------------------------------------------------------
function baseDist() {
  if (option('--base-dist')) return path.resolve(option('--base-dist'));
  return releasedDist(work, baseVersion);
}
const headDist = option('--head-dist') ? path.resolve(option('--head-dist')) : path.join(root, 'packages/pdf-viewer/dist');
if (!existsSync(path.join(headDist, 'index.js'))) { console.error(`${headDist} has no index.js: run npm run build:packages`); process.exit(2); }

const site = (name, dist) => hostSite(work, name, dist);

const DOCS = { d3: searchLayout(3, 31), d50: searchLayout(50, 32), d500: searchLayout(500, 33), e3: searchLayout(3, 34) };
const docsDir = path.join(work, 'docs');
mkdirSync(docsDir, { recursive: true });
for (const [name, layout] of Object.entries(DOCS)) writeFileSync(path.join(docsDir, `${name}.pdf`), await drawSearchDocument(pdflib, layout));
await writeNavDocument(docsDir); // n50: d50 with a bookmark, a link and a comment leading to places on page 40 (NAV)
await writeNavDocument(docsDir, 'e50', END); // e50: the same, leading to places low on page 50 (END)
DOCS.n50 = DOCS.e50 = DOCS.d50;
// s2 and s1: short documents (2 pages of 600 x 250 pt, 1 page of 600 x 400 pt) that fit in the scroll area at
// fit-width, so that the scroll stays at 0 across a change from one to the other.
async function shortDocument(name, pages, h) {
  const doc = await pdflib.PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([600, h]).drawText(`Short page ${i + 1}`, { x: 40, y: h - 50, size: 14 });
  writeFileSync(path.join(docsDir, `${name}.pdf`), await doc.save());
}
await shortDocument('s2', 2, 250);
await shortDocument('s1', 1, 400);
const pageCount = (name) => DOCS[name]?.pages.length ?? 0;

// ---- the page -----------------------------------------------------------------------------------------------------
let browser, port;
async function open(build, file, toolbar, extra = '') {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`http://127.0.0.1:${port}/${build}/index.html?file=${file}&toolbar=${toolbar}${extra}`, { waitUntil: 'load' });
  await page.evaluate(installGeometry);
  const P = { context, page, errors, build, file, toolbar };
  if (file !== 'none') await loaded(P, 1);
  return P;
}
/** Measures of the scroll area, in the page (window.__geo), so that one task can measure between two calls. */
function installGeometry() {
  const sc = () => document.querySelector('.ui-viewer-scroll');
  const pageEl = (n) => document.querySelector(`.page[data-page-number="${n}"]`);
  const area = () => {
    const s = sc(), r = s.getBoundingClientRect(), top = r.top + s.clientTop, left = r.left + s.clientLeft;
    return { top, bottom: top + s.clientHeight, left, right: left + s.clientWidth, h: s.clientHeight, scrollTop: s.scrollTop, max: s.scrollHeight - s.clientHeight };
  };
  const page = (n) => { const p = pageEl(n); if (!p) return null; const b = p.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, h: b.height }; };
  window.__geo = {
    area, page,
    /** The reading place: the page at the reading line (30 % down; at the end of the scroll range, PAD_Y + 1 px above
     *  the bottom, as the viewer's current page), and the scroll area's top edge as a fraction of its height. */
    place() {
      const a = area(), atEnd = a.scrollTop >= a.max - 2;
      const y = a.top + (atEnd ? a.h - 21 : a.h * 0.3);
      const pages = [...document.querySelectorAll('.page')];
      let k = pages.findIndex((p) => p.getBoundingClientRect().bottom > y);
      if (k < 0) k = pages.length - 1;
      const b = pages[k].getBoundingClientRect();
      return { page: k + 1, frac: (a.top - b.top) / b.height, scale: window.__viewer?.getZoom?.().scale ?? null };
    },
  };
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
      if (o.left < now.vis.left - EDGE || o.right > now.vis.right + EDGE || o.top < now.vis.top - EDGE || o.bottom > now.vis.bottom + EDGE) {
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
let widthEvents = 0;
// how the sequences' thenZoom events were judged: the reading place, or (scroll at the end) a page or a hit target
const sequenceDecisions = { place: 0, page: 0, hit: 0 };
async function sequence(build, seed, big) {
  const r = rng(seed);
  const pick = (a) => a[Math.floor(r() * a.length)];
  const toolbar = pick(['all', 'all', 'nobox', 'off']);
  const doc = big ? 'd500' : pick(['d3', 'd3', 'd50']);
  const P = await open(build, doc, toolbar);
  const m = new Model(doc);
  let current = doc;
  let width = 1000; // the host's container
  const problems = [];
  const labels = [];
  const promises = [];
  let status = '';
  // The last explicit scroll's target ({ page } or { hit }), as the viewer keeps it: set by every explicit scroll;
  // forgotten by a new document, by a zoom call that changes no scale and, for a hit, by a search call that replaces or
  // clears it. The sequences make no scroll by hand. A zoom with the scroll at the end of its range shows it.
  let tgt = null;
  const dropHit = () => { if (tgt?.hit) tgt = null; };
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
        if (want > 0) tgt = { hit: true }; else dropHit();
        focus = await focusChecks(label, a1, sy);
      } else if (k < 0.35 && build === 'head') {
        const d = r() < 0.5 ? 1 : -1;
        label = d > 0 ? 'searchNext()' : 'searchPrevious()';
        const want = m.step(d);
        const { res, a1, sy } = await viaButton(d > 0 ? 'next' : 'previous');
        if (res.value !== want) problems.push(`${label}: returned ${res.value}, model ${want}`);
        await settle(P, { hit: want >= 0 });
        hitCheck = want >= 0;
        if (want >= 0) tgt = { hit: true };
        focus = await focusChecks(label, a1, sy);
      } else if (k < 0.4 && build === 'head') {
        label = 'clearSearch()';
        m.clear();
        const { a1, sy } = await viaButton('clear');
        await settle(P);
        dropHit();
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
        if (want > 0) tgt = { hit: true }; else dropHit();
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
        if (hitCheck) tgt = { hit: true }; else dropHit();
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
        if (hitCheck) tgt = { hit: true }; else if (which < 2) dropHit();
      } else if (k < 0.7 && hasBox) {
        label = r() < 0.5 ? 'Escape' : 'clear button';
        if (label === 'Escape' || m.draft) m.clear();
        if (label === 'Escape') await P.page.press('.ui-search input', 'Escape');
        else await P.page.click('.ui-search > button:nth-of-type(3)', { force: true }).catch(() => {});
        await settle(P);
        dropHit();
      } else if (k < 0.8) {
        const p = 1 + Math.floor(r() * Math.max(1, pageCount(m.doc)));
        label = `goToPage(${p})`;
        const { a1, sy } = await viaButton('goTo', p);
        await settle(P);
        tgt = { page: p };
        focus = await focusChecks(label, a1, sy);
      } else if (k < 0.85) {
        label = "search('')";
        m.search('', start);
        const { res } = await viaButton('search', '');
        promises.push({ k: res.promise, want: 0, label });
        await settle(P);
        dropHit();
      } else if (k < 0.9) {
        const d = pick(['d3', 'd50', 'e3', 'none', 'notpdf']);
        label = `document ${d}`;
        const reload = d !== current || d === 'notpdf'; // the same address again is no new document
        if (reload) { m.document(d); tgt = null; }
        const before2 = await P.page.evaluate(() => window.__rec.loads + window.__rec.errors);
        await P.page.evaluate((d) => window.__open(d), d);
        if (reload && d !== 'none') await loaded(P, before2 + 1);
        current = d;
        await settle(P);
      } else if (k < 0.92 && m.doc && build === 'head') {
        // the host's container wider or narrower, and an explicit scroll in the same task: in a fit mode the zoom
        // follows the width a frame later, and the scroll's target must be shown at the new zoom
        width = width === 1000 ? 820 : 1000;
        const what = pick(['search', 'next', 'previous', 'goTo', 'goTo']);
        const arg = what === 'search' ? pick(VOCAB.filter((x) => x.length <= 1000)) : what === 'goTo' ? 1 + Math.floor(r() * pageCount(m.doc)) : undefined;
        const name = what === 'search' ? `search(${JSON.stringify(arg.slice(0, 12))})` : what === 'goTo' ? `goToPage(${arg})` : what === 'next' ? 'searchNext()' : 'searchPrevious()';
        label = `width ${width} and ${name} in one task`;
        widthEvents++;
        const res = await P.page.evaluate(([w, what, arg]) => {
          const v = window.__viewer, out = {};
          window.__width(w);
          if (what === 'search') { out.start = v.getCurrentPage(); void v.search(arg); }
          else if (what === 'next') v.searchNext();
          else if (what === 'previous') v.searchPrevious();
          else v.goToPage(arg);
          return out;
        }, [width, what, arg]);
        const want = what === 'search' ? m.search(arg, res.start - 1 >= 0 ? res.start - 1 : start) : what === 'next' ? m.step(1) : what === 'previous' ? m.step(-1) : null;
        const hit = what === 'search' ? want > 0 : what !== 'goTo' && want >= 0;
        await settle(P, { hit });
        await P.page.waitForTimeout(300);
        if (what === 'goTo') problems.push(...await pageShown(P, arg, `event ${e + 1} (${label})`));
        else hitCheck = hit;
        if (what === 'goTo') tgt = { page: arg }; else if (hit) tgt = { hit: true }; else if (what === 'search') dropHit();
      } else if (k < 0.95 && m.doc && build === 'head') {
        // zoomThen: setZoom(z), then (in the same task or the next) an explicit scroll, which must be shown at the new
        // zoom; thenZoom: an explicit scroll, then setZoom(z) in the same task, which keeps the reading place (a
        // search's hit is scrolled to after the zoom call, so it gets the hit check)
        const z = pick([4, 4, 2, 0.5, 'fit-page', 'fit-width']);
        const what = pick(['search', 'search', 'next', 'previous', 'goTo']);
        const arg = what === 'search' ? pick(VOCAB.filter((x) => x.length <= 1000)) : what === 'goTo' ? 1 + Math.floor(r() * pageCount(m.doc)) : undefined;
        const zoomFirst = r() < 0.5, nextTask = zoomFirst && r() < 0.5;
        const name = what === 'search' ? `search(${JSON.stringify(arg.slice(0, 12))})` : what === 'goTo' ? `goToPage(${arg})` : what === 'next' ? 'searchNext()' : 'searchPrevious()';
        label = zoomFirst ? `setZoom(${JSON.stringify(z)}) then ${name}${nextTask ? ' in the next task' : ' in one task'}` : `${name} then setZoom(${JSON.stringify(z)}) in one task`;
        const res = await twoCalls(P, zoomFirst ? [['setZoom', z], [what, arg]] : [[what, arg], ['place'], ['setZoom', z]], nextTask);
        const want = what === 'search' ? m.search(arg, res.start - 1) : what === 'next' ? m.step(1) : what === 'previous' ? m.step(-1) : null;
        const hit = what === 'search' ? want > 0 : what !== 'goTo' && want >= 0;
        await settle(P, { hit });
        // the target the zoom call finds: this task's explicit scroll, or the one before (a search drops a hit's)
        let t = tgt;
        if (what === 'goTo') t = { page: arg }; else if (what === 'search') { if (t?.hit) t = null; } else if (want >= 0) t = { hit: true };
        if (zoomFirst && what === 'goTo') problems.push(...await pageShown(P, arg, `event ${e + 1} (${label})`));
        else if (zoomFirst || (what === 'search' && hit)) hitCheck = hit;
        else if (res.end && t) {
          // the scroll stopped at the end and nothing scrolled since: the zoom shows the target
          sequenceDecisions[t.hit ? 'hit' : 'page']++;
          log(`  seed ${seed}, event ${e + 1} (${label}): judged by the ${t.hit ? 'hit' : `page ${t.page}`}, the scroll at the end`);
          if (t.hit) hitCheck = true; else problems.push(...await pageShown(P, t.page, `event ${e + 1} (${label})`));
        } else { sequenceDecisions.place++; problems.push(...await placeKept(P, res.place, `event ${e + 1} (${label})`)); }
        // a zoom call keeps the target, whether it changes the zoom or not (only a scroll ends it)
        if (zoomFirst) t = what === 'goTo' ? { page: arg } : what === 'search' ? (hit ? { hit: true } : tgt?.hit ? null : tgt) : want >= 0 ? { hit: true } : tgt;
        tgt = what === 'search' && hit && !zoomFirst ? { hit: true } : t;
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
        dropHit(); // the search call drops a hit's target; then the zoom and the new hit come in either order
        if (want > 0) tgt = { hit: true }; // a zoom call, changing the zoom or not, keeps the target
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
            // onSearchChange call
            const resultWrite = ws.slice(wi).find((x) => x.text === path[i + 1].t);
            const sameCalls = got && JSON.stringify(got.s) === JSON.stringify(mr);
            const end = resultWrite ? resultWrite.t : sameCalls ? got.t[path[i + 1].j] : await P.page.evaluate(() => performance.now());
            // a page text counts as the search's only if that page's text was not read before in this document; the viewer's
            // own state is not used
            const reads = await P.page.evaluate(([a, b]) => {
              const { reads, opens } = window.__rec;
              const docStart = (t) => Math.max(...opens.filter((o) => o <= t));
              return reads.filter((x) => x.t >= a && x.t <= b && !reads.some((y) => y.page === x.page && y.t < x.t && y.t >= docStart(x.t))).length;
            }, [t0, end]);
            if (reads) problems.push(`${ev}: announce: "Searching…" not written, though the search asked the worker for ${reads} page text(s) not read before in this document, before its result`);
            continue;
          }
          // (1a) a search replaced before any render showed it owes no "Searching…": the replacing call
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

// ---- an explicit scroll made before a zoom is drawn ---------------------------------------------------------------
const ZOOMS = [4, 0.5, 'fit-page'];
const evalIn = (P, fn, arg) => P.page.evaluate(fn, arg);
const placeNow = (P) => evalIn(P, () => window.__geo.place());

/** A page shown: its top edge 0 to 40 px below the scroll area's top, and the current page (Z1). Where the scroll range
 *  ends first, the scroll is at its end with the page's top edge in view. */
async function pageShown(P, n, label) {
  const g = await evalIn(P, (n) => ({ a: window.__geo.area(), p: window.__geo.page(n), cur: window.__viewer.getCurrentPage(), scale: window.__viewer.getZoom().scale }), n);
  if (!g.p) return [`${label}: page ${n} is not in the DOM`];
  const top = g.p.top - g.a.top;
  if (top >= -EDGE && top <= 40 + EDGE) return g.cur === n ? [] : [`${label}: page ${n} at the top (${Math.round(top)} px), but getCurrentPage() is ${g.cur}`];
  if (top > 0 && top < g.a.h && g.a.scrollTop >= g.a.max - 1) return [];
  return [`${label}: page ${n}'s top edge is ${Math.round(top)} px below the scroll area's top, 0 to 40 wanted (current page ${g.cur}, scale ${+g.scale.toFixed(3)})`];
}

/** A place (`top` in display units of page `n`) shown: inside the scroll area's visible part, and the current page. */
async function placeShown(P, n, top, label) {
  const g = await evalIn(P, (n) => ({ a: window.__geo.area(), p: window.__geo.page(n), cur: window.__viewer.getCurrentPage(), scale: window.__viewer.getZoom().scale }), n);
  if (!g.p) return [`${label}: page ${n} is not in the DOM`];
  const y = g.p.top + top * g.scale - g.a.top;
  const bad = [];
  if (y < -EDGE || y > g.a.h + EDGE) {
    bad.push(`${label}: the place (page ${n}, y ${top}) is ${Math.round(y)} px below the scroll area's top, outside 0 to ${g.a.h} (scale ${+g.scale.toFixed(3)})`);
  } else if (g.cur !== n && g.a.scrollTop < g.a.max - 1) bad.push(`${label}: the place is in view, but getCurrentPage() is ${g.cur}, not ${n}`);
  return bad;
}

/** The reading place kept (Z2): the page of `before` has the scroll area's top edge at the same fraction of its height
 *  (within 0.01). Where the scroll range ends first, the scroll is at that end with the page in view. */
async function placeKept(P, before, label) {
  const g = await evalIn(P, (n) => ({ a: window.__geo.area(), p: window.__geo.page(n), scale: window.__viewer.getZoom().scale }), before.page);
  if (!g.p) return [`${label}: page ${before.page} is not in the DOM`];
  const frac = (g.a.top - g.p.top) / g.p.h;
  if (Math.abs(frac - before.frac) < 0.01) return [];
  const short = g.p.top + before.frac * g.p.h - g.a.top; // how far the wanted top edge lies below the actual one
  const visible = g.p.bottom > g.a.top && g.p.top < g.a.bottom;
  if (visible && ((short > 1 && g.a.scrollTop >= g.a.max - 1) || (short < -1 && g.a.scrollTop <= 1))) return [];
  return [`${label}: the reading place moved: page ${before.page} at ${before.frac.toFixed(3)} of its height (scale ${+(before.scale ?? 0).toFixed(3)}), now ${frac.toFixed(3)} (scale ${+g.scale.toFixed(3)})`];
}

/** Every page's text read by an earlier search, then the search cleared and page 1 shown. */
async function warmUp(P) {
  await evalIn(P, () => window.__viewer.search('zigzag'));
  await settle(P, { hit: true });
  await evalIn(P, () => { window.__viewer.search(''); window.__viewer.goToPage(1); });
  await settle(P);
}
/** Run `first` then `second` (names of handle calls, or a click) in one task, or `second` in the next task. */
const twoCalls = (P, calls, nextTask) => evalIn(P, ([calls, nextTask]) => new Promise((resolve) => {
  const v = window.__viewer, out = {};
  const run = ([name, arg]) => {
    if (name === 'setZoom') v.setZoom(arg);
    else if (name === 'search') { out.start = v.getCurrentPage(); void v.search(arg); out.running = v.getSearchState().searching; }
    else if (name === 'next') v.searchNext();
    else if (name === 'previous') v.searchPrevious();
    else if (name === 'goTo') v.goToPage(arg);
    else if (name === 'click') document.querySelectorAll(arg[0])[arg[1]].click();
    else if (name === 'place') { const a = window.__geo.area(); out.place = window.__geo.place(); out.end = a.scrollTop >= a.max - 1; }
  };
  let i = 0;
  while (calls[i]?.[0] === 'place') run(calls[i++]); // a place is read before the first change
  run(calls[i++]);
  const rest = () => { for (const c of calls.slice(i)) run(c); resolve(out); };
  if (nextTask) setTimeout(rest, 0); else rest();
}), [calls, nextTask]);

async function scrollDuringZoom() {
  const rows = [];
  const row = (id, variant, list) => { const bad = list.map((b) => b.replace(/^: /, '')); rows.push({ id, variant, ok: !bad.length, bad }); log(`  ${bad.length ? 'fail' : 'ok  '} ${id} ${variant}${bad.length ? ': ' + bad.join('; ') : ''}`); };
  const zs = (z) => JSON.stringify(z);
  const hitEvent = async (id, variant, doc, prepare, calls, nextTask, extra = '') => {
    const P = await open('head', doc, 'all', extra);
    try {
      const m = new Model(doc);
      await prepare(P, m);
      const r = await twoCalls(P, calls, nextTask);
      for (const [name] of calls) {
        if (name === 'search') m.search(calls.find((c) => c[0] === 'search')[1], r.start - 1);
        if (name === 'next') m.step(1);
        if (name === 'previous') m.step(-1);
      }
      await settle(P, { hit: true });
      const now = await view(P);
      const bad = checkView(P, m, now, now, true, '').map((b) => b.replace(/^: /, ''));
      if (calls.some((c) => c[0] === 'search') && calls[0][0] === 'search' && !r.running) bad.push('the search was not running at setZoom (the case is not tested)');
      if (P.errors.length) bad.push(`page errors: ${P.errors.slice(0, 2).join('; ')}`);
      row(id, variant, bad);
    } finally { await P.context.close(); }
  };
  const steps = async (P, m, q, k) => {
    await evalIn(P, (q) => window.__viewer.search(q), q); m.search(q, 0);
    await settle(P, { hit: true });
    for (let i = 0; i < k; i++) { await evalIn(P, () => window.__viewer.searchNext()); m.step(1); }
    await settle(P, { hit: true });
  };
  const viewEvent = async (id, variant, doc, extra, prepare, calls, nextTask, check) => {
    const P = await open('head', doc, 'all', extra);
    try {
      if (prepare) await prepare(P);
      const r = await twoCalls(P, calls, nextTask);
      await settle(P);
      const bad = await check(P, r);
      if (P.errors.length) bad.push(`page errors: ${P.errors.slice(0, 2).join('; ')}`);
      row(id, variant, bad);
    } finally { await P.context.close(); }
  };
  const byHand = (P, n, part = 0) => evalIn(P, ([n, part]) => {
    const sc = document.querySelector('.ui-viewer-scroll'), p = document.querySelector(`.page[data-page-number="${n}"]`);
    sc.scrollTop = p.offsetTop - 8 + Math.round(p.offsetHeight * part);
  }, [n, part]);
  const zoomTo = async (P, z) => { await evalIn(P, (z) => window.__viewer.setZoom(z), z); await settle(P); };
  const waitFor = (sel, n = 1) => async (P) => { await P.page.waitForFunction(([sel, n]) => document.querySelectorAll(sel).length >= n, [sel, n], { timeout: 30000 }); };

  for (const z of ZOOMS) {
    const zoom = [['setZoom', z]];
    // E1, E2: search(q); setZoom(z) in one task, warm and cold
    await hitEvent('E1', `d50 warm, search('zigzag'); setZoom(${zs(z)})`, 'd50', (P) => warmUp(P), [['search', 'zigzag'], ...zoom], false);
    await hitEvent('E2', `d50 cold, search('zigzag'); setZoom(${zs(z)})`, 'd50', async () => {}, [['search', 'zigzag'], ...zoom], false);
    // E3 to E5: after 10 steps, setZoom(z) and a step, in one task and in the next
    for (const [id, step, next] of [['E3', 'next', false], ['E4', 'next', true], ['E5', 'previous', false], ['E5', 'previous', true]]) {
      await hitEvent(id, `d50, 10 steps of 'jinx', setZoom(${zs(z)}); ${step === 'next' ? 'searchNext' : 'searchPrevious'}() ${next ? 'next task' : 'one task'}`, 'd50', (P, m) => steps(P, m, 'jinx', 10), [...zoom, [step]], next);
    }
    // E6: setZoom(z); goToPage(40), one task and next task
    for (const next of [false, true]) {
      await viewEvent('E6', `d50, setZoom(${zs(z)}); goToPage(40) ${next ? 'next task' : 'one task'}`, 'd50', '', null, [...zoom, ['goTo', 40]], next, (P) => pageShown(P, 40, ''));
    }
    // E7 to E9: setZoom(z) and a click in the sidebar, one task
    await viewEvent('E7', `d50, setZoom(${zs(z)}) and thumbnail 40 clicked`, 'd50', '&sidebar=thumbnails', waitFor('.ui-thumb-body', 50), [...zoom, ['click', ['.ui-thumb-body', 39]]], false, (P) => pageShown(P, 40, ''));
    await viewEvent('E8', `n50, setZoom(${zs(z)}) and the bookmark to page 40 (top ${NAV.bookmark}) clicked`, 'n50', '&sidebar=bookmarks', waitFor('.ui-outline-item'), [...zoom, ['click', ['.ui-outline-item', 0]]], false, (P) => placeShown(P, NAV.page, NAV.bookmark, ''));
    await viewEvent('E9', `n50, setZoom(${zs(z)}) and the comment on page 40 (top ${NAV.comment}) clicked`, 'n50', '&sidebar=comments', waitFor('.ui-comment'), [...zoom, ['click', ['.ui-comment', 0]]], false, (P) => placeShown(P, NAV.page, NAV.comment, ''));
    // E10: setZoom(z) and the link on page 1 clicked, one task
    await viewEvent('E10', `n50, setZoom(${zs(z)}) and the link on page 1 to page 40 (top ${Math.round(NAV.link)}) clicked`, 'n50', '', waitFor('.page[data-page-number="1"] a.link'), [...zoom, ['click', ['.page[data-page-number="1"] a.link', 0]]], false, (P) => placeShown(P, NAV.page, NAV.link, ''));
    // E12: goToPage(n); setZoom(z) in one task keeps the place goToPage gave
    for (const n of [25, 50]) {
      await viewEvent('E12', `d50, goToPage(${n}); setZoom(${zs(z)}) one task`, 'd50', '', null, [['goTo', n], ['place'], ...zoom], false, (P, r) => placeKept(P, r.place, ''));
    }
    // C1: controls
    await viewEvent('C1', `d50, setZoom(${zs(z)}) from page 30, 40 % down`, 'd50', '', async (P) => { await evalIn(P, () => window.__viewer.goToPage(30)); await settle(P); await byHand(P, 30, 0.4); await settle(P); }, [['place'], ...zoom], false, (P, r) => placeKept(P, r.place, ''));
    {
      const P = await open('head', 'd50', 'all');
      try {
        const m = new Model('d50');
        await evalIn(P, () => window.__viewer.goToPage(30)); await settle(P);
        const r = await twoCalls(P, [['place'], ['search', 'kazoo'], ...zoom], false);
        m.search('kazoo', r.start - 1);
        await settle(P);
        const now = await view(P);
        const bad = [...await placeKept(P, r.place, ''), ...checkView(P, m, now, now, false, '').map((b) => b.replace(/^: /, ''))];
        row('C1', `d50, search('kazoo'); setZoom(${zs(z)}) one task, from page 30`, bad);
      } finally { await P.context.close(); }
    }
  }
  // E1 on 500 pages
  await hitEvent('E1', "d500 warm, search('zigzag'); setZoom(4)", 'd500', (P) => warmUp(P), [['search', 'zigzag'], ['setZoom', 4]], false);
  // E11: from page 30 at zoom 4: setZoom(1); goToPage(40); setZoom(0.5) in one task
  await viewEvent('E11', 'd50, from page 30 at zoom 4: setZoom(1); goToPage(40); setZoom(0.5) one task', 'd50', '', async (P) => { await zoomTo(P, 4); await evalIn(P, () => window.__viewer.goToPage(30)); await settle(P); },
    [['setZoom', 1], ['goTo', 40], ['setZoom', 0.5]], false, async (P) => {
      const s = await evalIn(P, () => window.__viewer.getZoom().scale);
      return [...(s === 0.5 ? [] : [`scale ${s}, 0.5 wanted`]), ...await pageShown(P, 40, '')];
    });
  // E13: at hit 1 of 'jinx', searchPrevious() (to the hit on page 50); setZoom(4) in one task keeps the reading place
  {
    const P = await open('head', 'd50', 'all');
    try {
      const m = new Model('d50');
      await evalIn(P, () => window.__viewer.search('jinx')); m.search('jinx', 0);
      await settle(P, { hit: true });
      const r = await twoCalls(P, [['previous'], ['place'], ['setZoom', 4]], false);
      m.step(-1);
      await settle(P, { hit: true });
      const now = await view(P);
      const bad = [...await placeKept(P, r.place, ''), ...checkView(P, m, now, now, false, '').map((b) => b.replace(/^: /, ''))];
      if (r.place.page !== 50) bad.push(`the hit's page was not at the reading line (page ${r.place.page}; the case is not tested)`);
      row('E13', "d50, at hit 1 of 'jinx': searchPrevious(); setZoom(4) one task", bad);
    } finally { await P.context.close(); }
  }
  // E14: a Ctrl+wheel step that changes no zoom, then by hand to page 30, then Zoom out: the hand place is kept
  for (const kind of ['up at 400 %', 'sideways at fit width']) {
    const P = await open('head', 'd50', 'all');
    try {
      if (kind === 'up at 400 %') await zoomTo(P, 4);
      const z0 = await evalIn(P, () => ({ zoom: window.__viewer.getZoom(), calls: window.__rec.zoom.length }));
      const b = await P.page.locator('.ui-viewer-scroll').boundingBox();
      await P.page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
      await P.page.keyboard.down('Control');
      if (kind === 'up at 400 %') await P.page.mouse.wheel(0, -100); else await P.page.mouse.wheel(120, 0);
      await P.page.keyboard.up('Control');
      await settle(P);
      const z1 = await evalIn(P, () => ({ zoom: window.__viewer.getZoom(), calls: window.__rec.zoom.length }));
      const bad = [];
      if (JSON.stringify(z1.zoom) !== JSON.stringify(z0.zoom) || z1.calls !== z0.calls) bad.push(`the step changed the zoom: ${JSON.stringify(z0.zoom)} to ${JSON.stringify(z1.zoom)}, ${z1.calls - z0.calls} onZoomChange call(s)`);
      await byHand(P, 30, 0.25); await settle(P);
      const before = await placeNow(P);
      await P.page.click(`.ui-group button[aria-label="${L.zoomOut}"]`);
      await settle(P);
      bad.push(...await placeKept(P, before, ''));
      if (P.errors.length) bad.push(`page errors: ${P.errors.slice(0, 2).join('; ')}`);
      row('E14', `d50, Ctrl+wheel ${kind}, by hand to page 30, Zoom out`, bad);
    } finally { await P.context.close(); }
  }
  // E15: 3 pages at zoom 1, the hit at the right edge of page 2: search('zephyr'); setZoom(4) warm in one task, and
  // setZoom(4); searchNext() in one task
  const atOne = async (P) => { await zoomTo(P, 1); };
  await hitEvent('E15', "d3 at zoom 1, warm, search('zephyr'); setZoom(4)", 'd3', async (P) => { await atOne(P); await warmUp(P); }, [['search', 'zephyr'], ['setZoom', 4]], false);
  await hitEvent('E15', "d3 at zoom 1, search('zephyr') done, setZoom(4); searchNext()", 'd3', async (P, m) => { await atOne(P); await evalIn(P, () => window.__viewer.search('zephyr')); m.search('zephyr', 0); await settle(P, { hit: true }); }, [['setZoom', 4], ['next']], false);
  // C1: two zooms before the draw; a hand scroll after an explicit scroll with no zoom pending
  await viewEvent('C1', 'd50, setZoom(2); setZoom(4) one task, from page 30', 'd50', '', async (P) => { await evalIn(P, () => window.__viewer.goToPage(30)); await settle(P); }, [['place'], ['setZoom', 2], ['setZoom', 4]], false, (P, r) => placeKept(P, r.place, ''));
  {
    const P = await open('head', 'd50', 'all');
    try {
      await evalIn(P, () => window.__viewer.goToPage(40)); await settle(P);
      await byHand(P, 10); await settle(P);
      const before = await placeNow(P);
      await zoomTo(P, 2);
      row('C1', 'd50, goToPage(40), by hand to page 10, setZoom(2)', await placeKept(P, before, ''));
    } finally { await P.context.close(); }
  }
  return rows;
}

// ---- a scroll target set before a resize zoom is drawn ------------------------------------------------------------
// A fit mode follows the viewer's width: the zoom changes one frame after the width does. A scroll target set in the
// same task as the width change (before that zoom is drawn) must be in view once it is drawn.
const RESIZE_ROUNDS = Number(option('--resize-rounds', 1));
const RESIZE_ON = option('--resize-on', 'head');
const RESIZE_PICK = option('--resize-cases', '') ? option('--resize-cases').split('|') : null;
const pickCase = (id) => !RESIZE_PICK || RESIZE_PICK.some((t) => id.includes(t));
const SIDEBAR_BUTTON = `.ui-topbar button[aria-label="${L.sidebar}"]`;
/** The width changes at each zoom: the container's width at the start, the sidebar open at the start, and the change.
 *  At fit-page the widths are chosen so that the width limits the zoom (portrait pages need less than 482 px of scroll
 *  area); `side` is added to a host width when the sidebar (200 px) stays open during the case. */
const widthChanges = (zoom) => {
  const fw = zoom === 'fit-width';
  return [
    { name: 'sidebar closed', width: fw ? 1000 : 600, open: true, button: true },
    { name: 'sidebar opened', width: fw ? 1000 : 600, open: false, button: true },
    { name: 'host wider', width: fw ? 820 : 420, to: fw ? 1000 : 470, open: null, side: 200 },
    { name: 'host narrower', width: fw ? 1000 : 470, to: fw ? 820 : 420, open: null, side: 200 },
  ];
};
/** The targets: what is called, on which document, which sidebar view it needs, and what must be in view. */
const RESIZE_TARGETS = [
  { name: 'goToPage(40)', doc: 'd50', view: 'thumbnails', call: ['goTo', 40], want: { page: 40 } },
  { name: 'goToPage(50)', doc: 'd50', view: 'thumbnails', call: ['goTo', 50], want: { page: 50 } },
  { name: "search('zigzag'), the hit on page 50", doc: 'd50', view: 'thumbnails', warm: true, call: ['search', 'zigzag'], want: { hit: true } },
  { name: "searchNext() to hit 12 of 'jinx'", doc: 'd50', view: 'thumbnails', query: 'jinx', steps: 10, call: ['next'], want: { hit: true } },
  { name: "searchPrevious() to hit 12 of 'jinx'", doc: 'd50', view: 'thumbnails', query: 'jinx', steps: 12, call: ['previous'], want: { hit: true } },
  { name: 'thumbnail 40', doc: 'd50', view: 'thumbnails', click: ['.ui-sidebar .ui-thumb-body', 39], want: { page: 40 } },
  { name: 'thumbnail 50', doc: 'd50', view: 'thumbnails', click: ['.ui-sidebar .ui-thumb-body', 49], want: { page: 50 } },
  { name: `the bookmark to page 40 (top ${NAV.bookmark})`, doc: 'n50', view: 'bookmarks', click: ['.ui-sidebar .ui-outline-item', 0], want: { page: 40, top: NAV.bookmark } },
  { name: `the bookmark to page 50 (top ${Math.round(END.bookmark)})`, doc: 'e50', view: 'bookmarks', click: ['.ui-sidebar .ui-outline-item', 0], want: { page: 50, top: END.bookmark } },
];
/** The extra cases: a comment and a link, page 50, fit-width, host wider. */
const RESIZE_EXTRA = [
  { name: `the comment on page 50 (top ${Math.round(END.comment)})`, doc: 'e50', view: 'comments', click: ['.ui-sidebar .ui-comment', 0], want: { page: 50, top: END.comment } },
  { name: `the link on page 1 to page 50 (top ${Math.round(END.link)})`, doc: 'e50', view: 'comments', click: ['.page[data-page-number="1"] a.link', 0], want: { page: 50, top: END.link } },
];

/** The page or place of `want` in view, vertically (as pageShown and placeShown) and horizontally (the page's left
 *  edge inside the scroll area); a hit wholly inside it, both ways. */
async function targetShown(P, want, label) {
  if (want.hit) {
    const now = await view(P);
    if (!now.on.length) return [`${label}: no current highlight`];
    return now.on.filter((o) => o.left < now.vis.left - EDGE || o.right > now.vis.right + EDGE || o.top < now.vis.top - EDGE || o.bottom > now.vis.bottom + EDGE)
      .map((o) => `${label}: the current hit ${JSON.stringify([o.left, o.top, o.right, o.bottom].map(Math.round))} is outside the scroll area ${JSON.stringify(Object.values(now.vis).map(Math.round))}`);
  }
  const bad = want.top === undefined ? await pageShown(P, want.page, label) : await placeShown(P, want.page, want.top, label);
  const x = await evalIn(P, (n) => { const a = window.__geo.area(), p = document.querySelector(`.page[data-page-number="${n}"]`)?.getBoundingClientRect(); return p ? { left: p.left - a.left, w: a.right - a.left } : null; }, want.page);
  if (x && (x.left < -EDGE || x.left >= x.w)) bad.push(`${label}: page ${want.page}'s left edge is ${Math.round(x.left)} px from the scroll area's left, outside 0 to ${Math.round(x.w)}`);
  return bad;
}
/** The zoom reports since `from` (R4): at least one (the width change must change the zoom, or the case is not tested),
 *  none repeating the one before, and the last equal to getZoom(). */
async function zoomReports(P, from, label) {
  const z = await evalIn(P, (from) => ({ calls: window.__rec.zoom.slice(from), prev: window.__rec.zoom[from - 1] ?? null, now: window.__viewer.getZoom() }), from);
  const bad = [];
  if (!z.calls.length) bad.push(`${label}: the zoom did not change (the case is not tested)`);
  let prev = z.prev;
  for (const c of z.calls) { if (prev && c[0] === prev[0] && c[1] === prev[1]) bad.push(`${label}: an onZoomChange call without a change ${JSON.stringify(c)}`); prev = c; }
  const last = z.calls[z.calls.length - 1];
  if (last && (last[0] !== z.now.zoom || last[1] !== z.now.scale)) bad.push(`${label}: getZoom ${JSON.stringify(z.now)}, last onZoomChange ${JSON.stringify(last)}`);
  return bad;
}
/** Settled, and no zoom report for 600 ms (at most 10 s). */
async function zoomQuiet(P) {
  await settle(P);
  let n = -1;
  for (let i = 0; i < 20; i++) {
    const m = await evalIn(P, () => window.__rec.zoom.length);
    if (m === n) break;
    n = m;
    await P.page.waitForTimeout(600);
  }
}
const scrollTo = (P, y) => evalIn(P, (y) => { document.querySelector('.ui-viewer-scroll').scrollTop = y; }, y);
const handScroll = async (P, y) => { await scrollTo(P, y); await P.page.waitForTimeout(150); };

/** The sidebar opened with a bookmark as the target: the Bookmarks pane reads the outline anew each time it is shown,
 *  so its items are drawn only after the zoom is reported, and no click can come before it. The bookmark is clicked as
 *  soon as it is drawn, and the place must be in view. */
const late = (src, t) => src.button && !src.open && t.view === 'bookmarks';
/** One case: open at `zoom` and the start width, prepare the target, then in one task the width change and the target
 *  (for the sidebar opening, the sidebar's part is clicked as soon as it is drawn, before the zoom is reported; for the
 *  sidebar closing, a click in it comes just before the button, while it is still there). `steps`: the width change in
 *  that many steps, 25 ms apart. */
async function resizeCase(build, zoom, src, t, steps = 1) {
  const open0 = src.open === null || src.open ? t.view : false; // the host's width changes with the sidebar open, as measured
  const preClose = src.button && !src.open && t.click; // the sidebar must have the view: open on it, then close it
  if (src.side && zoom === 'fit-page') src = { ...src, width: src.width + src.side, to: src.to + src.side };
  const P = await open(build, t.doc, 'all', `&width=${src.width}${open0 || preClose ? `&sidebar=${t.view}` : ''}`);
  try {
    await settle(P);
    await evalIn(P, (z) => window.__viewer.setZoom(z), zoom);
    await zoomQuiet(P);
    if (preClose) { await P.page.click(SIDEBAR_BUTTON); await zoomQuiet(P); }
    if (t.warm) await warmUp(P);
    if (t.query) { await evalIn(P, (q) => window.__viewer.search(q), t.query); await settle(P, { hit: true }); for (let i = 0; i < t.steps; i++) await evalIn(P, () => window.__viewer.searchNext()); await settle(P, { hit: true }); }
    if (t.click && !preClose) await P.page.waitForFunction(([sel, i]) => document.querySelectorAll(sel).length > i, t.click, { timeout: 30000 });
    const from = await evalIn(P, () => window.__rec.zoom.length);
    const r = await evalIn(P, ([src, t, steps, button]) => new Promise((resolve) => {
      const v = window.__viewer, z0 = window.__rec.zoom.length, out = { early: true };
      const target = () => {
        if (t.click) document.querySelectorAll(t.click[0])[t.click[1]].click();
        else if (t.call[0] === 'goTo') v.goToPage(t.call[1]);
        else if (t.call[0] === 'search') void v.search(t.call[1]);
        else if (t.call[0] === 'previous') v.searchPrevious();
        else v.searchNext();
      };
      const widths = (to, from) => Array.from({ length: steps }, (_, i) => Math.round(from + ((to - from) * (i + 1)) / steps));
      if (src.button && !src.open && t.click) {
        const mo = new MutationObserver(() => {
          const el = document.querySelectorAll(t.click[0])[t.click[1]];
          if (!el) return;
          mo.disconnect(); out.early = window.__rec.zoom.length === z0; el.click(); resolve(out);
        });
        mo.observe(document.body, { childList: true, subtree: true });
        document.querySelector(button).click();
        return;
      }
      if (src.button) {
        if (t.click && src.open && t.click[0].startsWith('.ui-sidebar')) { target(); document.querySelector(button).click(); }
        else { document.querySelector(button).click(); target(); }
        resolve(out);
        return;
      }
      const ws = widths(src.to, src.width);
      if (src.targetFirst) target();
      window.__width(ws[0]);
      if (!src.targetFirst) target();
      ws.slice(1).forEach((w, i) => setTimeout(() => window.__width(w), 25 * (i + 1)));
      setTimeout(() => resolve(out), 25 * steps);
    }), [src, t, steps, SIDEBAR_BUTTON]);
    await settle(P, { hit: !!t.want.hit });
    await zoomQuiet(P);
    const bad = [...await targetShown(P, t.want, ''), ...await zoomReports(P, from, '')];
    if (!r.early && !late(src, t)) bad.push('the zoom was reported before the click (the case is not tested)');
    if (P.errors.length) bad.push(`page errors: ${P.errors.slice(0, 2).join('; ')}`);
    return bad.map((b) => b.replace(/^: /, ''));
  } finally { await P.context.close(); }
}

/** The reading place kept: a width change with no explicit scroll since the last one, or after a user scroll or a
 *  document change following an explicit scroll (after a setZoom that changes nothing, the explicit scroll's target
 *  is kept instead, and judged). The explicit scrolls are ones whose target the reading
 *  place would not show (a hit or a place low on the last page, at the end of the scroll range), so that showing the
 *  old target instead of the reading place fails. Fit-width, the sidebar open, the host's container 820 px, then 1000
 *  (in one step, and in 8 steps over 200 ms). */
async function readingPlaceCases(build) {
  const rows = [];
  const widen = async (P, steps) => {
    await evalIn(P, (steps) => { const ws = Array.from({ length: steps }, (_, i) => Math.round(820 + (180 * (i + 1)) / steps)); window.__width(ws[0]); ws.slice(1).forEach((w, i) => setTimeout(() => window.__width(w), 25 * (i + 1))); }, steps);
    await P.page.waitForTimeout(25 * steps);
    await zoomQuiet(P);
  };
  // want: the jump's target instead of the reading place (a zoom call that changed nothing keeps it)
  const run = async (id, doc, view, prepare, steps, want) => {
    if (!pickCase(`reading place: ${id}`)) return;
    const P = await open(build, doc, 'all', `&width=820&sidebar=${view}`);
    try {
      await settle(P);
      await evalIn(P, () => window.__viewer.setZoom('fit-width'));
      await zoomQuiet(P);
      await prepare(P);
      await zoomQuiet(P);
      const place = await evalIn(P, () => window.__geo.place());
      const from = await evalIn(P, () => window.__rec.zoom.length);
      await widen(P, steps);
      const bad = [...(want ? await targetShown(P, want, '') : await placeKept(P, place, '')), ...await zoomReports(P, from, '')].map((b) => b.replace(/^: /, ''));
      if (P.errors.length) bad.push(`page errors: ${P.errors.slice(0, 2).join('; ')}`);
      rows.push({ id, ok: !bad.length, bad, target: !!want });
    } finally { await P.context.close(); }
  };
  const zigzag = async (P) => { await warmUp(P); await evalIn(P, () => window.__viewer.search('zigzag')); await settle(P, { hit: true }); };
  const bookmark = async (P) => { await P.page.waitForSelector('.ui-sidebar .ui-outline-item'); await P.page.click('.ui-sidebar .ui-outline-item'); await settle(P); };
  const away = async (P) => { const y = await evalIn(P, () => document.querySelector('.ui-viewer-scroll').scrollTop); await handScroll(P, y - 300); await handScroll(P, y); };
  for (const steps of [1, 8]) {
    const sx = steps > 1 ? ', width in 8 steps' : '';
    await run(`no explicit scroll: by hand to page 30, 40 % down${sx}`, 'd50', 'thumbnails', async (P) => {
      await handScroll(P, await evalIn(P, () => { const p = document.querySelector('.page[data-page-number="30"]'); return p.offsetTop - 8 + Math.round(p.offsetHeight * 0.4); }));
    }, steps);
    await run(`search('zigzag') to the hit on page 50, then by hand up 300 px and back${sx}`, 'd50', 'thumbnails', async (P) => { await zigzag(P); await away(P); }, steps);
    await run(`the bookmark to page 50 (top ${Math.round(END.bookmark)}), then by hand up 300 px and back${sx}`, 'e50', 'bookmarks', async (P) => { await bookmark(P); await away(P); }, steps);
  }
  await run("search('zigzag') to the hit on page 50, then setZoom('fit-width') (no change)", 'd50', 'thumbnails', async (P) => {
    await zigzag(P);
    await evalIn(P, () => window.__viewer.setZoom('fit-width'));
  }, 1, { hit: true });
  await run(`the bookmark to page 50 (top ${Math.round(END.bookmark)}) on e50, then another document (n50) opened`, 'e50', 'bookmarks', async (P) => {
    await bookmark(P);
    await evalIn(P, () => window.__open('n50')); await loaded(P, 2); await settle(P);
  }, 1);
  // A document change that leaves the scroll at 0: both documents fit in the scroll area, so no scroll event comes
  // between them. goToPage(2) on s2, then s1 (one page) opened; a width change, then setZoom(4) (s1 no longer fits),
  // goToPage(1), a scroll by hand, setZoom(3): every zoom keeps the reading place, reported once per change.
  const id = 'goToPage(2) on a 2-page document that fits, then a 1-page one (the scroll at 0 throughout); wider, setZoom(4), goToPage(1), by hand down 300 px, setZoom(3)';
  if (pickCase(`reading place: ${id}`)) {
    const P = await open(build, 's2', 'all', '&width=820&sidebar=thumbnails');
    const bad = [];
    try {
      await settle(P);
      await evalIn(P, () => window.__viewer.setZoom('fit-width'));
      await zoomQuiet(P);
      const fits = () => evalIn(P, () => { const e = document.querySelector('.ui-viewer-scroll'); return { top: e.scrollTop, fits: e.scrollHeight <= e.clientHeight }; });
      await evalIn(P, () => window.__viewer.goToPage(2));
      await settle(P);
      const a = await fits();
      await evalIn(P, () => window.__open('s1')); await loaded(P, 2); await settle(P);
      const b = await fits();
      if (!a.fits || a.top !== 0 || !b.fits || b.top !== 0) bad.push(`the scroll is not at 0 with both documents fitting (s2 ${JSON.stringify(a)}, s1 ${JSON.stringify(b)}): the case is not tested`);
      const step = async (label, act) => {
        const place = await evalIn(P, () => window.__geo.place());
        const from = await evalIn(P, () => window.__rec.zoom.length);
        await act();
        await zoomQuiet(P);
        bad.push(...[...await placeKept(P, place, ''), ...await zoomReports(P, from, '')].map((x) => `${label}: ${x.replace(/^: /, '')}`));
      };
      await step('wider', () => widen(P, 1));
      await step('setZoom(4)', () => evalIn(P, () => window.__viewer.setZoom(4)));
      await evalIn(P, () => window.__viewer.goToPage(1)); await settle(P);
      await handScroll(P, 300);
      await step('setZoom(3)', () => evalIn(P, () => window.__viewer.setZoom(3)));
      if (P.errors.length) bad.push(`page errors: ${P.errors.slice(0, 2).join('; ')}`);
    } finally { await P.context.close(); }
    rows.push({ id, ok: !bad.length, bad });
  }
  return rows;
}

async function scrollDuringResize(build) {
  const rows = [];
  const row = (id, bad) => { rows.push({ id, ok: !bad.length, bad }); log(`  ${bad.length ? 'fail' : 'ok  '} ${id}${bad.length ? ': ' + bad.join('; ') : ''}`); };
  const one = async (id, f) => { if (pickCase(id)) row(id, await f()); };
  for (let round = 1; round <= RESIZE_ROUNDS; round++) {
    log(`scroll during resize, round ${round} of ${RESIZE_ROUNDS} (${build}):`);
    for (const zoom of ['fit-width', 'fit-page']) {
      for (const src of widthChanges(zoom)) {
        for (const t of RESIZE_TARGETS) await one(`${zoom}, ${src.name} + ${t.name}${late(src, t) ? ' (after the zoom: the outline loads asynchronously)' : ''}`, () => resizeCase(build, zoom, src, t));
      }
    }
    const wider = widthChanges('fit-width')[2];
    for (const t of RESIZE_EXTRA) await one(`fit-width, ${wider.name} + ${t.name}`, () => resizeCase(build, 'fit-width', wider, t));
    // below the smallest zoom the page is wider than the scroll area: the hit's horizontal extent must be kept too
    // (the target before the width change: shown at the old zoom, where the page fits; and after it)
    const edge = { name: "searchNext() to the hit at the right edge of d3 ('zephyr')", doc: 'd3', view: 'thumbnails', query: 'zephyr', steps: 0, call: ['next'], want: { hit: true } };
    for (const targetFirst of [true, false]) {
      const tiny = { name: `host narrower, from 400 to 120 px (below the smallest zoom), the target ${targetFirst ? 'before' : 'after'} the width`, width: 400, to: 120, open: false, targetFirst };
      await one(`fit-width, ${tiny.name} + ${edge.name}`, () => resizeCase(build, 'fit-width', tiny, edge));
    }
    // the width in 8 steps over about 200 ms, both ways
    for (const src of widthChanges('fit-width').slice(2)) {
      for (const t of RESIZE_TARGETS.slice(0, 3)) await one(`fit-width, ${src.name} in 8 steps + ${t.name}`, () => resizeCase(build, 'fit-width', src, t, 8));
    }
    for (const x of await readingPlaceCases(build)) row(`${x.target ? 'target kept' : 'reading place'}: ${x.id}`, x.bad);
  }
  return rows;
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

// ---- a zoom after a jump near the end of the document -------------------------------------------------------------
// A jump (goToPage, a search step, a thumbnail or bookmark click) to a target near the end of the document can stop at
// the end of the scroll range. A zoom made before the user scrolls (setZoom, Zoom in and out, Ctrl/Cmd + and -,
// Ctrl/Cmd + wheel) must leave that target in view, also after a zoom out and back in. A scroll by the user in between
// keeps the reading place, and so does a zoom after a jump that did not stop at the end (the place kept as a fraction of
// the page, as for any zoom).
const JUMP_ROUNDS = Number(option('--jump-rounds', 1));
const JUMP_ON = option('--jump-on', 'head');
// on a released build, the rows with zooms in one task are run on 0.5.0 and later (their lists are measured there), the
// others on 0.4.2
const OLD_ROWS = JUMP_ON !== 'base' || baseVersion === '0.4.2', TASK_ROWS = JUMP_ON !== 'base' || baseVersion !== '0.4.2';
const JUMP_PICK = option('--jump-cases', '') ? option('--jump-cases').split('|') : null;
const pickJump = (id) => !JUMP_PICK || JUMP_PICK.some((t) => id.includes(t));
const JUMPS = [
  { id: 'goToPage(50)', doc: 'd50', extra: '', want: { page: 50 }, act: ['goTo', 50] },
  { id: 'thumbnail 50', doc: 'd50', extra: '&sidebar=thumbnails', want: { page: 50 }, act: ['click', '.ui-thumb-body', 49], ready: (P) => P.page.waitForFunction(() => document.querySelectorAll('.ui-thumb-body').length >= 50, null, { timeout: 30000 }) },
  { id: `the bookmark to page 50 (top ${Math.round(END.bookmark)})`, doc: 'e50', extra: '&sidebar=bookmarks', want: { page: 50, top: END.bookmark }, act: ['click', '.ui-outline-item', 0], ready: (P) => P.page.waitForSelector('.ui-outline-item', { timeout: 30000 }), low: true },
  { id: "the 'jinx' hit on page 50 (searchPrevious from hit 1)", doc: 'd50', extra: '', want: { hit: true }, act: ['previous'], ready: async (P) => { await evalIn(P, () => window.__viewer.search('jinx')); await settle(P, { hit: true }); } },
  { id: "the 'zigzag' hit on page 50 (search)", doc: 'd50', extra: '', want: { hit: true }, act: ['search', 'zigzag'], low: true },
];
const KEY_IN = 'Control+=', KEY_OUT = 'Control+-';
const times = (n, s) => Array(n).fill(s);
// [id, start zoom, steps, first step in the jump's task, must fail on 0.4.2: (jump) => boolean]. A step: ['set', z],
// ['key', k], ['button', label], ['wheel', deltaY]. Measured on 0.4.2 (1280 x 900): `low` jumps stop at the end at
// fit-width already; the others only at fit-page and below.
const all = () => true, low = (j) => !!j.low, notJinx = (j) => !j.act[0].startsWith('prev'), never = () => false;
const ZOOM_PATHS = [
  ['setZoom(4) in the same task, from fit-page', 'fit-page', [['set', 4]], true, all],
  ['setZoom(2) in the same task, from 0.5', 0.5, [['set', 2]], true, all],
  ["setZoom('fit-width') in the same task, from fit-page", 'fit-page', [['set', 'fit-width']], true, low],
  ['setZoom(4) in the same task, from fit-width', 'fit-width', [['set', 4]], true, low],
  ['setZoom(4) in a later task, from fit-page', 'fit-page', [['set', 4]], false, all],
  ['Zoom in once, from 0.33', 0.33, [['button', L.zoomIn]], false, notJinx],
  ['Ctrl+= once, from 0.33', 0.33, [['key', KEY_IN]], false, notJinx],
  ['Ctrl+= three times, from fit-page', 'fit-page', times(3, ['key', KEY_IN]), false, low],
  ['Zoom out once, then Zoom in three times, from fit-width', 'fit-width', [['button', L.zoomOut], ...times(3, ['button', L.zoomIn])], false, low],
  ['Ctrl+- once, then Ctrl+= three times, from fit-width', 'fit-width', [['key', KEY_OUT], ...times(3, ['key', KEY_IN])], false, low],
  ['Ctrl+wheel up once, from fit-page', 'fit-page', [['wheel', -100]], false, low],
  ['Ctrl+wheel up three times, from fit-page', 'fit-page', times(3, ['wheel', -100]), false, low],
  // round trips through the end of the range
  ...[[0.5, 1], [0.5, 2], [0.5, 4], [0.33, 1], [0.33, 2], [0.33, 4]].map(([a, b]) => [`setZoom(${a}), then setZoom(${b}), from fit-width`, 'fit-width', [['set', a], ['set', b]], false, (j) => !(a === 0.5 && b === 1 && !notJinx(j))]),
  ['Ctrl+- six times, then Ctrl+= six times, from fit-width', 'fit-width', [...times(6, ['key', KEY_OUT]), ...times(6, ['key', KEY_IN])], false, all],
  ['Zoom out six times, then Zoom in eight times, from fit-width', 'fit-width', [...times(6, ['button', L.zoomOut]), ...times(8, ['button', L.zoomIn])], false, all],
  ['Ctrl+wheel down four times, then up six times, from fit-width', 'fit-width', [...times(4, ['wheel', 100]), ...times(6, ['wheel', -100])], false, all],
  // a zoom call that changes nothing (a host re-applying the zoom shown) between the jump and the zooms: the target is
  // kept. These two rows also run on the released 0.5.0 and 0.5.1, where they fail (they lose the target)
  ["setZoom('fit-width') (no change), then setZoom(0.5), then setZoom(4), from fit-width", 'fit-width', [['set', 'fit-width'], ['set', 0.5], ['set', 4]], false, all],
  ['setZoom(0.5) (no change), then setZoom(4), from 0.5', 0.5, [['set', 0.5], ['set', 4]], false, all],
  // zooms that cannot fail on 0.4.2 (regression rows)
  ['setZoom(0.5) in the same task, from fit-width (zoom down)', 'fit-width', [['set', 0.5]], true, never],
  ['Ctrl+= once, from fit-page (a small step)', 'fit-page', [['key', KEY_IN]], false, never],
  ['Ctrl+- once, from fit-width (zoom down)', 'fit-width', [['key', KEY_OUT]], false, never],
  ['Ctrl+wheel down once, from fit-width (zoom down)', 'fit-width', [['wheel', 100]], false, never],
];
const NO_CHANGE = '(no change), then setZoom(';
// Several zooms in one task right after the jump, then zooms later. The viewer reports the zoom changes of one task once,
// with the last factor, so these rows have two checks, each with its own message: the target (or the reading place) as
// for the rows above, and the count of onZoomChange calls, which may be lower than the released 0.5.0's count for the
// row, never higher (TASK_COUNT_050, measured there). On a released build the target decides whether a row fails, and
// the count must equal the table's.
// [key, id, start zoom, steps, the steps made in the jump's task, must fail on 0.5.0 and 0.5.1: (jump) => boolean]. A
// step in the jump's task: ['set', z], ['dwheel', deltaY] (a Ctrl+wheel event dispatched in the task), ['up', px] (a
// scroll up by the user, before the zooms).
const pageJump = (j) => j.id === JUMPS[0].id || j.id === JUMPS[1].id;
const TASK_PATHS = [
  ['i', 'setZoom(0.5); setZoom(0.33) in one task, then setZoom(4), from fit-width', 'fit-width', [['set', 0.5], ['set', 0.33], ['set', 4]], 2, all],
  ['ii', 'setZoom(2); setZoom(1) in one task, then setZoom(4), from fit-page', 'fit-page', [['set', 2], ['set', 1], ['set', 4]], 2, (j) => !pageJump(j)],
  ['iii', 'setZoom(0.5); setZoom(2); setZoom(0.33) in one task, then setZoom(4), from fit-width', 'fit-width', [['set', 0.5], ['set', 2], ['set', 0.33], ['set', 4]], 3, all],
  ['iv', 'two Ctrl+wheel up events in one task, then Ctrl+wheel up three times, from fit-width', 'fit-width', [['dwheel', -100], ['dwheel', -100], ...times(3, ['wheel', -100])], 2, (j) => !pageJump(j)],
  ['vi', 'the user scrolls up 4000 px, then setZoom(0.5); setZoom(0.33) in one task, then setZoom(4), from fit-width', 'fit-width', [['up', 4000], ['set', 0.5], ['set', 0.33], ['set', 4]], 3, never],
  // (vi-w), (vi-n), (vi-wn): a scroll by the user, then the zooms by two Ctrl+wheel events (one zoom step: both start from
  // the zoom drawn), by a no-change call and a zoom, or by a no-change call and two wheel events
  ['viw', 'the user scrolls up 4000 px, then two Ctrl+wheel down events in one task, then setZoom(4), from fit-width', 'fit-width', [['up', 4000], ['dwheel', 100], ['dwheel', 100], ['set', 4]], 3, never],
  ['vin', "the user scrolls up 4000 px, then setZoom('fit-width') (no change); setZoom(0.5) in one task, then setZoom(4), from fit-width", 'fit-width', [['up', 4000], ['set', 'fit-width'], ['set', 0.5], ['set', 4]], 3, never],
  ['viwn', "the user scrolls up 4000 px, then setZoom('fit-width') (no change) and two Ctrl+wheel down events in one task, then setZoom(4), from fit-width", 'fit-width', [['up', 4000], ['set', 'fit-width'], ['dwheel', 100], ['dwheel', 100], ['set', 4]], 4, never],
  // (vi-e): a short scroll, so that the zooms in the task end at the end of the range, where a target the user scrolled
  // away from would be shown if it were kept; judged by the place after that task
  ['vie', 'the user scrolls up 200 px, then setZoom(0.5); setZoom(0.33) in one task (ending at the end), then setZoom(4), from fit-width', 'fit-width', [['up', 200], ['set', 0.5], ['set', 0.33], ['set', 4]], 3, never],
];
// onZoomChange calls on the released 0.5.0 for each path, the same for every jump ((v): since before the sidebar is
// toggled; (vii): goToPage(25); setZoom(0.5); setZoom(4) in one task)
const TASK_COUNT_050 = { i: 2, ii: 2, iii: 2, iv: 4, v: 2, vi: 2, vie: 2, viw: 2, vin: 2, viwn: 2, vii: 1, ix: 1 };
// the rows marked as failing on each of these released builds, in one round of all the jumps
const MUST_FAIL_COUNT = { '0.5.0': 33, '0.5.1': 33 };
// the rows judged by the reading place (their message says "place:")
const PLACE_ROWS = ['vi', 'vie', 'viw', 'vin', 'viwn', 'vii'];
// Two rows that still lose the hit. After the zooms in the jump's task have brought the hit into view away from the end
// of the range, the next zoom keeps the reading place, which restores the hit's height in the view but not its place
// across, so at zoom 4 the hit is out of view sideways. On the build under test each row must show exactly that, read
// against the view's size at run time: the hit wholly inside the view's height, wholly outside it across (its left edge
// at or beyond the view's width), and no horizontal scroll. The figures are logged, not compared. A row that shows the
// hit, or fails otherwise, fails the check, so the entry is removed when the case is fixed.
const KNOWN_TASK_ROWS = new Set([`${JUMPS[3].id}, ${TASK_PATHS[1][1]}`, `${JUMPS[3].id}, ${TASK_PATHS[3][1]}`]);
/** The problems of a named row: none when the hit is inside the view's height, outside it across, with scrollLeft 0. */
async function knownRowShown(P) {
  const g = await evalIn(P, () => { const a = window.__geo.area(), s = document.querySelector('.ui-viewer-scroll'), e = document.querySelector('.search-hit.on'); if (!e) return null; const b = e.getBoundingClientRect(); return { top: b.top - a.top, bottom: b.bottom - a.top, left: b.left - a.left, right: b.right - a.left, h: a.h, w: a.right - a.left, scrollLeft: s.scrollLeft }; });
  log(`      named row: ${JSON.stringify(g)}`);
  if (!g) return ['named: no current hit is drawn'];
  return [
    ...(g.top >= 0 && g.bottom <= g.h ? [] : [`named: the hit is not wholly inside the view's height (${Math.round(g.top)}..${Math.round(g.bottom)} of ${g.h})`]),
    ...(g.left >= g.w ? [] : [`named: the hit is not wholly outside the view across (left ${Math.round(g.left)}, width ${g.w})`]),
    ...(g.scrollLeft === 0 ? [] : [`named: scrollLeft is ${g.scrollLeft}, not 0`]),
  ];
}
/** The count check of a row with zooms in one task: at most the released build's count, none repeating, the last one
 *  equal to getZoom(); on a released build exactly the table's count. */
async function taskCount(P, from, key, build) {
  const bound = TASK_COUNT_050[key], z = await evalIn(P, (from) => window.__rec.zoom.slice(from), from);
  const bad = bound === undefined ? [`count: ${z.length} onZoomChange call(s), no count measured on 0.5.0`]
    : build === 'base' ? (z.length === bound ? [] : [`count: ${z.length} onZoomChange call(s), the table has ${bound}`])
    : z.length > bound ? [`count: ${z.length} onZoomChange call(s), 0.5.0 made ${bound}`] : [];
  return { n: z.length, bound, bad: [...bad, ...(await zoomReports(P, from, '')).map((b) => `count: ${b.replace(/^: /, '')}`)] };
}
/** The jump's target in view: a page by Z1's rule, a place inside the area, a hit wholly inside the area. */
async function jumpTargetShown(P, j) {
  if (j.want.hit) {
    const h = await evalIn(P, () => { const a = window.__geo.area(), e = document.querySelector('.search-hit.on'); if (!e) return null; const b = e.getBoundingClientRect(); return { top: b.top - a.top, bottom: b.bottom - a.top, left: b.left - a.left, right: b.right - a.left, h: a.h, w: a.right - a.left }; });
    if (!h) return ['no current hit is drawn (its page is out of view)'];
    return h.top >= -EDGE && h.bottom <= h.h + EDGE && h.left >= -EDGE && h.right <= h.w + EDGE ? [] : [`the hit is at ${Math.round(h.top)}..${Math.round(h.bottom)} px of ${h.h}, ${Math.round(h.left)}..${Math.round(h.right)} px of ${h.w} across`];
  }
  return j.want.top !== undefined ? placeShown(P, j.want.page, j.want.top, '') : pageShown(P, j.want.page, '');
}
/** One zoom step, made as a user or a host makes it; settled after. */
async function zoomStepBy(P, [how, arg]) {
  if (how === 'set') await evalIn(P, (z) => window.__viewer.setZoom(z), arg);
  else if (how === 'button') await P.page.click(`.ui-group button[aria-label="${arg}"]`);
  else if (how === 'key') { await P.page.locator('.ui-viewer-scroll').focus(); await P.page.keyboard.press(arg); }
  else {
    const b = await P.page.locator('.ui-viewer-scroll').boundingBox();
    await P.page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await P.page.keyboard.down('Control'); await P.page.mouse.wheel(0, arg); await P.page.keyboard.up('Control');
  }
  await settle(P); await P.page.waitForTimeout(150);
}
/** Open, set the start zoom, make the jump (with the first zoom step in its task when `same`), the rest after. */
async function jumpAndZoom(build, j, start, steps, same, between) {
  const P = await open(build, j.doc, 'all', j.extra);
  await settle(P);
  await evalIn(P, (z) => window.__viewer.setZoom(z), start); await zoomQuiet(P);
  // the search's scroll comes when its hit is found: the jump is the settled search, and the first zoom step follows it
  if (j.act[0] === 'search') { await warmUp(P); await evalIn(P, (z) => window.__viewer.setZoom(z), start); await zoomQuiet(P); await evalIn(P, (q) => window.__viewer.search(q), j.act[1]); await settle(P, { hit: true }); }
  if (j.ready) await j.ready(P);
  let from = await evalIn(P, () => window.__rec.zoom.length);
  const z0 = await evalIn(P, () => window.__viewer.getZoom().scale);
  const n = same === true ? 1 : same || 0; // the zoom steps made in the jump's own task
  const firsts = steps.slice(0, n);
  const r = await evalIn(P, ([act, zs]) => {
    const v = window.__viewer, s = document.querySelector('.ui-viewer-scroll');
    if (act[0] === 'goTo') v.goToPage(act[1]);
    else if (act[0] === 'previous') v.searchPrevious();
    else if (act[0] === 'search') { /* made and settled above */ }
    else document.querySelectorAll(act[1])[act[2]].click();
    const o = { end: s.scrollTop >= s.scrollHeight - s.clientHeight - 1 };
    for (const [how, a] of zs) if (how === 'up') s.scrollTop -= a; // a scroll by the user comes first
    o.place = window.__geo.place();
    for (const [how, a] of zs) {
      if (how === 'set') v.setZoom(a);
      else if (how === 'dwheel') s.dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, deltaY: a, cancelable: true, bubbles: true }));
    }
    return o;
  }, [j.act, firsts]);
  await settle(P, { hit: !!j.want.hit }); await P.page.waitForTimeout(150);
  r.sameChanged = n && z0 !== await evalIn(P, () => window.__viewer.getZoom().scale) ? 1 : 0; // one step in the task (the rows with more use taskCount)
  r.from = from; // the count's start, before any step between the tasks
  if (between) { r.place = await between(P); from = await evalIn(P, () => window.__rec.zoom.length); }
  const scales = [];
  for (const s of steps.slice(n)) { const z0 = await evalIn(P, () => window.__viewer.getZoom().scale); await zoomStepBy(P, s); scales.push([z0, await evalIn(P, () => window.__viewer.getZoom().scale)]); }
  await zoomQuiet(P);
  return { P, from, r, scales };
}
/** One onZoomChange per factor change (R4): the count, none repeating the one before, the last equal to getZoom(). */
async function reportsPerChange(P, from, scales, sameChanged) {
  const n = scales.filter(([a, b]) => a !== b).length + (sameChanged ? Number(sameChanged) : 0);
  const z = await evalIn(P, (from) => window.__rec.zoom.slice(from), from);
  const bad = z.length === n ? [] : [`${z.length} onZoomChange call(s) for ${n} zoom change(s)`];
  return [...bad, ...(n ? (await zoomReports(P, from, '')).map((b) => b.replace(/^: /, '')) : [])];
}
async function zoomAfterJump(build) {
  const rows = [];
  // `parts`: for a row judged by its target, how many of `bad` are the target's problems and how many are other ones
  const row = (id, bad, mustFail, parts) => { rows.push({ id, ok: !bad.length, bad, mustFail, ...(parts && { targetOk: !parts.target, other: parts.other }) }); log(`  ${bad.length ? 'fail' : 'ok  '} ${id}${bad.length ? ': ' + bad.join('; ') : ''}`); };
  // zooms in one task right after the jump: two checks per row, the target and the count (see TASK_PATHS)
  const taskRow = (key, id, target, c, extra, mustFail) => {
    const what = PLACE_ROWS.includes(key) ? 'place' : 'target';
    let bad = [...target.map((b) => `${what}: ${b.replace(/^: /, '')}`), ...c.bad, ...extra];
    // a named row on the build under test is judged by its own form (c.named), the count as any row
    const named = KNOWN_TASK_ROWS.has(id) && build === 'head';
    if (named) bad = [...(c.named ?? ['named: not measured']), ...c.bad, ...extra];
    rows.push({ id, ok: !bad.length, bad, mustFail, task: key, named, targetOk: !target.length, countOk: !c.bad.length, n: c.n, bound: c.bound });
    log(`  ${bad.length ? 'fail' : 'ok  '} ${id} [${c.n} onZoomChange call(s), 0.5.0: ${c.bound ?? '?'}]${bad.length ? ': ' + bad.join('; ') : ''}`);
  };
  for (const j of TASK_ROWS ? JUMPS : []) for (const [key, zid, start, steps, same, mustFail] of TASK_PATHS) {
    const id = `${j.id}, ${zid}`;
    if (!pickJump(id)) continue;
    // The rows with a scroll by the user (vi, vie, viw, vin, viwn) are not run on the thumbnail jump: on the CI runner the
    // released 0.5.0 and 0.5.1 and the head all end at the same place there, a shift that depends on the width (a reading
    // place re-keyed across a page gap), so these rows cannot tell the builds apart
    if (key.startsWith('vi') && j === JUMPS[1]) continue;
    let P;
    try {
      // (vi-e): the place is read after the jump's task
      const x = await jumpAndZoom(build, j, start, steps, same, key === 'vie' ? placeNow : undefined);
      if (key === 'vie') x.from = x.r.from;
      P = x.P;
      // (vi): the user scrolled in the jump's task, so the zooms keep the reading place
      const target = PLACE_ROWS.includes(key) ? await placeKept(P, x.r.place, '') : await jumpTargetShown(P, j);
      const count = await taskCount(P, x.from, key, build);
      if (KNOWN_TASK_ROWS.has(id) && build === 'head') count.named = await knownRowShown(P);
      taskRow(key, id, target, count, P.errors.length ? [`page errors: ${P.errors[0]}`] : [], mustFail(j));
    } catch (e) { taskRow(key, id, [], { n: -1, bound: TASK_COUNT_050[key], bad: [] }, [`error: ${String(e).split('\n')[0]}`], mustFail(j)); } finally { await P?.context.close(); }
  }
  // (v): a zoom call while the resize anchor is pending. After the jump, a ResizeObserver of the check on the scroll
  // area (registered after the viewer's) calls setZoom(0.5) on the first resize after the sidebar is toggled (opened,
  // or closed where the jump needs it open); then setZoom(4)
  for (const j of TASK_ROWS ? JUMPS : []) {
    const id = `${j.id}, setZoom(0.5) from a ResizeObserver after the sidebar is toggled, then setZoom(4), from fit-width`;
    if (!pickJump(id)) continue;
    let P, from0;
    try {
      const x = await jumpAndZoom(build, j, 'fit-width', [['set', 4]], false, async (P) => {
        from0 = await evalIn(P, () => window.__rec.zoom.length);
        P.called = await evalIn(P, () => new Promise((resolve) => {
          const s = document.querySelector('.ui-viewer-scroll'); let armed = false, done = false;
          const ro = new ResizeObserver(() => {
            if (!armed || done) return;
            done = true; ro.disconnect();
            window.__viewer.setZoom(0.5);
            resolve(true);
          });
          ro.observe(s);
          requestAnimationFrame(() => requestAnimationFrame(() => {
            armed = true;
            window.__viewer.setSidebar(!window.__viewer.getSidebar().open);
            setTimeout(() => { if (!done) { done = true; ro.disconnect(); resolve(false); } }, 2000);
          }));
        }));
        await zoomQuiet(P);
        return undefined;
      });
      P = x.P;
      taskRow('v', id, await jumpTargetShown(P, j), await taskCount(P, from0, 'v', build), [...(P.called ? [] : ['setup: the observer was not called']), ...(P.errors.length ? [`page errors: ${P.errors[0]}`] : [])], true);
    } catch (e) { taskRow('v', id, [], { n: -1, bound: TASK_COUNT_050.v, bad: [] }, [`error: ${String(e).split('\n')[0]}`], true); } finally { await P?.context.close(); }
  }
  // (ix): for the bookmark and the 'zigzag' hit, setZoom(2); setZoom(1) in the jump's task draws the target at the end
  // of the range; the user's wheel to the end in a later task moves nothing, so the target stays and setZoom(4) shows it
  for (const j of TASK_ROWS ? [JUMPS[2], JUMPS[4]] : []) {
    const key = 'ix';
    const id = `${j.id}, setZoom(2); setZoom(1) in one task, the user scrolls to the end (already there), then setZoom(4), from fit-page`;
    if (!pickJump(id)) continue;
    let P;
    try {
      const x = await jumpAndZoom(build, j, 'fit-page', [['set', 2], ['set', 1], ['set', 4]], 2, async (P) => {
        const top0 = await evalIn(P, () => document.querySelector('.ui-viewer-scroll').scrollTop);
        const b = await P.page.locator('.ui-viewer-scroll').boundingBox();
        await P.page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
        for (let k = 0; k < 20 && !(await evalIn(P, () => { const s = document.querySelector('.ui-viewer-scroll'); return s.scrollTop >= s.scrollHeight - s.clientHeight - 1; })); k++) { await P.page.mouse.wheel(0, 2000); await P.page.waitForTimeout(100); }
        await P.page.mouse.wheel(0, 2000); // one more at the end
        await settle(P); await P.page.waitForTimeout(300);
        P.moved = await evalIn(P, (top0) => document.querySelector('.ui-viewer-scroll').scrollTop - top0, top0);
        P.atEnd = await evalIn(P, () => { const s = document.querySelector('.ui-viewer-scroll'); return s.scrollTop >= s.scrollHeight - s.clientHeight - 1; });
        return placeNow(P);
      });
      P = x.P;
      const setup = [...(P.atEnd ? [] : ['setup: the scroll is not at the end']),
        ...(Math.abs(P.moved) >= 1 ? [`setup: the user's scroll moved ${P.moved} px, the case needs none`] : [])];
      taskRow(key, id, await jumpTargetShown(P, j), await taskCount(P, x.from, key, build), [...setup, ...(P.errors.length ? [`page errors: ${P.errors[0]}`] : [])], true);
    } catch (e) { taskRow(key, id, [], { n: -1, bound: TASK_COUNT_050[key], bad: [] }, [`error: ${String(e).split('\n')[0]}`], true); } finally { await P?.context.close(); }
  }
  // (vii): a jump that did not stop at the end, then two zooms in its task: the reading place (D1)
  {
    const id = 'reading place: goToPage(25) (not at the end), setZoom(0.5); setZoom(4) in the same task, from fit-width';
    if (TASK_ROWS && pickJump(id)) {
      let P;
      try {
        const x = await jumpAndZoom(build, { ...JUMPS[0], act: ['goTo', 25] }, 'fit-width', [['set', 0.5], ['set', 4]], 2);
        P = x.P;
        taskRow('vii', id, [...(x.r.end ? ['setup: the jump stopped at the end'] : []), ...await placeKept(P, x.r.place, '')], await taskCount(P, x.from, 'vii', build), P.errors.length ? [`page errors: ${P.errors[0]}`] : [], false);
      } catch (e) { taskRow('vii', id, [], { n: -1, bound: TASK_COUNT_050.vii, bad: [] }, [`error: ${String(e).split('\n')[0]}`], false); } finally { await P?.context.close(); }
    }
  }
  for (const j of JUMPS) for (const [zid, start, steps, same, mustFail] of ZOOM_PATHS) {
    const id = `${j.id}, ${zid}`;
    // the rows with a no-change call also run on the released 0.5.0 and later, where they fail
    if (!(OLD_ROWS || (TASK_ROWS && zid.includes(NO_CHANGE))) || !pickJump(id) || (j.extra && steps.some((s) => s[0] === 'button'))) continue; // the toolbar's zoom buttons are not drawn beside an open sidebar at this width
    let P;
    try {
      const x = await jumpAndZoom(build, j, start, steps, same);
      P = x.P;
      // one zoom after a jump that did not stop at the end keeps the reading place (as E12 and E13); the target is
      // what a zoom shows once the scroll has stopped at the end, also on the way back from one
      const shown = !x.r.end && steps.length === 1 ? await placeKept(P, x.r.place, '') : await jumpTargetShown(P, j);
      const other = [...await reportsPerChange(P, x.from, x.scales, x.r.sameChanged), ...(P.errors.length ? [`page errors: ${P.errors[0]}`] : [])];
      row(id, [...shown, ...other].map((b) => b.replace(/^: /, '')), mustFail(j), { target: shown.length, other: other.length });
    } catch (e) { row(id, [`error: ${String(e).split('\n')[0]}`], mustFail(j), { target: 0, other: 1 }); } finally { await P?.context.close(); }
  }
  // after a jump, setZoom() with the zoom shown (no change), then a scroll by the user in a later task, then setZoom(4):
  // the reading place after the scroll (the no-change call must not leave the target pending for a later zoom)
  for (const j of TASK_ROWS ? JUMPS : []) for (const start of ['fit-page', 'fit-width', 0.5]) {
    const id = `reading place: ${j.id}, setZoom(${typeof start === 'number' ? start : `'${start}'`}) (no change), then the user scrolls up 300 px, then setZoom(4), from ${start}`;
    if (!pickJump(id)) continue;
    let P;
    try {
      const x = await jumpAndZoom(build, j, start, [['set', 4]], false, async (P) => {
        await evalIn(P, (z) => window.__viewer.setZoom(z), start); await zoomQuiet(P);
        await handScroll(P, await evalIn(P, () => document.querySelector('.ui-viewer-scroll').scrollTop) - 300); await settle(P);
        return placeNow(P);
      });
      P = x.P;
      row(id, [...await placeKept(P, x.r.place, ''), ...await reportsPerChange(P, x.r.from, x.scales, false), ...(P.errors.length ? [`page errors: ${P.errors[0]}`] : [])].map((b) => b.replace(/^: /, '')), false);
    } catch (e) { row(id, [`error: ${String(e).split('\n')[0]}`], false); } finally { await P?.context.close(); }
  }
  const fmt = (z) => (typeof z === 'number' ? String(z) : `'${z}'`);
  const still = (P) => evalIn(P, () => ({ top: document.querySelector('.ui-viewer-scroll').scrollTop, page: window.__viewer.getCurrentPage(), n: window.__rec.zoom.length, zoom: window.__viewer.getZoom() }));
  // a zoom call that changes nothing moves nothing: after each jump, setZoom() with the zoom shown
  for (const j of TASK_ROWS ? JUMPS : []) for (const start of ['fit-width', 'fit-page', 0.5]) {
    const id = `${j.id}, setZoom(${fmt(start)}) at ${start} (no change): nothing moves`;
    if (!pickJump(id)) continue;
    let P;
    try {
      const x = await jumpAndZoom(build, j, start, [], false, async (P) => {
        const b = await still(P);
        await evalIn(P, (z) => window.__viewer.setZoom(z), start); await zoomQuiet(P); await P.page.waitForTimeout(150);
        P.still = { b, a: await still(P), calls: await evalIn(P, (n) => window.__rec.zoom.slice(n), b.n) };
        return placeNow(P);
      });
      P = x.P;
      const { b, a, calls } = P.still;
      row(id, [...(Math.abs(a.top - b.top) < 1 ? [] : [`scrollTop moved from ${b.top} to ${a.top}`]), ...(calls.length ? [`${calls.length} onZoomChange call(s) for no change (${JSON.stringify(calls)})`] : []),
        ...(a.page === b.page ? [] : [`the current page changed from ${b.page} to ${a.page}`]), ...(P.errors.length ? [`page errors: ${P.errors[0]}`] : [])], false);
    } catch (e) { row(id, [`error: ${String(e).split('\n')[0]}`], false); } finally { await P?.context.close(); }
  }
  // a host that mirrors the zoom: after each toolbar step it calls setZoom() with the zoom reported; three steps in after
  // the jump keep the target, one report per step (the toolbar's buttons are not drawn beside an open sidebar)
  for (const j of build === 'head' ? JUMPS.filter((j) => !j.extra) : []) {
    const id = `${j.id}, Zoom in three times, the host calling setZoom() with the zoom shown after each, from fit-page`;
    if (!pickJump(id)) continue;
    let P;
    try {
      const x = await jumpAndZoom(build, j, 'fit-page', [], false);
      P = x.P;
      const from = await evalIn(P, () => window.__rec.zoom.length), scales = [];
      for (let k = 0; k < 3; k++) {
        const z0 = (await still(P)).zoom.scale;
        await zoomStepBy(P, ['button', L.zoomIn]); await zoomQuiet(P);
        scales.push([z0, (await still(P)).zoom.scale]);
        await evalIn(P, () => window.__viewer.setZoom(window.__viewer.getZoom().zoom)); await zoomQuiet(P);
      }
      row(id, [...await jumpTargetShown(P, j), ...await reportsPerChange(P, from, scales, false), ...(P.errors.length ? [`page errors: ${P.errors[0]}`] : [])].map((b) => b.replace(/^: /, '')), false);
    } catch (e) { row(id, [`error: ${String(e).split('\n')[0]}`], false); } finally { await P?.context.close(); }
  }
  // a call that changes only the mode: at fit-width or fit-page, setZoom(<the factor shown>) reports the number once and
  // moves nothing; the target stays for the zooms after it
  for (const j of build === 'head' ? JUMPS : []) for (const start of ['fit-width', 'fit-page']) {
    const id = `${j.id}, setZoom(<the factor shown>) (the mode only), then setZoom(0.5), then setZoom(4), from ${start}`;
    if (!pickJump(id)) continue;
    let P;
    try {
      const x = await jumpAndZoom(build, j, start, [['set', 0.5], ['set', 4]], false, async (P) => {
        const b = await still(P);
        await evalIn(P, (z) => window.__viewer.setZoom(z), b.zoom.scale); await zoomQuiet(P); await P.page.waitForTimeout(150);
        P.mode = { b, a: await still(P), calls: await evalIn(P, (n) => window.__rec.zoom.slice(n), b.n) };
        return placeNow(P);
      });
      P = x.P;
      const { b, a, calls } = P.mode;
      const mode = [...(calls.length === 1 && calls[0][0] === b.zoom.scale && calls[0][1] === b.zoom.scale ? [] : [`mode only: onZoomChange ${JSON.stringify(calls)}, one call [${b.zoom.scale}, ${b.zoom.scale}] wanted`]),
        ...(Math.abs(a.top - b.top) < 1 ? [] : [`mode only: scrollTop moved from ${b.top} to ${a.top}`]), ...(a.page === b.page ? [] : [`mode only: the current page changed from ${b.page} to ${a.page}`])];
      row(id, [...mode, ...await jumpTargetShown(P, j), ...await reportsPerChange(P, x.from, x.scales, false), ...(P.errors.length ? [`page errors: ${P.errors[0]}`] : [])].map((b) => b.replace(/^: /, '')), false);
    } catch (e) { row(id, [`error: ${String(e).split('\n')[0]}`], false); } finally { await P?.context.close(); }
  }
  if (!OLD_ROWS) return rows;
  // the reading place kept: a scroll by the user between the jump and the zoom
  for (const j of JUMPS) for (const [zid, steps] of [['setZoom(4)', [['set', 4]]], ['Ctrl+= three times', times(3, ['key', KEY_IN])]]) {
    const id = `reading place: ${j.id}, the user scrolls up 200 px, then ${zid}, from fit-page`;
    if (!pickJump(id) || (zid !== 'setZoom(4)' && j.act[0] !== 'goTo')) continue;
    let P;
    try {
      const x = await jumpAndZoom(build, j, 'fit-page', steps, false, async (P) => {
        await evalIn(P, () => { document.querySelector('.ui-viewer-scroll').scrollTop -= 200; }); await P.page.waitForTimeout(300); return placeNow(P);
      });
      P = x.P;
      row(id, [...await placeKept(P, x.r.place, ''), ...await reportsPerChange(P, x.from, x.scales, false)].map((b) => b.replace(/^: /, '')), false);
    } catch (e) { row(id, [`error: ${String(e).split('\n')[0]}`], false); } finally { await P?.context.close(); }
  }
  // the reading place kept: a jump that did not stop at the end, then a zoom in the same task (D1, as E12)
  for (const [n, start, z] of [[25, 'fit-width', 0.5], [25, 'fit-width', 4], [40, 'fit-page', 4], [30, 'fit-width', 0.5], [50, 'fit-width', 0.5]]) {
    const id = `reading place: goToPage(${n}) (not at the end), setZoom(${z}) in the same task, from ${start}`;
    if (!pickJump(id)) continue;
    let P;
    try {
      const x = await jumpAndZoom(build, { ...JUMPS[0], act: ['goTo', n] }, start, [['set', z]], true);
      P = x.P;
      row(id, [...(x.r.end ? ['the jump stopped at the end: the case is not tested'] : []), ...await placeKept(P, x.r.place, '')].map((b) => b.replace(/^: /, '')), false);
    } catch (e) { row(id, [`error: ${String(e).split('\n')[0]}`], false); } finally { await P?.context.close(); }
  }
  // fixed rows: the toolbar's Zoom in three times after a search (as Ctrl+= three times), and a search cleared between a
  // page jump and the zoom (clearSearch() must not drop a page target)
  for (const [id, j, steps, between, mustFail] of [
    [`${JUMPS[4].id}, Zoom in three times, from fit-page`, JUMPS[4], times(3, ['button', L.zoomIn]), undefined, true],
    ['goToPage(50), clearSearch(), then setZoom(4), from fit-page', JUMPS[0], [['set', 4]], async (P) => { await evalIn(P, () => window.__viewer.clearSearch()); await zoomQuiet(P); }, true],
  ]) {
    if (!pickJump(id)) continue;
    let P;
    try {
      const x = await jumpAndZoom(build, j, 'fit-page', steps, false, between);
      P = x.P;
      const shown = await jumpTargetShown(P, j), other = [...await reportsPerChange(P, x.from, x.scales, false), ...(P.errors.length ? [`page errors: ${P.errors[0]}`] : [])];
      row(id, [...shown, ...other].map((b) => b.replace(/^: /, '')), mustFail, { target: shown.length, other: other.length });
    } catch (e) { row(id, [`error: ${String(e).split('\n')[0]}`], mustFail, { target: 0, other: 1 }); } finally { await P?.context.close(); }
  }
  // a zoom call that changes nothing keeps the target; a new document forgets it (the reading place)
  for (const [id, j, act, keeps] of [
    ["the 'zigzag' hit, setZoom('fit-width') (no change), then setZoom(4)", JUMPS[4], (P) => evalIn(P, () => window.__viewer.setZoom('fit-width')), true],
    [`the bookmark to page 50, then another document (n50) opened, then setZoom(4)`, JUMPS[2], async (P) => { await evalIn(P, () => window.__open('n50')); await P.page.waitForFunction(() => window.__rec.loads >= 2, null, { timeout: 30000 }); await settle(P); }, false],
  ]) {
    const rid = `${keeps ? 'target kept' : 'reading place'}: ${id}, from fit-width`;
    if (!pickJump(rid)) continue;
    let P;
    try {
      const x = await jumpAndZoom(build, j, 'fit-width', [['set', 4]], false, async (P) => { await act(P); await zoomQuiet(P); return placeNow(P); });
      P = x.P;
      row(rid, [...(keeps ? await jumpTargetShown(P, j) : await placeKept(P, x.r.place, '')), ...await reportsPerChange(P, x.from, x.scales, false)].map((b) => b.replace(/^: /, '')), false);
    } catch (e) { row(rid, [`error: ${String(e).split('\n')[0]}`], false); } finally { await P?.context.close(); }
  }
  return rows;
}

// ---- run ----------------------------------------------------------------------------------------------------------
const sites = { head: await site('head', headDist) };
if ((compare && wanted('compare')) || target === 'base' || RESIZE_ON === 'base' || JUMP_ON === 'base') sites.base = await site('base', baseDist());
const { server, port: p } = await startServer(work, sites);
port = p;
browser = await chromium.launch();
const report = { sequences: SEQUENCES, seed: SEED, target, base: baseVersion, verdicts: {} };
let failed = 0;
const verdict = (name, ok, text) => { report.verdicts[name] = { ok, text }; if (!ok) failed++; log(`${ok ? 'PASS' : 'FAIL'}  ${name}: ${text}`); };

// the types the docs name are exported from the built package
if (wanted('types')) {
  const dts = readFileSync(path.join(headDist, 'index.d.ts'), 'utf8');
  const exported = /export\s*(type\s*)?\{[^}]*\bSearchState\b[^}]*\}/.test(dts) || /export (interface|type) SearchState\b/.test(dts);
  const members = ['searchNext', 'searchPrevious', 'clearSearch', 'getSearchState', 'getZoom', 'onSearchChange', 'onZoomChange'].filter((k) => !dts.includes(k));
  verdict('types', exported && !members.length, exported && !members.length ? 'dist/index.d.ts exports SearchState and names every new method and prop' : `SearchState exported: ${exported}; missing: ${members.join(', ')}`);
}
const failures = [];
const big = Math.round(SEQUENCES / 10);
const bigHere = Math.max(0, TO - Math.max(FROM, SEQUENCES - big)); // the 500-page sequences in this part
if (wanted('sequences')) log(`sequences: seeds ${SEED + FROM} to ${SEED + TO - 1}${PARTS > 1 ? ` (part ${PART} of ${PARTS} of ${SEQUENCES} from seed ${SEED})` : ''}`);
for (let i = FROM; i < (wanted('sequences') ? TO : 0); i++) {
  const f = await sequence(target, SEED + i, i >= SEQUENCES - big).catch((e) => [`seed ${SEED + i}: ${String(e).split('\n')[0]}`]);
  if (f.length) { failures.push(f); log(f.join('\n    ')); }
  if (failures.length >= 5) break;
}
if (wanted('reopen')) {
  const r = await reopen(target);
  verdict('reopen', r.length === 0, r.length ? r.join('; ') : 'a file cleared and given again opens again, another file after clearing opens (with and without StrictMode)');
}
if (wanted('sequences')) log(`sequences: an explicit scroll then setZoom in one task judged by the reading place ${sequenceDecisions.place} time(s), by the target with the scroll at the end ${sequenceDecisions.page} (a page) and ${sequenceDecisions.hit} (a hit)`);
if (wanted('sequences')) verdict('sequences', failures.length === 0, failures.length ? `${failures.length} sequence(s) failed (first: ${failures[0][0]})` : `${TO - FROM} sequences (${TO - FROM - bigHere} on 3 and 50 pages, ${bigHere} on 500; ${widthEvents} width events), every event agrees with the model, in view, announced once, box and ref agree, focus and page kept`);
if (target === 'head') {
  if (wanted('view at zoom 4')) {
    const z4 = await zoomedHit('head');
    verdict('view at zoom 4', z4.length === 0, z4.length ? z4.join('; ') : 'a hit near the right edge of a page is brought into view');
  }
  if (wanted('keys')) {
    const k = await keys('head');
    verdict('keys', k.length === 0, k.length ? k.join('; ') : 'Ctrl+F prevented with the box (box focused), not prevented without it (toolbar list without "search", and no toolbar)');
  }
  if (wanted('zoom during search')) {
    const zd = await zoomDuringSearch('head');
    verdict('zoom during search', zd.length === 0, zd.length ? zd.join('; ') : "search('zigzag') on 50 and 500 pages, setZoom(4) 30 ms later: the hit is in view at the new zoom");
  }
  if (wanted('zoom')) {
    const z = await zoomSequence();
    verdict('zoom', z.length === 0, z.length ? z.join('; ') : 'getZoom equals the last onZoomChange; one call per change, none without; scale is the percentage and the drawn size');
  }
  if (wanted('scroll during zoom')) {
    const all = [];
    for (let round = 1; round <= EVENT_ROUNDS; round++) {
      log(`scroll during zoom, round ${round} of ${EVENT_ROUNDS}:`);
      all.push(...await scrollDuringZoom());
    }
    const bad = all.filter((x) => !x.ok);
    report.events = all;
    verdict('scroll during zoom', bad.length === 0, bad.length
      ? `${bad.length} of ${all.length} event run(s) failed (${[...new Set(bad.map((x) => x.id))].join(', ')}):\n    ${bad.slice(0, 20).map((x) => `${x.id} ${x.variant}: ${x.bad.join('; ')}`).join('\n    ')}`
      : `${all.length} event runs (E1 to E15, C1${EVENT_ROUNDS > 1 ? `, ${EVENT_ROUNDS} rounds` : ''}): an explicit scroll before a zoom is drawn is shown at the new zoom; the reading place is kept otherwise; a no-op Ctrl+wheel leaves nothing behind`);
  }
  if (wanted('scroll during resize')) {
    const all = await scrollDuringResize(RESIZE_ON);
    const bad = all.filter((x) => !x.ok);
    report.resize = all;
    verdict('scroll during resize', bad.length === 0, bad.length
      ? `${bad.length} of ${all.length} case run(s) failed:\n    ${bad.slice(0, 20).map((x) => `${x.id}: ${x.bad.join('; ')}`).join('\n    ')}`
      : `${all.length} case runs${RESIZE_ROUNDS > 1 ? ` (${RESIZE_ROUNDS} rounds)` : ''}: the sidebar opened or closed and the host's container wider or narrower (also in 8 steps), at fit-width and fit-page, with goToPage, a search step, a thumbnail, bookmark, comment or link click in the same task: the target in view once the zoom is drawn, the zoom reported once per change; the reading place kept with no explicit scroll since, after a user scroll, a setZoom or a document change`);
  }
  if (wanted('zoom after a jump')) {
    const all = [];
    for (let round = 1; round <= JUMP_ROUNDS; round++) {
      log(`zoom after a jump, round ${round} of ${JUMP_ROUNDS} (${JUMP_ON}):`);
      all.push(...await zoomAfterJump(JUMP_ON));
    }
    report.jumps = all;
    if (JUMP_ON === 'base') {
      // the released build must fail exactly the rows marked as failing on it, and pass the others
      // a row with zooms in one task: the target decides, and the count must be the table's (no other problem)
      // a row judged by its target (the zoom paths, the no-change rows among them, and the two known rows) and marked
      // as failing fails by its target assertion alone: a timeout, a page error or a count of reports is not the
      // expected failure
      const wrong = all.filter((x) => (x.task ? x.targetOk : x.ok) === x.mustFail || (x.task && x.bad.some((b) => !b.startsWith('target: ')))
        || (!x.task && x.mustFail && x.targetOk !== undefined && (x.targetOk || x.other > 0)));
      // and as many rows as named for this build are marked (not compared with --jump-cases, or on a build with no count)
      const marked = all.filter((x) => x.mustFail).length, count = JUMP_PICK ? undefined : MUST_FAIL_COUNT[baseVersion];
      const countBad = count !== undefined && marked !== count * JUMP_ROUNDS ? `${marked} case run(s) marked as failing on ${baseVersion}, ${count * JUMP_ROUNDS} wanted (${count} a round)` : '';
      verdict('zoom after a jump', wrong.length === 0 && !countBad, countBad && !wrong.length ? countBad : wrong.length
        ? `${countBad ? `${countBad}; ` : ''}${wrong.length} of ${all.length} case run(s) on ${baseVersion} not as measured:\n    ${wrong.slice(0, 20).map((x) => `${x.id}: ${x.ok ? 'passes, expected to fail' : x.targetOk === true ? `fails, but not by its target: ${x.bad.join('; ')}` : x.bad.join('; ')}`).join('\n    ')}`
        : `${all.length} case runs on ${baseVersion}: the ${marked} marked fail, the others pass`);
    } else {
      const bad = all.filter((x) => !x.ok);
      const named = all.filter((x) => x.named);
      log(`zoom after a jump: ${named.length} named row(s) run, as named (the hit at its height, out of view across): ${named.filter((x) => x.ok).length}`);
      const fewer = all.filter((x) => x.task && x.bound !== undefined && x.n >= 0 && x.n < x.bound);
      log(`zoom after a jump: ${fewer.length} row(s) with zooms in one task report fewer zoom changes than 0.5.0${fewer.length ? ':\n    ' + fewer.map((x) => `${x.id}: ${x.n} of ${x.bound}`).join('\n    ') : ''}`);
      verdict('zoom after a jump', bad.length === 0, bad.length
        ? `${bad.length} of ${all.length} case run(s) failed:\n    ${bad.slice(0, 20).map((x) => `${x.id}: ${x.bad.join('; ')}`).join('\n    ')}`
        : `${all.length} case runs${JUMP_ROUNDS > 1 ? ` (${JUMP_ROUNDS} rounds)` : ''}: a jump to page 50, a thumbnail, a bookmark or a search hit near the end, then a zoom by setZoom, the toolbar, the keys or Ctrl+wheel (also out and back in, also several in one task): the target in view, one zoom report per change; the reading place kept after a scroll by the user (also after a zoom call that changes nothing), after a jump that did not stop at the end, or a new document; the target kept across a zoom call that changes nothing`);
    }
  }
  if (compare && wanted('compare')) {
    const c = await compareWithBase();
    verdict('compare', c.bad.length === 0, c.bad.length ? `${c.bad.length} difference(s):\n    ${c.bad.slice(0, 20).join('\n    ')}` : `${c.cases} search-only cases: count, first hit, scrollTop and current page as in ${baseVersion}`);
  }
}
writeFileSync(path.join(work, 'report.json'), JSON.stringify({ ...report, failures }, null, 1));
await browser.close();
server.close();
log(failed ? `\n${failed} check(s) FAILED` : '\nall checks passed');
process.exit(failed ? 1 : 0);

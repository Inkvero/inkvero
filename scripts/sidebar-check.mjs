// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0
//
// Checks the viewer's sidebar in Chromium: the ref (getSidebar, setSidebar), the controlled prop (sidebarState), the
// built-in button and tabs, and onSidebarChange. The viewer, as built in packages/pdf-viewer/dist, is mounted in the
// host page of scripts/search-host/ (served with the strict policy of scripts/csp-policy.mjs), placed so that its
// lower half is below the window's bottom edge, on generated documents (scripts/search-test-documents.mjs).
//
//   npm run build:packages
//   npm run check:sidebar
//   node scripts/sidebar-check.mjs --sequences 200 --seed 7 --work <dir>
//
//   --sequences <n>      random sequences (default 30), half of them with the host holding the state
//   --seed <n>           first seed of the sequences (default 1)
//   --part <k>/<n>       run only the k-th of n equal parts of those sequences, each exactly as in the whole run
//                        (for parallel jobs whose union is the whole run)
//   --base <version>     the released @inkvero/pdf-viewer to compare with (default 0.3.0; fetched with npm pack)
//   --base-dist <dir>    use this dist/ folder as the released build instead of fetching it
//   --head-dist <dir>    use this dist/ folder as this build instead of packages/pdf-viewer/dist
//   --no-compare         skip the comparison with the released build
//   --only <names>       run only these checks (comma-separated names as below)
//   --boundary-rows <t>  fit-page boundary: run only the rows whose description contains one of these texts, separated
//                        by | (for example "opened at|y7 at fit-page, Page")
//   --boundary-tries <n> fit-page boundary: run each row n times, each in a fresh browser context (default 1)
//   --boundary-part <k>/<n>  fit-page boundary: run only every n-th row, from the k-th (for parallel jobs)
//   --boundary-seed <n>  fit-page boundary: four more start offsets of the scroll bar's drag on y7, drawn from this seed
//   --window-tries <n>   fit-page search window: the fixed case (d3 at 'fit-page', search('zigzag'), the sidebar button 120 ms
//                        later) n times (default 10); --window-on base: it must fail on the released build --base in
//                        every try, by the number of calls against the changes of the fit or by a page that went back
//   --boundary-list      print the names of the rows named as failing on the released build that --boundary-docs and
//                        --boundary-rows select, and their count; opens no browser
//   --boundary-partition <file>  check that the released-build jobs in the file (a list of { docs, name, rows }, as in
//                        scripts/boundary-released-jobs.json) hold every named row exactly once; opens no browser
//   --end-probe          fit-page boundary, with --boundary-on base only: run only the probe row "y7 at fit-page, End (an
//                        animated scroll through the pages), then the sidebar button during End's animation" (the button
//                        clicked as soon as the scroll reaches the end, not after it has been still for two frames);
//                        every try must fail by one of the two rules for a page that comes back: the rule after the
//                        mark, or the check before it ("the current page went back"); the log names which. A try that
//                        passes or fails only in another way fails the check
//   --boundary-sweep     fit-page boundary: run only the gap sweep (every boundary of d3, m5, x6 and y7, both ways,
//                        every reading line in the gap and short scrolls on), with --boundary-part for parallel jobs
//   --jump-rows <t>      fit-page jump: run only the rows whose name contains one of these texts, separated by |
//   --jump-tries <n>     fit-page jump: run each row n times, each in a fresh browser context (default 1)
//   --jump-part <k>/<n>  fit-page jump: run only every n-th row, from the k-th (for parallel jobs)
//   --jump-on base       fit-page jump: run the rows named as failing on the released build --base on it, and pass
//                        when every one of them fails there in every try
//   --end-rows <t>       fit-page end: run only the rows whose name contains one of these texts, separated by |
//   --end-tries <n>      fit-page end: run each row n times (default 1)
//   --end-part <k>/<n>   fit-page end: run only the k-th of n runs of rows, in their order, cut at about equal time
//   --end-on base        fit-page end: run the rows named as failing on the released build --base on it, and pass
//                        when every one of them fails there in every try
//   --all-on-base        with --end-on base or --boundary-on base: run every row asked for on the released build and
//                        print which fail, judging none by name (to find the rows to name)
//   --browser <name>     chromium (default), webkit or firefox
//   --work <dir>         working folder (default node_modules/.tmp/sidebar-check); the report is report.json in it
//
// What it checks:
//   types     dist/index.d.ts exports SidebarState and names the new methods and props; a host file written for the
//             released build's types compiles against this build's types.
//   sequences After every event of a sequence (ref calls from a host button and from a timer, two or three calls in
//             one timer with getSidebar() read after each, the built-in button and tabs, the host's own state changes
//             and its answers to the calls (accept, ignore, refuse the comments view, answer later), focus into the
//             sidebar, document changes, setZoom in the same timer, a sidebar change while a search runs):
//             getSidebar() and every onSidebarChange call equal a reference model; the button (aria-pressed, title),
//             the sidebar, the selected tab and the pane are the drawn state; a host button that calls the ref keeps
//             the focus (at once and 500 ms later); a removed part that had the focus gives it to the pages (close) or
//             to the new tab (view change), never to body; the host page never scrolls; in a fit mode, getZoom()
//             equals the last onZoomChange call, a factor change is called once and no call comes without a change
//             (for a sidebar change during a search in 'fit-page': once that search has settled, at most two calls, the
//             search's move to a page of another size and the new width);
//             after a sidebar change during a search, the current hit is inside the scroll area once the search ends
//             (also as fixed cases on 50 and 500 pages, the sidebar opened, closed or switched 30 ms after the search).
//   focus     Fixed cases: the focus on a thumbnail, in the comments' filter or on a tab, then a close or a view change
//             through the handle or the prop: the focus goes to the pages or the new tab; the host page does not scroll.
//   zoom with the sidebar  Fixed cases with no allowance, as the zoom's own check requires of an explicit scroll made
//             before a zoom is drawn: setZoom(z) and a click on thumbnail 40, on the bookmark or on the comment to a
//             place on page 40, in one task (z: 2, "fit-width", "fit-page"): the page's top edge 0 to 40 px below the
//             scroll area's top, or the place inside it, and the current page 40. The sidebar opened in a fit mode and
//             thumbnail 40 clicked before the resize zoom is reported: the same. setSidebar(x) and search('zigzag')
//             in one task on warm pages in a fit mode: the current hit inside the scroll area. In every case the zoom
//             reports follow the full rule (getZoom() the last one, once per change, none without a change).
//   resize with the sidebar  Fixed cases: in a fit mode the zoom follows the width a frame after the sidebar opens or
//             closes. The sidebar opened or closed by setSidebar() (the viewer holding the state, or the host holding it
//             and accepting) or by the host setting sidebarState, at fit-width and at fit-page (a 600 px container,
//             where the width limits it), with a scroll target in the same task: goToPage(40), goToPage(50),
//             searchNext() to the hit on page 50 on warm pages, a click on thumbnail 50 or on the bookmark to a low
//             place on page 50 (opening: clicked as soon as it is drawn, before the zoom is reported, except a
//             bookmark's, whose pane reads the outline each time). Once the zoom is drawn: the page at the top of the
//             scroll area (or the scroll at its end with it in view) and its left edge inside it, the place inside it,
//             the hit wholly inside it; the zoom reported once per change, and it must change.
//   compare   A host that uses none of the new members sees the released build's sidebar, button, tab, title, zoom,
//             scroll position, current page, focus and thumbnail list scroll, for every `sidebar` value and three
//             toolbars, through a fixed walk; also with sidebarState and onSidebarChange given as undefined.
//   page      With the viewer's lower half below the window, the released build's thumbnail list scrolls the host
//             page (300 px) and this build's does not.
//   fit-page boundary  Run only when named in --only (it has its own CI jobs). On documents whose pages do not all
//             have the same fit-page zoom (m5: three A4 portrait pages, then A4 landscape; x6: landscape, portrait,
//             portrait, landscape, portrait, landscape; y7: A5, A4, Letter, A3, a 595 x 100 strip, A4, A4 landscape;
//             and d3), in 'fit-page', 'fit-width' and at zoom 1:
//             - a slow wheel scroll (40 px every 80 ms) through the whole document down, and back up from the end;
//             - at every boundary (a page followed by one of another fit): the wheel down, the wheel up from the end
//               and the scroll bar dragged (20 px a frame) to just before the boundary (the last step before the next
//               page is current) and to just after it (the first step at which it is); at each of these places, the
//               sidebar button and the container 760 px wide and then 1000 px again; and the wheel down to just after
//               it, then one step back up;
//             - the slow wheel to the end, then the sidebar button or the width change; the scroll bar set to the end
//               and dragged there (on y7 also from several start offsets); the wheel to the end in 200 px steps; Page
//               Down to the end, Page Up from the end to the top, End and Home, the last three also followed by the
//               sidebar button or the width change; on d3 search('zigzag'), alone and followed 120 ms later by the
//               sidebar button or the width change;
//             - to every page after the first: goToPage, a search to its first and to its last line, its thumbnail,
//               goToPage, the search to its first line and the thumbnail each followed by the sidebar button or by
//               the container 760 px wide and then 1000 px again;
//             - the viewer opened at a page (initialPage, with the mode as initialZoom; also on l5: A4, A4, A4
//               landscape, A4, A4, and e3: A4 landscape twice, then A4 portrait);
//             - in 'fit-page', the gap rows: at a boundary, the page before it current at its fit, the scroll set so
//               that the reading line is d px into the gap above the next page (down), or d px above the page's
//               bottom coming from the page after it (up), the zoom of that change drawn, then s px more the same
//               way: x6 at page 4 and every boundary of y7, d from 14 to the gap, s from 1 to 5. With
//               --boundary-sweep instead: every boundary of d3, m5, x6 and y7, d from 1 to the gap, s 1 to 5, 10, 20
//               and 40. After the zoom the reading line must be inside the new current page, and the scroll on must
//               not make the page before the change current again (no onPageChange call back to it).
//             In 'fit-page': one onZoomChange call per change of the current page to a page of another fit (one more
//             for a sidebar change, two for the width there and back), exactly that on the slow wheel rows, none once
//             the input has stopped for 1 s, getZoom() equal to the last call and to the fit of the current page, the
//             current page never going back while the input goes one way (after a jump, or after a sidebar or width
//             change, it changes at most twice), and, for the wheel and the scroll bar, across a zoom drawn after a
//             change of the current page, the page at the reading line and its place on it (within 0.01 of its
//             height) kept, or the scroll kept at the end of its range when it was there (no place is compared at an
//             end or between two pages; the verdict counts them). Opened at a page: that page's top at the top of the
//             scroll area, or the scroll at the end of its range, that page current and its fit. In 'fit-width' and at
//             zoom 1 no call but the width's in 'fit-width'.
//             --boundary-on base runs the rows named as flipping on the released build on it, and passes when every
//             one of them fails there. --boundary-docs d3,x6 runs fewer documents.
//   fit-page jump  Run only when named in --only. Documents whose page after the target's page fits larger (three A4
//             pages, then a page 842 pt wide and 300, 400, 500 or 595 pt high, the target on page 3; A4, A4, A4
//             landscape, A4, A4, the target on page 2), a scroll area of 1000 x 654 px unless named. A search hit, a
//             bookmark (the bookmarks open, the frame widened by them), a link or goToPage to a place low on the
//             target's page, where the reading line lies on the next page, from page 1 and from the next page current
//             at its fit; the same jump in 'fit-width' or at zoom 1 or 0.5, then setZoom('fit-page') in the same task
//             or 1.5 s later. From the action (the setZoom call when later) until 5 s with no input: onPageChange
//             exactly once to the target's page (none when it is already current), no other page; onZoomChange none
//             from page 1 and once from the next page or after a switch (twice from zoom 0.5), the last one the
//             target's page's fit (a switch in the task of the jump from zoom 0.5, where the jump makes the next page
//             current first: exactly the next page, then the target's page); no call later than 1.5 s after the action; at the end that page current at its fit
//             and the target inside the scroll area. Then: a scroll of 1 px and wiggles of 1 to 5 px give one change to
//             the next page and one zoom call; a change of the viewer's height keeps the page and makes one zoom call;
//             after the search is cleared (clearSearch(), Escape, an edit in the box) the height change makes at most
//             one page change, to the next page, and two zoom calls. In 'fit-width' and at zoom 0.5 a hit gives the
//             released build's pages, zoom calls and scroll (these rows need the released build).
//   fit-page end  Run only when named in --only. Documents whose last page is low (three A4 pages and a page 842 pt
//             wide and 100, 300, 560 or 600 pt high; two A4 pages and two such pages 300 pt high), and controls (three
//             A4 landscape pages and an A4 page; the 300 pt document in a frame of 420 x 780), a scroll area of
//             1000 x 654 px unless named. N: the scroll at the end, the last page current; N-1: the page before it
//             current with the scroll within 2 px of the end, after a scroll up from N. From N and N-1, s px up and
//             back, and down and back up, five times, s 1 to 5, 10, 20, 40, 80, 160 (and 200 from N where N-1 exists):
//             at most one zoom call over the five from N, none from N-1, no input with two zoom calls or a page
//             sequence A, B, A. The same from page n - 1 made current by a search hit or bookmark whose scroll ends
//             within 2 px of the end: none where the end view's reading line lies on page n - 1, at most one where it
//             lies below. From N-1, goToPage(n), thumbnail n, ArrowRight and the page number field, and from N
//             goToPage(n - 1): that page current, one zoom call to its fit. From N, 1 px up every two frames for twice
//             the area's height: the pages in order, one zoom call per change to a page of another fit. From N-1 (or a
//             hit's hold), 100, 200 or 400 px up with the reading line still on page n - 1, then back to the end or
//             End: page n - 1 current, no call. From N-1, setZoom('fit-width'), 0.5 or 4, a wiggle, 100 px up and to
//             the end: page n current; then setZoom('fit-page'): one zoom call to page n's fit (from 0.5, as on the
//             released builds: at most two, the page under the reading line current at its fit, a wiggle then quiet).
//             The arrival at the end, the sidebar and width rows there and the gap sweep on these documents are rows of
//             the fit-page boundary check (--boundary-docs s100,s300,s560,s600,ss4,ll4).
import { chromium, firefox, webkit } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import * as pdflib from 'pdf-lib';
import { END, hostSite, NAV, releasedDist, root, startServer, writeNavDocument } from './lib/viewer-host.mjs';
import { drawSearchDocument, expectedHits, rng, searchLayout } from './search-test-documents.mjs';

const { defaultViewerLabels: L } = await import('../packages/pdf-viewer/src/labels.ts');
const argv = process.argv.slice(2);
const option = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : fallback; };
const SEQUENCES = Number(option('--sequences', 30));
const SEED = Number(option('--seed', 1));
const [PART, PARTS] = option('--part', '1/1').split('/').map(Number);
const FROM = Math.floor(((PART - 1) * SEQUENCES) / PARTS), TO = Math.floor((PART * SEQUENCES) / PARTS);
const baseVersion = option('--base', '0.3.0');
const compare = !argv.includes('--no-compare');
const ONLY = option('--only', '') ? option('--only').split(',') : null;
const wanted = (name) => !ONLY || ONLY.includes(name);
const BOUNDARY_ON = option('--boundary-on', 'head');
const BOUNDARY_DOCS = option('--boundary-docs', 'd3,m5,x6,y7').split(',');
const BOUNDARY_ROWS = option('--boundary-rows', '') ? option('--boundary-rows').split('|') : null;
const rowWanted = (where) => !BOUNDARY_ROWS || BOUNDARY_ROWS.some((t) => where.includes(t));
const BOUNDARY_TRIES = Number(option('--boundary-tries', 1));
const BOUNDARY_SEED = Number(option('--boundary-seed', 0));
const [B_PART, B_PARTS] = option('--boundary-part', '1/1').split('/').map(Number);
const BOUNDARY_SWEEP = argv.includes('--boundary-sweep');
const END_PROBE = argv.includes('--end-probe');
const PROBE_NAME = "End (an animated scroll through the pages), then the sidebar button during End's animation";
if (END_PROBE && BOUNDARY_ON !== 'base') { console.error('--end-probe runs only with --boundary-on base'); process.exit(2); }
// --wheel-place-step (off by default; set only for Linux WebKit, which applies each 40 px wheel step over several
// frames): in the wheel rows, a reading place across a zoom that moved by at most one wheel step (40 px at the new
// zoom), the way the wheel goes and on the same page, is printed as allowed and counted instead of failing the row.
// Only the wheel rows can reach it: there the rest of the user's own step may land after the restore and before the
// first frame drawn at the new zoom; the scroll bar drags and the jumps are the check's own synchronous scrollTop
// writes, made whole within one step, and the rows with a sidebar or width change do not compare the place at all.
// The number of zoom calls, the current page's flips and the current page stay strict.
const WHEEL_PLACE_STEP = argv.includes('--wheel-place-step');
const work = path.resolve(option('--work', path.join(root, 'node_modules/.tmp/sidebar-check')));
mkdirSync(work, { recursive: true });
const logFile = path.join(work, 'log.txt');
writeFileSync(logFile, '');
const log = (...a) => { const s = a.join(' '); console.log(s); writeFileSync(logFile, s + '\n', { flag: 'a' }); };

const headDist = option('--head-dist') ? path.resolve(option('--head-dist')) : path.join(root, 'packages/pdf-viewer/dist');
if (!existsSync(path.join(headDist, 'index.js'))) { console.error('packages/pdf-viewer/dist is missing: run npm run build:packages'); process.exit(2); }
const DOCS = { d3: searchLayout(3, 31), d50: searchLayout(50, 32), d500: searchLayout(500, 33) };
mkdirSync(path.join(work, 'docs'), { recursive: true });
for (const [name, layout] of Object.entries(DOCS)) writeFileSync(path.join(work, 'docs', `${name}.pdf`), await drawSearchDocument(pdflib, layout));
await writeNavDocument(path.join(work, 'docs')); // n50: d50 with a bookmark and a comment leading to places on page 40
await writeNavDocument(path.join(work, 'docs'), 'e50', END); // e50: the same, leading to places low on page 50
// Documents with pages of several sizes, for the fit-page boundary cases: 'Page n, line l:' on every line that fits.
const P_A4 = [595.28, 841.89], L_A4 = [841.89, 595.28];
const MIXED = {
  m5: [P_A4, P_A4, P_A4, L_A4],
  x6: [L_A4, P_A4, P_A4, L_A4, P_A4, L_A4],
  y7: [[419.53, 595.28], P_A4, [612, 792], [841.89, 1190.55], [595.28, 100], P_A4, L_A4],
  l5: [P_A4, P_A4, L_A4, P_A4, P_A4], // these two are only opened at a page: l5 at its landscape page,
  e3: [L_A4, L_A4, P_A4], // e3 at its last page, taller than the scroll area at page 1's fit
  // a low last page (a strip 842 pt wide), and a portrait page after landscape ones (see "fit-page end")
  s100: [P_A4, P_A4, P_A4, [841.89, 100]],
  s300: [P_A4, P_A4, P_A4, [841.89, 300]],
  s560: [P_A4, P_A4, P_A4, [841.89, 560]],
  s600: [P_A4, P_A4, P_A4, [841.89, 600]],
  ss4: [P_A4, P_A4, [841.89, 300], [841.89, 300]],
  ll4: [L_A4, L_A4, L_A4, P_A4],
};
const linesOn = (h) => Math.max(1, Math.floor((h - 56) / 24) + 1); // lines at y = h - 40 - 24 l, above y 16
for (const [name, sizes] of Object.entries(MIXED)) {
  const doc = await pdflib.PDFDocument.create();
  const font = await doc.embedFont(pdflib.StandardFonts.Helvetica);
  sizes.forEach(([w, h], i) => {
    const page = doc.addPage([w, h]);
    for (let l = 0; l < linesOn(h); l++) page.drawText(`Page ${i + 1}, line ${l + 1}: lorem ipsum`, { x: 40, y: h - 40 - l * 24, size: 12, font });
  });
  writeFileSync(path.join(work, 'docs', `${name}.pdf`), await doc.save());
}

// ---- the page -----------------------------------------------------------------------------------------------------
let browser, port;
async function open(build, params) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`http://127.0.0.1:${port}/${build}/index.html?${params}`, { waitUntil: 'load' });
  const P = { context, page, errors, build };
  if (!/(^|&)file=none/.test(params)) await loaded(P, 1);
  return P;
}
const loaded = (P, n) => P.page.waitForFunction((n) => window.__rec.loads + window.__rec.errors >= n, n, { timeout: 30000 });
/** Settled: no search running, two frames drawn and the main thread quiet for a moment. */
async function settle(P, ms = 300) {
  await P.page.waitForFunction(() => !window.__viewer?.getSearchState?.().searching, null, { timeout: 60000 });
  await P.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await P.page.waitForTimeout(ms);
}

/** What the viewer shows now. */
const view = (P) => P.page.evaluate((sidebarLabel) => {
  const v = window.__viewer;
  const btn = document.querySelector(`.ui-topbar button[aria-label="${sidebarLabel}"]`);
  const aside = document.querySelector('.ui-sidebar');
  const tabs = aside ? [...aside.querySelectorAll('[role="tab"]')] : [];
  const a = document.activeElement;
  const sc = document.querySelector('.ui-viewer-scroll');
  const r = sc.getBoundingClientRect();
  const vis = { left: r.left + sc.clientLeft, top: r.top + sc.clientTop, right: r.left + sc.clientLeft + sc.clientWidth, bottom: r.top + sc.clientTop + sc.clientHeight };
  const on = [...document.querySelectorAll('.search-hit.on')].map((e) => { const b = e.getBoundingClientRect(); return { left: b.left, top: b.top, right: b.right, bottom: b.bottom }; });
  const pg = document.querySelector('.page');
  const thumbs = aside?.querySelector('.ui-thumbs');
  const focusOf = (el) => {
    if (!el || el === document.body) return 'body';
    if (el.id) return el.id;
    if (el.matches('.ui-viewer-scroll')) return 'scroller';
    if (el.matches('[role="tab"]')) return `tab:${tabs.indexOf(el)}`;
    if (el.closest('.ui-sidebar')) return 'pane';
    if (el === btn) return 'button';
    return `${el.tagName}.${el.className}`;
  };
  return {
    side: v.getSidebar ? v.getSidebar() : null, frozen: v.getSidebar ? Object.isFrozen(v.getSidebar()) : true,
    calls: window.__rec.side.slice(), gets: window.__rec.sideGets.slice(), callsFrozen: window.__rec.side.every((s) => Object.isFrozen(s)),
    button: btn ? { pressed: btn.getAttribute('aria-pressed'), title: btn.title, disabled: btn.disabled } : null,
    aside: !!aside, selected: tabs.map((t, i) => (t.getAttribute('aria-selected') === 'true' ? i : -1)).filter((i) => i >= 0),
    pane: aside ? [aside.querySelector('.ui-thumbs') && 'thumbnails', aside.querySelector('.ui-outline, .ui-outline-empty') && 'bookmarks', aside.querySelector('.ui-comments, .ui-comments-empty') && 'comments'].filter(Boolean) : [],
    focus: focusOf(a), scrollX, scrollY, vis, on,
    zoom: v.getZoom ? v.getZoom() : null, zoomCalls: window.__rec.zoom.length, lastZoom: window.__rec.zoom[window.__rec.zoom.length - 1] ?? null,
    scale: pg ? pg.getBoundingClientRect().width : 0, scrollTop: sc.scrollTop, page: v.getCurrentPage(), thumbsTop: thumbs ? thumbs.scrollTop : null,
    search: v.getSearchState ? v.getSearchState() : null,
  };
}, L.sidebar);

// ---- the reference model (the plan's table) -----------------------------------------------------------------------
const VIEWS = ['thumbnails', 'bookmarks', 'comments'];
const ABSENT = '__absent__';
const norm = (x) => ({ open: x?.open === true, view: VIEWS.includes(x?.view) ? x.view : 'thumbnails' });
const eq = (a, b) => a.open === b.open && a.view === b.view;
const show = (s) => (s ? `${s.open ? 'open' : 'closed'}/${s.view}` : String(s));
const held = (h) => h !== ABSENT && h !== undefined;
const setTarget = (x) => (cur) => (x === true || x === false ? { open: x, view: cur.view } : VIEWS.includes(x) ? { open: true, view: x } : null);
class Model {
  constructor(host, sidebar, doc) {
    this.host = host; this.ctl = held(host);
    this.drawn = this.ctl ? norm(host) : { open: sidebar !== false, view: typeof sidebar === 'string' && sidebar !== ABSENT ? sidebar : 'thumbnails' };
    this.state = this.drawn; this.chain = null; this.pending = []; this.calls = []; this.gets = [];
    this.doc = doc; this.policy = 'accept'; this.late = []; this.ask = false; this.focus = 'body';
  }
  answer(t) {
    if (!this.ask) return;
    if (this.policy === 'accept' || (this.policy === 'partial' && t.view !== 'comments')) this.host = t;
    else if (this.policy === 'late') this.late.push(t);
  }
  change(f) {
    if (!this.ctl) {
      const t = f(this.state);
      if (!t || eq(t, this.state)) return;
      this.state = t; this.pending.push(t);
      return;
    }
    const cur = this.chain ?? this.drawn, t = f(cur);
    if (!t || eq(t, cur)) return;
    this.chain = t; this.calls.push(t); this.gets.push(this.drawn); this.answer(t);
  }
  render() {
    const before = this.drawn, wasCtl = this.ctl;
    this.ctl = held(this.host);
    this.drawn = this.ctl ? norm(this.host) : wasCtl ? this.drawn : this.state;
    this.state = this.drawn; this.chain = null;
    if (this.focus === 'pane' || this.focus.startsWith('tab:')) {
      if (!(this.drawn.open && this.doc)) this.focus = this.doc ? 'scroller' : 'body';
      else if (this.focus === 'pane' && this.drawn.view !== before.view) this.focus = `tab:${VIEWS.indexOf(this.drawn.view)}`;
    }
    const list = this.pending;
    this.pending = [];
    for (const s of list) { this.calls.push(s); this.gets.push(this.state); this.answer(s); }
    if (held(this.host) !== this.ctl || (this.ctl && !eq(norm(this.host), this.drawn))) this.render();
  }
}

function checkState(m, now, toolbar, label) {
  const bad = [];
  if (!now.side || !eq(now.side, m.state)) bad.push(`getSidebar ${JSON.stringify(now.side)}, model ${show(m.state)}`);
  if (!now.frozen || !now.callsFrozen) bad.push('a state that is not frozen');
  const calls = now.calls.map(show).join(' '), want = m.calls.map(show).join(' ');
  if (calls !== want) bad.push(`onSidebarChange calls [${calls}], model [${want}]`);
  const gets = now.gets.map(show).join(' '), wantGets = m.gets.map(show).join(' ');
  if (gets !== wantGets) bad.push(`getSidebar() inside the calls [${gets}], model [${wantGets}]`);
  if (toolbar === 'all') {
    if (!now.button) bad.push('no sidebar button');
    else {
      if (now.button.pressed !== String(m.drawn.open)) bad.push(`button aria-pressed ${now.button.pressed}, drawn ${show(m.drawn)}`);
      if (now.button.title !== (m.drawn.open ? L.hideSidebar : L.showSidebar)) bad.push(`button title "${now.button.title}", drawn ${show(m.drawn)}`);
      if (now.button.disabled !== !m.doc) bad.push(`button disabled ${now.button.disabled} with ${m.doc ? 'a' : 'no'} document`);
    }
  } else if (now.button) bad.push(`a sidebar button with toolbar ${toolbar}`);
  const shown = m.drawn.open && !!m.doc;
  if (now.aside !== shown) bad.push(`sidebar ${now.aside ? 'present' : 'absent'}, drawn ${show(m.drawn)} with ${m.doc ? 'a' : 'no'} document`);
  if (now.aside) {
    const want = VIEWS.includes(m.drawn.view) ? [VIEWS.indexOf(m.drawn.view)] : [];
    if (now.selected.join() !== want.join()) bad.push(`selected tabs [${now.selected}], drawn ${show(m.drawn)}`);
    if (now.pane.join() !== (VIEWS.includes(m.drawn.view) ? m.drawn.view : '')) bad.push(`pane [${now.pane}], drawn ${show(m.drawn)}`);
  }
  if (m.focus !== 'other' && now.focus !== m.focus) bad.push(`focus on ${now.focus}, model ${m.focus}`);
  if (now.scrollX !== 0 || now.scrollY !== 0) bad.push(`the host page scrolled to ${now.scrollX}, ${now.scrollY}`);
  return bad.map((b) => `${label}: ${b}`);
}

/** The zoom reports of an event in a fit mode: getZoom() is the last call, no call repeats the one before, and a
 *  sidebar change alone gives one call when the factor changed and none when it did not. */
function checkZoom(before, now, calls, alone, label) {
  const bad = [];
  if (now.lastZoom && (now.lastZoom[0] !== now.zoom.zoom || now.lastZoom[1] !== now.zoom.scale)) bad.push(`getZoom ${JSON.stringify(now.zoom)}, last onZoomChange ${JSON.stringify(now.lastZoom)}`);
  let prev = before.lastZoom;
  for (const c of calls) { if (prev && c[0] === prev[0] && c[1] === prev[1]) bad.push(`an onZoomChange call without a change: ${JSON.stringify(c)}`); prev = c; }
  const changed = before.zoom.zoom !== now.zoom.zoom || before.zoom.scale !== now.zoom.scale;
  if (alone && calls.length !== (changed ? 1 : 0)) bad.push(`${calls.length} onZoomChange calls for ${changed ? 'a change' : 'no change'} (${JSON.stringify(calls)})`);
  return bad.map((b) => `${label}: zoom: ${b}`);
}

// ---- sequences ----------------------------------------------------------------------------------------------------
const SET_VALUES = [true, false, 'thumbnails', 'bookmarks', 'comments', true, false, 'bookmarks', 'comments', 'pages', null, 1, {}];
const STATES = VIEWS.flatMap((view) => [{ open: true, view }, { open: false, view }]);
const BAD_STATES = [{ open: 'yes', view: 'comments' }, { open: true, view: 'pages' }, {}, null];
const lbl = (x) => (x === ABSENT ? 'absent' : x === undefined ? 'undefined' : JSON.stringify(x));

// what the sequences exercised (so that a zero is not a zero from a check never made)
const stats = { events: 0, held: 0, calls: 0, focusMoved: 0, zoomChecks: 0, zoomChanged: 0, hitChecks: 0, hostButton: 0, fitSearchSettled: 0, windowJudged: 0, windowChanges: [0, 0, 0, 0] };
// ---- the window of a sidebar change during a search in 'fit-page' ----------------------------------------------------
// From before the search to after the reports stop: every frame (the current page and the scroll area's size) and, at each
// onZoomChange call, the page and the size at that moment. The rule, every part of which must hold, besides "at most 2
// calls" and "getZoom() the last call" (which stay): (a) each call's scale is the fit of the current page at the area's size at
// the call; (b) no call repeats the one before; (c) once the calls stop, getZoom() is the fit of the current page at the
// final size; (d) the calls are as many as the changes of "the fit of the current page at the current size" over all the
// samples (frames and call snapshots, by time); (e) the current page does not return to a page it left, unless the area's
// size changed since (a page's place in a new size is a new place).
const windowSampler = () => {
  const sc = document.querySelector('.ui-viewer-scroll'), t0 = performance.now();
  const W = (window.__w = { frames: [], calls: [], run: true });
  const snap = () => ({ t: performance.now() - t0, cur: window.__viewer.getCurrentPage(), w: sc.clientWidth, h: sc.clientHeight });
  const z = window.__rec.zoom, push = z.push;
  z.push = function (c) { W.calls.push({ ...snap(), call: c }); return push.call(this, c); };
  const tick = () => { if (!W.run) return; W.frames.push(snap()); requestAnimationFrame(tick); };
  tick();
};
const windowStop = () => {
  const W = window.__w, sc = document.querySelector('.ui-viewer-scroll');
  W.run = false;
  delete window.__rec.zoom.push;
  return { frames: W.frames, calls: W.calls, zoom: window.__viewer.getZoom(), cur: window.__viewer.getCurrentPage(), w: sc.clientWidth, h: sc.clientHeight };
};
// the search documents all have their third page turned
const searchFit = (cur, w, h) => { const [pw, ph] = cur === 3 ? L_A4 : P_A4; return Math.min(4, Math.max(0.25, Math.min((w - 48) / pw, (h - 40) / ph))); };
function judgeWindow(W) {
  const bad = [], fit = (s) => +searchFit(s.cur, s.w, s.h).toFixed(4);
  W.calls.forEach((c, i) => {
    if (Math.abs(c.call[1] - searchFit(c.cur, c.w, c.h)) > 1e-4) bad.push(`call ${i + 1} reported ${c.call[1].toFixed(4)}, the fit of page ${c.cur} at ${Math.round(c.w)} x ${Math.round(c.h)} px is ${searchFit(c.cur, c.w, c.h).toFixed(4)} (a)`);
    if (i && c.call[0] === W.calls[i - 1].call[0] && c.call[1] === W.calls[i - 1].call[1]) bad.push(`call ${i + 1} repeats call ${i} (${c.call[0]}, ${c.call[1].toFixed(4)}) (b)`);
  });
  const end = searchFit(W.cur, W.w, W.h);
  if (Math.abs(W.zoom.scale - end) > 1e-4) bad.push(`getZoom() ${W.zoom.scale.toFixed(4)} once the calls stopped, the fit of page ${W.cur} at ${Math.round(W.w)} x ${Math.round(W.h)} px is ${end.toFixed(4)} (c)`);
  const samples = [...W.frames, ...W.calls].sort((a, b) => a.t - b.t);
  let changes = 0, prev = null;
  for (const x of samples) { const f = fit(x); if (prev !== null && f !== prev) changes++; prev = f; }
  if (changes !== W.calls.length) bad.push(`${W.calls.length} calls for ${changes} changes of the current page's fit (d)`);
  const left = new Map();
  let last = null;
  for (const x of samples) {
    const size = `${x.w}x${x.h}`;
    if (last && x.cur !== last.cur) {
      if (left.get(x.cur) === size) { bad.push(`the current page went back to page ${x.cur} without a change of size (e)`); break; }
      left.set(last.cur, `${last.w}x${last.h}`);
    }
    last = x;
  }
  return { bad, changes };
}
const countWindow = (changes) => { stats.windowJudged++; stats.windowChanges[Math.min(changes, 3)]++; };
async function sequence(seed, ctlStart) {
  const r = rng(seed);
  const pick = (a) => a[Math.floor(r() * a.length)];
  const strict = r() < 0.5;
  const toolbar = pick(['all', 'all', 'noside', 'off']);
  const sidebar = pick([ABSENT, true, false, 'thumbnails', 'bookmarks', 'comments']);
  const host = ctlStart ? pick(STATES) : ABSENT;
  let doc = pick(['d3', 'd50', 'd50']);
  const params = `file=${doc}&toolbar=${toolbar}&below=1${strict ? '&strict=1' : ''}&sidebar=${sidebar === ABSENT ? 'absent' : sidebar}${ctlStart ? `&state=${encodeURIComponent(JSON.stringify(host))}` : ''}`;
  const P = await open('head', params);
  const m = new Model(host, sidebar, doc);
  const problems = [];
  const labels = [`seed ${seed}: ${params}`];
  const syncAsk = async () => { m.ask = m.ctl; await P.page.evaluate(([ask, policy]) => { window.__side.ask = ask; window.__side.policy = policy; }, [m.ask, m.policy]); };
  let loads = 1;
  const n = 1 + Math.floor(r() * 25);
  try {
    problems.push(...checkState(m, await view(P), toolbar, 'after mount'));
    for (let e = 0; e < n && problems.length === 0; e++) {
      const k = r();
      let label = '', sideChange = false, alone = true, hostButton = false, hitCheck = false, fitSearch = false;
      await syncAsk();
      const before = await view(P);
      if (k < 0.18) {
        // a ref call from the host button, which has the focus
        const x = pick(SET_VALUES);
        label = `host button: setSidebar(${lbl(x)})`;
        m.change(setTarget(x));
        await P.page.evaluate((x) => { window.__action = () => window.__viewer.setSidebar(x); }, x);
        await P.page.click('#host-button');
        m.focus = 'host-button'; hostButton = await P.page.evaluate(() => document.activeElement?.id); sideChange = true;
      } else if (k < 0.3) {
        // two or three calls in one timer, getSidebar() and the number of calls read after each
        const actions = [];
        const count = 2 + Math.floor(r() * 2);
        for (let i = 0; i < count; i++) {
          const j = r();
          if (j < 0.6) actions.push({ k: 'set', x: pick(SET_VALUES) });
          else if (j < 0.8) actions.push({ k: 'state', x: r() < 0.75 ? pick(STATES) : pick([...BAD_STATES, ABSENT, undefined]) });
          else actions.push({ k: 'zoom', x: pick([2, 'fit-width', 'fit-page']) });
        }
        label = `timer: ${actions.map((a) => (a.k === 'set' ? `setSidebar(${lbl(a.x)})` : a.k === 'state' ? `host state ${lbl(a.x)}` : `setZoom(${lbl(a.x)})`)).join(' + ')}`;
        const want = [];
        for (const a of actions) {
          if (a.k === 'set') { m.change(setTarget(a.x)); want.push({ get: show(m.state), calls: m.calls.length }); } else if (a.k === 'state') m.host = a.x;
        }
        const got = await P.page.evaluate((actions) => new Promise((resolve) => setTimeout(() => {
          const out = [];
          for (const a of actions) {
            if (a.k === 'set') { window.__viewer.setSidebar(a.x); const s = window.__viewer.getSidebar(); out.push({ get: `${s.open ? 'open' : 'closed'}/${s.view}`, calls: window.__rec.side.length }); }
            else if (a.k === 'state') window.__setSidebarState(a.x);
            else window.__viewer.setZoom(a.x);
          }
          resolve(out);
        }, 0)), actions);
        if (JSON.stringify(got) !== JSON.stringify(want)) problems.push(`event ${e + 1} (${label}): inside the timer ${JSON.stringify(got)}, model ${JSON.stringify(want)}`);
        sideChange = true; alone = !actions.some((a) => a.k === 'zoom');
      } else if (k < 0.4) {
        label = 'built-in button';
        if (before.button && !before.button.disabled) {
          m.change((cur) => ({ open: !cur.open, view: cur.view }));
          await P.page.click(`.ui-topbar button[aria-label="${L.sidebar}"]`);
          m.focus = 'other';
        }
        sideChange = true;
      } else if (k < 0.5) {
        const i = Math.floor(r() * 3);
        label = `tab ${VIEWS[i]}`;
        if (before.aside) {
          m.change(() => ({ open: true, view: VIEWS[i] }));
          await P.page.click(`.ui-sidebar [role="tab"]:nth-of-type(${i + 1})`);
          m.focus = `tab:${i}`;
        }
        sideChange = true;
      } else if (k < 0.6) {
        // the host changes its sidebarState from the host button
        const x = r() < 0.7 ? pick(STATES) : r() < 0.5 ? pick(BAD_STATES) : pick([ABSENT, undefined, held(m.host) ? { ...m.host } : pick(STATES)]);
        label = `host button: host state ${lbl(x)}`;
        m.host = x;
        await P.page.evaluate((x) => { window.__action = () => window.__setSidebarState(x); }, x);
        await P.page.click('#host-button');
        m.focus = 'host-button'; hostButton = await P.page.evaluate(() => document.activeElement?.id); sideChange = true;
      } else if (k < 0.64) {
        m.policy = pick(['accept', 'accept', 'ignore', 'partial', 'late']);
        label = `policy ${m.policy}`;
      } else if (k < 0.68) {
        label = `late answers (${m.late.length})`;
        const list = m.late.splice(0);
        await P.page.evaluate(() => { window.__action = () => window.__applyLate(); });
        await P.page.click('#host-button');
        // each answer is its own render (the host button runs them one after another in one click: one render)
        if (list.length) m.host = list[list.length - 1];
        m.focus = 'host-button'; sideChange = true;
      } else if (k < 0.76) {
        // the focus into the sidebar, then a change from a timer (the focus is not on a host button)
        const into = await P.page.evaluate(([pane, i]) => {
          const aside = document.querySelector('.ui-sidebar');
          const t = aside?.querySelector('.ui-thumb-body, .ui-comments-bar input');
          if (t && pane) { t.focus({ preventScroll: true }); return 'pane'; }
          const tab = aside?.querySelectorAll('[role="tab"]')[i];
          if (tab) { tab.focus({ preventScroll: true }); return `tab:${i}`; }
          return null;
        }, [r() < 0.6, Math.floor(r() * 3)]);
        if (into) m.focus = into;
        const x = pick(SET_VALUES);
        label = `focus into the sidebar (${into}), then timer: setSidebar(${lbl(x)})`;
        m.change(setTarget(x));
        await P.page.evaluate((x) => new Promise((res) => setTimeout(() => { window.__viewer.setSidebar(x); res(); }, 0)), x);
        sideChange = true;
      } else if (k < 0.84) {
        const d = pick(['d3', 'd50', 'none', 'notpdf']);
        const x = pick(SET_VALUES);
        label = `document ${d} + timer: setSidebar(${lbl(x)}) while it loads`;
        const reload = d !== doc || d === 'notpdf';
        if (reload) m.doc = null;
        await P.page.evaluate(([d, x]) => new Promise((res) => setTimeout(() => { window.__open(d); window.__viewer.setSidebar(x); res(); }, 0)), [d, x]);
        m.change(setTarget(x));
        m.render();
        if (reload && d !== 'none') { loads++; await loaded(P, loads); }
        doc = d;
        m.doc = DOCS[d] ? d : null;
        alone = false;
      } else if (k < 0.92 && m.doc) {
        // a sidebar change while a search runs; once it ends, the current hit is in view
        const big = r() < 0.5;
        if (big && doc !== 'd500') { m.doc = null; m.render(); await P.page.evaluate(() => window.__open('d500')); loads++; await loaded(P, loads); doc = 'd500'; m.doc = 'd500'; m.render(); }
        const x = pick([true, false, 'bookmarks', 'thumbnails']);
        const delay = pick([0, 30, 30, 120]);
        label = `search('zigzag') on ${doc}, setSidebar(${lbl(x)}) ${delay} ms later`;
        if (doc === 'd500') await settle(P);
        const after = await view(P); // the zoom after the document change, before the search
        Object.assign(before, { zoom: after.zoom, lastZoom: after.lastZoom, zoomCalls: after.zoomCalls });
        if (before.zoom?.zoom === 'fit-page') await P.page.evaluate(windowSampler);
        const running = await P.page.evaluate(([x, delay]) => new Promise((res) => {
          const v = window.__viewer;
          v.search('zigzag');
          setTimeout(() => { const s = v.getSearchState().searching; v.setSidebar(x); res(s); }, delay);
        }), [x, delay]);
        m.change(setTarget(x));
        hitCheck = running && expectedHits(DOCS[doc], 'zigzag').length > 0;
        if (!running) label += ' (the search had ended)';
        sideChange = true;
        fitSearch = before.zoom?.zoom === 'fit-page';
      } else {
        label = 'wait';
      }
      if (!label.startsWith('document')) m.render();
      await settle(P);
      const now = await view(P);
      const where = `event ${e + 1} (${label})`;
      labels.push(label);
      problems.push(...checkState(m, now, toolbar, where));
      stats.events++;
      if (m.ctl) stats.held++;
      if ((before.focus === 'pane' || before.focus.startsWith('tab:')) && (now.focus === 'scroller' || (before.focus === 'pane' && now.focus.startsWith('tab:')))) stats.focusMoved++;
      if (hostButton) {
        stats.hostButton++;
        if (hostButton !== 'host-button') problems.push(`${where}: focus on ${hostButton} at once`);
        await P.page.waitForTimeout(500);
        const later = await view(P);
        if (later.focus !== 'host-button') problems.push(`${where}: focus on ${later.focus} 500 ms later`);
      }
      if (sideChange && fitSearch) {
        // A sidebar change during a search in 'fit-page' can give two real changes: the search's move to a page of
        // another size and the sidebar's width. The model expects one, so here the reports must stop (none for 1 s,
        // within 15 s), be at most two, and getZoom() must equal the last one. At fit-width the full rule holds.
        const t0 = Date.now();
        let n = now.zoomCalls;
        for (;;) {
          await P.page.waitForTimeout(1000);
          const n2 = await P.page.evaluate(() => window.__rec.zoom.length);
          if (n2 === n) break;
          n = n2;
          if (Date.now() - t0 > 15000) { problems.push(`${where}: zoom: still changing 15 s after the search`); break; }
        }
        const window_ = await P.page.evaluate(windowStop), judged = judgeWindow(window_);
        problems.push(...judged.bad.map((b) => `${where}: zoom: ${b}`));
        countWindow(judged.changes);
        const settled = await view(P);
        problems.push(...checkZoom(settled, settled, [], false, where));
        if (settled.zoomCalls - before.zoomCalls > 2) problems.push(`${where}: zoom: ${settled.zoomCalls - before.zoomCalls} onZoomChange calls after a sidebar change during a search, at most 2 wanted`);
        stats.zoomChecks++;
        stats.fitSearchSettled++;
      } else if (sideChange && typeof before.zoom?.zoom === 'string') {
        const calls = await P.page.evaluate((from) => window.__rec.zoom.slice(from), before.zoomCalls);
        problems.push(...checkZoom(before, now, calls, alone, where));
        stats.zoomChecks++;
        if (calls.length) stats.zoomChanged++;
      }
      if (hitCheck) {
        stats.hitChecks++;
        if (!now.on.length) problems.push(`${where}: no current highlight`);
        for (const o of now.on) {
          if (o.left < now.vis.left - 0.5 || o.right > now.vis.right + 0.5 || o.top < now.vis.top - 0.5 || o.bottom > now.vis.bottom + 0.5) {
            problems.push(`${where}: the current hit ${JSON.stringify([o.left, o.top, o.right, o.bottom].map(Math.round))} is outside the scroll area ${JSON.stringify(Object.values(now.vis).map(Math.round))}`);
          }
        }
      }
      if (P.errors.length) problems.push(`${where}: page errors: ${P.errors.slice(0, 2).join('; ')}`);
    }
  } catch (e) {
    problems.push(`error: ${String(e).split('\n')[0]}`);
  }
  stats.calls += m.calls.length;
  await P.context.close();
  return problems.length ? [labels.join(', '), ...problems.slice(0, 6)] : [];
}

// ---- a host that uses none of the new members: this build against the released one ------------------------------
const WALK_TOOLBARS = ['all', 'withside', 'noside'];
async function walk(build, params) {
  const P = await open(build, `file=d50&callback=0&${params}`);
  await settle(P, 500);
  const steps = [];
  const snap = async (label) => {
    const v = await view(P);
    steps.push({ label, aside: v.aside, selected: v.selected.join(), pressed: v.button?.pressed ?? null, title: v.button?.title ?? null, scale: Math.round(v.scale * 10) / 10,
      scrollTop: v.scrollTop, page: v.page, focus: v.focus, thumbsTop: v.thumbsTop, scrollY: v.scrollY, scrollX: v.scrollX });
  };
  const button = `.ui-topbar button[aria-label="${L.sidebar}"]`;
  await snap('start');
  const hasButton = await P.page.$(button);
  if (hasButton) { await P.page.click(button); await settle(P); await snap('button'); }
  for (let i = 0; i < 3; i++) {
    if (await P.page.$('.ui-sidebar')) { await P.page.click(`.ui-sidebar [role="tab"]:nth-of-type(${i + 1})`); await settle(P); await snap(`tab ${VIEWS[i]}`); }
  }
  if (hasButton) { await P.page.click(button); await settle(P); await snap('button again'); }
  if (await P.page.$('.ui-sidebar') && !(await P.page.$('.ui-thumbs'))) { await P.page.click('.ui-sidebar [role="tab"]:nth-of-type(1)'); await settle(P); await snap('tab thumbnails again'); }
  for (const p of [30, 5]) { await P.page.evaluate((p) => window.__viewer.goToPage(p), p); await settle(P, 500); await snap(`goToPage(${p})`); }
  await P.page.evaluate(() => { document.querySelector('.ui-viewer-scroll').scrollTop += 2500; });
  await settle(P, 500);
  await snap('scroll area scrolled');
  await P.page.evaluate(() => window.__open('d3'));
  await loaded(P, 2); await settle(P, 500); await snap('document d3');
  await P.page.evaluate(() => window.__open('d50'));
  await loaded(P, 3); await settle(P, 500); await snap('document d50 again');
  if (P.errors.length) steps.push({ label: 'page errors', errors: P.errors.slice(0, 2) });
  await P.context.close();
  return steps;
}
async function compareWithBase() {
  const bad = [];
  let rows = 0;
  const rowsOf = [];
  for (const sidebar of ['absent', 'true', 'false', 'thumbnails', 'bookmarks', 'comments']) for (const toolbar of WALK_TOOLBARS) rowsOf.push([`sidebar ${sidebar}, toolbar ${toolbar}`, `sidebar=${sidebar}&toolbar=${toolbar}`]);
  // neither new prop, and both given as undefined: each against the released build without them
  rowsOf.push(['no new props', 'sidebar=absent&toolbar=all'], ['sidebarState and onSidebarChange given as undefined', 'sidebar=absent&toolbar=all&explicit=1', 'sidebar=absent&toolbar=all']);
  for (const [name, params, baseParams] of rowsOf) {
    let a, b;
    try {
      a = await walk('base', baseParams ?? params);
      b = await walk('head', params);
    } catch (e) {
      bad.push(`${name}: ${String(e).split('\n')[0]}`);
      continue;
    }
    rows++;
    if (a.length !== b.length) { bad.push(`${name}: ${b.length} steps, released ${a.length} (${b.map((s) => s.label)} / ${a.map((s) => s.label)})`); continue; }
    a.forEach((s, i) => {
      const t = b[i];
      for (const key of Object.keys(s)) {
        if (key === 'label') continue;
        const near = key === 'scrollTop' || key === 'thumbsTop' ? (s[key] === null ? t[key] === null : t[key] !== null && Math.abs(s[key] - t[key]) <= 1) : JSON.stringify(s[key]) === JSON.stringify(t[key]);
        if (!near) bad.push(`${name}, ${s.label}: ${key} ${JSON.stringify(t[key])}, released ${JSON.stringify(s[key])}`);
      }
    });
  }
  return { bad, rows };
}

/** With the viewer's lower half below the window: the released list scrolls the host page, this build's does not. */
async function hostPageScroll() {
  const out = {};
  for (const build of ['base', 'head']) {
    const r = [];
    // thumbnails open, then page 30; and page 30, then opened by the button
    let P = await open(build, 'file=d50&toolbar=all&below=1&sidebar=thumbnails&callback=0');
    await settle(P, 500);
    await P.page.evaluate(() => window.__viewer.goToPage(30));
    await settle(P, 500);
    r.push((await view(P)).scrollY);
    await P.context.close();
    P = await open(build, 'file=d50&toolbar=all&below=1&sidebar=false&callback=0');
    await settle(P, 500);
    await P.page.evaluate(() => window.__viewer.goToPage(30));
    await settle(P, 500);
    await P.page.evaluate((label) => document.querySelector(`.ui-topbar button[aria-label="${label}"]`).click(), L.sidebar);
    await settle(P, 500);
    r.push((await view(P)).scrollY);
    await P.context.close();
    out[build] = r;
  }
  return out;
}

/** Fixed cases at fit-width: search('zigzag'), and 30 ms later the sidebar opened or closed while the search runs;
 *  once the search ends, the current hit is inside the scroll area and the zoom was reported once. */
async function sidebarDuringSearch() {
  const bad = [];
  for (const doc of ['d50', 'd500']) {
    for (const [start, x] of [['false', true], ['true', false], ['false', 'bookmarks']]) {
      const where = `${doc}, sidebar ${start}, setSidebar(${JSON.stringify(x)}) 30 ms after search('zigzag')`;
      const P = await open('head', `file=${doc}&toolbar=all&sidebar=${start}`);
      await settle(P, 500);
      const before = await view(P);
      const running = await P.page.evaluate((x) => new Promise((res) => {
        const v = window.__viewer;
        v.search('zigzag');
        setTimeout(() => { const s = v.getSearchState().searching; v.setSidebar(x); res(s); }, 30);
      }), x);
      await settle(P, 500);
      const now = await view(P);
      const calls = await P.page.evaluate((from) => window.__rec.zoom.slice(from), before.zoomCalls);
      if (!running) bad.push(`${where}: the search had ended before the sidebar change`);
      if (!now.on.length) bad.push(`${where}: no current highlight`);
      for (const o of now.on) {
        if (o.left < now.vis.left - 0.5 || o.right > now.vis.right + 0.5 || o.top < now.vis.top - 0.5 || o.bottom > now.vis.bottom + 0.5) {
          bad.push(`${where}: the current hit ${JSON.stringify([o.left, o.top, o.right, o.bottom].map(Math.round))} is outside the scroll area ${JSON.stringify(Object.values(now.vis).map(Math.round))}`);
        }
      }
      bad.push(...checkZoom(before, now, calls, true, where));
      await P.context.close();
    }
  }
  return bad;
}

/** Measures of the scroll area and of page `n`, in CSS pixels of the window. */
const geo = (P, n) => P.page.evaluate((n) => {
  const sc = document.querySelector('.ui-viewer-scroll'), r = sc.getBoundingClientRect();
  const p = document.querySelector(`.page[data-page-number="${n}"]`)?.getBoundingClientRect();
  return { top: r.top + sc.clientTop, h: sc.clientHeight, scrollTop: sc.scrollTop, max: sc.scrollHeight - sc.clientHeight, p: p ? p.top : null, cur: window.__viewer.getCurrentPage(), scale: window.__viewer.getZoom().scale };
}, n);
/** Page `n` shown: its top edge 0 to 40 px below the scroll area's top and the current page; where the scroll range
 *  ends first, the scroll is at its end with the page's top edge in view. */
async function pageShown(P, n, where) {
  const g = await geo(P, n);
  if (g.p === null) return [`${where}: page ${n} is not in the DOM`];
  const top = g.p - g.top;
  if (top >= -0.5 && top <= 40.5) return g.cur === n ? [] : [`${where}: page ${n} at the top, but getCurrentPage() is ${g.cur}`];
  if (top > 0 && top < g.h && g.scrollTop >= g.max - 1) return [];
  return [`${where}: page ${n}'s top edge is ${Math.round(top)} px below the scroll area's top, 0 to 40 wanted (current page ${g.cur}, scale ${+g.scale.toFixed(3)})`];
}
/** A place (`top` in display units of page `n`) inside the scroll area's visible part, and the current page. */
async function placeShown(P, n, top, where) {
  const g = await geo(P, n);
  if (g.p === null) return [`${where}: page ${n} is not in the DOM`];
  const y = g.p + top * g.scale - g.top;
  if (y < -0.5 || y > g.h + 0.5) return g.scrollTop >= g.max - 1 && y > 0 && y < g.h ? [] : [`${where}: the place (page ${n}, y ${top}) is ${Math.round(y)} px below the scroll area's top, outside 0 to ${g.h}`];
  return g.cur !== n && g.scrollTop < g.max - 1 ? [`${where}: the place is in view, but getCurrentPage() is ${g.cur}`] : [];
}
/** Waits until no zoom report has come for one second (at most 15 s), then reads the view. */
async function quiet(P) {
  let n = await P.page.evaluate(() => window.__rec.zoom.length);
  for (let t = 0; t < 15; t++) {
    await P.page.waitForTimeout(1000);
    const n2 = await P.page.evaluate(() => window.__rec.zoom.length);
    if (n2 === n) break;
    n = n2;
  }
  return view(P);
}
const hitInView = (now, where) => {
  if (!now.on.length) return [`${where}: no current highlight`];
  return now.on.filter((o) => o.left < now.vis.left - 0.5 || o.right > now.vis.right + 0.5 || o.top < now.vis.top - 0.5 || o.bottom > now.vis.bottom + 0.5)
    .map((o) => `${where}: the current hit ${JSON.stringify([o.left, o.top, o.right, o.bottom].map(Math.round))} is outside the scroll area ${JSON.stringify(Object.values(now.vis).map(Math.round))}`);
};

/** Fixed cases where a zoom and a sidebar change or a sidebar click meet (see "zoom with the sidebar" above). */
async function zoomWithSidebar() {
  const bad = [];
  let cases = 0, pending = 0;
  const zs = (z) => JSON.stringify(z);
  const start = async (params, z) => {
    const P = await open('head', `${params}&toolbar=all`);
    await settle(P, 500);
    await P.page.evaluate((z) => window.__viewer.setZoom(z), z === 2 ? 'fit-width' : z === 'fit-width' ? 1 : 'fit-width');
    await settle(P, 500);
    return P;
  };
  // setZoom(z) and a click in the sidebar, in one task
  for (const z of [2, 'fit-width', 'fit-page']) {
    for (const [doc, view0, sel, check] of [
      ['d50', 'thumbnails', '.ui-thumb-body', (P, w) => pageShown(P, NAV.page, w)],
      ['n50', 'bookmarks', '.ui-outline-item', (P, w) => placeShown(P, NAV.page, NAV.bookmark, w)],
      ['n50', 'comments', '.ui-comment', (P, w) => placeShown(P, NAV.page, NAV.comment, w)],
    ]) {
      const where = `${doc}, setZoom(${zs(z)}) and a click on ${view0 === 'thumbnails' ? 'thumbnail 40' : `the ${view0.slice(0, -1)} to page 40`} in one task`;
      const P = await start(`file=${doc}&sidebar=${view0}`, z);
      await P.page.waitForFunction(([sel, n]) => document.querySelectorAll(`.ui-sidebar ${sel}`).length >= n, [sel, view0 === 'thumbnails' ? 40 : 1], { timeout: 30000 });
      const before = await view(P);
      await P.page.evaluate(([z, sel, i]) => { window.__viewer.setZoom(z); document.querySelectorAll(`.ui-sidebar ${sel}`)[i].click(); }, [z, sel, view0 === 'thumbnails' ? NAV.page - 1 : 0]);
      await settle(P, 500);
      const now = await quiet(P);
      bad.push(...(await check(P, where)));
      bad.push(...checkZoom(before, now, await P.page.evaluate((from) => window.__rec.zoom.slice(from), before.zoomCalls), true, where));
      if (P.errors.length) bad.push(`${where}: page errors: ${P.errors.slice(0, 2).join('; ')}`);
      cases++;
      await P.context.close();
    }
  }
  // the sidebar opened in a fit mode, then thumbnail 40 clicked before the resize zoom is reported
  for (const z of ['fit-width', 'fit-page']) {
    const where = `d50 at ${zs(z)}, setSidebar('thumbnails') then thumbnail 40 clicked as soon as it is drawn`;
    const P = await start('file=d50&sidebar=false', z);
    await P.page.evaluate((z) => window.__viewer.setZoom(z), z);
    await settle(P, 500);
    const before = await view(P);
    const early = await P.page.evaluate((i) => new Promise((res) => {
      const n0 = window.__rec.zoom.length;
      const mo = new MutationObserver(() => {
        const t = document.querySelectorAll('.ui-sidebar .ui-thumb-body')[i];
        if (!t) return;
        mo.disconnect();
        const e = window.__rec.zoom.length === n0;
        t.click();
        res(e);
      });
      mo.observe(document.body, { childList: true, subtree: true });
      window.__viewer.setSidebar('thumbnails');
    }), NAV.page - 1);
    await settle(P, 500);
    const now = await quiet(P);
    const calls = await P.page.evaluate((from) => window.__rec.zoom.slice(from), before.zoomCalls);
    if (early && calls.length) pending++;
    if (!early) bad.push(`${where}: the zoom was reported before the click (the case is not tested)`);
    bad.push(...(await pageShown(P, NAV.page, where)));
    bad.push(...checkZoom(before, now, calls, true, where));
    if (P.errors.length) bad.push(`${where}: page errors: ${P.errors.slice(0, 2).join('; ')}`);
    cases++;
    await P.context.close();
  }
  // setSidebar(x) and search('zigzag') in one task, warm pages, a fit mode
  for (const z of ['fit-width', 'fit-page']) {
    for (const [s0, x] of [['false', 'thumbnails'], ['thumbnails', false], ['false', 'bookmarks']]) {
      const where = `d50 warm at ${zs(z)}, sidebar ${s0}, setSidebar(${zs(x)}) and search('zigzag') in one task`;
      const P = await start(`file=d50&sidebar=${s0}`, z);
      await P.page.evaluate((z) => window.__viewer.setZoom(z), z);
      await settle(P, 500);
      await P.page.evaluate(() => window.__viewer.search('zigzag'));
      await settle(P, 300);
      await P.page.evaluate(() => { window.__viewer.search(''); window.__viewer.goToPage(1); });
      await settle(P, 500);
      const before = await view(P);
      await P.page.evaluate((x) => { window.__viewer.setSidebar(x); window.__viewer.search('zigzag'); }, x);
      await settle(P, 500);
      const now = await quiet(P);
      bad.push(...hitInView(now, where));
      bad.push(...checkZoom(before, now, await P.page.evaluate((from) => window.__rec.zoom.slice(from), before.zoomCalls), true, where));
      if (P.errors.length) bad.push(`${where}: page errors: ${P.errors.slice(0, 2).join('; ')}`);
      cases++;
      await P.context.close();
    }
  }
  return { bad, cases, pending };
}

/** Fixed cases (see "resize with the sidebar" above): the sidebar opened or closed through the handle or the prop, and
 *  a scroll target set in the same task, before the fit zoom that follows the new width is drawn. */
async function resizeWithSidebar() {
  const bad = [];
  let cases = 0, late = 0;
  const ways = [
    ['setSidebar()', ''],
    ['setSidebar(), the host holding the state and accepting', 'ask'],
    ['the host setting sidebarState', 'prop'],
  ];
  const targets = [
    { name: 'goToPage(40)', doc: 'd50', view: 'thumbnails', call: ['goTo', 40], check: (P, w) => pageShown(P, 40, w), page: 40 },
    { name: 'goToPage(50)', doc: 'd50', view: 'thumbnails', call: ['goTo', 50], check: (P, w) => pageShown(P, 50, w), page: 50 },
    { name: "searchNext() to the hit on page 50 ('zigzag', warm pages)", doc: 'd50', view: 'thumbnails', call: ['next'], hit: true },
    { name: 'thumbnail 50', doc: 'd50', view: 'thumbnails', click: ['.ui-sidebar .ui-thumb-body', 49], check: (P, w) => pageShown(P, 50, w), page: 50 },
    { name: `the bookmark to page 50 (top ${Math.round(END.bookmark)})`, doc: 'e50', view: 'bookmarks', click: ['.ui-sidebar .ui-outline-item', 0], check: (P, w) => placeShown(P, 50, END.bookmark, w), page: 50 },
  ];
  for (const z of ['fit-width', 'fit-page']) {
    const width = z === 'fit-width' ? 1000 : 600; // at 600 px the width limits fit-page, so the zoom changes with it
    for (const [wayName, way] of ways) {
      for (const opening of [false, true]) {
        for (const t of targets) {
          const where = `${t.doc} at ${z}, the sidebar ${opening ? 'opened' : 'closed'} by ${wayName} and ${t.name} in one task`;
          const st = { open: !opening, view: t.view };
          const P = await open('head', `file=${t.doc}&toolbar=all&width=${width}&sidebar=${t.view}${way ? `&state=${encodeURIComponent(JSON.stringify(st))}` : ''}`);
          try {
            await settle(P, 500);
            if (way === 'ask') await P.page.evaluate(() => { window.__side.ask = true; });
            if (!way && opening) { await P.page.evaluate(() => window.__viewer.setSidebar(false)); await settle(P, 300); }
            await P.page.evaluate((z) => window.__viewer.setZoom(z), z);
            await settle(P, 500);
            await quiet(P);
            if (t.hit) {
              await P.page.evaluate(() => window.__viewer.search('zigzag'));
              await settle(P, 300);
            }
            if (t.click && !opening) await P.page.waitForFunction(([sel, i]) => document.querySelectorAll(sel).length > i, t.click, { timeout: 30000 });
            const before = await view(P);
            const early = await P.page.evaluate(([way, opening, t, view0]) => new Promise((res) => {
              const v = window.__viewer, n0 = window.__rec.zoom.length;
              const change = () => {
                const to = { open: opening, view: view0 };
                if (way === 'prop') window.__setSidebarState(to); else v.setSidebar(opening ? view0 : false);
              };
              const target = () => {
                if (t.click) document.querySelectorAll(t.click[0])[t.click[1]].click();
                else if (t.call[0] === 'goTo') v.goToPage(t.call[1]);
                else v.searchNext();
              };
              if (t.click && opening) {
                // the part to click is drawn by the change: click it as soon as it is there
                const mo = new MutationObserver(() => {
                  const el = document.querySelectorAll(t.click[0])[t.click[1]];
                  if (!el) return;
                  mo.disconnect();
                  const e = window.__rec.zoom.length === n0;
                  el.click();
                  res(e);
                });
                mo.observe(document.body, { childList: true, subtree: true });
                change();
                return;
              }
              if (t.click) { target(); change(); } else { change(); target(); }
              res(true);
            }), [way, opening, { click: t.click, call: t.call }, t.view]);
            await settle(P, 500);
            const now = await quiet(P);
            const calls = await P.page.evaluate((from) => window.__rec.zoom.slice(from), before.zoomCalls);
            if (!calls.length) bad.push(`${where}: the zoom did not change (the case is not tested)`);
            if (!early) {
              // the Bookmarks pane reads the outline each time it is shown: its items come after the zoom is reported
              if (t.view === 'bookmarks') late++;
              else bad.push(`${where}: the zoom was reported before the click (the case is not tested)`);
            }
            if (t.hit) bad.push(...hitInView(now, where));
            else {
              bad.push(...(await t.check(P, where)));
              const x = await P.page.evaluate((n) => { const sc = document.querySelector('.ui-viewer-scroll'), a = sc.getBoundingClientRect(), p = document.querySelector(`.page[data-page-number="${n}"]`)?.getBoundingClientRect(); return p ? { left: p.left - a.left - sc.clientLeft, w: sc.clientWidth } : null; }, t.page);
              if (x && (x.left < -0.5 || x.left >= x.w)) bad.push(`${where}: page ${t.page}'s left edge is ${Math.round(x.left)} px from the scroll area's left, outside 0 to ${x.w}`);
            }
            bad.push(...checkZoom(before, now, calls, true, where));
            if (P.errors.length) bad.push(`${where}: page errors: ${P.errors.slice(0, 2).join('; ')}`);
            cases++;
          } finally { await P.context.close(); }
        }
      }
    }
  }
  return { bad, cases, late };
}

/** Fixed cases, the viewer's lower half below the window: the focus inside the sidebar (on a thumbnail, or in the
 *  comments' filter), then the part removed by a close or a view change, through the handle or the controlled prop:
 *  the focus goes to the pages or to the new tab, never to body, and the host page does not scroll. */
async function focusMoves() {
  const bad = [];
  const cases = [
    ['thumbnails', '.ui-thumb-body', false, 'ref', false, 'scroller'],
    ['thumbnails', '.ui-thumb-body', false, 'ref', 'bookmarks', 'tab:1'],
    ['comments', '.ui-comments-bar input', false, 'ref', false, 'scroller'],
    ['comments', '.ui-comments-bar input', false, 'ref', 'thumbnails', 'tab:0'],
    ['thumbnails', '.ui-thumb-body', true, 'prop', { open: false, view: 'thumbnails' }, 'scroller'],
    ['comments', '.ui-comments-bar input', true, 'prop', { open: true, view: 'bookmarks' }, 'tab:1'],
    ['bookmarks', '[role="tab"]', true, 'prop', { open: false, view: 'bookmarks' }, 'scroller'],
  ];
  for (const [view0, sel, held0, how, to, want] of cases) {
    const where = `focus in ${sel} on ${view0}, ${how === 'ref' ? `setSidebar(${JSON.stringify(to)})` : `sidebarState ${JSON.stringify(to)}`}`;
    const P = await open('head', `file=d50&toolbar=all&below=1${held0 ? `&state=${encodeURIComponent(JSON.stringify({ open: true, view: view0 }))}` : `&sidebar=${view0}`}`);
    await settle(P, 500);
    await P.page.waitForSelector(`.ui-sidebar ${sel}`, { timeout: 10000 }).catch(() => {});
    const focused = await P.page.evaluate((sel) => { const e = document.querySelector(`.ui-sidebar ${sel}`); e?.focus({ preventScroll: true }); return !!e && document.activeElement === e; }, sel);
    await P.page.evaluate(([how, to]) => new Promise((res) => setTimeout(() => { if (how === 'ref') window.__viewer.setSidebar(to); else window.__setSidebarState(to); res(); }, 0)), [how, to]);
    await settle(P, 500);
    const now = await view(P);
    if (!focused) bad.push(`${where}: could not put the focus there`);
    if (now.focus !== want) bad.push(`${where}: focus on ${now.focus}, expected ${want}`);
    if (now.scrollX !== 0 || now.scrollY !== 0) bad.push(`${where}: the host page scrolled to ${now.scrollX}, ${now.scrollY}`);
    await P.context.close();
  }
  return { bad, cases: cases.length };
}

/** A host file written for the released types compiles against the released and this build's types. */
function hostTypes(baseDistDir) {
  const dir = path.join(work, 'types');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'host.tsx'), `import { createRef } from 'react';
import { PdfViewer, type PdfViewerHandle, type PdfViewerProps, type SidebarView, type ToolbarItem, type ViewerZoom } from '@inkvero/pdf-viewer';
const viewer = createRef<PdfViewerHandle>();
const view: SidebarView = 'comments';
const tools: ToolbarItem[] = ['sidebar', 'pages'];
const zoom: ViewerZoom = 'fit-page';
const props: PdfViewerProps = { file: 'a.pdf', sidebar: view, toolbar: tools, initialZoom: zoom, onPageChange: (n: number) => void n };
export const element = <PdfViewer ref={viewer} {...props} sidebar={false} />;
export function use(): number { viewer.current?.goToPage(2); viewer.current?.setZoom(2); viewer.current?.download(); return viewer.current?.getPageCount() ?? 0; }
`);
  const results = {};
  for (const [name, dist] of [['released', baseDistDir], ['head', headDist]]) {
    writeFileSync(path.join(dir, `tsconfig.${name}.json`), JSON.stringify({
      compilerOptions: { strict: true, noEmit: true, jsx: 'react-jsx', module: 'esnext', moduleResolution: 'bundler', target: 'es2022', skipLibCheck: true,
        types: [], typeRoots: [path.join(root, 'node_modules/@types')], paths: { '@inkvero/pdf-viewer': [path.join(dist, 'index.d.ts')] } },
      files: ['host.tsx'],
    }));
    try { execFileSync(path.join(root, 'node_modules/.bin/tsc'), ['-p', path.join(dir, `tsconfig.${name}.json`)], { encoding: 'utf8', cwd: dir }); results[name] = 'ok'; }
    catch (e) { results[name] = String(e.stdout || e.message).split('\n').slice(0, 3).join(' '); }
  }
  return results;
}


// ---- fit-page boundary ---------------------------------------------------------------------------------------------
// In the page, every frame: the current page, page 1's drawn width (the zoom on screen), the page at the reading line
// (30 % down the scroll area) with its place on it, and whether the scroll is at the top or the end of its range. A
// scroll made by the check itself in a frame (the scroll bar's steps) is sampled at once as well, and so is every read
// of the scroll area's scrollTop that follows no write the check did not make: a zoom is compared from the place the
// scroll had when the viewer read it to decide the zoom (a browser may apply one wheel step over several frames, the
// rest landing after the last frame), to the place in the first frame drawn at the new zoom.
const startFrames = () => {
  const sc = document.querySelector('.ui-viewer-scroll');
  const f = (window.__f = { frames: [], writes: [], wheels: 0, z0: window.__rec.zoom.length, run: true });
  let sampling = false;
  const tick = () => {
    if (!f.run) return;
    foreign = false;
    f.sample('f');
    requestAnimationFrame(tick);
  };
  // kind: 'f' a frame, 's' the check's own step, 'r' a read of scrollTop; foreign: a write the check did not make came
  // since the last frame
  let foreign = false;
  f.sample = (kind = 's') => {
    const was = sampling;
    sampling = true; // its own reads of scrollTop are not sampled
    const kids = [...document.querySelectorAll('.page')], y = sc.scrollTop + sc.clientHeight * 0.3;
    let i = kids.findIndex((k) => k.offsetTop + k.offsetHeight > y);
    if (i < 0) i = kids.length - 1;
    const k = kids[i];
    // (inside the viewer's own update its handle can be detached for a moment: the current page is the last one seen)
    // st: the scroll; wheels: the wheel events so far; ot, oh, cy: the top and height of the page at the reading line and the
    // line's distance below the top of the area (to place another scroll on that page)
    f.frames.push({ cur: window.__viewer ? window.__viewer.getCurrentPage() : f.frames.at(-1)?.cur, w: kids[0]?.offsetWidth ?? 0, rl: i + 1, frac: k ? (y - k.offsetTop) / Math.max(1, k.offsetHeight) : 0,
      top: sc.scrollTop < 1, end: sc.scrollTop >= sc.scrollHeight - sc.clientHeight - 1, kind, foreign, st: sc.scrollTop, wheels: f.wheels, ot: k ? k.offsetTop : 0, oh: k ? k.offsetHeight : 0, cy: sc.clientHeight * 0.3 });
    sampling = was;
  };
  // the page that would be current with the scroll at y: the viewer's rule (the reading line, or at the end of the
  // range the bottom of the area less its padding), to stop the input just before a boundary
  f.pageIf = (y) => {
    const top = Math.max(0, Math.min(y, sc.scrollHeight - sc.clientHeight)), h = sc.clientHeight;
    const line = top + h >= sc.scrollHeight - 2 ? top + h - 21 : top + h * 0.3;
    const kids = [...document.querySelectorAll('.page')], i = kids.findIndex((k) => k.offsetTop + k.offsetHeight > line);
    return (i < 0 ? kids.length - 1 : i) + 1;
  };
  // every read of the scroll area's scrollTop is sampled too (the viewer reads it when it decides a zoom): a browser may
  // apply one wheel step as two or three scrolls over several frames, and the rest of a step can land after the last
  // frame and before the zoom, without a scroll event before it
  const top = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
  Object.defineProperty(sc, 'scrollTop', {
    configurable: true,
    get() {
      if (f.run && !sampling) f.sample('r');
      return top.get.call(this);
    },
    set(v) {
      if (!f.own) foreign = true;
      top.set.call(this, v);
      // a write the check did not make: where it is in the samples, the wheel events so far, and the scroll it left
      if (!f.own && f.run) f.writes.push({ i: f.frames.length, v: top.get.call(this), wheels: f.wheels, how: 'set' });
    },
  });
  // every other way to scroll the area (or something in it) is a write too, and is never taken for the user's own scroll
  const hook = (name, applies) => {
    const orig = Element.prototype[name];
    Element.prototype[name] = function hooked(...args) {
      const result = orig.apply(this, args);
      if (f.run && !f.own && applies(this)) { foreign = true; f.writes.push({ i: f.frames.length, v: top.get.call(sc), wheels: f.wheels, how: name }); }
      return result;
    };
  };
  for (const name of ['scrollTo', 'scrollBy', 'scroll']) hook(name, (el) => el === sc || sc.contains(el));
  hook('scrollIntoView', (el) => sc.contains(el));
  // each wheel step, as the browser dispatches it
  sc.addEventListener('wheel', () => { f.wheels++; }, { passive: true, capture: true });
  tick(); // the state before the input
};
const stopFrames = () => {
  const f = window.__f, sc = document.querySelector('.ui-viewer-scroll');
  f.run = false;
  return { frames: f.frames, writes: f.writes, mark: f.mark, mark2: f.mark2, markSize: f.markSize, calls: window.__rec.zoom.slice(f.z0), late: window.__rec.zoom.length - f.lateFrom, zoom: window.__viewer.getZoom(), w: sc.clientWidth, h: sc.clientHeight };
};

// In the page, the gap rows at the boundary after page k (see "fit-page boundary" above): for each d in d0 to d1 (null:
// the gap, measured at the zoom before the change) and each s, from the page before the change current at its fit
// (the reading line in its middle), the scroll set so that the reading line is d px above page k + 1's top (dir 1) or
// above page k's bottom (dir -1), the zoom of the change drawn, then s px more the same way.
const gapCases = async ([k, dir, d0, d1, ss, fits]) => {
  const sc = document.querySelector('.ui-viewer-scroll'), kids = () => document.querySelectorAll('.page'), rec = window.__rec;
  const frame = () => new Promise((r) => requestAnimationFrame(r)), cur = () => window.__viewer.getCurrentPage();
  // until the zoom is the current page's fit and neither it nor the scroll has changed for 5 frames (at most 3 s)
  const still = async () => {
    let last = '', same = 0;
    for (let i = 0; i < 180 && (same < 5 || Math.abs(window.__viewer.getZoom().scale / fits[cur() - 1] - 1) > 0.001); i++) {
      await frame();
      const now = `${kids()[0].offsetWidth} ${sc.scrollTop}`;
      same = now === last ? same + 1 : 0;
      last = now;
    }
  };
  const from = dir > 0 ? k : k + 1, to = dir > 0 ? k + 1 : k, out = [];
  // (when that leaves another page current, once more from the top: a page held at the end of the range stays current
  // when the scroll comes back there with the reading line on it)
  const middle = async () => {
    const p = kids()[from - 1], y = () => p.offsetTop + p.offsetHeight / 2 - sc.clientHeight * 0.3;
    sc.scrollTop = y(); await still();
    if (cur() !== from) { sc.scrollTop = 0; await still(); sc.scrollTop = y(); await still(); }
  };
  await middle();
  const a = kids()[k - 1], gap = kids()[k].offsetTop - a.offsetTop - a.offsetHeight;
  for (let d = d0; d <= (d1 ?? gap); d++) {
    for (const s of ss) {
      const c = { d, s, gap };
      if (out.length) await middle();
      if (cur() !== from) { c.setup = `page ${cur()} current with the reading line in the middle of page ${from}`; out.push(c); continue; }
      const a = kids()[k - 1], b = kids()[k], p0 = rec.pages.length;
      // a whole scrollTop, rounded up (a browser may drop a fraction): the reading line d - 1 to d px from the edge
      sc.scrollTop = Math.ceil((dir > 0 ? b.offsetTop : a.offsetTop + a.offsetHeight) - d - sc.clientHeight * 0.3);
      c.end = sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 2; // the viewer's rule at the end of the range
      c.was = Math.round(((dir > 0 ? b.offsetTop : a.offsetTop + a.offsetHeight) - sc.scrollTop - sc.clientHeight * 0.3) * 10) / 10; // d, unless the range ends first
      c.top = sc.scrollTop < 1;
      await still();
      const t = kids()[to - 1], y = sc.scrollTop + sc.clientHeight * 0.3;
      Object.assign(c, { cur: cur(), at: Math.round((y - t.offsetTop) * 10) / 10, h: t.offsetHeight });
      sc.scrollTop += dir * s;
      await still();
      Object.assign(c, { pages: rec.pages.slice(p0), last: cur() });
      out.push(c);
    }
  }
  return out;
};
// the problems of one gap row's cases: the reading line outside the new current page after its zoom (above its top or
// at or below its bottom), the page before the change current again, or the change not made
function judgeGap(cs, k, dir) {
  const from = dir > 0 ? k : k + 1, to = dir > 0 ? k + 1 : k, bad = [];
  for (const c of cs) {
    const at = `d ${c.d}, s ${c.s}${c.setup ? '' : c.end ? ` (the scroll at the end of its range, d ${c.was})` : c.top ? ` (the scroll at its top, d ${c.was})` : ''}`;
    if (c.setup) { bad.push(`${at}: ${c.setup}`); continue; }
    if (c.cur !== to) { bad.push(`${at}: page ${c.cur} current after the change, ${to} wanted`); continue; }
    if (c.at < 0 || c.at >= c.h) bad.push(`${at}: after the zoom the reading line ${c.at} px below the top of page ${to} (${c.h} px high), outside it`);
    const i = c.pages.indexOf(to);
    if (c.pages.slice(i).includes(from) || c.last === from) bad.push(`${at}: the current page went back: ${c.pages.join(',')}`);
  }
  return bad;
}

/** The place clause of one case (the wheel rows and the scroll bar's): across each zoom in 'fit-page' the reading line
 *  keeps its place on the page. Before: the last sample at the old zoom that is a frame, a step of the check, or a
 *  read of the scroll that follows no write the check did not make. After: with `later` false the first frame at the new
 *  zoom (the old sampling, kept to count beside the new one); with `later` true the first frame at which the scroll
 *  has been still for 2 frames, or the last frame before the next wheel step, the next step of the check, a later
 *  zoom or the end of the row. The exemptions (another current page, the end, the top, the gap) are always decided on
 *  the first frame. A wheel step that the browser applies in parts (Linux WebKit: two or three) lets a part land after
 *  the viewer's restore: P2, the native movement between the restore's write and the later frame, is taken out of the
 *  place only when it belongs to the step in progress: it goes the way of the wheel, no wheel event and no other write
 *  (the setter, scrollTo, scrollBy, scrollIntoView on the area) came between the restore and the later frame, and P1,
 *  the part of the step that landed before the viewer read the scroll, plus P2 is at most one step (40 px) and 1. */
function placeClause(r, sizes, dir, slow, where, later) {
  const bad = [], count = { compared: 0, end: 0, top: 0, gap: 0, moved: 0 }, fs = r.frames, ws = r.writes ?? [];
  let a = null, ia = -1;
  for (let ib = 0; ib < fs.length; ib++) {
    const b = fs[ib];
    if (!(a && a.w && b.w && b.w !== a.w)) { if (b.kind !== 'r' || !b.foreign) { a = b; ia = ib; } continue; }
    if (b.kind !== 'f') continue;
    const was = a, wasIndex = ia;
    a = b; ia = ib;
    if (was.cur !== b.cur) { count.moved++; continue; }
    if (was.end && !b.end) { if (!bad.length) bad.push(`across the zoom (page 1 ${was.w} to ${b.w} px wide) the scroll left the end of its range`); continue; }
    // at an end of the range the end is kept; a reading line in the gap above a page has no place on it to keep
    if (b.end || b.top || was.frac < 0) { count[b.end ? 'end' : b.top ? 'top' : 'gap']++; continue; }
    count.compared++;
    let after = b, native = 0;
    if (later) {
      // the later frame: still for 2 frames, or the last one before the next wheel step, the check's own step, a later zoom
      let ic = ib, still = 0;
      for (let j = ib + 1; j < fs.length; j++) {
        const x = fs[j];
        if (x.w !== b.w || x.wheels !== b.wheels || x.kind === 's') break;
        if (x.kind !== 'f') continue;
        still = x.st === fs[ic].st ? still + 1 : 0;
        ic = j;
        if (still >= 2) break;
      }
      after = fs[ic];
      // the restore: the last write the check did not make before the first frame at the new zoom, after the sample before
      const restore = ws.filter((w) => w.i <= ib && w.i > wasIndex).at(-1);
      if (restore && restore.how === 'set') {
        const between = ws.some((w) => w.i > ib && w.i <= ic); // any write after the first frame: nothing is taken out
        const p2 = (after.st - restore.v) * dir;
        if (p2 > 0) {
          nativeStats.withNative++;
          nativeStats.max = Math.max(nativeStats.max, p2);
        }
        nativeStats.zooms++;
        // P1: what the step in progress had moved by the time the viewer read the scroll
        let start = wasIndex;
        while (start > 0 && fs[start].wheels >= restore.wheels) start--;
        const p1 = (was.st - fs[start].st) * dir;
        if (p2 > 0 && !between && b.wheels === restore.wheels && after.wheels === restore.wheels && dir && slow && p1 >= 0 && p1 + p2 <= 41) {
          // the reading line's place at the restore, on the page it lies on at the later frame
          const y = restore.v + after.cy;
          if (y >= after.ot && y < after.ot + after.oh) { after = { ...after, rl: after.rl, frac: (y - after.ot) / Math.max(1, after.oh) }; native = p2; }
        }
      } else nativeStats.zooms++;
    }
    if (was.rl !== after.rl || Math.abs(was.frac - after.frac) >= 0.01) {
      // the wheel rows (slow) only, with the option: one wheel step (40 px at the new zoom, as a fraction of the
      // page's height there) the way the wheel goes, on the same page, is allowed and printed. A whole step can land
      // on top of a restore that is itself within the 0.01 allowed above, so the two are added
      const step = 40 / (sizes[b.rl - 1][1] * (b.w / sizes[0][0]));
      if (WHEEL_PLACE_STEP && slow && was.rl === after.rl && (after.frac - was.frac) * dir > 0 && Math.abs(after.frac - was.frac) < step + 0.01) {
        if (later) wheelStepAllowed.push(`${where}: across the zoom (page 1 ${was.w} to ${b.w} px wide) the reading line moved from page ${was.rl} at ${was.frac.toFixed(3)} to page ${after.rl} at ${after.frac.toFixed(3)}, within one wheel step (${step.toFixed(3)})`);
        continue;
      }
      if (!bad.length) bad.push(`across the zoom (page 1 ${was.w} to ${b.w} px wide) the reading line moved from page ${was.rl} at ${was.frac.toFixed(3)} to page ${after.rl} at ${after.frac.toFixed(3)}${native ? ` (after ${native.toFixed(0)} px of the user's own scroll were taken out)` : ''}`);
    }
  }
  return { bad, count };
}

// The rule for the pages after a sidebar or width change or a step back (from frame `mark`), in addition to the cap of
// at most 3 pages after it. A sidebar change (or a jump, then the sidebar): at most one change of the current page, and no
// return to a page left after the mark. A width change (the width 760 px from `mark`, 1000 px again from `mark2`): in
// each part at most one change and no return, the page at the end the page at the mark, so a return across the second mark
// is only "the page at 760 px, then back to the page before the mark". A step back up after a wheel step down: at most one
// change, to the page before, no return. MARK_RULE_ENFORCING false: the rule is computed and printed, and fails nothing.
const MARK_RULE_ENFORCING = true;
// The width rows that end on the next page. After a width change there and back at a page boundary the current page can stay on
// the page after the boundary (one change in the first part, none in the second); it is documented, not blocked. Exactly these
// rows, each with exactly its measured lists (the pages after the mark, then after the second mark); a row passes with them or
// by ending on the page it had at the first mark, nothing else. The list is closed:
// no other row and no other list is added here.
const W = ', then the container 760 and 1000 px wide';
const NEXT_PAGE_FIXED = new Map([
  ['x6 at fit-page, the wheel down to just before page 2', '1,2|2'],
  ['x6 at fit-page, the wheel down to just before page 5', '4,5|5'],
  ['x6 at fit-page, the scroll bar dragged to just before page 2 (20 px a frame)', '1,2|2'],
  ['x6 at fit-page, the scroll bar dragged to just before page 5 (20 px a frame)', '4,5|5'],
  ['x6 at fit-page, the wheel up from the end to just after page 1', '1,2|2'],
  ['x6 at fit-page, the wheel up from the end to just after page 4', '4,5|5'],
  ['y7 at fit-page, the wheel down to just before page 6', '5,6|6'],
  ['y7 at fit-page, the scroll bar dragged to just before page 6 (20 px a frame)', '5,6|6'],
  ['y7 at fit-page, the wheel up from the end to just after page 5', '5,6|6'],
  ['ll4 at fit-page, the wheel up from the end to just after page 3', '3,4|4'],
].map(([k, v]) => [k + W, [v]]));
// the rows whose animated scroll ends in a different place from run to run: the same lists, the tries need not agree
const NEXT_PAGE_VARYING = new Map([
  ['x6 at fit-page, End (an animated scroll through the pages)', ['4,5|5']],
  ['y7 at fit-page, End (an animated scroll through the pages)', ['5,6|6']],
  ['x6 at fit-page, Home from the end (an animated scroll through the pages)', ['1,2|2', '2,1|1']],
].map(([k, v]) => [k + W, v]));
// At the end of a document whose last page is low, a width change there and back leaves the page before the last current (the
// last page at the mark and at 760 px, the page before it once the width is back); the released viewer does the same. Exactly
// these rows, each with exactly this list, or by the rule itself (s560 keeps the last page at some view widths); remove when
// the viewer keeps the last page.
const PAGE_BEFORE_LAST_FIXED = new Map([
  ...['s100', 's300', 's560'].flatMap((d) => ['the slow wheel to the end', 'End (an animated scroll through the pages)', 'the wheel up from the end to just before page 3'].map((row) => `${d} at fit-page, ${row}`)),
  'ss4 at fit-page, the slow wheel to the end',
  'ss4 at fit-page, End (an animated scroll through the pages)',
].map((k) => [k + W, ['4|4,3']]));
// A width change there and back goes back a page in WebKit (the page at the mark, then the page before it, after the width is
// back). In WebKit only, this one row may show exactly this list besides the plain [4]; remove when the viewer is fixed.
// Chromium and Firefox stay strict on it.
const WEBKIT_PAGE_BACK_ROW = 'x6 at fit-page, the scroll bar dragged to just after page 4 (20 px a frame)' + W;
const webkitPageBack = { count: 0 };
const nextPageStats = { fixed: 0, varying: 0, rows: {} }; // the rows passed by the exception, by name
const beforeLastStats = { count: 0, rows: {} }; // the rows passed by PAGE_BEFORE_LAST_FIXED, by name
const markStats = { judged: 0, wouldFail: 0 };
let markLog = ''; // the pages after the marks of the row just judged, for its line in the log
const PAGE_BACK = 'the current page went back: '; // the start of the message of the check before the mark
let markBad = ''; // what the rule after the mark found in the row just judged ('' when it holds)
function markRule(r, extra, dir, where) {
  if (r.mark === undefined) return { text: '', bad: '' };
  const fs = r.frames, pagesOf = (a) => a.map((x) => x.cur).filter((c, i, l) => i === 0 || c !== l[i - 1]);
  const from = Math.max(0, r.mark - 1); // the page at the mark: the last frame before it
  const returned = (list) => list.some((c, i) => list.indexOf(c) !== i);
  const at = fs[from]?.cur;
  if (extra === 2 && r.mark2 !== undefined) {
    const p1 = pagesOf(fs.slice(from, r.mark2)), p2 = pagesOf(fs.slice(Math.max(0, r.mark2 - 1))), text = `, pages after the mark ${p1.join(',')}, after the second mark ${p2.join(',')}`;
    let bad = '';
    if (p1.length > 2 || returned(p1)) bad = `at the width 760 px the current page changed ${p1.length - 1} times after the mark (${p1.slice(0, 16).join(',')}), one change and no return wanted`;
    else if (p2.length > 2 || returned(p2)) bad = `at the width 1000 px again the current page changed ${p2.length - 1} times (${p2.slice(0, 16).join(',')}), one change and no return wanted`;
    else if (p2.at(-1) !== at) {
      bad = `the current page ${p2.at(-1)} at the end, the page at the mark was ${at} (${p1.join(',')} then ${p2.join(',')})`;
      const lists = `${p1.join(',')}|${p2.join(',')}`;
      const fixed = NEXT_PAGE_FIXED.get(where)?.includes(lists), varying = NEXT_PAGE_VARYING.get(where)?.includes(lists);
      if (where === WEBKIT_PAGE_BACK_ROW && option('--browser', 'chromium') === 'webkit' && lists === '4|4,3') {
        webkitPageBack.count++;
        return { text: text + ' (the page before kept after the width change there and back, WebKit: documented, not blocked)', bad: '' };
      }
      if (PAGE_BEFORE_LAST_FIXED.get(where)?.includes(lists)) {
        beforeLastStats.count++;
        beforeLastStats.rows[where] = (beforeLastStats.rows[where] ?? 0) + 1;
        return { text: text + ' (the page before the last kept after the width change there and back at the end: known, not blocked)', bad: '' };
      }
      if (fixed || varying) {
        bad = '';
        nextPageStats[fixed ? 'fixed' : 'varying']++;
        nextPageStats.rows[where] = (nextPageStats.rows[where] ?? 0) + 1;
        return { text: text + ' (the next page kept after the width change there and back: documented, not blocked)', bad };
      }
    }
    return { text, bad };
  }
  const p = pagesOf(fs.slice(from)), text = `, pages after the mark ${p.join(',')}`;
  let bad = '';
  if (p.length > 2 || returned(p)) bad = `the current page changed ${p.length - 1} times after the ${extra === 1 ? 'sidebar change' : 'step back'} (${p.slice(0, 16).join(',')}), one change and no return wanted`;
  else if (extra === 0 && p.length === 2 && p[1] !== p[0] - dir) bad = `the step back went from page ${p[0]} to page ${p[1]}, page ${p[0] - dir} wanted`;
  return { text, bad };
}

/** The rules for one case. `sizes`: the pages' sizes; `dir`: 1 or -1 for input that goes one way, 0 for a jump;
 *  `extra`: the calls a sidebar or width change may add; `place`: the input moves the scroll only between frames (the
 *  wheel in steps, the scroll bar), so the reading place across a zoom can be compared frame to frame. */
const placed = { compared: 0, end: 0, top: 0, gap: 0, moved: 0 }; // the zooms drawn in the place rows, by how judged
const placedOld = { compared: 0, end: 0, top: 0, gap: 0, moved: 0 }; // the same, counted by the first frame alone (the old sampling, beside the new)
const nativeStats = { zooms: 0, withNative: 0, max: 0, taken: 0 }; // P2, the user's own native scroll after a zoom's restore: zooms compared, with P2 > 0, the largest, taken out
const wheelStepAllowed = []; // with --wheel-place-step: the places moved by at most one wheel step, by row
const gapStats = { cases: 0, bad: 0 }; // the gap rows' cases and their problems
function judgeBoundary(r, mode, sizes, dir, extra, place, slow, where) {
  const bad = [];
  const pages = r.frames.map((x) => x.cur).filter((c, i, a) => i === 0 || c !== a[i - 1]);
  // the fit-page zoom of each page, as the viewer computes it (the area less its padding, within the zoom's limits)
  const fitZ = sizes.map(([w, h]) => Math.min(4, Math.max(0.25, Math.min((r.w - 48) / w, (r.h - 40) / h))));
  const fit = fitZ.map((z) => z.toFixed(4));
  // a fit change made before a sidebar or width mark is judged at the area's size at the mark, the rest at the final size
  const fitAt = (w, h) => sizes.map(([pw, ph]) => Math.min(4, Math.max(0.25, Math.min((w - 48) / pw, (h - 40) / ph))).toFixed(4));
  const fitBefore = r.mark !== undefined && r.markSize ? fitAt(r.markSize[0], r.markSize[1]) : fit;
  let fitChanges = 0;
  r.frames.forEach((x, i) => {
    if (i === 0 || x.cur === r.frames[i - 1].cur) return;
    const f = r.mark !== undefined && i < r.mark ? fitBefore : fit;
    if (f[x.cur - 1] !== f[r.frames[i - 1].cur - 1]) fitChanges++;
  });
  const allowed = mode === 'fit-page' ? fitChanges + extra : mode === 'fit-width' ? extra : 0;
  if (r.calls.length > allowed) bad.push(`${r.calls.length} onZoomChange calls, at most ${allowed} wanted (current pages ${pages.join(',')})`);
  // a slow walk: the zoom follows every change to a page of another fit, once
  else if (slow && mode === 'fit-page' && r.calls.length !== allowed) bad.push(`${r.calls.length} onZoomChange calls, exactly ${allowed} wanted (current pages ${pages.join(',')})`);
  const end = fitZ[pages.at(-1) - 1];
  if (mode === 'fit-page' && Math.abs(r.zoom.scale / end - 1) > 0.001) bad.push(`getZoom ${r.zoom.scale.toFixed(4)} on page ${pages.at(-1)}, whose fit is ${end.toFixed(4)}`);
  if (r.late > 0) bad.push(`${r.late} onZoomChange call(s) after the input had stopped for 1 s`);
  const last = r.calls.at(-1);
  if (last && (last[0] !== r.zoom.zoom || last[1] !== r.zoom.scale)) bad.push(`getZoom ${JSON.stringify(r.zoom)}, last onZoomChange ${JSON.stringify(last)}`);
  // with a sidebar or width change or a step back after the scroll (from frame `mark`), the scroll is judged up to
  // it, and what follows as a jump
  const upTo = (fs) => fs.map((x) => x.cur).filter((c, i, a) => i === 0 || c !== a[i - 1]);
  const way = r.mark === undefined ? pages : upTo(r.frames.slice(0, r.mark + 1)), after = r.mark === undefined ? [] : upTo(r.frames.slice(r.mark));
  if (dir && !way.every((c, i) => i === 0 || (dir > 0 ? c > way[i - 1] : c < way[i - 1]))) bad.push(`${PAGE_BACK}${way.slice(0, 16).join(',')}`);
  if (after.length > 3) bad.push(`the current page changed ${after.length - 1} times after the sidebar or width change or the step back: ${after.slice(0, 16).join(',')}`);
  // the pages after each mark are printed in the row's line; the rule below is in addition to the cap above
  const mark = markRule(r, extra, dir, where);
  markLog = mark.text;
  markBad = mark.bad;
  if (mark.bad) {
    markStats.judged++;
    markStats.wouldFail++;
    if (MARK_RULE_ENFORCING) bad.push(mark.bad);
    else { log(`  ${where}: would fail the rule after the mark (report only): ${mark.bad}`); }
  } else if (mark.text) markStats.judged++;
  if (!dir && pages.length > 3) bad.push(`the current page changed ${pages.length - 1} times after one jump: ${pages.slice(0, 16).join(',')}`);
  if (mode === 'fit-page' && place) {
    const now = placeClause(r, sizes, dir, slow, where, true), before = placeClause(r, sizes, dir, slow, where, false);
    bad.push(...now.bad);
    for (const k of Object.keys(placed)) {
      placed[k] += now.count[k];
      placedOld[k] += before.count[k];
      // the new sampling changes only which frame the place is read in: what it counts must be what the first frame gives
      if (now.count[k] !== before.count[k]) bad.push(`the new sampling counted ${now.count[k]} zooms as "${k}", the first frame alone ${before.count[k]}`);
    }
    // the old sampling would have failed this row and the new one did not: the native scroll after the restore was taken out
    if (before.bad.length && !now.bad.length) { nativeStats.taken++; log(`  ${where}: the first frame alone would fail (${before.bad[0]}); with the user's own native scroll taken out it holds`); }
  }
  return bad;
}

const OPENS = [['x6', 2], ['l5', 3], ['y7', 4], ['e3', 3], ['x6', 6], ['m5', 4], ['y7', 7]];
// the rows that fail on the released build 0.4.2 (taken from runs of every 'fit-page' row on it: each failed in two
// runs), by name: --boundary-on base runs these and passes when every one fails
const MUST_FAIL = [
  'd3 at fit-page, the wheel up from the end to just before page 2',
  'd3 at fit-page, the wheel down to just after page 3',
  'd3 at fit-page, the scroll bar dragged to just after page 3 (20 px a frame)',
  'd3 at fit-page, the wheel down to just after page 3, then the container 760 and 1000 px wide',
  'd3 at fit-page, the slow wheel to the end, then the container 760 and 1000 px wide',
  'd3 at fit-page, the scroll bar dragged to the end (20 px a frame)',
  'd3 at fit-page, Page Down to the end',
  'd3 at fit-page, End (an animated scroll through the pages)',
  'd3 at fit-page, a slow wheel scroll to the end',
  'd3 at fit-page, the wheel down to just after page 3, then the sidebar button',
  'd3 at fit-page, the slow wheel to the end, then the sidebar button',
  'd3 at fit-page, the scroll bar set to the end',
  'd3 at fit-page, the wheel to the end (200 px steps)',
  'd3 at fit-page, the wheel down to just after page 3, then one step back up',
  'm5 at fit-page, a slow wheel scroll to the end',
  'm5 at fit-page, the wheel down to just after page 4, then the sidebar button',
  'm5 at fit-page, the slow wheel to the end, then the sidebar button',
  'm5 at fit-page, the scroll bar set to the end',
  'm5 at fit-page, the wheel to the end (200 px steps)',
  'm5 at fit-page, the wheel up from the end to just before page 3',
  'm5 at fit-page, the wheel down to just after page 4',
  'm5 at fit-page, the scroll bar dragged to just after page 4 (20 px a frame)',
  'm5 at fit-page, the wheel down to just after page 4, then the container 760 and 1000 px wide',
  'm5 at fit-page, the slow wheel to the end, then the container 760 and 1000 px wide',
  'm5 at fit-page, the scroll bar dragged to the end (20 px a frame)',
  'm5 at fit-page, Page Down to the end',
  'm5 at fit-page, End (an animated scroll through the pages)',
  'm5 at fit-page, the wheel down to just after page 4, then one step back up',
  'x6 at fit-page, a slow wheel scroll to the end',
  'x6 at fit-page, the wheel up from the end to just after page 1',
  'x6 at fit-page, the wheel down to just before page 4',
  'x6 at fit-page, the scroll bar dragged to just before page 4 (20 px a frame)',
  'x6 at fit-page, the wheel up from the end to just after page 3',
  'x6 at fit-page, the wheel down to just after page 4, then the sidebar button',
  'x6 at fit-page, the wheel down to just before page 5',
  'x6 at fit-page, the scroll bar dragged to just before page 5 (20 px a frame)',
  'x6 at fit-page, the wheel down to just before page 5, then the container 760 and 1000 px wide',
  'x6 at fit-page, the wheel up from the end to just after page 4',
  'x6 at fit-page, the wheel down to just after page 5, then the sidebar button',
  'x6 at fit-page, the wheel down to just before page 6',
  'x6 at fit-page, the scroll bar dragged to just before page 6 (20 px a frame)',
  'x6 at fit-page, the wheel down to just before page 6, then the container 760 and 1000 px wide',
  'x6 at fit-page, the wheel up from the end to just after page 5',
  'x6 at fit-page, the wheel down to just after page 6, then the sidebar button',
  'x6 at fit-page, the slow wheel to the end, then the sidebar button',
  'x6 at fit-page, the wheel to the end (200 px steps)',
  'x6 at fit-page, a slow wheel scroll back up from the end',
  'x6 at fit-page, the wheel up from the end to just before page 1',
  'x6 at fit-page, the wheel down to just after page 2',
  'x6 at fit-page, the wheel up from the end to just before page 3',
  'x6 at fit-page, the wheel down to just after page 4',
  'x6 at fit-page, the scroll bar dragged to just after page 4 (20 px a frame)',
  'x6 at fit-page, the wheel down to just after page 4, then the container 760 and 1000 px wide',
  'x6 at fit-page, the wheel up from the end to just before page 4',
  'x6 at fit-page, the wheel down to just before page 5, then the sidebar button',
  'x6 at fit-page, the wheel down to just after page 5',
  'x6 at fit-page, the scroll bar dragged to just after page 5 (20 px a frame)',
  'x6 at fit-page, the wheel down to just after page 5, then the container 760 and 1000 px wide',
  'x6 at fit-page, the wheel down to just before page 6, then the sidebar button',
  'x6 at fit-page, the wheel down to just after page 6',
  'x6 at fit-page, the scroll bar dragged to just after page 6 (20 px a frame)',
  'x6 at fit-page, the wheel down to just after page 6, then the container 760 and 1000 px wide',
  'x6 at fit-page, the slow wheel to the end, then the container 760 and 1000 px wide',
  'x6 at fit-page, the scroll bar dragged to the end (20 px a frame)',
  'x6 at fit-page, Page Down to the end',
  'x6 at fit-page, End (an animated scroll through the pages)',
  'x6 at fit-page, the wheel down to just after page 4, then one step back up',
  'x6 at fit-page, the wheel down to just after page 5, then one step back up',
  'x6 at fit-page, the wheel down to just after page 6, then one step back up',
  'y7 at fit-page, a slow wheel scroll back up from the end',
  'y7 at fit-page, the wheel up from the end to just before page 1',
  'y7 at fit-page, the wheel down to just after page 2',
  'y7 at fit-page, the wheel up from the end to just before page 2',
  'y7 at fit-page, the wheel down to just after page 3',
  'y7 at fit-page, the scroll bar dragged to just after page 3 (20 px a frame)',
  'y7 at fit-page, the wheel down to just after page 3, then the container 760 and 1000 px wide',
  'y7 at fit-page, the wheel up from the end to just before page 3',
  'y7 at fit-page, the wheel down to just before page 4, then the sidebar button',
  'y7 at fit-page, the wheel down to just after page 4',
  'y7 at fit-page, the scroll bar dragged to just after page 4 (20 px a frame)',
  'y7 at fit-page, the wheel down to just after page 4, then the container 760 and 1000 px wide',
  'y7 at fit-page, the wheel up from the end to just before page 4',
  'y7 at fit-page, the wheel down to just before page 5, then the sidebar button',
  'y7 at fit-page, the wheel down to just after page 5',
  'y7 at fit-page, the scroll bar dragged to just after page 5 (20 px a frame)',
  'y7 at fit-page, the wheel down to just after page 5, then the container 760 and 1000 px wide',
  'y7 at fit-page, the wheel up from the end to just before page 5',
  'y7 at fit-page, the wheel down to just before page 6, then the sidebar button',
  'y7 at fit-page, the wheel down to just after page 6',
  'y7 at fit-page, the scroll bar dragged to just after page 6 (20 px a frame)',
  'y7 at fit-page, the wheel down to just after page 6, then the container 760 and 1000 px wide',
  'y7 at fit-page, the wheel down to just before page 7, then the sidebar button',
  'y7 at fit-page, the wheel down to just after page 7',
  'y7 at fit-page, the scroll bar dragged to just after page 7 (20 px a frame)',
  'y7 at fit-page, the wheel down to just after page 7, then the container 760 and 1000 px wide',
  'y7 at fit-page, the slow wheel to the end, then the container 760 and 1000 px wide',
  'y7 at fit-page, the scroll bar dragged to the end (20 px a frame)',
  'y7 at fit-page, the scroll bar dragged to the end from 5 px (20 px a frame)',
  'y7 at fit-page, the scroll bar dragged to the end from 8 px (20 px a frame)',
  'y7 at fit-page, the scroll bar dragged to the end from 12 px (20 px a frame)',
  'y7 at fit-page, the scroll bar dragged to the end from 15 px (20 px a frame)',
  'y7 at fit-page, the scroll bar dragged to the end from 18 px (20 px a frame)',
  'y7 at fit-page, the scroll bar dragged to the end from 35 px (20 px a frame)',
  'y7 at fit-page, Page Down to the end',
  'y7 at fit-page, End (an animated scroll through the pages)',
  'y7 at fit-page, a slow wheel scroll to the end',
  'y7 at fit-page, the wheel up from the end to just after page 1',
  'y7 at fit-page, the wheel down to just before page 3',
  'y7 at fit-page, the scroll bar dragged to just before page 3 (20 px a frame)',
  'y7 at fit-page, the wheel up from the end to just after page 2',
  'y7 at fit-page, the wheel down to just after page 3, then the sidebar button',
  'y7 at fit-page, the wheel down to just before page 4',
  'y7 at fit-page, the scroll bar dragged to just before page 4 (20 px a frame)',
  'y7 at fit-page, the wheel down to just before page 4, then the container 760 and 1000 px wide',
  'y7 at fit-page, the wheel up from the end to just after page 3',
  'y7 at fit-page, the wheel down to just after page 4, then the sidebar button',
  'y7 at fit-page, the wheel down to just before page 5',
  'y7 at fit-page, the scroll bar dragged to just before page 5 (20 px a frame)',
  'y7 at fit-page, the wheel down to just before page 5, then the container 760 and 1000 px wide',
  'y7 at fit-page, the wheel up from the end to just after page 4',
  'y7 at fit-page, the wheel down to just after page 5, then the sidebar button',
  'y7 at fit-page, the wheel down to just before page 6',
  'y7 at fit-page, the scroll bar dragged to just before page 6 (20 px a frame)',
  'y7 at fit-page, the wheel down to just before page 6, then the container 760 and 1000 px wide',
  'y7 at fit-page, the wheel up from the end to just after page 5',
  'y7 at fit-page, the wheel down to just after page 6, then the sidebar button',
  'y7 at fit-page, the wheel down to just before page 7',
  'y7 at fit-page, the scroll bar dragged to just before page 7 (20 px a frame)',
  'y7 at fit-page, the wheel down to just before page 7, then the container 760 and 1000 px wide',
  'y7 at fit-page, the wheel up from the end to just after page 6',
  'y7 at fit-page, the wheel down to just after page 7, then the sidebar button',
  'y7 at fit-page, the slow wheel to the end, then the sidebar button',
  'y7 at fit-page, the scroll bar dragged to the end from 4 px (20 px a frame)',
  'y7 at fit-page, the scroll bar dragged to the end from 6 px (20 px a frame)',
  'y7 at fit-page, the scroll bar dragged to the end from 10 px (20 px a frame)',
  'y7 at fit-page, the scroll bar dragged to the end from 14 px (20 px a frame)',
  'y7 at fit-page, the scroll bar dragged to the end from 16 px (20 px a frame)',
  'y7 at fit-page, the scroll bar dragged to the end from 25 px (20 px a frame)',
  'y7 at fit-page, the wheel to the end (200 px steps)',
  'y7 at fit-page, the wheel down to just after page 3, then one step back up',
  'y7 at fit-page, the wheel down to just after page 4, then one step back up',
  'y7 at fit-page, the wheel down to just after page 5, then one step back up',
  'y7 at fit-page, the wheel down to just after page 6, then one step back up',
  'y7 at fit-page, the wheel down to just after page 7, then one step back up',
  'd3 at fit-page, the wheel up from the end to just before page 2, then the sidebar button',
  'd3 at fit-page, the wheel up from the end to just before page 2, then the container 760 and 1000 px wide',
  'd3 at fit-page, the scroll bar dragged to just after page 3 (20 px a frame), then the sidebar button',
  'd3 at fit-page, the scroll bar dragged to just after page 3 (20 px a frame), then the container 760 and 1000 px wide',
  'd3 at fit-page, End (an animated scroll through the pages), then the sidebar button',
  'd3 at fit-page, End (an animated scroll through the pages), then the container 760 and 1000 px wide',
  'm5 at fit-page, the wheel up from the end to just before page 3, then the sidebar button',
  'm5 at fit-page, the wheel up from the end to just before page 3, then the container 760 and 1000 px wide',
  'm5 at fit-page, the scroll bar dragged to just after page 4 (20 px a frame), then the sidebar button',
  'm5 at fit-page, the scroll bar dragged to just after page 4 (20 px a frame), then the container 760 and 1000 px wide',
  'm5 at fit-page, End (an animated scroll through the pages), then the sidebar button',
  'm5 at fit-page, End (an animated scroll through the pages), then the container 760 and 1000 px wide',
  'x6 at fit-page, the wheel up from the end to just before page 1, then the sidebar button',
  'x6 at fit-page, the wheel up from the end to just before page 1, then the container 760 and 1000 px wide',
  'x6 at fit-page, the wheel up from the end to just after page 1, then the sidebar button',
  'x6 at fit-page, the wheel up from the end to just after page 1, then the container 760 and 1000 px wide',
  'x6 at fit-page, the wheel up from the end to just before page 3, then the sidebar button',
  'x6 at fit-page, the wheel up from the end to just before page 3, then the container 760 and 1000 px wide',
  'x6 at fit-page, the wheel up from the end to just after page 3, then the sidebar button',
  'x6 at fit-page, the scroll bar dragged to just after page 4 (20 px a frame), then the sidebar button',
  'x6 at fit-page, the wheel up from the end to just after page 3, then the container 760 and 1000 px wide',
  'x6 at fit-page, the scroll bar dragged to just after page 4 (20 px a frame), then the container 760 and 1000 px wide',
  'x6 at fit-page, the gap rows down to page 4',
  'x6 at fit-page, the gap rows up to page 3',
  'x6 at fit-page, the wheel up from the end to just before page 4, then the sidebar button',
  'x6 at fit-page, the scroll bar dragged to just before page 5 (20 px a frame), then the sidebar button',
  'x6 at fit-page, the wheel up from the end to just before page 4, then the container 760 and 1000 px wide',
  'x6 at fit-page, the scroll bar dragged to just before page 5 (20 px a frame), then the container 760 and 1000 px wide',
  'x6 at fit-page, the wheel up from the end to just after page 4, then the sidebar button',
  'x6 at fit-page, the scroll bar dragged to just after page 5 (20 px a frame), then the sidebar button',
  'x6 at fit-page, the wheel up from the end to just after page 4, then the container 760 and 1000 px wide',
  'x6 at fit-page, the scroll bar dragged to just after page 5 (20 px a frame), then the container 760 and 1000 px wide',
  'x6 at fit-page, the scroll bar dragged to just before page 6 (20 px a frame), then the sidebar button',
  'x6 at fit-page, the scroll bar dragged to just before page 6 (20 px a frame), then the container 760 and 1000 px wide',
  'x6 at fit-page, the wheel up from the end to just after page 5, then the sidebar button',
  'x6 at fit-page, the scroll bar dragged to just after page 6 (20 px a frame), then the sidebar button',
  'x6 at fit-page, the wheel up from the end to just after page 5, then the container 760 and 1000 px wide',
  'x6 at fit-page, the scroll bar dragged to just after page 6 (20 px a frame), then the container 760 and 1000 px wide',
  'x6 at fit-page, End (an animated scroll through the pages), then the sidebar button',
  'x6 at fit-page, End (an animated scroll through the pages), then the container 760 and 1000 px wide',
  'y7 at fit-page, the wheel up from the end to just before page 1, then the sidebar button',
  'y7 at fit-page, the wheel up from the end to just before page 1, then the container 760 and 1000 px wide',
  'y7 at fit-page, the wheel up from the end to just after page 1, then the sidebar button',
  'y7 at fit-page, the wheel up from the end to just after page 1, then the container 760 and 1000 px wide',
  'y7 at fit-page, the wheel up from the end to just before page 2, then the sidebar button',
  'y7 at fit-page, the wheel up from the end to just before page 2, then the container 760 and 1000 px wide',
  'y7 at fit-page, the wheel up from the end to just after page 2, then the sidebar button',
  'y7 at fit-page, the scroll bar dragged to just after page 3 (20 px a frame), then the sidebar button',
  'y7 at fit-page, the wheel up from the end to just after page 2, then the container 760 and 1000 px wide',
  'y7 at fit-page, the scroll bar dragged to just after page 3 (20 px a frame), then the container 760 and 1000 px wide',
  'y7 at fit-page, the gap rows down to page 3',
  'y7 at fit-page, the wheel up from the end to just before page 3, then the sidebar button',
  'y7 at fit-page, the wheel up from the end to just before page 3, then the container 760 and 1000 px wide',
  'y7 at fit-page, the wheel up from the end to just after page 3, then the sidebar button',
  'y7 at fit-page, the wheel up from the end to just after page 3, then the container 760 and 1000 px wide',
  'y7 at fit-page, the wheel up from the end to just before page 4, then the sidebar button',
  'y7 at fit-page, the wheel up from the end to just before page 4, then the container 760 and 1000 px wide',
  'y7 at fit-page, the wheel up from the end to just after page 4, then the sidebar button',
  'y7 at fit-page, the scroll bar dragged to just after page 5 (20 px a frame), then the sidebar button',
  'y7 at fit-page, the wheel up from the end to just after page 4, then the container 760 and 1000 px wide',
  'y7 at fit-page, the scroll bar dragged to just after page 5 (20 px a frame), then the container 760 and 1000 px wide',
  'y7 at fit-page, the gap rows down to page 5',
  'y7 at fit-page, the gap rows up to page 4',
  'y7 at fit-page, the wheel up from the end to just before page 5, then the sidebar button',
  'y7 at fit-page, the scroll bar dragged to just before page 6 (20 px a frame), then the sidebar button',
  'y7 at fit-page, the wheel up from the end to just before page 5, then the container 760 and 1000 px wide',
  'y7 at fit-page, the scroll bar dragged to just before page 6 (20 px a frame), then the container 760 and 1000 px wide',
  'y7 at fit-page, the wheel up from the end to just after page 5, then the sidebar button',
  'y7 at fit-page, the scroll bar dragged to just after page 6 (20 px a frame), then the sidebar button',
  'y7 at fit-page, the wheel up from the end to just after page 5, then the container 760 and 1000 px wide',
  'y7 at fit-page, the scroll bar dragged to just after page 6 (20 px a frame), then the container 760 and 1000 px wide',
  'y7 at fit-page, the gap rows down to page 6',
  'y7 at fit-page, the gap rows up to page 5',
  'y7 at fit-page, the scroll bar dragged to just before page 7 (20 px a frame), then the sidebar button',
  'y7 at fit-page, the scroll bar dragged to just before page 7 (20 px a frame), then the container 760 and 1000 px wide',
  'y7 at fit-page, the wheel up from the end to just after page 6, then the sidebar button',
  'y7 at fit-page, the scroll bar dragged to just after page 7 (20 px a frame), then the sidebar button',
  'y7 at fit-page, the wheel up from the end to just after page 6, then the container 760 and 1000 px wide',
  'y7 at fit-page, the scroll bar dragged to just after page 7 (20 px a frame), then the container 760 and 1000 px wide',
  'y7 at fit-page, the gap rows down to page 7',
  'y7 at fit-page, the gap rows up to page 6',
  'y7 at fit-page, End (an animated scroll through the pages), then the sidebar button',
  'y7 at fit-page, End (an animated scroll through the pages), then the container 760 and 1000 px wide',
];
// the rows named as flipping on the released build --base: MUST_FAIL on 0.4.2; on 0.5.0 and 0.5.1 the boundary rows
// named in MUST_FAIL_050 and MUST_FAIL_051 (see "fit-page end")
const boundaryNamed = () => (baseVersion === '0.4.2' ? MUST_FAIL : (MUST_FAIL_BY[baseVersion] ?? []).filter((w) => w.includes(' at fit-page, ')));
// The names of MUST_FAIL (the list for 0.4.2) that a run with these documents and rows asks for (the same test the verdict uses there).
const namedOn = (docs, rows) => MUST_FAIL.filter((w) => docs.includes(w.slice(0, 2)) && (!rows || rows.some((t) => w.includes(t))));
// --boundary-list: print those names for --boundary-docs and --boundary-rows, and their count; no browser.
if (argv.includes('--boundary-list')) {
  const names = namedOn(BOUNDARY_DOCS, BOUNDARY_ROWS);
  for (const w of names) console.log(w);
  console.log(`${names.length} names`);
  process.exit(0);
}
// --boundary-partition <file>: the file is a list of { docs, name, rows }, the released-build jobs of ci.yml. Their names
// together must be every name of MUST_FAIL, each in exactly one job; no browser. A name that falls out of every job, or
// is in two, fails the run.
if (argv.includes('--boundary-partition')) {
  const jobs = JSON.parse(readFileSync(path.resolve(option('--boundary-partition')), 'utf8'));
  const count = new Map(MUST_FAIL.map((w) => [w, 0]));
  jobs.forEach((j, i) => {
    const names = namedOn(j.docs.split(','), j.rows.split('|'));
    console.log(`job ${i + 1}: ${j.docs}, ${j.name}: ${names.length} names`);
    for (const w of names) count.set(w, count.get(w) + 1);
  });
  const lost = [...count].filter(([, c]) => c === 0).map(([w]) => w), twice = [...count].filter(([, c]) => c > 1).map(([w]) => w);
  for (const w of lost) console.log(`in no job: ${w}`);
  for (const w of twice) console.log(`in more than one job: ${w}`);
  const ok = !lost.length && !twice.length && new Set(MUST_FAIL).size === MUST_FAIL.length;
  console.log(`${ok ? 'PASS' : 'FAIL'}  the ${jobs.length} jobs hold ${MUST_FAIL.length - lost.length} of ${MUST_FAIL.length} names, ${twice.length} in more than one job, ${lost.length} in none`);
  process.exit(ok ? 0 : 1);
}
const placedText = () => `${placed.compared} compared${WHEEL_PLACE_STEP ? ` (${wheelStepAllowed.length} allowed within one wheel step)` : ''}, not compared: ${placed.end} at the end of the range (the end kept), ${placed.top} at its top, ${placed.gap} with the reading line between two pages, ${placed.moved} with the current page changed in the same frame`;
/** Fixed cases at the boundaries between pages of different sizes (see "fit-page boundary" above). */
async function fitPageBoundary() {
  const bad = [], failedOnBase = [], passedOnBase = [], probeTries = [];
  let cases = 0, index = 0;
  const onBase = BOUNDARY_ON === 'base';
  const sizesOf = { ...MIXED, d3: null };
  const ptOf = { ...MIXED, d3: [P_A4, P_A4, L_A4] }; // d3: its third page turned
  // the drag's start offsets on y7: fixed ones, and with --boundary-seed a few more from that seed
  const offsets = [4, 5, 6, 8, 10, 12, 14, 15, 16, 18, 25, 35];
  if (BOUNDARY_SEED) { const r = rng(BOUNDARY_SEED); for (let i = 0; i < 4; i++) offsets.push(1 + Math.floor(r() * 60)); }
  log(`fit-page boundary: ${BOUNDARY_TRIES} tries, part ${B_PART}/${B_PARTS}, y7 drag offsets ${offsets.join(' ')}${BOUNDARY_SEED ? ` (the last 4 from seed ${BOUNDARY_SEED})` : ''}`);
  // the scroll has not moved for two frames: an animated scroll (End) is over before a sidebar or width mark is set
  const still = (P) => P.page.evaluate(async () => {
    const sc = document.querySelector('.ui-viewer-scroll'), frame = () => new Promise((r) => requestAnimationFrame(r));
    for (let i = 0, last = NaN, same = 0; i < 120 && same < 2; i++) { await frame(); same = sc.scrollTop === last ? same + 1 : 0; last = sc.scrollTop; }
  });
  const atEnd = (P) => P.page.evaluate(() => { const s = document.querySelector('.ui-viewer-scroll'); return s.scrollTop >= s.scrollHeight - s.clientHeight - 1; });
  const atTop = (P) => P.page.evaluate(() => document.querySelector('.ui-viewer-scroll').scrollTop < 1);
  const wheelTo = async (P, dy, done) => { for (let i = 0; i < 400 && !(await done(P)); i++) { await P.page.mouse.wheel(0, dy); await P.page.waitForTimeout(80); } };
  // the wheel (40 px every 80 ms, dy < 0 up) until page `k` is current ('after'), or until the next step would make it
  // current ('before'); a stop that misses its place is a problem of the row
  const wheelStop = async (P, dy, k, after) => {
    for (let i = 0; i < 400; i++) {
      // decided once the scroll has not moved for two frames (a browser may apply a step over several frames)
      const s = await P.page.evaluate(async ([dy, k]) => {
        const sc = document.querySelector('.ui-viewer-scroll'), frame = () => new Promise((r) => requestAnimationFrame(r));
        for (let i = 0, last = NaN, same = 0; i < 60 && same < 2; i++) { await frame(); same = sc.scrollTop === last ? same + 1 : 0; last = sc.scrollTop; }
        const cur = window.__viewer.getCurrentPage(), next = window.__f.pageIf(sc.scrollTop + dy);
        return { now: dy > 0 ? cur >= k : cur <= k, next: dy > 0 ? next >= k : next <= k };
      }, [dy, k]);
      if (s.now) return after ? '' : `page ${k} became current before the stop`;
      if (!after && s.next) return '';
      await P.page.mouse.wheel(0, dy);
      await P.page.waitForTimeout(80);
    }
    return `the stop at page ${k} was not reached`;
  };
  // the scroll bar dragged (20 px a frame) to the end, or as wheelStop to just before or just after page `k`
  const drag = ([k, after] = []) => new Promise((done) => {
    const s = document.querySelector('.ui-viewer-scroll');
    const step = () => {
      const now = k && window.__viewer.getCurrentPage() >= k;
      if (now) return done(after ? '' : `page ${k} became current before the stop`);
      if (k && !after && window.__f.pageIf(s.scrollTop + 20) >= k) return done('');
      if (s.scrollTop >= s.scrollHeight - s.clientHeight - 1) return done(k ? `the end reached before the stop at page ${k}` : '');
      window.__f.own = true; // the check's own step
      s.scrollTop += 20;
      window.__f.own = false;
      window.__f.sample();
      requestAnimationFrame(step);
    };
    step();
  });
  const goTo = (P, k) => P.page.evaluate((k) => window.__viewer.goToPage(k), k);
  const until = async (P, done) => { for (let i = 0; i < 50 && !(await done(P)); i++) await P.page.waitForTimeout(100); };
  const sidebar = async (P) => { await P.page.evaluate(() => { const sc = document.querySelector('.ui-viewer-scroll'); window.__f.mark = window.__f.frames.length; window.__f.markSize = [sc.clientWidth, sc.clientHeight]; }); await P.page.click(`.ui-topbar button[aria-label="${L.sidebar}"]`); };
  const widths = async (P) => {
    await P.page.evaluate(() => { const sc = document.querySelector('.ui-viewer-scroll'); window.__f.mark = window.__f.frames.length; window.__f.markSize = [sc.clientWidth, sc.clientHeight]; window.__width(760); });
    await P.page.waitForTimeout(500);
    await P.page.evaluate(() => { window.__f.mark2 = window.__f.frames.length; window.__width(1000); }); // the second mark: the width set back
  };
  const turn = () => (index++ % B_PARTS) === B_PART - 1; // this part's share of the rows
  for (const mode of onBase ? ['fit-page'] : ['fit-page', 'fit-width', 1]) {
    // opened at a page (initialPage, with the mode as initialZoom): that page's top at the top of the scroll area, or
    // the scroll at the end of its range where the page cannot reach the top; that page current; in 'fit-page' its fit
    for (const [doc, k] of onBase || BOUNDARY_SWEEP ? [] : OPENS) {
      const where = `${doc} at ${mode}, opened at page ${k}`;
      if (!rowWanted(where) || !turn()) continue;
      for (let t = 0; t < BOUNDARY_TRIES; t++) {
        const P = await open(BOUNDARY_ON, `file=${doc}&toolbar=all&sidebar=false&zoom=${mode}&page=${k}`);
        try {
          await settle(P, 1500);
          const s = await P.page.evaluate((k) => {
            const sc = document.querySelector('.ui-viewer-scroll'), p = document.querySelectorAll('.page')[k - 1];
            return { top: sc.scrollTop, max: sc.scrollHeight - sc.clientHeight, at: p.offsetTop, cur: window.__viewer.getCurrentPage(), zoom: window.__viewer.getZoom().scale, w: sc.clientWidth, h: sc.clientHeight };
          }, k);
          const want = Math.min(s.at, s.max), [pw, ph] = MIXED[doc][k - 1], fit = Math.min((s.w - 48) / pw, (s.h - 40) / ph);
          if (Math.abs(s.top - want) >= 1) bad.push(`${where}: the page's top ${Math.round(s.at - s.top)} px below the top of the scroll area (scrollTop ${s.top}, ${want} wanted)`);
          if (s.cur !== k) bad.push(`${where}: page ${s.cur} current`);
          if (mode === 'fit-page' && Math.abs(s.zoom / fit - 1) > 0.005) bad.push(`${where}: zoom ${s.zoom}, the page's fit ${fit.toFixed(4)}`);
          bad.push(...P.errors.map((e) => `${where}: page error ${e}`));
          cases++;
        } finally { await P.context.close(); }
      }
    }
    for (const doc of BOUNDARY_DOCS) {
      const run = async (name, { dir = 0, extra = 0, params = '', fromEnd = false, start = 0, place = false, slow = false }, act) => {
        const where = `${doc} at ${mode}, ${name}`;
        const probe = name === PROBE_NAME; // run only by --end-probe, and then alone
        if (END_PROBE !== probe) return;
        if (BOUNDARY_SWEEP || !rowWanted(where) || (onBase && !ALL_ON_BASE && !probe && !boundaryNamed().includes(where))) return;
        if (!turn()) return;
        for (let t = 0; t < BOUNDARY_TRIES; t++) {
          const rowStart = Date.now();
          const P = await open(BOUNDARY_ON, `file=${doc}&toolbar=all&sidebar=${params || 'false'}`);
          try {
            await settle(P, 500);
            await P.page.evaluate((m) => window.__viewer.setZoom(m), mode);
            await settle(P, 800);
            if (fromEnd) {
              await P.page.evaluate(() => { const s = document.querySelector('.ui-viewer-scroll'); s.scrollTop = s.scrollHeight; });
              await P.page.waitForTimeout(4000);
            }
            if (start) {
              await P.page.evaluate((y) => { document.querySelector('.ui-viewer-scroll').scrollTop = y; }, start);
              await P.page.waitForTimeout(1000);
            }
            const box = await P.page.locator('.ui-viewer-scroll').boundingBox();
            await P.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
            await P.page.evaluate(startFrames);
            const miss = await Promise.race([act(P), new Promise((r) => setTimeout(() => r('the input did not end within 60 s'), 60000))]);
            await P.page.waitForTimeout(1000);
            await P.page.evaluate(() => { window.__f.lateFrom = window.__rec.zoom.length; });
            await P.page.waitForTimeout(3000);
            const r = await P.page.evaluate(stopFrames), was = { ...placed }, wasN = { ...nativeStats };
            const found = judgeBoundary(r, mode, ptOf[doc], dir, extra, place, slow, where);
            if (typeof miss === 'string' && miss) found.push(miss);
            const pages = r.frames.map((x) => x.cur).filter((c, i, a) => i === 0 || c !== a[i - 1]);
            writeFileSync(logFile, `  ${where}${t ? ` (try ${t + 1})` : ''}: ${r.calls.length} call(s), pages ${pages.slice(0, 40).join(',')}${pages.length > 40 ? '…' : ''}, zoom ${r.zoom.scale.toFixed(4)}${place ? `, places compared ${placed.compared - was.compared}, not compared ${Object.keys(placed).reduce((n, k) => n + (k === 'compared' ? 0 : placed[k] - was[k]), 0)}, own native scroll after the restore on ${nativeStats.withNative - wasN.withNative} of ${nativeStats.zooms - wasN.zooms} zooms, largest ${nativeStats.max.toFixed(0)} px` : ''}${markLog}${found.length ? ` FAIL: ${found[0].slice(0, 200)}` : ''}${`, ${((Date.now() - rowStart) / 1000).toFixed(1)} s`}\n`, { flag: 'a' });
            if (probe) {
              const after = markBad && found.includes(markBad) ? markBad : '', before = found.find((b) => b.startsWith(PAGE_BACK));
              const by = [before && 'the check before the mark', after && 'the rule after the mark'].filter(Boolean).join(' and ');
              probeTries.push({ pages: markLog, by, found });
              log(`  ${where} (try ${t + 1}): ${by ? `caught by ${by}: ${[before, after].filter(Boolean).join('; ')}` : found.length ? `failed, but by neither the check before the mark nor the rule after it: ${found.join('; ')}` : 'passed'}${markLog}`);
            } else if (onBase) (found.length ? failedOnBase : passedOnBase).push(where);
            else bad.push(...found.map((b) => `${where}${t ? ` (try ${t + 1})` : ''}: ${b}`));
            bad.push(...P.errors.map((e) => `${where}: page error ${e}`));
            cases++;
          } finally { await P.context.close(); }
        }
      };
      const pt = ptOf[doc], n = pt.length;
      // the boundaries: page k followed by a page of another fit (in the scroll area of 1000 x 700 less its padding)
      const fitOf = ([w, h]) => Math.min(952 / w, 660 / h).toFixed(4);
      const bounds = [];
      for (let k = 1; k < n; k++) if (fitOf(pt[k - 1]) !== fitOf(pt[k])) bounds.push(k);
      // the gap rows (in 'fit-page' only): the fixed ones, or with --boundary-sweep the sweep
      const gapRow = async (k, dir, sweep) => {
        const where = `${doc} at fit-page, the gap ${sweep ? 'sweep' : 'rows'} ${dir > 0 ? `down to page ${k + 1}` : `up to page ${k}`}`;
        if (END_PROBE || !rowWanted(where) || (onBase && !ALL_ON_BASE && !boundaryNamed().includes(where))) return;
        if (!turn()) return;
        for (let t = 0; t < BOUNDARY_TRIES; t++) {
          const rowStart = Date.now();
          const P = await open(BOUNDARY_ON, `file=${doc}&toolbar=all&sidebar=false`);
          try {
            await settle(P, 500);
            await P.page.evaluate(() => window.__viewer.setZoom('fit-page'));
            await settle(P, 800);
            const w = await P.page.evaluate(() => { const s = document.querySelector('.ui-viewer-scroll'); return [s.clientWidth, s.clientHeight]; });
            const fits = pt.map(([pw, ph]) => Math.min(4, Math.max(0.25, Math.min((w[0] - 48) / pw, (w[1] - 40) / ph))));
            const cs = await P.page.evaluate(gapCases, [k, dir, sweep ? 1 : 14, null, sweep ? [1, 2, 3, 4, 5, 10, 20, 40] : [1, 2, 3, 4, 5], fits]);
            const found = judgeGap(cs, k, dir);
            writeFileSync(path.join(work, `gap-${doc}-${dir > 0 ? 'down' : 'up'}-${dir > 0 ? k + 1 : k}${t ? `-${t + 1}` : ''}.json`), JSON.stringify(cs));
            const ends = cs.filter((c) => c.end).length;
            writeFileSync(logFile, `  ${where}${t ? ` (try ${t + 1})` : ''}: ${cs.length} cases (gap ${cs[0]?.gap} px${ends ? `, ${ends} with the scroll at the end of its range` : ''}), ${new Set(found.map((b) => b.split(':')[0])).size} with a problem${found.length ? `: ${found.slice(0, 6).join('; ')}` : ''}${`, ${((Date.now() - rowStart) / 1000).toFixed(1)} s`}\n`, { flag: 'a' });
            if (onBase) (found.length ? failedOnBase : passedOnBase).push(where);
            else bad.push(...found.map((b) => `${where}${t ? ` (try ${t + 1})` : ''}: ${b}`));
            bad.push(...P.errors.map((e) => `${where}: page error ${e}`));
            gapStats.cases += cs.length;
            gapStats.bad += new Set(found.map((b) => b.split(':')[0])).size; // the cases with a problem
            cases++;
          } finally { await P.context.close(); }
        }
      };
      if (mode === 'fit-page') {
        for (const k of bounds) {
          for (const dir of [1, -1]) {
            if (BOUNDARY_SWEEP) await gapRow(k, dir, true);
            else if (doc === 'y7' || (doc === 'x6' && k === 3)) await gapRow(k, dir, false);
          }
        }
      }
      await run('a slow wheel scroll to the end', { dir: 1, place: true, slow: true }, (P) => wheelTo(P, 40, atEnd));
      await run('a slow wheel scroll back up from the end', { dir: -1, fromEnd: true, place: true, slow: true }, (P) => wheelTo(P, -40, atTop));
      for (const k of bounds) {
        for (const after of [false, true]) {
          const at = after ? 'just after' : 'just before';
          await run(`the wheel down to ${at} page ${k + 1}`, { dir: 1, place: true, slow: true }, (P) => wheelStop(P, 40, k + 1, after));
          await run(`the wheel up from the end to ${at} page ${k}`, { dir: -1, fromEnd: true, place: true, slow: true }, (P) => wheelStop(P, -40, k, after));
          await run(`the scroll bar dragged to ${at} page ${k + 1} (20 px a frame)`, { dir: 1, place: true }, (P) => P.page.evaluate(drag, [k + 1, after]));
          await run(`the wheel down to ${at} page ${k + 1}, then the sidebar button`, { dir: 1, extra: 1 }, async (P) => (await wheelStop(P, 40, k + 1, after)) || sidebar(P));
          await run(`the wheel down to ${at} page ${k + 1}, then the container 760 and 1000 px wide`, { dir: 1, extra: 2 }, async (P) => (await wheelStop(P, 40, k + 1, after)) || widths(P));
          await run(`the wheel up from the end to ${at} page ${k}, then the sidebar button`, { dir: -1, fromEnd: true, extra: 1 }, async (P) => (await wheelStop(P, -40, k, after)) || sidebar(P));
          await run(`the wheel up from the end to ${at} page ${k}, then the container 760 and 1000 px wide`, { dir: -1, fromEnd: true, extra: 2 }, async (P) => (await wheelStop(P, -40, k, after)) || widths(P));
          await run(`the scroll bar dragged to ${at} page ${k + 1} (20 px a frame), then the sidebar button`, { dir: 1, extra: 1 }, async (P) => (await P.page.evaluate(drag, [k + 1, after])) || sidebar(P));
          await run(`the scroll bar dragged to ${at} page ${k + 1} (20 px a frame), then the container 760 and 1000 px wide`, { dir: 1, extra: 2 }, async (P) => (await P.page.evaluate(drag, [k + 1, after])) || widths(P));
        }
        // just before the boundary, reached from just after it
        await run(`the wheel down to just after page ${k + 1}, then one step back up`, { dir: 1 }, async (P) => {
          const miss = await wheelStop(P, 40, k + 1, true);
          if (miss) return miss;
          await P.page.evaluate(() => { window.__f.mark = window.__f.frames.length; });
          await P.page.mouse.wheel(0, -40);
        });
      }
      await run('the slow wheel to the end, then the sidebar button', { dir: 1, extra: 1 }, async (P) => { await wheelTo(P, 40, atEnd); await sidebar(P); });
      await run('the slow wheel to the end, then the container 760 and 1000 px wide', { dir: 1, extra: 2 }, async (P) => { await wheelTo(P, 40, atEnd); await widths(P); });
      await run('the scroll bar set to the end', {}, (P) => P.page.evaluate(() => { const s = document.querySelector('.ui-viewer-scroll'); window.__f.own = true; s.scrollTop = s.scrollHeight; window.__f.own = false; }));
      await run('the scroll bar dragged to the end (20 px a frame)', { dir: 1, place: true }, (P) => P.page.evaluate(drag));
      // from a few start offsets: the reading line meets each boundary at another place in the gap between the pages
      if (doc === 'y7') {
        for (const o of offsets) {
          await run(`the scroll bar dragged to the end from ${o} px (20 px a frame)`, { dir: 1, place: true, start: o }, (P) => P.page.evaluate(drag));
        }
      }
      await run('the wheel to the end (200 px steps)', { dir: 1 }, async (P) => { for (let i = 0; i < 60 && !(await atEnd(P)); i++) { await P.page.mouse.wheel(0, 200); await P.page.waitForTimeout(60); } });
      await run('Page Down to the end', { dir: 1 }, async (P) => {
        await P.page.focus('.ui-viewer-scroll');
        for (let i = 0; i < 40 && !(await atEnd(P)); i++) { await P.page.keyboard.press('PageDown'); await P.page.waitForTimeout(250); }
      });
      await run('Page Up from the end to the top', { dir: -1, fromEnd: true }, async (P) => {
        await P.page.focus('.ui-viewer-scroll');
        for (let i = 0; i < 40 && !(await atTop(P)); i++) { await P.page.keyboard.press('PageUp'); await P.page.waitForTimeout(250); }
      });
      await run('End (an animated scroll through the pages)', { dir: 1 }, async (P) => { await P.page.focus('.ui-viewer-scroll'); await P.page.keyboard.press('End'); });
      await run('Home from the end (an animated scroll through the pages)', { dir: -1, fromEnd: true }, async (P) => { await P.page.focus('.ui-viewer-scroll'); await P.page.keyboard.press('Home'); });
      // the same keys, then (once the scroll has reached the top or the end) the sidebar button or the width change
      for (const [then, extra, act] of [['the sidebar button', 1, sidebar], ['the container 760 and 1000 px wide', 2, widths]]) {
        await run(`Page Up from the end to the top, then ${then}`, { dir: -1, fromEnd: true, extra }, async (P) => {
          await P.page.focus('.ui-viewer-scroll');
          for (let i = 0; i < 40 && !(await atTop(P)); i++) { await P.page.keyboard.press('PageUp'); await P.page.waitForTimeout(250); }
          await act(P);
        });
        await run(`End (an animated scroll through the pages), then ${then}`, { dir: 1, extra }, async (P) => { await P.page.focus('.ui-viewer-scroll'); await P.page.keyboard.press('End'); await until(P, atEnd); await still(P); await act(P); });
        // the probe (--end-probe, on the released build 0.4.2 only): the same row without the wait for a still scroll, so
        // that the button is clicked while End's animation may still move the current page (7,6,7 after the mark on 0.4.2)
        if (doc === 'y7' && mode === 'fit-page' && extra === 1) await run(PROBE_NAME, { dir: 1, extra }, async (P) => { await P.page.focus('.ui-viewer-scroll'); await P.page.keyboard.press('End'); await until(P, atEnd); await act(P); });
        await run(`Home from the end (an animated scroll through the pages), then ${then}`, { dir: -1, fromEnd: true, extra }, async (P) => { await P.page.focus('.ui-viewer-scroll'); await P.page.keyboard.press('Home'); await until(P, atTop); await act(P); });
      }
      if (doc === 'd3') {
        await run("search('zigzag'), the hit at the end of the range", {}, (P) => P.page.evaluate(() => window.__viewer.search('zigzag')));
        await run("search('zigzag'), then the container 760 and 1000 px wide 120 ms later", { extra: 2 }, async (P) => {
          await P.page.evaluate(() => window.__viewer.search('zigzag'));
          await P.page.waitForTimeout(120);
          await widths(P);
        });
        await run("search('zigzag'), then the sidebar button 120 ms later", { extra: 1 }, async (P) => {
          await P.page.evaluate(() => window.__viewer.search('zigzag'));
          await P.page.waitForTimeout(120);
          await sidebar(P);
        });
      }
      for (let k = 2; k <= n; k++) {
        await run(`goToPage(${k})`, {}, (P) => goTo(P, k));
        if (sizesOf[doc]) {
          await run(`a search to the first line of page ${k}`, {}, (P) => P.page.evaluate((k) => window.__viewer.search(`Page ${k}, line 1:`), k));
          const l = linesOn(sizesOf[doc][k - 1][1]);
          await run(`a search to the last line of page ${k}`, {}, (P) => P.page.evaluate(([k, l]) => window.__viewer.search(`Page ${k}, line ${l}:`), [k, l]));
          await run(`a search to the first line of page ${k}, then the sidebar button 120 ms later`, { extra: 1 }, async (P) => {
            await P.page.evaluate((k) => window.__viewer.search(`Page ${k}, line 1:`), k);
            await P.page.waitForTimeout(120);
            await sidebar(P);
          });
          await run(`a search to the first line of page ${k}, then the container 760 and 1000 px wide 120 ms later`, { extra: 2 }, async (P) => {
            await P.page.evaluate((k) => window.__viewer.search(`Page ${k}, line 1:`), k);
            await P.page.waitForTimeout(120);
            await widths(P);
          });
        }
        await run(`thumbnail ${k}`, { params: 'thumbnails' }, async (P) => { await P.page.locator('.ui-sidebar .ui-thumb-body').nth(k - 1).click(); });
        await run(`thumbnail ${k}, then the sidebar button`, { params: 'thumbnails', extra: 1 }, async (P) => {
          await P.page.locator('.ui-sidebar .ui-thumb-body').nth(k - 1).click();
          await P.page.waitForTimeout(120);
          await sidebar(P);
        });
        await run(`thumbnail ${k}, then the container 760 and 1000 px wide`, { params: 'thumbnails', extra: 2 }, async (P) => {
          await P.page.locator('.ui-sidebar .ui-thumb-body').nth(k - 1).click();
          await P.page.waitForTimeout(120);
          await widths(P);
        });
        await run(`goToPage(${k}), then the sidebar button`, { extra: 1 }, async (P) => {
          await goTo(P, k);
          await P.page.waitForTimeout(120);
          await sidebar(P);
        });
        await run(`goToPage(${k}), then the container 760 and 1000 px wide`, { extra: 2 }, async (P) => {
          await goTo(P, k);
          await P.page.waitForTimeout(120);
          await widths(P);
        });
      }
    }
  }
  return { bad, cases, failedOnBase, passedOnBase, probeTries };
}

// ---- fit-page jump ------------------------------------------------------------------------------------------------
// In 'fit-page', a jump (a search hit, a bookmark, a link, goToPage) makes the page jumped to current, fits it and
// keeps it current until the reader scrolls, also when the place jumped to is low on its page, where the reading line
// lies on the next page. Documents: three A4 portrait pages and a last page 842 pt wide and 300, 400, 500 or 595 pt
// high (E300 to E595; the target on page 3), and A4, A4, A4 landscape, A4, A4 (M595; the target on page 2). On the
// target's page one word "y<NNN>q" per target y (baseline, pt from the page top; a search hit lands at the top of its
// text box, 10.8 pt above), one bookmark per y (to y exactly), and on page 1 one link to the document's link y.
const JUMP_DOCS = {
  E300: { sizes: [P_A4, P_A4, P_A4, [841.89, 300]], k: 3, link: 500 },
  E400: { sizes: [P_A4, P_A4, P_A4, [841.89, 400]], k: 3, link: 500 },
  E500: { sizes: [P_A4, P_A4, P_A4, [841.89, 500]], k: 3, link: 500 },
  E595: { sizes: [P_A4, P_A4, P_A4, L_A4], k: 3, link: 600 },
  M595: { sizes: [P_A4, P_A4, L_A4, P_A4, P_A4], k: 2, link: 630 },
};
// Rows. start: 'P0' (page 1 current, 'fit-page'), 'N' (the scroll at the end, the last page current), 'L' (page 3's
// top, page 3 current), or the mode before a switch to 'fit-page' ('fit-width', 1, 0.5). sw: the switch, 'same' (in
// the task of the jump) or ms after the jump. frame: the host frame (1000 x 700 gives a scroll area of 1000 x 654);
// a bookmark row opens the bookmarks and widens the frame by the sidebar, except with narrow. after: what follows the
// settled jump. judge: 'rule' (the rule below) or 'released' (the released build's numbers).
const jumpRows = [];
const jr = (doc, kind, y, start, more = {}) => {
  const frame = more.frame ? `@${more.frame.join('x')}` : '';
  const tail = more.sw !== undefined ? `-sw${more.sw}` : '';
  const what = kind === 'page' ? `page${JUMP_DOCS[doc].k}` : `${kind}${y}`;
  const id = `${doc}${frame}-${what}-${start}${tail}${more.suffix ?? ''}`;
  if (jumpRows.some((r) => r.id === id)) throw new Error(`fit-page jump: row ${id} twice`);
  jumpRows.push({ id, doc, kind, y, start, judge: 'rule', ...more });
};
const back = (doc) => (doc === 'M595' ? 'L' : 'N');
// blocking rows: inside the band, from both starts
for (const [doc, kind, ys] of [['E300', 'hit', [315, 500, 600, 610]], ['E300', 'bm', [500, 600]], ['E300', 'link', [500]],
  ['E595', 'hit', [596, 600, 630, 670]], ['E595', 'bm', [600]], ['E595', 'link', [600]],
  ['M595', 'hit', [596, 630, 668]], ['M595', 'bm', [586, 600, 630, 656]], ['M595', 'link', [630]]]) {
  for (const y of ys) for (const start of ['P0', back(doc)]) jr(doc, kind, y, start, { group: 'band' });
}
// the switch rows: 'fit-page' set after the jump, a moment later (S1, S3 with a bookmark) or in the same task (S2)
for (const doc of ['M595', 'E595']) for (const [kind, y] of [['hit', 620], ['hit', 630], ['bm', 620]]) {
  for (const start of ['fit-width', 1, 0.5]) for (const sw of [1500, 'same']) jr(doc, kind, y, start, { sw, group: 'switch' });
}
// edge rows, just outside the band
for (const [doc, kind, ys] of [['M595', 'hit', [594, 670]], ['M595', 'bm', [582, 662]], ['E595', 'hit', [594, 675]], ['E300', 'hit', [310, 615]]]) {
  for (const y of ys) for (const start of ['P0', back(doc)]) jr(doc, kind, y, start, { group: 'edge' });
}
// rows above the band, where the reading line lies on the next page: the page jumped to is current
for (const [doc, ys, more] of [['E300', [700, 800]], ['E595', [700, 800]], ['M595', [680, 700]], ['E595', [400, 600, 800], { frame: [420, 780] }]]) {
  for (const y of ys) for (const start of ['P0', back(doc)]) jr(doc, 'hit', y, start, { group: 'above', ...more });
}
jr('E300', 'bm', 500, 'P0', { narrow: true, suffix: '-sidebar-800', group: 'above' });
// the first scroll after a held jump: one change of page, one zoom call, then nothing
jr('E595', 'hit', 600, 'P0', { after: '1px', suffix: '-then-1px', group: 'after' });
jr('M595', 'hit', 630, 'P0', { after: '1px', suffix: '-then-1px', group: 'after' });
// the viewer's height changed while the page is held; the search cleared first
jr('M595', 'hit', 630, 'P0', { after: 'height', suffix: '-then-height', group: 'after' });
for (const how of ['api', 'escape', 'edit']) jr('M595', 'hit', 630, 'P0', { after: `clear-${how}`, suffix: `-then-clear-${how}-height`, group: 'after' });
// wider rows, the same rule
for (const doc of ['E400', 'E500']) for (const y of [300, 500, 600, 700, 800]) for (const start of ['P0', 'N']) jr(doc, 'hit', y, start, { group: 'wider' });
for (const doc of ['E300', 'E595']) for (const start of ['P0', 'N']) jr(doc, 'page', 0, start, { group: 'wider' });
for (const y of [595, 600, 670, 700]) for (const start of ['P0', 'N']) jr('E595', 'hit', y, start, { frame: [1280, 720], group: 'wider' });
// the same jumps at zoom 0.5 with no switch: the released build's pages and zoom calls (at 0.5 the reading line of a
// place low on the target's page lies on the next page, which becomes current)
for (const doc of ['M595', 'E595']) for (const [kind, y] of [['hit', 620], ['hit', 630], ['bm', 620]]) if (doc !== 'M595' || kind !== 'hit' || y !== 630) jr(doc, kind, y, 0.5, { judge: 'released', group: 'other modes' });
// (M595's hit at y 630 at zoom 0.5 is among the rows in other modes below)
// calm rows, below the band
jr('E300', 'hit', 300, 'P0', { group: 'calm' });
jr('E300', 'bm', 300, 'P0', { group: 'calm' });
// other modes: the released build's numbers
for (const [doc, y, start] of [['M595', 800, 'fit-width'], ['M595', 630, 0.5], ['E300', 500, 'fit-width'], ['E300', 500, 0.5]]) {
  jr(doc, 'hit', y, start, { judge: 'released', group: 'other modes' });
}
// A switch in the task of the jump from zoom 0.5, where more than one page is shown: the jump at 0.5 makes the page
// under the reading line current (the next page, as in every mode but 'fit-page'), which is reported before the
// switch brings the host to the target's page. For these rows, and only these, the pages are exactly [k + 1, k].
const ALLOW_S2_NEXT = [
  'M595-hit620-0.5-swsame', 'M595-hit630-0.5-swsame', 'M595-bm620-0.5-swsame',
  'E595-hit620-0.5-swsame', 'E595-hit630-0.5-swsame', 'E595-bm620-0.5-swsame',
];
// The rows that fail on each released build (the rule above, 3 tries of 3), by name: --jump-on base runs these on
// --base and passes when every one fails in every try.
const MUST_FAIL_366 = {
  '0.4.2': [
    'E300-hit315-P0', 'E300-hit315-N', 'E300-hit500-P0', 'E300-hit500-N', 'E300-hit600-P0', 'E300-hit600-N',
    'E300-hit610-P0', 'E300-hit610-N', 'E300-bm500-P0', 'E300-bm500-N', 'E300-bm600-P0', 'E300-bm600-N',
    'E300-link500-P0', 'E300-link500-N', 'E595-hit596-P0', 'E595-hit596-N', 'E595-hit600-P0', 'E595-hit600-N',
    'E595-hit630-P0', 'E595-hit630-N', 'E595-hit670-P0', 'E595-hit670-N', 'E595-bm600-P0', 'E595-bm600-N', 'E595-link600-P0', 'E595-link600-N',
    'M595-hit596-P0', 'M595-hit596-L', 'M595-hit630-P0', 'M595-hit630-L', 'M595-hit668-P0', 'M595-hit668-L',
    'M595-bm586-P0', 'M595-bm586-L', 'M595-bm600-P0', 'M595-bm600-L', 'M595-bm630-P0', 'M595-bm630-L',
    'M595-bm656-P0', 'M595-bm656-L', 'M595-link630-P0', 'M595-link630-L', 'M595-hit620-fit-width-sw1500',
    'M595-hit620-fit-width-swsame', 'M595-hit620-1-sw1500', 'M595-hit620-1-swsame', 'M595-hit620-0.5-sw1500',
    'M595-hit620-0.5-swsame', 'M595-hit630-fit-width-sw1500', 'M595-hit630-fit-width-swsame', 'M595-hit630-1-sw1500',
    'M595-hit630-1-swsame', 'M595-hit630-0.5-sw1500', 'M595-hit630-0.5-swsame', 'M595-bm620-fit-width-sw1500',
    'M595-bm620-fit-width-swsame', 'M595-bm620-1-sw1500', 'M595-bm620-1-swsame', 'M595-bm620-0.5-sw1500',
    'M595-bm620-0.5-swsame', 'E595-hit620-fit-width-sw1500', 'E595-hit620-fit-width-swsame', 'E595-hit620-1-sw1500',
    'E595-hit620-1-swsame', 'E595-hit630-fit-width-sw1500', 'E595-hit630-fit-width-swsame', 'E595-hit630-1-sw1500',
    'E595-hit630-1-swsame', 'E595-bm620-fit-width-sw1500', 'E595-bm620-fit-width-swsame', 'E595-bm620-1-sw1500',
    'E595-bm620-1-swsame',
  ],
  '0.5.0': [
    'E300-hit315-P0', 'E300-hit315-N', 'E300-hit500-P0', 'E300-hit500-N', 'E300-hit600-P0', 'E300-hit600-N',
    'E300-hit610-P0', 'E300-hit610-N', 'E300-bm500-P0', 'E300-bm500-N', 'E300-bm600-P0', 'E300-bm600-N',
    'E300-link500-P0', 'E300-link500-N', 'E595-hit596-P0', 'E595-hit596-N', 'E595-hit600-P0', 'E595-hit600-N',
    'E595-hit630-P0', 'E595-hit630-N', 'E595-hit670-P0', 'E595-hit670-N', 'E595-bm600-P0', 'E595-bm600-N', 'E595-link600-P0', 'E595-link600-N',
    'M595-hit596-P0', 'M595-hit596-L', 'M595-hit630-P0', 'M595-hit630-L', 'M595-hit668-P0', 'M595-hit668-L',
    'M595-bm586-P0', 'M595-bm586-L', 'M595-bm600-P0', 'M595-bm600-L', 'M595-bm630-P0', 'M595-bm630-L',
    'M595-bm656-P0', 'M595-bm656-L', 'M595-link630-P0', 'M595-link630-L', 'M595-hit620-fit-width-sw1500',
    'M595-hit620-fit-width-swsame', 'M595-hit620-1-sw1500', 'M595-hit620-1-swsame', 'M595-hit620-0.5-sw1500',
    'M595-hit620-0.5-swsame', 'M595-hit630-fit-width-sw1500', 'M595-hit630-fit-width-swsame', 'M595-hit630-1-sw1500',
    'M595-hit630-1-swsame', 'M595-hit630-0.5-sw1500', 'M595-hit630-0.5-swsame', 'M595-bm620-fit-width-sw1500',
    'M595-bm620-fit-width-swsame', 'M595-bm620-1-sw1500', 'M595-bm620-1-swsame', 'M595-bm620-0.5-sw1500',
    'M595-bm620-0.5-swsame', 'E595-hit620-fit-width-sw1500', 'E595-hit620-fit-width-swsame', 'E595-hit620-1-sw1500',
    'E595-hit620-1-swsame', 'E595-hit620-0.5-sw1500', 'E595-hit620-0.5-swsame', 'E595-hit630-fit-width-sw1500',
    'E595-hit630-fit-width-swsame', 'E595-hit630-1-sw1500', 'E595-hit630-1-swsame', 'E595-hit630-0.5-sw1500',
    'E595-hit630-0.5-swsame', 'E595-bm620-fit-width-sw1500', 'E595-bm620-fit-width-swsame', 'E595-bm620-1-sw1500',
    'E595-bm620-1-swsame', 'E595-bm620-0.5-sw1500', 'E595-bm620-0.5-swsame',
  ],
};

const JUMP_ROWS = option('--jump-rows', '') ? option('--jump-rows').split('|') : null;
const JUMP_TRIES = Number(option('--jump-tries', 1));
const JUMP_ON = option('--jump-on', 'head');
const [J_PART, J_PARTS] = option('--jump-part', '1/1').split('/').map(Number);
const fitOf = ([w, h], cw, ch) => Math.min(4, Math.max(0.25, Math.min((cw - 48) / w, (ch - 40) / h)));

async function writeJumpDocuments() {
  const ys = {};
  for (const r of jumpRows) if (r.kind !== 'page') (ys[r.doc] ??= new Set()).add(r.y);
  for (const [name, d] of Object.entries(JUMP_DOCS)) {
    const { PDFDocument, PDFName, PDFNull, PDFNumber, PDFString, StandardFonts } = pdflib;
    const list = [...(ys[name] ?? [])].sort((a, b) => a - b);
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const pages = d.sizes.map((s) => doc.addPage(s));
    const tp = pages[d.k - 1], top = tp.getHeight();
    list.forEach((y, i) => tp.drawText(`y${y}q`, { x: 40 + (i % 8) * 66, y: top - y, size: 12, font }));
    pages.forEach((p, i) => { if (i !== d.k - 1) p.drawText(`Page ${i + 1}`, { x: 60, y: p.getHeight() - 160, size: 12, font }); });
    pages[0].drawText(`link to page ${d.k} y ${d.link}`, { x: 60, y: 841.89 - 80, size: 14, font });
    const ctx = doc.context;
    const link = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [50, 841.89 - 100, 300, 841.89 - 60], Border: [0, 0, 0],
      Dest: [tp.ref, PDFName.of('XYZ'), PDFNull, PDFNumber.of(top - d.link), PDFNull] }));
    pages[0].node.set(PDFName.of('Annots'), ctx.obj([link]));
    const outlines = ctx.nextRef(), items = list.map(() => ctx.nextRef());
    list.forEach((y, i) => ctx.assign(items[i], ctx.obj({ Title: PDFString.of(`y${y}q`), Parent: outlines,
      Dest: [tp.ref, PDFName.of('XYZ'), PDFNull, PDFNumber.of(top - y), PDFNull],
      ...(i > 0 ? { Prev: items[i - 1] } : {}), ...(i < items.length - 1 ? { Next: items[i + 1] } : {}) })));
    if (list.length) {
      ctx.assign(outlines, ctx.obj({ Type: 'Outlines', First: items[0], Last: items.at(-1), Count: items.length }));
      doc.catalog.set(PDFName.of('Outlines'), outlines);
    }
    writeFileSync(path.join(work, 'docs', `${name}.pdf`), await doc.save({ useObjectStreams: false }));
  }
}

/** One row on one build: what the host saw, with times in ms from the action. */
async function jumpRun(build, row) {
  const d = JUMP_DOCS[row.doc], [FW, FH] = row.frame ?? [1000, 700];
  const bm = row.kind === 'bm';
  const P = await open(build, `file=${row.doc}&toolbar=all&sidebar=${bm ? 'bookmarks' : 'false'}`);
  try {
    const { page } = P;
    let extra = 0;
    if (bm) {
      await page.waitForFunction(() => document.querySelectorAll('.ui-sidebar .ui-outline-item').length >= 2, null, { timeout: 30000 });
      if (!row.narrow) extra = await page.evaluate(() => document.querySelector('.ui-sidebar').getBoundingClientRect().width);
    }
    const frame = (w, h) => page.evaluate(([w, h]) => { const f = document.getElementById('frame'); f.style.width = `${w}px`; f.style.height = `${h}px`; }, [w, h]);
    await frame(FW + extra, FH);
    await page.waitForTimeout(500);
    await page.evaluate((z) => window.__viewer.setZoom(z), typeof row.start === 'number' || row.start === 'fit-width' ? row.start : 'fit-page');
    await page.waitForTimeout(1500);
    if (row.kind === 'link') await page.waitForSelector('.ui-viewer-scroll a.link', { timeout: 10000 });
    if (row.start === 'N' || row.start === 'L') {
      await page.evaluate((s) => { const sc = document.querySelector('.ui-viewer-scroll'); sc.scrollTop = s === 'N' ? sc.scrollHeight : sc.querySelector('.ui-pages').children[2].offsetTop; }, row.start);
      await page.waitForTimeout(2000);
    }
    const startPage = await page.evaluate(() => {
      const r = window.__rec, T = (window.__T = { t0: performance.now(), z0: r.zoom.length, p0: r.pages.length, zt: [], pt: [] });
      const oz = r.zoom.push.bind(r.zoom), op = r.pages.push.bind(r.pages);
      r.zoom.push = (x) => { T.zt.push(performance.now() - T.t0); return oz(x); };
      r.pages.push = (x) => { T.pt.push(performance.now() - T.t0); return op(x); };
      return window.__viewer.getCurrentPage();
    });
    const sw = await page.evaluate(async (row) => {
      const T = window.__T, v = window.__viewer;
      let ts = null;
      const doSwitch = () => { ts = performance.now() - T.t0; v.setZoom('fit-page'); };
      const word = `y${row.y}q`;
      if (row.kind === 'hit') { const p = v.search(word); if (row.sw === 'same') await p.then(doSwitch); else await p; }
      else {
        if (row.kind === 'link') document.querySelector('.ui-viewer-scroll a.link').click();
        else if (row.kind === 'bm') [...document.querySelectorAll('.ui-sidebar .ui-outline-item')].find((e) => e.textContent.trim() === word).click();
        else v.goToPage(row.k);
        if (row.sw === 'same') doSwitch();
      }
      if (typeof row.sw === 'number') { await new Promise((r) => setTimeout(r, row.sw)); doSwitch(); }
      return ts;
    }, { ...row, k: d.k });
    const mark = () => page.evaluate(() => performance.now() - window.__T.t0);
    let c1 = null;
    if (row.after) {
      await page.waitForTimeout(2000);
      if (row.after === '1px') {
        c1 = await mark();
        const by = (px) => page.evaluate((px) => { document.querySelector('.ui-viewer-scroll').scrollTop += px; }, px);
        await by(-1);
        await page.waitForTimeout(1500);
        for (let s = 1; s <= 5; s++) { await by(-s); await page.waitForTimeout(500); await by(s); await page.waitForTimeout(500); }
      } else {
        if (row.after.startsWith('clear-')) {
          if (row.after === 'clear-api') await page.evaluate(() => window.__viewer.clearSearch());
          else { await page.locator('.ui-search input').focus(); await page.keyboard.press(row.after === 'clear-escape' ? 'Escape' : 'x'); }
          await page.waitForTimeout(300);
        }
        c1 = await mark();
        await frame(FW + extra, FH - 54);
      }
    }
    await page.waitForTimeout(5000);
    const res = await page.evaluate(([k, y, kind]) => {
      const r = window.__rec, T = window.__T, sc = document.querySelector('.ui-viewer-scroll');
      const v = window.__viewer, z = v.getZoom().scale, sr = sc.getBoundingClientRect();
      let box = null;
      if (kind === 'hit') { const e = sc.querySelector('.search-hit.on'); if (e) { const b = e.getBoundingClientRect(); box = [b.top - sr.top, b.bottom - sr.top]; } }
      else { const p = sc.querySelector('.ui-pages').children[k - 1].getBoundingClientRect(); box = [p.top - sr.top + y * z, p.top - sr.top + (y + 12) * z]; }
      return {
        zooms: r.zoom.slice(T.z0).map(([, s], i) => ({ t: T.zt[i], s: +s })),
        pages: r.pages.slice(T.p0).map((n, i) => ({ t: T.pt[i], n })),
        cur: v.getCurrentPage(), zoom: z, top: sc.scrollTop, cw: sc.clientWidth, ch: sc.clientHeight, box,
      };
    }, [d.k, row.kind === 'page' ? 0 : row.y, row.kind]);
    return { ...res, startPage, sw, c1, errors: P.errors };
  } finally {
    await P.context.close();
  }
}

/** The rule: the problems of one run ([] when it passes). */
function judgeJump(row, r) {
  const d = JUMP_DOCS[row.doc], k = d.k, bad = [];
  const c0 = typeof row.sw === 'number' ? r.sw : 0, end1 = r.c1 ?? Infinity;
  const inJump = (x) => x.t >= c0 && x.t < end1;
  const pageAtCount = typeof row.sw === 'number' ? (r.pages.filter((x) => x.t < c0).at(-1)?.n ?? r.startPage) : r.startPage;
  const pages = r.pages.filter(inJump).map((x) => x.n), zooms = r.zooms.filter(inJump);
  // the fit of page k in the area the jump was judged in (after a height change the area is smaller)
  const ch1 = row.after === 'height' || row.after?.startsWith('clear-') ? r.ch + 54 : r.ch;
  const fitK = fitOf(d.sizes[k - 1], r.cw, ch1);
  const wantZ = typeof row.sw === 'number' || row.sw === 'same' ? (row.start === 0.5 ? 2 : 1) : row.start === 'P0' ? 0 : 1;
  const want = ALLOW_S2_NEXT.includes(row.id) ? [k + 1, k] : pageAtCount === k ? [] : [k];
  if (pages.join(',') !== want.join(',')) bad.push(`pages [${pages.join(',')}] from page ${pageAtCount}, not [${want.join(',')}]`);
  if (zooms.length !== wantZ || (wantZ && Math.abs(zooms.at(-1).s - fitK) > 0.001)) bad.push(`${zooms.length} zoom calls (${[...new Set(zooms.map((x) => x.s.toFixed(4)))].join(', ')}), not ${wantZ}${wantZ ? ` ending at ${fitK.toFixed(4)}` : ''}`);
  const last = Math.max(-1, ...r.pages.filter(inJump).map((x) => x.t), ...zooms.map((x) => x.t));
  if (last > c0 + 1500) bad.push(`not settled: a call ${Math.round(last - c0)} ms after the action`);
  const rest = r.c1 === null ? [] : [r.pages.filter((x) => x.t >= r.c1), r.zooms.filter((x) => x.t >= r.c1)];
  if (!row.after) {
    if (r.cur !== k || Math.abs(r.zoom - fitK) > 0.001) bad.push(`at the end page ${r.cur} at ${r.zoom.toFixed(4)}, not page ${k} at ${fitK.toFixed(4)}`);
    if (!r.box || r.box[0] < 0 || r.box[1] > r.ch) bad.push(`the target at ${r.box ? r.box.map(Math.round).join('..') : 'none'}, not inside 0..${r.ch}`);
  } else if (row.after === '1px') {
    const [p, z] = rest, fitN = fitOf(d.sizes[k], r.cw, r.ch);
    if (p.length !== 1 || p[0].n !== k + 1) bad.push(`after the scroll pages [${p.map((x) => x.n).join(',')}], not [${k + 1}]`);
    if (z.length !== 1 || Math.abs(z[0].s - fitN) > 0.001) bad.push(`after the scroll ${z.length} zoom calls (${z.map((x) => x.s.toFixed(4)).join(', ')}), not one at ${fitN.toFixed(4)}`);
  } else {
    const [p, z] = rest, fit2 = fitOf(d.sizes[k - 1], r.cw, r.ch);
    const lastRest = Math.max(-1, ...p.map((x) => x.t), ...z.map((x) => x.t));
    if (lastRest > r.c1 + 1500) bad.push(`not settled after the height change: a call ${Math.round(lastRest - r.c1)} ms after it`);
    if (row.after === 'height') {
      if (p.length) bad.push(`after the height change pages [${p.map((x) => x.n).join(',')}], not none`);
      if (z.length !== 1 || Math.abs(z[0].s - fit2) > 0.001) bad.push(`after the height change ${z.length} zoom calls, not one at ${fit2.toFixed(4)}`);
      if (r.cur !== k) bad.push(`at the end page ${r.cur}, not ${k}`);
      if (!r.box || r.box[0] < 0 || r.box[1] > r.ch) bad.push(`the target at ${r.box ? r.box.map(Math.round).join('..') : 'none'}, not inside 0..${r.ch}`);
    } else {
      if (p.length > 1 || (p.length && p[0].n !== k + 1)) bad.push(`after the search was cleared and the height changed, pages [${p.map((x) => x.n).join(',')}], not at most one change to ${k + 1}`);
      if (z.length > 2) bad.push(`after the search was cleared and the height changed, ${z.length} zoom calls, not at most 2`);
    }
  }
  if (r.errors.length) bad.push(`page errors: ${r.errors.join(' | ').slice(0, 200)}`);
  const before = typeof row.sw === 'number' ? `, before the switch pages [${r.pages.filter((x) => x.t < c0).map((x) => x.n).join(',')}]` : '';
  r.detail = `from page ${pageAtCount}: pages [${pages.join(',')}], ${zooms.length} zoom calls${before}; end page ${r.cur} at ${r.zoom.toFixed(4)}`;
  return bad;
}

// every row named as failing on a released build must exist
for (const [v, ids] of Object.entries(MUST_FAIL_366)) {
  const unknown = ids.filter((id) => !jumpRows.some((r) => r.id === id));
  if (unknown.length) throw new Error(`fit-page jump: rows named as failing on ${v} do not exist: ${unknown.join(', ')}`);
}

/** Fixed rows of a jump in 'fit-page' (see "fit-page jump" above). */
async function fitPageJump() {
  const onBase = JUMP_ON === 'base', named = MUST_FAIL_366[baseVersion] ?? [];
  const rows = jumpRows.filter((r, i) => i % J_PARTS === J_PART - 1 && (!JUMP_ROWS || JUMP_ROWS.some((t) => r.id.includes(t)))
    && (onBase ? named.includes(r.id) : r.judge === 'rule' || sites.base));
  const bad = [], failedOnBase = [], passedOnBase = [], brokenOnBase = [], groups = {};
  for (const row of rows) {
    for (let t = 1; t <= JUMP_TRIES; t++) {
      const where = `${row.id}${JUMP_TRIES > 1 ? ` (try ${t})` : ''}`;
      let problems, detail = '';
      try {
        if (row.judge === 'released' && !onBase) {
          const [h, b] = [await jumpRun('head', row), await jumpRun('base', row)];
          const seq = (r) => `pages [${r.pages.map((x) => x.n).join(',')}], ${r.zooms.length} zoom calls`;
          problems = seq(h) !== seq(b) || Math.abs(h.top - b.top) > 1 ? [`${seq(h)}, scroll ${h.top}; the released build ${seq(b)}, scroll ${b.top}`] : [];
          detail = `from page ${h.startPage}: ${seq(h)}, scroll ${h.top}; the released build from page ${b.startPage}: ${seq(b)}, scroll ${b.top}`;
        } else { const r = await jumpRun(onBase ? 'base' : 'head', row); problems = judgeJump(row, r); detail = r.detail; }
      } catch (e) { problems = [`error: ${String(e).split('\n')[0]}`]; }
      groups[row.group] = (groups[row.group] ?? 0) + 1;
      const broken = problems.some((x) => x.startsWith('error:') || x.startsWith('page errors:'));
      if (onBase) (broken ? brokenOnBase : problems.length ? failedOnBase : passedOnBase).push(where);
      else if (problems.length) bad.push(`${where}: ${problems.join('; ')}`);
      log(`  ${problems.length ? (onBase ? (broken ? 'BROKEN (an error, not a failure)' : 'fails (as named)') : 'FAIL') : (onBase ? 'PASSES (named as failing)' : 'ok')}  ${where}${problems.length ? `: ${problems.join('; ')}` : ''}${detail ? ` [${detail}]` : ''}`);
    }
  }
  return { bad, failedOnBase, passedOnBase, brokenOnBase, groups, named: named.filter((id) => rows.some((r) => r.id === id)).length * JUMP_TRIES, cases: rows.length * JUMP_TRIES };
}

// ---- fit-page end -------------------------------------------------------------------------------------------------
// In 'fit-page', at the end of a document whose last page is low (a strip, drawn larger at its own fit than the page
// before it): no scroll near the end flips page and zoom. Documents: three A4 portrait pages and a last page 842 pt
// wide and 100, 300, 560 or 600 pt high (end100 to end600), two A4 pages and two strips 300 pt high (endss), three A4
// landscape pages and an A4 portrait page (endll), and three A4 portrait pages and an A4 landscape page (end595). On
// page n - 1 one word "y<NNN>q" per target y (baseline, pt from the page top) and one bookmark per y (to y exactly).
// States: N, the scroll at the end with the last page current; N-1, the page before it current with the scroll within
// 2 px of the end, reached by a scroll up from N that changes the current page (its zoom's restore is clamped there).
const END_DOCS = {
  end100: { sizes: [P_A4, P_A4, P_A4, [841.89, 100]], ys: [700] },
  end300: { sizes: [P_A4, P_A4, P_A4, [841.89, 300]], ys: [500, 700] },
  end560: { sizes: [P_A4, P_A4, P_A4, [841.89, 560]], ys: [] },
  end600: { sizes: [P_A4, P_A4, P_A4, [841.89, 600]], ys: [700] },
  endss: { sizes: [P_A4, P_A4, [841.89, 300], [841.89, 300]], ys: [] },
  endll: { sizes: [L_A4, L_A4, L_A4, P_A4], ys: [] },
  end595: { sizes: [P_A4, P_A4, P_A4, L_A4], ys: [600, 612] },
};
// the documents where a scroll up from N reaches N-1 (page n - 1 fits smaller than page n, and page n drawn at page
// n - 1's fit is lower than 0.7 of the scroll area less 36 px)
const END_HELD = ['end100', 'end300', 'end560'];
const endRows = [];
const er = (id, doc, test, more = {}) => {
  if (endRows.some((r) => r.id === id)) throw new Error(`fit-page end: row ${id} twice`);
  endRows.push({ id, doc, test, frame: [1000, 700], ...more });
};
const SMALL = [1, 2, 3, 4, 5, 10, 20, 40, 80, 160];
// B2: from N and N-1, s px up and back ('up') or down and back up ('down'), five times: at most one zoom call over the
// sequence from N, none from N-1; no input with two zoom calls or a page sequence A, B, A (B1)
for (const [doc, frame] of [['end100'], ['end300'], ['end560'], ['end600'], ['endss'], ['endll'], ['end300', [420, 780]]]) {
  const tag = frame ? `${doc}@${frame.join('x')}` : doc, held = END_HELD.includes(doc) && !frame;
  for (const state of held ? ['N', 'N1'] : ['N']) {
    for (const dir of ['up', 'down']) {
      for (const s of [...SMALL, ...(state === 'N' && held ? [200] : [])]) er(`${tag}-B2-${state}-${dir}-${s}`, doc, 'B2', { state, dir, s, limit: state === 'N' ? 1 : 0, ...(frame ? { frame } : {}) });
    }
  }
}
// a scroll up from N of 225 px, and the scroll up from N whose restore rests more than 1 and at most 2 px short of the
// end (inside the 2 px band, outside the 1 px of the end of the range), found by trying 180 to 300 px: where it lies
// depends on the browser and the platform's layout (a scroll a few px longer rests outside the band, where page n - 1 is
// current by the reading line and the return to the end gives page n again, as everywhere above the end)
er('end300-B2-N-up-edge', 'end300', 'B2', { state: 'N', dir: 'up', s: 'edge', limit: 1 });
for (const s of [225]) er(`end300-B2-N-up-${s}`, 'end300', 'B2', { state: 'N', dir: 'up', s, limit: 1 });
// B2-j: the same from page n - 1 made current by a jump from page 1 whose scroll ends within 2 px of the end: no zoom
// call where the end view's reading line lies on page n - 1, at most one where it lies below it
for (const [doc, kind, y, limit] of [['end100', 'hit', 700, 0], ['end300', 'hit', 700, 0], ['end600', 'hit', 700, 1], ['end595', 'hit', 612, 1], ['end595', 'bm', 600, 1]]) {
  for (const dir of ['up', 'down']) for (const s of SMALL) er(`${doc}-B2j-${kind}${y}-${dir}-${s}`, doc, 'B2j', { kind, y, dir, s, limit });
}
// B3: jumps at the end: from N-1 to page n, from N to page n - 1 (the thumbnails open, the frame widened by them)
for (const doc of ['end300', 'end560']) {
  for (const how of ['goToPage', 'thumbnail', 'ArrowRight', 'page box']) er(`${doc}-B3-N1-${how.replace(' ', '')}`, doc, 'B3', { from: 'N1', how, side: 'thumbnails' });
  er(`${doc}-B3-N-goToPage`, doc, 'B3', { from: 'N', how: 'goToPage', side: 'thumbnails' });
}
// B5: from N, 1 px up every two frames for twice the area's height
for (const doc of ['end100', 'end300', 'end560', 'end600', 'endss', 'endll']) er(`${doc}-B5`, doc, 'B5');
// B9: from N-1, a scroll up that keeps the reading line on page n - 1, then back to the end or End
for (const [doc, ups] of [['end100', [100, 200]], ['end300', [100, 200, 400]]]) {
  for (const up of ups) er(`${doc}-B9-up${up}`, doc, 'B9', { up });
  er(`${doc}-B9-up100-End`, doc, 'B9', { up: 100, key: 'End' });
}
// B9-j: the same from page n - 1 held by a search hit at y 500
for (const up of [100, 200, 400]) er(`end300-B9j-hit500-up${up}`, 'end300', 'B9', { up, kind: 'hit', y: 500 });
er('end300-B9j-hit500-up100-End', 'end300', 'B9', { up: 100, key: 'End', kind: 'hit', y: 500 });
// B10: from N-1, another mode, a wiggle, a scroll up and to the end: page n current; then 'fit-page': one zoom call to
// page n's fit. From zoom 0.5 (known behaviour, as on the released builds): the switch keeps the reading place, so the
// scroll leaves the end: at most two zoom calls, the page under the reading line current at its fit, and then a 3 px
// wiggle makes no call
for (const doc of ['end100', 'end300']) for (const z of ['fit-width', 0.5, 4]) er(`${doc}-B10-${z}`, doc, 'B10', { z });

// The rows that fail on each released build (3 tries of 3), by name: --end-on base runs these on --base and passes
// when every one fails in every try. Rows of the fit-page boundary check on the strip documents are named here too.
// On 0.5.0 the jump's rows (B2-j, B9-j) do not settle, so they are named on 0.5.1 only.
const MUST_FAIL_050 = [
  's560 at fit-page, the gap sweep up to page 3',
  'end100-B2-N-up-3', 'end100-B2-N-up-4', 'end100-B2-N-up-5', 'end100-B2-N-up-10', 'end100-B2-N-up-20',
  'end100-B2-N-up-40', 'end100-B2-N-up-80', 'end100-B2-N-up-160', 'end100-B2-N-up-200', 'end100-B2-N-down-3',
  'end100-B2-N-down-4', 'end100-B2-N-down-5', 'end100-B2-N-down-10', 'end100-B2-N-down-20', 'end100-B2-N-down-40',
  'end100-B2-N-down-80', 'end100-B2-N-down-160', 'end100-B2-N-down-200', 'end100-B2-N1-up-1', 'end100-B2-N1-up-2',
  'end100-B2-N1-up-3', 'end100-B2-N1-up-4', 'end100-B2-N1-up-5', 'end100-B2-N1-up-10', 'end100-B2-N1-up-20',
  'end100-B2-N1-up-40', 'end100-B2-N1-up-80', 'end100-B2-N1-up-160', 'end100-B2-N1-down-1', 'end100-B2-N1-down-2',
  'end100-B2-N1-down-3', 'end100-B2-N1-down-4', 'end100-B2-N1-down-5', 'end100-B2-N1-down-10', 'end100-B2-N1-down-20',
  'end100-B2-N1-down-40', 'end100-B2-N1-down-80', 'end100-B2-N1-down-160', 'end300-B2-N-up-3', 'end300-B2-N-up-4',
  'end300-B2-N-up-5', 'end300-B2-N-up-10', 'end300-B2-N-up-20', 'end300-B2-N-up-40', 'end300-B2-N-up-80',
  'end300-B2-N-up-160', 'end300-B2-N-up-200', 'end300-B2-N-down-3', 'end300-B2-N-down-4', 'end300-B2-N-down-5',
  'end300-B2-N-down-10', 'end300-B2-N-down-20', 'end300-B2-N-down-40', 'end300-B2-N-down-80', 'end300-B2-N-down-160',
  'end300-B2-N-down-200', 'end300-B2-N1-up-1', 'end300-B2-N1-up-2', 'end300-B2-N1-up-3', 'end300-B2-N1-up-4',
  'end300-B2-N1-up-5', 'end300-B2-N1-up-10', 'end300-B2-N1-up-20', 'end300-B2-N1-up-40', 'end300-B2-N1-up-80',
  'end300-B2-N1-up-160', 'end300-B2-N1-down-1', 'end300-B2-N1-down-2', 'end300-B2-N1-down-3', 'end300-B2-N1-down-4',
  'end300-B2-N1-down-5', 'end300-B2-N1-down-10', 'end300-B2-N1-down-20', 'end300-B2-N1-down-40',
  'end300-B2-N1-down-80', 'end300-B2-N1-down-160', 'end560-B2-N-up-200', 'end560-B2-N-down-200', 'end560-B2-N1-up-1',
  'end560-B2-N1-up-2', 'end560-B2-N1-up-3', 'end560-B2-N1-up-4', 'end560-B2-N1-up-5', 'end560-B2-N1-up-10',
  'end560-B2-N1-up-20', 'end560-B2-N1-up-40', 'end560-B2-N1-up-80', 'end560-B2-N1-up-160', 'end560-B2-N1-down-1',
  'end560-B2-N1-down-2', 'end560-B2-N1-down-3', 'end560-B2-N1-down-4', 'end560-B2-N1-down-5', 'end560-B2-N1-down-10',
  'end560-B2-N1-down-20', 'end560-B2-N1-down-40', 'end560-B2-N1-down-80', 'end560-B2-N1-down-160',
  'end300-B2-N-up-225', 'end300-B2-N-up-edge', 'end300-B3-N1-goToPage', 'end300-B3-N1-thumbnail', 'end300-B3-N1-ArrowRight',
  'end300-B3-N1-pagebox', 'end560-B3-N1-goToPage', 'end560-B3-N1-thumbnail', 'end560-B3-N1-ArrowRight',
  'end560-B3-N1-pagebox', 'end100-B5', 'end300-B5', 'end560-B5', 'end100-B9-up100', 'end100-B9-up200',
  'end100-B9-up100-End', 'end300-B9-up100', 'end300-B9-up200', 'end300-B9-up400', 'end300-B9-up100-End',
];
const MUST_FAIL_051 = [
  's560 at fit-page, the gap sweep up to page 3',
  'end100-B2-N-up-3', 'end100-B2-N-up-4', 'end100-B2-N-up-5', 'end100-B2-N-up-10', 'end100-B2-N-up-20',
  'end100-B2-N-up-40', 'end100-B2-N-up-80', 'end100-B2-N-up-160', 'end100-B2-N-up-200', 'end100-B2-N-down-3',
  'end100-B2-N-down-4', 'end100-B2-N-down-5', 'end100-B2-N-down-10', 'end100-B2-N-down-20', 'end100-B2-N-down-40',
  'end100-B2-N-down-80', 'end100-B2-N-down-160', 'end100-B2-N-down-200', 'end100-B2-N1-up-1', 'end100-B2-N1-up-2',
  'end100-B2-N1-up-3', 'end100-B2-N1-up-4', 'end100-B2-N1-up-5', 'end100-B2-N1-up-10', 'end100-B2-N1-up-20',
  'end100-B2-N1-up-40', 'end100-B2-N1-up-80', 'end100-B2-N1-up-160', 'end100-B2-N1-down-1', 'end100-B2-N1-down-2',
  'end100-B2-N1-down-3', 'end100-B2-N1-down-4', 'end100-B2-N1-down-5', 'end100-B2-N1-down-10', 'end100-B2-N1-down-20',
  'end100-B2-N1-down-40', 'end100-B2-N1-down-80', 'end100-B2-N1-down-160', 'end300-B2-N-up-3', 'end300-B2-N-up-4',
  'end300-B2-N-up-5', 'end300-B2-N-up-10', 'end300-B2-N-up-20', 'end300-B2-N-up-40', 'end300-B2-N-up-80',
  'end300-B2-N-up-160', 'end300-B2-N-up-200', 'end300-B2-N-down-3', 'end300-B2-N-down-4', 'end300-B2-N-down-5',
  'end300-B2-N-down-10', 'end300-B2-N-down-20', 'end300-B2-N-down-40', 'end300-B2-N-down-80', 'end300-B2-N-down-160',
  'end300-B2-N-down-200', 'end300-B2-N1-up-1', 'end300-B2-N1-up-2', 'end300-B2-N1-up-3', 'end300-B2-N1-up-4',
  'end300-B2-N1-up-5', 'end300-B2-N1-up-10', 'end300-B2-N1-up-20', 'end300-B2-N1-up-40', 'end300-B2-N1-up-80',
  'end300-B2-N1-up-160', 'end300-B2-N1-down-1', 'end300-B2-N1-down-2', 'end300-B2-N1-down-3', 'end300-B2-N1-down-4',
  'end300-B2-N1-down-5', 'end300-B2-N1-down-10', 'end300-B2-N1-down-20', 'end300-B2-N1-down-40',
  'end300-B2-N1-down-80', 'end300-B2-N1-down-160', 'end560-B2-N-up-200', 'end560-B2-N-down-200', 'end560-B2-N1-up-1',
  'end560-B2-N1-up-2', 'end560-B2-N1-up-3', 'end560-B2-N1-up-4', 'end560-B2-N1-up-5', 'end560-B2-N1-up-10',
  'end560-B2-N1-up-20', 'end560-B2-N1-up-40', 'end560-B2-N1-up-80', 'end560-B2-N1-up-160', 'end560-B2-N1-down-1',
  'end560-B2-N1-down-2', 'end560-B2-N1-down-3', 'end560-B2-N1-down-4', 'end560-B2-N1-down-5', 'end560-B2-N1-down-10',
  'end560-B2-N1-down-20', 'end560-B2-N1-down-40', 'end560-B2-N1-down-80', 'end560-B2-N1-down-160',
  'end300-B2-N-up-225', 'end300-B2-N-up-edge', 'end100-B2j-hit700-up-1', 'end100-B2j-hit700-up-2', 'end100-B2j-hit700-up-3',
  'end100-B2j-hit700-up-4', 'end100-B2j-hit700-up-5', 'end100-B2j-hit700-up-10', 'end100-B2j-hit700-up-20',
  'end100-B2j-hit700-up-40', 'end100-B2j-hit700-up-80', 'end100-B2j-hit700-up-160', 'end100-B2j-hit700-down-1',
  'end100-B2j-hit700-down-2', 'end100-B2j-hit700-down-3', 'end100-B2j-hit700-down-4', 'end100-B2j-hit700-down-5',
  'end100-B2j-hit700-down-10', 'end100-B2j-hit700-down-20', 'end100-B2j-hit700-down-40', 'end100-B2j-hit700-down-80',
  'end100-B2j-hit700-down-160', 'end300-B2j-hit700-up-1', 'end300-B2j-hit700-up-2', 'end300-B2j-hit700-up-3',
  'end300-B2j-hit700-up-4', 'end300-B2j-hit700-up-5', 'end300-B2j-hit700-up-10', 'end300-B2j-hit700-up-20',
  'end300-B2j-hit700-up-40', 'end300-B2j-hit700-up-80', 'end300-B2j-hit700-up-160', 'end300-B2j-hit700-down-1',
  'end300-B2j-hit700-down-2', 'end300-B2j-hit700-down-3', 'end300-B2j-hit700-down-4', 'end300-B2j-hit700-down-5',
  'end300-B2j-hit700-down-10', 'end300-B2j-hit700-down-20', 'end300-B2j-hit700-down-40', 'end300-B2j-hit700-down-80',
  'end300-B2j-hit700-down-160', 'end100-B5', 'end300-B5', 'end560-B5', 'end100-B9-up100', 'end100-B9-up200',
  'end100-B9-up100-End', 'end300-B9-up100', 'end300-B9-up200', 'end300-B9-up400', 'end300-B9-up100-End',
  'end300-B9j-hit500-up100', 'end300-B9j-hit500-up200', 'end300-B9j-hit500-up400', 'end300-B9j-hit500-up100-End',
];
const MUST_FAIL_BY = { '0.5.0': MUST_FAIL_050, '0.5.1': MUST_FAIL_051 };

const END_ROWS = option('--end-rows', '') ? option('--end-rows').split('|') : null;
const END_TRIES = Number(option('--end-tries', 1));
const END_ON = option('--end-on', 'head');
const ALL_ON_BASE = argv.includes('--all-on-base');
const [E_PART, E_PARTS] = option('--end-part', '1/1').split('/').map(Number);

async function writeEndDocuments() {
  const { PDFDocument, PDFName, PDFString, PDFNull, PDFNumber, StandardFonts } = pdflib;
  for (const [name, d] of Object.entries(END_DOCS)) {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const pages = d.sizes.map((s) => doc.addPage(s)), k = pages.length - 2, tp = pages[k], top = tp.getHeight();
    pages.forEach((p, i) => p.drawText(`Page ${i + 1}`, { x: 60, y: p.getHeight() - 30, size: 12, font }));
    d.ys.forEach((y, i) => tp.drawText(`y${y}q`, { x: 120 + i * 80, y: top - y, size: 12, font }));
    if (d.ys.length) {
      const ctx = doc.context, outlines = ctx.nextRef(), items = d.ys.map(() => ctx.nextRef());
      d.ys.forEach((y, i) => ctx.assign(items[i], ctx.obj({ Title: PDFString.of(`y${y}q`), Parent: outlines,
        Dest: [tp.ref, PDFName.of('XYZ'), PDFNull, PDFNumber.of(top - y), PDFNull],
        ...(i > 0 ? { Prev: items[i - 1] } : {}), ...(i < items.length - 1 ? { Next: items[i + 1] } : {}) })));
      ctx.assign(outlines, ctx.obj({ Type: 'Outlines', First: items[0], Last: items.at(-1), Count: items.length }));
      doc.catalog.set(PDFName.of('Outlines'), outlines);
    }
    writeFileSync(path.join(work, 'docs', `${name}.pdf`), await doc.save({ useObjectStreams: false }));
  }
}

// In the page: the state, waiting until nothing moves, and whole-pixel scrolls.
const END_HELPERS = () => {
  const sc = () => document.querySelector('.ui-viewer-scroll');
  const kids = () => document.querySelector('.ui-pages').children;
  const lineAt = (y) => { const k = kids(); for (let i = 0; i < k.length; i++) if (k[i].offsetTop + k[i].offsetHeight > y) return i + 1; return k.length; };
  window.__m = {
    st() {
      const el = sc();
      return { cur: window.__viewer.getCurrentPage(), zoom: window.__viewer.getZoom().scale, top: el.scrollTop, max: el.scrollHeight - el.clientHeight,
        h: el.clientHeight, w: el.clientWidth, n: kids().length, line: lineAt(el.scrollTop + el.clientHeight * 0.3), band: el.scrollTop + el.clientHeight >= el.scrollHeight - 2 };
    },
    // until the zoom calls, the page calls, the scroll and the current page have not changed for `quiet` ms (at most 6 s)
    async settle(quiet = 350) {
      const key = () => { const el = sc(), r = window.__rec; return `${r.zoom.length}/${r.pages.length}/${el.scrollTop}/${el.scrollHeight}/${window.__viewer.getCurrentPage()}`; };
      const t0 = performance.now();
      let k = key(), since = performance.now();
      while (performance.now() - t0 < 6000) {
        await new Promise((r) => setTimeout(r, 30));
        const k2 = key();
        if (k2 !== k) { k = k2; since = performance.now(); } else if (performance.now() - since >= quiet) return true;
      }
      return false;
    },
    mark() { return { z: window.__rec.zoom.length, p: window.__rec.pages.length }; },
    since(m) { return { zooms: window.__rec.zoom.slice(m.z).map((x) => +x[1]), pages: window.__rec.pages.slice(m.p) }; },
    by(dy) { sc().scrollTop = Math.round(sc().scrollTop + dy); },
    to(y) { sc().scrollTop = y; },
    frames(n) { return new Promise((r) => { const f = () => (--n <= 0 ? r() : requestAnimationFrame(f)); requestAnimationFrame(f); }); },
  };
};

let endOpen = null; // the page of the last row, kept for the next row on the same build, document, frame and sidebar
async function endPage(build, row) {
  const side = row.kind === 'bm' ? 'bookmarks' : row.side ?? 'false', key = `${build} ${row.doc} ${row.frame} ${side}`;
  if (endOpen?.key === key) return endOpen;
  if (endOpen) await endOpen.context.close();
  endOpen = null;
  const P = await open(build, `file=${row.doc}&toolbar=all&sidebar=${side}`);
  const { page } = P;
  let extra = 0;
  if (side === 'bookmarks') await page.waitForFunction(() => document.querySelectorAll('.ui-sidebar .ui-outline-item').length >= 1, null, { timeout: 30000 });
  if (side !== 'false') extra = await page.evaluate(() => document.querySelector('.ui-sidebar').getBoundingClientRect().width);
  await page.evaluate(([w, h]) => { const f = document.getElementById('frame'); f.style.width = `${w}px`; f.style.height = `${h}px`; }, [row.frame[0] + extra, row.frame[1]]);
  await page.evaluate(END_HELPERS);
  const ev = (f, a) => page.evaluate(f, a);
  const v = { ...P, key, ev, w1: undefined };
  v.st = () => ev(() => window.__m.st());
  v.settle = (q) => ev((q) => window.__m.settle(q), q);
  v.mark = () => ev(() => window.__m.mark());
  v.since = (m) => ev((m) => window.__m.since(m), m);
  v.by = async (dy) => { await ev((d) => window.__m.by(d), dy); await v.settle(); };
  // N: the scroll at the end with the last page current (from the top, so that no held page is left)
  v.toN = async () => {
    let s;
    for (let i = 0; i < 3; i++) { // (a browser may still be laying out the pages of a document just opened)
      await ev(() => window.__m.to(0)); await v.settle();
      await ev(() => window.__m.to(1e9)); await v.settle();
      s = await v.st();
      if (s.cur === s.n && s.band) break;
    }
    return s;
  };
  // the scroll up from N whose restore leaves page n - 1 current more than 1 and at most 2 px short of the end
  v.edge = async () => {
    if (v.edgeAt !== undefined) return v.edgeAt;
    v.edgeAt = null;
    for (let w = 180; w <= 300; w++) {
      await v.toN(); await v.by(-w);
      const x = await v.st(), rest = x.max - x.top;
      if (x.cur === x.n - 1 && rest > 1 && rest <= 2) { v.edgeAt = w; break; }
      if (rest > 2) break;
    }
    return v.edgeAt;
  };
  // N-1: the smallest of a few scrolls up from N that leaves page n - 1 current with the scroll within 2 px of the end
  v.toN1 = async () => {
    for (const w of v.w1 === undefined ? [3, 5, 8, 12, 20, 30, 40, 60, 80, 100, 120, 160, 200, 240] : v.w1 === null ? [] : [v.w1]) {
      await v.toN(); await v.by(-w);
      const s = await v.st();
      if (s.cur === s.n - 1 && s.band) { v.w1 = w; return s; }
    }
    v.w1 = null;
    return v.st();
  };
  // the jump of a B2-j or B9-j row, from page 1
  v.jump = async (row) => {
    await ev(() => { window.__viewer.clearSearch?.(); window.__m.to(0); }); await v.settle();
    const word = `y${row.y}q`;
    if (row.kind === 'hit') await ev((w) => window.__viewer.search(w), word);
    else await ev((w) => [...document.querySelectorAll('.ui-sidebar .ui-outline-item')].find((e) => e.textContent.trim() === w).click(), word);
    await v.settle(500);
    return v.st();
  };
  endOpen = v;
  return v;
}

/** One row on one build: its problems ([] when it passes; a problem of the setup starts with "setup:") and a detail. */
async function endRun(build, row) {
  const v = await endPage(build, row), d = END_DOCS[row.doc];
  await v.ev(() => { window.__viewer.clearSearch?.(); window.__viewer.setZoom('fit-page'); });
  await v.settle(500);
  const bad = [], fitOf = (k, s) => Math.min(4, Math.max(0.25, Math.min((s.w - 48) / d.sizes[k - 1][0], (s.h - 40) / d.sizes[k - 1][1])));
  // On Linux CI in WebKit, the first attempt of a job's first browser launch can miss this end state: 1 launch in 20, on this
  // build and on the released build alike; later launches and an already-open browser reach it at the first attempt. The cause
  // is not known; the setup stays a hard failure on purpose.
  const start = async (what) => {
    const s = what === 'N' ? await v.toN() : what === 'N1' ? await v.toN1() : await v.jump(row);
    const want = what === 'N' ? s.n : s.n - 1;
    if (s.cur !== want || !s.band) bad.push(`setup: page ${s.cur} current with the scroll ${s.max - s.top} px short of the end, not ${what === 'N' ? 'N' : what === 'N1' ? 'N-1' : `page ${want} held by the jump`} (page ${want} current within 2 px of the end)`);
    return s;
  };
  let detail = '';
  if (row.test === 'B2' || row.test === 'B2j') {
    const S = row.s === 'edge' ? await v.edge() : row.s;
    if (S === null) return { bad: ['setup: no scroll up of 180 to 300 px from N rests more than 1 and at most 2 px short of the end'], detail };
    const s0 = await start(row.test === 'B2j' ? 'jump' : row.state);
    if (bad.length) return { bad, detail };
    const m = await v.mark(), inputs = [];
    let rest = null; // after the first input: how far short of the end the scroll rests
    for (let r = 0; r < 5; r++) {
      for (const dy of row.dir === 'up' ? [-S, S] : [S, -S]) {
        const mi = await v.mark(); await v.by(dy); inputs.push(await v.since(mi));
        if (rest === null) { const x = await v.st(); rest = Math.round((x.max - x.top) * 100) / 100; }
      }
    }
    const all = await v.since(m), e = await v.st();
    if (all.zooms.length > row.limit) bad.push(`${all.zooms.length} zoom calls over the sequence, at most ${row.limit}`);
    const two = inputs.filter((x) => x.zooms.length > 1).length;
    if (two) bad.push(`${two} input(s) with two or more zoom calls`);
    const aba = inputs.filter((x) => x.pages.some((p, i) => i >= 2 && p === x.pages[i - 2] && p !== x.pages[i - 1])).length;
    if (aba) bad.push(`${aba} input(s) with a page sequence A, B, A`);
    detail = `${row.s === 'edge' ? `s ${S}, ` : ''}from page ${s0.cur}: pages [${all.pages.join(',')}], ${all.zooms.length} zoom calls; end page ${e.cur}; after the first input ${rest} px short of the end`;
  } else if (row.test === 'B3') {
    const s0 = await start(row.from);
    if (bad.length) return { bad, detail };
    const k = row.from === 'N1' ? s0.n : s0.n - 1, m = await v.mark();
    if (row.how === 'goToPage') await v.ev((k) => window.__viewer.goToPage(k), k);
    else if (row.how === 'thumbnail') await v.page.locator('.ui-sidebar .ui-thumb-body').nth(k - 1).click();
    else if (row.how === 'ArrowRight') { await v.page.focus('.ui-viewer-scroll'); await v.page.keyboard.press('ArrowRight'); }
    else { await v.page.click('.ui-pagenum'); await v.page.keyboard.type(String(k)); await v.page.keyboard.press('Enter'); }
    await v.settle(500);
    const got = await v.since(m), e = await v.st(), fit = fitOf(k, e);
    if (e.cur !== k) bad.push(`page ${e.cur} current, not ${k}`);
    if (got.pages.join(',') !== String(k)) bad.push(`pages [${got.pages.join(',')}], not [${k}]`);
    if (got.zooms.length !== 1 || Math.abs(got.zooms[0] / fit - 1) > 0.001) bad.push(`${got.zooms.length} zoom calls [${got.zooms.map((z) => z.toFixed(4)).join(',')}], not one to ${fit.toFixed(4)}`);
    detail = `from page ${s0.cur}: pages [${got.pages.join(',')}], zoom calls [${got.zooms.map((z) => z.toFixed(4)).join(',')}]; end page ${e.cur}`;
  } else if (row.test === 'B5') {
    const s0 = await start('N');
    if (bad.length) return { bad, detail };
    const m = await v.mark();
    await v.ev(async (steps) => { for (let i = 0; i < steps; i++) { window.__m.by(-1); await window.__m.frames(2); } }, 2 * s0.h);
    await v.settle();
    const got = await v.since(m), e = await v.st(), seq = [s0.n, ...got.pages];
    const f = (k) => fitOf(k, e).toFixed(4), want = seq.filter((k, i) => i > 0 && f(k) !== f(seq[i - 1])).length;
    if (!got.pages.length || !seq.every((k, i) => i === 0 || k < seq[i - 1])) bad.push(`pages [${got.pages.join(',')}], not n - 1, n - 2, ... in order`);
    if (got.zooms.length !== want) bad.push(`${got.zooms.length} zoom calls, ${want} wanted (one per change to a page of another fit)`);
    if (e.cur !== e.line) bad.push(`at the end of the walk page ${e.cur} current, the reading line on page ${e.line}`);
    detail = `pages [${got.pages.join(',')}], ${got.zooms.length} zoom calls; at the end page ${e.cur}, the reading line on page ${e.line}`;
  } else if (row.test === 'B9') {
    const s0 = await start(row.kind ? 'jump' : 'N1');
    if (bad.length) return { bad, detail };
    const m = await v.mark();
    await v.by(-row.up);
    const mid = await v.st();
    if (mid.line !== s0.n - 1) bad.push(`setup: ${row.up} px up puts the reading line on page ${mid.line}, not ${s0.n - 1}`);
    if (row.key) { await v.page.focus('.ui-viewer-scroll'); await v.page.keyboard.press(row.key); await v.settle(600); }
    else { await v.ev(() => window.__m.to(1e9)); await v.settle(); }
    const got = await v.since(m), e = await v.st();
    if (e.cur !== s0.n - 1) bad.push(`page ${e.cur} current at the end, not ${s0.n - 1}`);
    if (got.zooms.length) bad.push(`${got.zooms.length} zoom calls, not none`);
    if (got.pages.length) bad.push(`pages [${got.pages.join(',')}], not none`);
    detail = `from page ${s0.cur}, the line on page ${mid.line} at the highest point: pages [${got.pages.join(',')}], ${got.zooms.length} zoom calls; end page ${e.cur}${e.band ? ' in the end band' : ''}`;
  } else if (row.test === 'B10') {
    const s0 = await start('N1');
    if (bad.length) return { bad, detail };
    const m = await v.mark();
    await v.ev((z) => window.__viewer.setZoom(z), row.z);
    await v.settle(500);
    await v.by(-3); await v.by(3); await v.by(-100);
    await v.ev(() => window.__m.to(1e9)); await v.settle();
    const e = await v.st(), got = await v.since(m);
    if (e.cur !== s0.n) bad.push(`page ${e.cur} current after the scroll to the end, not ${s0.n}`);
    const m2 = await v.mark();
    await v.ev(() => window.__viewer.setZoom('fit-page'));
    await v.settle(500);
    const back = await v.since(m2), e2 = await v.st(), fit = fitOf(s0.n, e2);
    let wig = '';
    if (row.z !== 0.5) {
      if (back.zooms.length !== 1 || Math.abs(back.zooms[0] / fit - 1) > 0.001) bad.push(`then 'fit-page': ${back.zooms.length} zoom calls [${back.zooms.map((z) => z.toFixed(4)).join(',')}], not one to ${fit.toFixed(4)}`);
      if (e2.cur !== s0.n) bad.push(`then 'fit-page': page ${e2.cur} current, not ${s0.n}`);
    } else {
      // known behaviour, the same on the released builds: from zoom 0.5 the switch to 'fit-page' keeps the reading
      // place, the scroll leaves the end, and the page under the reading line becomes current at its fit
      const fitRest = fitOf(e2.line, e2);
      if (back.zooms.length > 2) bad.push(`then 'fit-page': ${back.zooms.length} zoom calls, at most 2`);
      if (e2.cur !== e2.line) bad.push(`then 'fit-page': page ${e2.cur} current, the reading line on page ${e2.line}`);
      if (Math.abs(e2.zoom / fitRest - 1) > 0.001) bad.push(`then 'fit-page': zoom ${e2.zoom.toFixed(4)}, not page ${e2.line}'s fit ${fitRest.toFixed(4)}`);
      const m3 = await v.mark();
      await v.by(-3); await v.by(3);
      const w = await v.since(m3);
      if (w.zooms.length || w.pages.length) bad.push(`then a 3 px wiggle: pages [${w.pages.join(',')}], ${w.zooms.length} zoom calls, not none`);
      wig = `; then a 3 px wiggle: pages [${w.pages.join(',')}], ${w.zooms.length} zoom calls`;
    }
    detail = `at the end page ${e.cur} (pages [${got.pages.join(',')}]); then 'fit-page': zoom calls [${back.zooms.map((z) => z.toFixed(4)).join(',')}], page ${e2.cur}${wig}`;
  }
  return { bad, detail };
}

for (const [v, ids] of Object.entries(MUST_FAIL_BY)) {
  const unknown = ids.filter((id) => !endRows.some((r) => r.id === id) && !id.includes(' at fit-page, '));
  if (unknown.length) throw new Error(`fit-page end: rows named as failing on ${v} do not exist: ${unknown.join(', ')}`);
}

async function fitPageEnd() {
  const onBase = END_ON === 'base', named = MUST_FAIL_BY[baseVersion] ?? [];
  // the parts: runs of rows in their order (rows on one document share a page), cut at about equal estimated time
  const COST = { B2: 6, B2j: 9, B3: 6, B5: 20, B9: 6, B10: 10 };
  const picked = endRows.filter((r) => (!END_ROWS || END_ROWS.some((t) => r.id.includes(t))) && (!onBase || ALL_ON_BASE || named.includes(r.id)));
  const total = picked.reduce((a, r) => a + COST[r.test], 0);
  let acc = 0;
  const rows = picked.filter((r) => { const mid = acc + COST[r.test] / 2; acc += COST[r.test]; return Math.min(E_PARTS - 1, Math.floor((mid / total) * E_PARTS)) === E_PART - 1; });
  const bad = [], failedOnBase = [], passedOnBase = [], brokenOnBase = [], tests = {};
  log(`fit-page end: ${rows.length} rows${E_PARTS > 1 ? ` (part ${E_PART} of ${E_PARTS})` : ''}, ${END_TRIES} tries, on ${onBase ? `the released build ${baseVersion}` : 'this build'}`);
  for (const row of rows) {
    for (let t = 1; t <= END_TRIES; t++) {
      const where = `${row.id}${END_TRIES > 1 ? ` (try ${t})` : ''}`;
      let problems, detail = '';
      try { ({ bad: problems, detail } = await endRun(onBase ? 'base' : 'head', row)); }
      catch (e) { problems = [`setup: error ${String(e).split('\n')[0]}`]; if (endOpen) { await endOpen.context.close().catch(() => {}); endOpen = null; } }
      if (endOpen?.errors.length) { problems.push(`setup: page errors ${endOpen.errors.join(' | ').slice(0, 200)}`); endOpen.errors.length = 0; }
      tests[row.test] = (tests[row.test] ?? 0) + 1;
      const broken = problems.some((x) => x.startsWith('setup:'));
      if (onBase) (broken ? brokenOnBase : problems.length ? failedOnBase : passedOnBase).push(where);
      else if (problems.length) bad.push(`${where}: ${problems.join('; ')}`);
      log(`  ${problems.length ? (onBase && !broken ? 'fails (as named)' : 'FAIL') : (onBase ? 'PASSES (named as failing)' : 'ok')}  ${where}${problems.length ? `: ${problems.join('; ')}` : ''}${detail ? ` [${detail}]` : ''}`);
    }
  }
  if (endOpen) { await endOpen.context.close(); endOpen = null; }
  return { bad, failedOnBase, passedOnBase, brokenOnBase, tests, named: rows.length * END_TRIES, cases: rows.length * END_TRIES };
}

/** The fixed case of the search window: d3 at 'fit-page', search('zigzag'), the sidebar button 120 ms later, through the
 *  same sampler and rule as the sequences' event, n times on `build`. */
async function windowCase(build, tries) {
  const results = [];
  for (let t = 1; t <= tries; t++) {
    const P = await open(build, 'file=d3&toolbar=all&sidebar=false');
    let bad = [];
    try {
      await settle(P, 500);
      await P.page.evaluate(() => window.__viewer.setZoom('fit-page'));
      await settle(P, 800);
      const z0 = await P.page.evaluate(() => window.__rec.zoom.length);
      await P.page.evaluate(windowSampler);
      // the toolbar's button, not setSidebar(): the same case runs on the released builds that have no such method
      await P.page.evaluate(() => window.__viewer.search('zigzag'));
      await P.page.waitForTimeout(120);
      await P.page.click(`.ui-topbar button[aria-label="${L.sidebar}"]`);
      let n = z0;
      const t0 = Date.now();
      for (;;) {
        await P.page.waitForTimeout(1000);
        const n2 = await P.page.evaluate(() => window.__rec.zoom.length);
        if (n2 === n) break;
        n = n2;
        if (Date.now() - t0 > 15000) { bad.push('still changing 15 s after the search'); break; }
      }
      const W = await P.page.evaluate(windowStop), judged = judgeWindow(W);
      bad = [...bad, ...judged.bad];
      if (W.calls.length > 2) bad.push(`${W.calls.length} onZoomChange calls, at most 2 wanted`);
      if (W.calls.length && (W.calls.at(-1).call[1] !== W.zoom.scale)) bad.push(`getZoom() ${W.zoom.scale}, the last call ${W.calls.at(-1).call[1]}`);
      countWindow(judged.changes);
      bad.push(...P.errors.map((e) => `page error ${e}`));
      log(`  d3 at fit-page, search('zigzag'), the sidebar button 120 ms later (try ${t}): ${W.calls.length} call(s), ${judged.changes} change(s) of the fit, pages ${[...new Set(W.frames.map((f) => f.cur))].join(',')}${bad.length ? `: ${bad.join('; ')}` : ''}`);
    } catch (e) { bad.push(`error: ${String(e).split('\n')[0]}`); log(`  try ${t}: ${bad.at(-1)}`); } finally { await P.context.close(); }
    results.push(bad);
  }
  return results;
}

// ---- run ----------------------------------------------------------------------------------------------------------
const baseDistDir = compare || BOUNDARY_ON === 'base' || JUMP_ON === 'base' || END_ON === 'base' || option('--window-on') === 'base' ? (option('--base-dist') ? path.resolve(option('--base-dist')) : releasedDist(work, baseVersion)) : null;
const sites = { head: await hostSite(work, 'head', headDist) };
if (baseDistDir) sites.base = await hostSite(work, 'base', baseDistDir);
const { server, port: p } = await startServer(work, sites);
port = p;
browser = await { chromium, firefox, webkit }[option('--browser', 'chromium')].launch();
const report = { sequences: SEQUENCES, seed: SEED, base: baseVersion, verdicts: {} };
let failed = 0;
const verdict = (name, ok, text) => { report.verdicts[name] = { ok, text }; if (!ok) failed++; log(`${ok ? 'PASS' : 'FAIL'}  ${name}: ${text}`); };

if (wanted('types')) {
  const dts = readFileSync(path.join(headDist, 'index.d.ts'), 'utf8');
  const exported = /export\s*(type\s*)?\{[^}]*\bSidebarState\b[^}]*\}/.test(dts) || /export (interface|type) SidebarState\b/.test(dts);
  const members = ['getSidebar', 'setSidebar', 'sidebarState', 'onSidebarChange'].filter((k) => !dts.includes(k));
  const t = compare ? hostTypes(baseDistDir) : { released: 'ok', head: 'ok (not compared)' };
  const ok = exported && !members.length && t.released === 'ok' && t.head.startsWith('ok');
  verdict('types', ok, ok ? 'dist/index.d.ts exports SidebarState and names every new method and prop; a host file written for the released types compiles against both' : `SidebarState exported: ${exported}; missing: ${members.join(', ')}; host file: released ${t.released}, head ${t.head}`);
}
const failures = [];
if (wanted('sequences')) log(`sequences: seeds ${SEED + FROM} to ${SEED + TO - 1}${PARTS > 1 ? ` (part ${PART} of ${PARTS} of ${SEQUENCES} from seed ${SEED})` : ''}`);
for (let i = FROM; i < (wanted('sequences') ? TO : 0); i++) {
  const f = await sequence(SEED + i, i % 2 === 1).catch((e) => [`seed ${SEED + i}: ${String(e).split('\n')[0]}`]);
  if (f.length) { failures.push(f); log(f.join('\n    ')); }
  if (failures.length >= 5) break;
}
if (wanted('sequences')) {
log(`exercised: ${JSON.stringify(stats)}`);
report.stats = stats;
verdict('sequences', failures.length === 0, failures.length ? `${failures.length} sequence(s) failed (first: ${failures[0][0]})` : `${TO - FROM} sequences (${Math.floor(TO / 2) - Math.floor(FROM / 2)} with the host holding the state): state, calls, button, tabs and pane as the model; focus kept or moved as named; the host page never scrolled; zoom reported once per change; the hit in view after a sidebar change during a search${stats.windowJudged ? `; ${stats.windowJudged} sidebar changes during a search in 'fit-page' judged by the window rule (by changes of the fit: 0 ${stats.windowChanges[0]}, 1 ${stats.windowChanges[1]}, 2 ${stats.windowChanges[2]}, more ${stats.windowChanges[3]})` : ''}`);
}
if (wanted('focus')) {
  const f = await focusMoves();
  verdict('focus', f.bad.length === 0, f.bad.length ? f.bad.join('; ') : `${f.cases} cases: a part with the focus removed by a close or a view change, through the handle and the prop, gives the focus to the pages or the new tab; the host page does not scroll`);
}
if (wanted('zoom with the sidebar')) {
  const z = await zoomWithSidebar();
  verdict('zoom with the sidebar', z.bad.length === 0, z.bad.length ? z.bad.slice(0, 8).join('; ') : `${z.cases} cases: setZoom and a sidebar click in one task, the sidebar opened in a fit mode then a thumbnail clicked before the resize zoom (${z.pending} of 2 with that zoom reported after the click), setSidebar and search in one task on warm pages: the page, place or hit in view, the zoom reported once per change`);
}
if (wanted('resize with the sidebar')) {
  const r = await resizeWithSidebar();
  verdict('resize with the sidebar', r.bad.length === 0, r.bad.length ? `${r.bad.length} problem(s): ${r.bad.slice(0, 8).join('; ')}` : `${r.cases} cases: the sidebar opened or closed by setSidebar() (the viewer or the host holding the state) or by the host's sidebarState, at fit-width and fit-page, with goToPage(40), goToPage(50), a search step to the hit on page 50, a click on thumbnail 50 or on the bookmark to a low place on page 50 in the same task: the page, place or hit in view, both ways, once the resize zoom is drawn, the zoom reported once per change (${r.late} bookmark clicks after the zoom: the outline loads asynchronously)`);
}
if (ONLY?.includes('fit-page search window')) {
  const on = option('--window-on', 'head'), tries = Number(option('--window-tries', 10));
  const r = await windowCase(on === 'base' ? 'base' : 'head', tries);
  const failing = r.filter((b) => b.length).length;
  // on the released build each try must fail by the number of calls against the changes of the fit (d) or by a page that
  // went back (e); the cap of 2 calls or another part of the rule alone is not enough. An error, a page error or a zoom
  // still changing after 15 s is a problem of the try, not the expected failure
  const caughtBy = (b) => [b.some((x) => x.endsWith(' (d)')) && 'calls not as many as the changes of the fit', b.some((x) => x.endsWith(' (e)')) && 'the page back without a change of size'].filter(Boolean).join(' and ');
  const caught = r.filter((b) => caughtBy(b)).length;
  const broken = (b) => b.some((x) => x.startsWith('error:') || x.startsWith('page error') || x.startsWith('still changing'));
  if (on === 'base') verdict('fit-page search window', caught === tries && !r.some(broken), `the case fails on the released build ${baseVersion} by the number of calls against the changes of the fit or by a page that went back in ${caught} of ${tries} tries (all ${tries} wanted)${r.map((b, i) => `; try ${i + 1}: ${caughtBy(b) || (b.length ? `failed otherwise: ${b[0].slice(0, 160)}` : 'passed')}`).join('')}${r.some(broken) ? `; tries with a problem of their own: ${r.filter(broken).map((b) => b.find((x) => x.startsWith('error:') || x.startsWith('page error') || x.startsWith('still changing'))).join('; ')}` : ''}`);
  else verdict('fit-page search window', failing === 0, failing ? `${failing} of ${tries} tries failed: ${r.find((b) => b.length).slice(0, 4).join('; ')}` : `${tries} of ${tries} tries: two reports or fewer, each the fit of the current page at the area's size, as many as the changes of that fit, the page never back without a change of size, getZoom() the last report and the current page's fit`);
}
if (wanted('sidebar during search')) {
  const d = await sidebarDuringSearch();
  verdict('sidebar during search', d.length === 0, d.length ? d.join('; ') : "search('zigzag') on 50 and 500 pages, the sidebar opened, closed or switched 30 ms later: the hit is in view once the search ends, the zoom reported once");
}
if (compare && wanted('compare')) {
  const c = await compareWithBase();
  verdict('compare', c.bad.length === 0, c.bad.length ? `${c.bad.length} difference(s):\n    ${c.bad.slice(0, 20).join('\n    ')}` : `${c.rows} rows (every sidebar value with three toolbars, and the two hosts without the new props), the fixed walk as in ${baseVersion}`);
  const s = await hostPageScroll();
  // the released build must still scroll the host page only where it lacks the fix (0.5.0 has it): a base that has
  // the fix shows nothing to compare with, so only this build is checked, and the text says so
  const baseHasFix = baseVersion.split('.').map(Number).reduce((c, n, i) => c || Math.sign(n - [0, 5, 0][i]), 0) >= 0;
  const ok = (baseHasFix || s.base.every((y) => y > 0)) && s.head.every((y) => y === 0);
  verdict('page', ok, `host page scrollY after page 30 with the thumbnails open, and after opening them at page 30: released ${s.base.join(', ')} (${baseHasFix ? `${baseVersion} has the fix: not required to scroll` : 'must be > 0'}), this build ${s.head.join(', ')} (must be 0)`);
}
if (ONLY?.includes('fit-page boundary')) {
  const r = await fitPageBoundary();
  if (END_PROBE) {
    const caught = r.probeTries.filter((x) => x.by).length;
    const ok = r.probeTries.length > 0 && caught === r.probeTries.length && r.bad.length === 0;
    verdict('fit-page boundary', ok, `the probe row y7 at fit-page, ${PROBE_NAME}, on ${baseVersion}: ${caught} of ${r.probeTries.length} tries fail by the check before the mark or the rule after it (all wanted)${r.probeTries.map((x, i) => `; try ${i + 1}${x.pages}${x.by ? `, caught by ${x.by}` : x.found.length ? `, failed otherwise: ${x.found[0].slice(0, 160)}` : ', passed'}`).join('')}${r.bad.length ? `; ${r.bad.join('; ')}` : ''}`);
  } else if (BOUNDARY_ON === 'base' && ALL_ON_BASE) {
    verdict('fit-page boundary', r.bad.length === 0, `on ${baseVersion} (every row asked for, not judged by name): ${r.failedOnBase.length} of ${r.cases} cases fail: ${r.failedOnBase.join('; ') || 'none'}${r.bad.length ? `; ${r.bad.join('; ')}` : ''}`);
  } else if (BOUNDARY_ON === 'base') {
    // every named row of the documents and rows asked for, in every try (with --boundary-part, the rows of this part)
    const named = boundaryNamed().filter((w) => BOUNDARY_DOCS.includes(w.split(' at ')[0]) && rowWanted(w)).length * BOUNDARY_TRIES;
    const ok = r.passedOnBase.length === 0 && r.failedOnBase.length > 0 && (B_PARTS > 1 || r.failedOnBase.length === named) && r.bad.length === 0;
    verdict('fit-page boundary', ok, ok ? `the ${r.failedOnBase.length} of ${named} cases named as flipping on the released build fail there` : `on the released build ${r.failedOnBase.length} of ${named} named cases fail; these do not: ${r.passedOnBase.join('; ') || 'none'}${r.bad.length ? `; ${r.bad.join('; ')}` : ''}`);
  } else {
    if (webkitPageBack.count) log(`documented, not blocked (a width change there and back goes back a page in WebKit): ${WEBKIT_PAGE_BACK_ROW}: ${webkitPageBack.count} time(s)`);
    for (const [row, n] of Object.entries(nextPageStats.rows)) log(`documented, not blocked (the next page kept after a width change there and back): ${row}: ${n} time(s)`);
    for (const [row, n] of Object.entries(beforeLastStats.rows)) log(`known, not blocked (the page before the last kept after a width change there and back at the end): ${row}: ${n} time(s)`);
    if (WHEEL_PLACE_STEP) for (const w of wheelStepAllowed) log(`allowed (one wheel step): ${w}`);
    verdict('fit-page boundary', r.bad.length === 0 && r.cases > 0, r.bad.length ? `${r.bad.length} problem(s) in ${r.cases} cases${WHEEL_PLACE_STEP ? ` (${wheelStepAllowed.length} place(s) allowed within one wheel step)` : ''}${gapStats.cases ? ` (the gap rows: ${gapStats.bad} of their ${gapStats.cases} cases)` : ''}: ${r.bad.slice(0, 12).join('; ')}` : `${r.cases} cases: in 'fit-page' one zoom report per change of the current page to a page of another fit, none after the input stopped, getZoom() the last one, the current page never back, the reading place kept; in 'fit-width' and at zoom 1 none but the width's; the zooms in the place rows: ${placedText()}; the pages after a mark: ${markStats.judged} rows judged by the rule, ${markStats.wouldFail} fail it${MARK_RULE_ENFORCING ? '' : ' (report only)'}, ${nextPageStats.fixed + nextPageStats.varying} passed by the named next-page lists, ${beforeLastStats.count} by the page-before-the-last list, ${webkitPageBack.count} by the WebKit page-back list; the user's own native scroll after a zoom's restore: ${nativeStats.withNative} of ${nativeStats.zooms} zooms, the largest ${nativeStats.max.toFixed(0)} px, taken out of ${nativeStats.taken} row(s); the gap rows: ${gapStats.cases} cases`);
  }
}
if (ONLY?.includes('fit-page jump')) {
  await writeJumpDocuments();
  const r = await fitPageJump();
  const counts = Object.entries(r.groups).map(([g, n]) => `${n} ${g}`).join(', ');
  if (JUMP_ON === 'base') {
    const ok = r.passedOnBase.length === 0 && r.brokenOnBase.length === 0 && r.failedOnBase.length > 0 && r.failedOnBase.length === r.named;
    verdict('fit-page jump', ok, ok ? `the ${r.failedOnBase.length} of ${r.named} cases named as failing on ${baseVersion} fail there` : `on ${baseVersion} ${r.failedOnBase.length} of ${r.named} named cases fail; these do not: ${r.passedOnBase.join('; ') || 'none'}${r.brokenOnBase.length ? `; these ended in an error, not a failure of the rule: ${r.brokenOnBase.join('; ')}` : ''}`);
  } else {
    const skipped = sites.base ? '' : '; the rows in other modes need the released build and were not run (--no-compare)';
    verdict('fit-page jump', r.bad.length === 0 && r.cases > 0, r.bad.length ? `${r.bad.length} problem(s) in ${r.cases} cases: ${r.bad.slice(0, 12).join('; ')}` : `${r.cases} cases (${counts}): the page jumped to current at once and kept, its fit, no other page reported, settled${skipped}`);
  }
}
if (ONLY?.includes('fit-page end')) {
  await writeEndDocuments();
  const r = await fitPageEnd();
  const counts = Object.entries(r.tests).map(([g, n]) => `${n} ${g}`).join(', ');
  if (END_ON === 'base' && ALL_ON_BASE) {
    verdict('fit-page end', r.brokenOnBase.length === 0, `on ${baseVersion} (every row, not judged by name): ${r.failedOnBase.length} of ${r.cases} cases fail: ${r.failedOnBase.join(', ') || 'none'}${r.brokenOnBase.length ? `; these ended in a problem of the setup: ${r.brokenOnBase.join(', ')}` : ''}`);
  } else if (END_ON === 'base') {
    const ok = r.passedOnBase.length === 0 && r.brokenOnBase.length === 0 && r.failedOnBase.length > 0 && r.failedOnBase.length === r.named;
    verdict('fit-page end', ok, ok ? `the ${r.failedOnBase.length} of ${r.named} cases named as failing on ${baseVersion} fail there` : `on ${baseVersion} ${r.failedOnBase.length} of ${r.named} named cases fail; these do not: ${r.passedOnBase.join('; ') || 'none'}${r.brokenOnBase.length ? `; these ended in a problem of the setup, not a failure of the rule: ${r.brokenOnBase.join('; ')}` : ''}`);
  } else {
    verdict('fit-page end', r.bad.length === 0 && r.cases > 0, r.bad.length ? `${r.bad.length} problem(s) in ${r.cases} cases: ${r.bad.slice(0, 12).join('; ')}` : `${r.cases} cases (${counts}): at the end of documents with a low last page, no flip of page and zoom, page n - 1 kept while the reading line lies on it, jumps made, the walk up in order, the hold ended by another mode`);
  }
}
writeFileSync(path.join(work, 'report.json'), JSON.stringify({ ...report, failures }, null, 1));
await browser.close();
server.close();
log(failed ? `\n${failed} check(s) FAILED` : '\nall checks passed');
process.exit(failed ? 1 : 0);

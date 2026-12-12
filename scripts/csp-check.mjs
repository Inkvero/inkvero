// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0
//
// Opens the viewer, as built in packages/pdf-viewer/dist with its assets copied by inkvero-copy-assets, in real
// browsers on a page served with a strict content security policy, and reports what the policy does to it.
//
//   npm run build:packages
//   npm run check:csp                          Chromium and WebKit
//   node scripts/csp-check.mjs --browsers firefox --docs truetype,jbig2
//
//   --browsers a,b   chromium, webkit, firefox (default chromium,webkit); install them with
//                    npx playwright-core install chromium-headless-shell webkit firefox
//   --docs a,b       only these documents (default: all, see scripts/csp-test-documents.mjs)
//   --features       also drive the viewer's features on a document of 100 pages (default: on; --no-features)
//   --half unset|set only one of the two halves
//   --editor         also open the documents in the editor (default: on; --no-editor)
//   --props '{...}'  run only one half, with these props for the viewer and the editor, and expect no WebAssembly
//                    attempt anywhere. Without it, both halves run: no props, then {"webAssembly":false}.
//   --keep           keep the working folder (host build, documents, assets) and print its path
//
// What it checks, per browser:
//   * The policy goes out as a Content-Security-Policy header on every response (the page, the worker, the
//     data files), twinned by a Content-Security-Policy-Report-Only header with a report-uri: that is how a
//     worker's violations are seen in Chromium, which sends them as reports and not as events.
//   * The documents that need no WebAssembly show no violation event, no report, no console line about a policy and
//     no attempt to use WebAssembly.
//   * The documents pdf.js decodes with WebAssembly (colour management, JPEG 2000, JBIG2, CCITT, Type 4 functions)
//     do make an attempt, so the check can tell a viewer that avoids WebAssembly from one that is merely not
//     asked: without it a passing run would prove nothing. (In the half with the prop set the expectation is reversed.)
//     Each attempt must also be refused (a violation event, a report or a console line): that shows the policy is
//     enforced; with 'wasm-unsafe-eval' added to the policy the check fails.
//   * With the prop set, each colour document differs from the page with WebAssembly on and no policy by at most the
//     documented figure (COLOUR_LIMITS, the table in docs/getting-started.md).
//   * The first page's canvas is the same, pixel for pixel, as on a page served without a policy.
//   * With --features: paging through 100 pages with scans, zoom, thumbnails and bookmarks, search, text selection and
//     copy, links and download behave the same and cost no violation (beyond the documents' own WebAssembly attempts).
//
// How a WebAssembly attempt is detected, the same in every browser: an init script wraps WebAssembly.compile,
// compileStreaming, instantiate, instantiateStreaming and the Module and Instance constructors in the page, and the
// server puts the same wrapper in front of the pdf.js worker's own file; the worker reports its calls over a
// BroadcastChannel. Requests for .wasm files are recorded too but are not enough on their own (a function of Type 4
// is compiled from memory, with no request) and a worker's compile is refused without any event in WebKit.
import { build } from 'vite';
import { chromium, firefox, webkit } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOST_KINDS, WASM_KINDS, writeTestDocuments } from './csp-test-documents.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** The policy a host that will not relax anything sends. */
export const POLICY = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'";

// ---- options ----------------------------------------------------------------------------------------------------
const argv = process.argv.slice(2);
const option = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const browserNames = (option('--browsers') ?? 'chromium,webkit').split(',').filter(Boolean);
const onlyDocs = option('--docs')?.split(',');
const withFeatures = !argv.includes('--no-features');
// The viewer and the editor are checked twice: as released (no prop, the documents that need WebAssembly must show
// attempts) and with the prop that turns WebAssembly off (no attempt anywhere). --props runs one half, with these props.
const HALVES = option('--props')
  ? [{ name: 'props', props: JSON.parse(option('--props')) }]
  : [{ name: 'prop unset', props: null }, { name: 'prop set', props: { webAssembly: false } }]
    .filter((h) => !option('--half') || h.name === `prop ${option('--half')}`);
const withEditor = !argv.includes('--no-editor');
let props = null, propSet = false; // of the half being run
let app = 'viewer'; // or 'editor': the host page being opened
const keep = argv.includes('--keep');
const launchers = { chromium, webkit, firefox };

// ---- the probe (runs in the page and in front of the worker) -------------------------------------------------------
const PROBE = String.raw`(() => {
  const inPage = typeof document !== 'undefined';
  const channel = new BroadcastChannel('inkvero-csp-probe');
  const state = inPage ? (window.__probe = { attempts: [], violations: [] }) : null;
  const send = (kind, item) => {
    item.role = inPage ? 'page' : 'worker';
    if (inPage) state[kind].push(item); else channel.postMessage({ kind, item });
  };
  if (inPage) channel.onmessage = (e) => state[e.data.kind].push(e.data.item);
  const W = globalThis.WebAssembly;
  if (W) {
    for (const name of ['compile', 'compileStreaming', 'instantiate', 'instantiateStreaming']) {
      const original = W[name];
      if (typeof original === 'function') W[name] = function (...args) { send('attempts', { api: name }); return original.apply(this, args); };
    }
    for (const name of ['Module', 'Instance']) {
      const Original = W[name];
      if (typeof Original === 'function') {
        W[name] = new Proxy(Original, { construct(target, args, newTarget) { send('attempts', { api: 'new ' + name }); return Reflect.construct(target, args, newTarget); } });
      }
    }
  }
  (inPage ? document : globalThis).addEventListener('securitypolicyviolation', (e) => send('violations', {
    directive: e.effectiveDirective, blocked: e.blockedURI, disposition: e.disposition, source: e.sourceFile }), true);
})();
`;

// ---- the server -------------------------------------------------------------------------------------------------
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.wasm': 'application/wasm', '.pdf': 'application/pdf', '.json': 'application/json', '.ttf': 'font/ttf', '.otf': 'font/otf' };

/** Serves `site` under /strict/ (the policy on every response) and /plain/ (none). Reports of the Report-Only
 *  twin are collected in `reports`. */
function startServer(site) {
  const reports = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'POST' && url.pathname === '/csp-report') {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        try {
          const parsed = JSON.parse(body || 'null');
          for (const r of Array.isArray(parsed) ? parsed : [parsed]) {
            const b = r?.['csp-report'] ?? r?.body ?? r ?? {};
            reports.push(`${b['effective-directive'] ?? b.effectiveDirective ?? b['violated-directive'] ?? '?'} ${b['blocked-uri'] ?? b.blockedURL ?? ''}`);
          }
        } catch { reports.push('(unreadable report)'); }
        res.writeHead(204).end();
      });
      return;
    }
    const [, mode, ...rest] = url.pathname.split('/');
    const file = path.join(site, path.normalize(rest.join('/')).replace(/^(\.\.[/\\])+/, ''));
    let body;
    try { if (!statSync(file).isFile()) throw new Error(); body = readFileSync(file); } catch { res.writeHead(404).end('not found'); return; }
    if (path.basename(file) === 'pdf.worker.min.mjs') body = Buffer.concat([Buffer.from(PROBE), body]);
    const headers = { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' };
    if (mode === 'strict') {
      headers['Content-Security-Policy'] = POLICY;
      headers['Content-Security-Policy-Report-Only'] = `${POLICY}; report-uri /csp-report`;
    }
    res.writeHead(200, headers).end(body);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, reports, port: server.address().port })));
}

// ---- preparing the site ----------------------------------------------------------------------------------------
async function prepare(work) {
  const site = path.join(work, 'site');
  await build({
    root: path.join(root, 'scripts/csp-host'), base: './', logLevel: 'warn', cacheDir: path.join(work, 'vite-cache'),
    build: { outDir: site, emptyOutDir: true, sourcemap: false,
      rollupOptions: { input: { index: path.join(root, 'scripts/csp-host/index.html'), editor: path.join(root, 'scripts/csp-host/editor.html') } } },
  });
  execFileSync(process.execPath, [path.join(root, 'packages/pdf-editor/bin/copy-assets.mjs'), path.join(site, 'inkvero'), '--no-ocr'], { stdio: 'ignore' });
  const kinds = await writeTestDocuments(path.join(site, 'docs'));
  console.log(`test documents written; JPEG 2000 pictures: ${kinds.jpx}`);
  return site;
}

// ---- driving a page --------------------------------------------------------------------------------------------
const PAGE_CANVAS = (n) => (app === 'editor' ? `.page[data-num="${n}"] canvas.page-canvas` : `.page[data-page-number="${n}"] canvas.page-canvas`);

/** A fresh context and page on `mode` ("strict" or "plain") showing `doc`, with everything observable recorded. */
async function open(browser, ctx0, mode, doc, extraQuery = '', withProps = propSet) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1, acceptDownloads: true });
  await context.addInitScript({ content: PROBE });
  const page = await context.newPage();
  const S = { context, page, mode, console: [], errors: [], wasmRequests: [], reportsAtStart: ctx0.reports.length, ctx0 };
  page.on('console', (m) => S.console.push(`${m.type()}: ${m.text().replace(/\s+/g, ' ').slice(0, 240)}`));
  page.on('pageerror', (e) => S.errors.push(String(e).slice(0, 200)));
  context.on('request', (r) => { if (/\.wasm(\?|$)/.test(r.url())) S.wasmRequests.push(r.url().replace(/.*\//, '')); });
  const q = `doc=${doc}${withProps ? `&props=${encodeURIComponent(JSON.stringify(props))}` : ''}${extraQuery}`;
  await page.goto(`http://127.0.0.1:${ctx0.port}/${mode}/${app === 'editor' ? 'editor' : 'index'}.html?${q}`, { waitUntil: 'load' });
  return S;
}
async function loaded(S, timeout = 60000) {
  await S.page.waitForFunction(() => window.__check?.events.some((e) => e.type === 'load' || e.type === 'error'), null, { timeout });
  return S.page.evaluate(() => window.__check.events.find((e) => e.type === 'error')?.data ?? null);
}
/** The canvas of page n once it has stopped changing: { hash, blank } or null. */
async function painted(S, n = 1, timeout = 90000, steady = 2, raw = false) {
  const t0 = Date.now();
  let last = null, same = 0;
  while (Date.now() - t0 < timeout) {
    const data = await S.page.evaluate(async ([sel, wantPng, wantRaw]) => {
      const c = document.querySelector(sel);
      if (!c || !c.width) return null;
      const px = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let blank = true;
      for (let i = 0; i < px.length; i += 4) if (px[i + 3] > 0 && (px[i] < 250 || px[i + 1] < 250 || px[i + 2] < 250)) { blank = false; break; }
      // the hash is of the pixels: an encoded PNG is not always the same bytes for the same pixels
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-1', px));
      return { hash: Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('').slice(0, 12), blank,
        size: `${c.width}x${c.height}`, url: wantPng ? c.toDataURL('image/png') : null,
        pixels: wantRaw ? btoa(Array.from(px, (b) => String.fromCharCode(b)).join('')) : null };
    }, [PAGE_CANVAS(n), !!process.env.CSP_CHECK_SAVE, raw]).catch(() => null);
    if (data && !data.blank) {
      if (data.hash === last) { if (++same >= steady) return data; } else { last = data.hash; same = 0; }
    }
    await S.page.waitForTimeout(80);
  }
  return null;
}
/** Everything the probe, the server and the console saw on this page. */
async function observe(S, tag) {
  await S.page.waitForTimeout(900); // late reports
  // No answer from the probe must never read as "no attempts": it is a failure of the check itself.
  let probe = await S.page.evaluate(() => window.__probe ?? null).catch(() => null);
  if (!probe || !Array.isArray(probe.attempts) || !Array.isArray(probe.violations)) {
    expect(false, `${tag}: the probe in the page did not answer (the page was gone or the probe was not installed)`);
    probe = { attempts: [], violations: [] };
  }
  // Not a policy line, and not matched here on purpose: Firefox logs "The execution of microtasks on this page was reordered
  // to avoid unsafe execution." (a JavaScript warning) once per page pdf.js draws or reads text from, with or without a policy
  // or WebAssembly, because pdf.js's message handler returns a promise from the start() of a ReadableStream. It stays in
  // `console` (and the notes) and is documented in docs/getting-started.md.
  const policyConsole = S.console.filter((l) => /content security policy|refused to|violates|blocked by/i.test(l));
  return {
    attempts: probe.attempts.map((a) => `${a.role}:${a.api}`),
    violations: probe.violations.map((v) => `${v.role}:${v.directive} ${v.blocked}${v.disposition === 'report' ? ' (report-only)' : ''}`),
    reports: S.ctx0.reports.slice(S.reportsAtStart),
    wasmRequests: S.wasmRequests,
    policyConsole,
    console: S.console,
    errors: S.errors,
  };
}
const close = (S) => S.context.close().catch(() => {});

// ---- the run ----------------------------------------------------------------------------------------------------
const failures = [];
const notes = [];
const measured = [];
/** The largest channel difference (of 255) the docs state for the page with the prop set under the policy against the
 *  page with WebAssembly on and no policy, per colour document. */
const COLOUR_LIMITS = { iccsrgb: 10, iccsrgbcurve: 1, iccbased: 143, iccp3: 117, devicecmyk: 47 };
function pixelDifference(a, b) {
  const x = Buffer.from(a, 'base64'), y = Buffer.from(b, 'base64');
  let max = 0, differing = 0;
  for (let i = 0; i < x.length; i += 4) {
    let d = 0;
    for (let c = 0; c < 3; c++) d = Math.max(d, Math.abs(x[i + c] - y[i + c]));
    if (d > 0) differing++;
    if (d > max) max = d;
  }
  return { max, share: (100 * differing) / (x.length / 4) };
}
function expect(ok, message) { if (!ok) failures.push(message); return ok; }

async function checkDocument(browser, bname, ctx0, doc) {
  const wasmKind = doc in WASM_KINDS;
  const strict = await open(browser, ctx0, 'strict', doc);
  const error = await loaded(strict).catch((e) => `no load: ${e.message.split('\n')[0]}`);
  const colour = propSet && doc in COLOUR_LIMITS; // compared with the page as released, pixel by pixel
  const strictPage = await painted(strict, 1, 30000, 2, colour);
  const tag = `${bname} ${app} ${doc}`;
  const seen = await observe(strict, `${tag} (policy)`);
  const plain = await open(browser, ctx0, 'plain', doc);
  await loaded(plain).catch(() => {});
  const plainPage = await painted(plain, 1, 30000);
  await observe(plain, `${tag} (no policy)`);
  // For a colour document with the prop set: the page as released, WebAssembly on, no policy.
  let released = null;
  if (colour) {
    const ref = await open(browser, ctx0, 'plain', doc, '', false);
    await loaded(ref).catch(() => {});
    released = await painted(ref, 1, 30000, 2, true);
    await close(ref);
  }
  if (process.env.CSP_CHECK_SAVE && strictPage && plainPage) {
    writeFileSync(path.join(process.env.CSP_CHECK_SAVE, `${bname}-${doc}-strict.png`), Buffer.from(strictPage.url.split(',')[1], 'base64'));
    writeFileSync(path.join(process.env.CSP_CHECK_SAVE, `${bname}-${doc}-plain.png`), Buffer.from(plainPage.url.split(',')[1], 'base64'));
  }
  await close(strict); await close(plain);

  const attemptsExpected = wasmKind && !propSet;
  expect(error === null, `${tag}: the viewer reported an error: ${error}`);
  expect(!!strictPage && !!plainPage, `${tag}: no page 1 was painted (strict ${!!strictPage}, plain ${!!plainPage})`);
  const equal = !!strictPage && !!plainPage && strictPage.hash === plainPage.hash;
  const mustEqual = propSet || !(doc in COLOUR_LIMITS); // colour management differs without WebAssembly (documented)
  if (mustEqual) expect(equal, `${tag}: page 1 differs under the policy (canvas ${strictPage?.size} against ${plainPage?.size})`);
  let shift = null;
  if (colour) {
    shift = strictPage && released && strictPage.size === released.size ? pixelDifference(strictPage.pixels, released.pixels) : null;
    if (expect(shift !== null, `${tag}: the colour page could not be compared with the page as released`)) {
      expect(shift.max <= COLOUR_LIMITS[doc], `${tag}: largest channel difference ${shift.max} against the page with WebAssembly on and no policy exceeds the documented ${COLOUR_LIMITS[doc]}`);
      measured.push(`${bname} ${app} ${doc}: largest channel difference ${shift.max} of 255, ${shift.share.toFixed(1)} % of pixels differ (documented ${COLOUR_LIMITS[doc]})`);
    }
  }
  if (attemptsExpected) {
    expect(seen.attempts.length > 0, `${tag}: no WebAssembly attempt although none is avoided: the document does not exercise what it should (the check would prove nothing)`);
    // The policy must be enforced: the browser refused the compile, and says so as a report, an event or a console line.
    // A refusal is required for every kind. pdf.js's own line when its compile throws counts too: a Type 4 function is
    // compiled from memory with no request, and WebKit gives nothing else for it in a worker.
    const compileFailed = seen.console.filter((l) => /CompileError|failed to compile .*wasm/i.test(l));
    const refused = seen.violations.length + seen.reports.length + seen.policyConsole.length + compileFailed.length;
    expect(refused > 0, `${tag}: WebAssembly was attempted but no refusal was seen (no event, no report, no console line, no failed compile): the policy is not shown to be enforced`);
  } else {
    expect(seen.attempts.length === 0, `${tag}: WebAssembly attempts: ${seen.attempts.join(', ')}`);
    expect(seen.violations.length === 0, `${tag}: violation events: ${seen.violations.join('; ')}`);
    expect(seen.reports.length === 0, `${tag}: reports: ${seen.reports.join('; ')}`);
    expect(seen.policyConsole.length === 0, `${tag}: console lines about the policy: ${seen.policyConsole.join(' | ')}`);
    expect(seen.wasmRequests.length === 0, `${tag}: .wasm requested: ${seen.wasmRequests.join(', ')}`);
  }
  return { doc, kind: wasmKind ? 'wasm' : 'host', attempts: seen.attempts, wasmRequests: seen.wasmRequests, violations: seen.violations,
    reports: seen.reports, policyConsole: seen.policyConsole, console: seen.console.filter((l) => !/Multiple readback/.test(l)), equal };
}

// Features: each phase on a fresh page of the hundred-page document. Phases that show scan pages (paging, thumbnails)
// may make WebAssembly attempts when the viewer is not told otherwise.
const FEATURES = [
  { name: 'paging', mayAttempt: true, query: '&sidebar=0', hashed: true, run: async (S) => {
    const hashes = {}; const missing = [];
    for (let n = 1; n <= 100; n++) {
      await S.page.evaluate((p) => window.__viewer.current.goToPage(p), n);
      const p = await painted(S, n, 90000);
      if (p) hashes[n] = p.hash; else missing.push(n);
    }
    return { ok: missing.length === 0, detail: `${100 - missing.length} of 100 pages painted${missing.length ? ', missing ' + missing.join(',') : ''}`, hashes };
  } },
  { name: 'zoom', query: '&zoom=1', hashed: true, run: async (S) => {
    const hashes = {}; // a zoom step re-renders the page after the click: wait until the canvas has stayed the same for a while
    const step = async (label) => { await S.page.waitForTimeout(600); const p = await painted(S, 1, 90000, 8); hashes[label] = p?.hash ?? null; };
    await step('start');
    await S.page.click('[aria-label="Zoom in"]'); await step('in');
    await S.page.click('[aria-label="Zoom in"]'); await step('in2');
    for (let i = 0; i < 3; i++) { await S.page.click('[aria-label="Zoom out"]'); await S.page.waitForTimeout(300); }
    await step('out3');
    await S.page.click('[aria-label="Fit width"]'); await step('fit-width');
    await S.page.evaluate(() => window.__viewer.current.setZoom('fit-page')); await step('fit-page');
    return { ok: Object.values(hashes).every(Boolean), detail: `${Object.keys(hashes).length} zoom steps painted`, hashes };
  } },
  { name: 'thumbnails and bookmarks', query: '&sidebar=1', run: async (S) => {
    await S.page.waitForSelector('.ui-thumbs li', { timeout: 30000 });
    const total = await S.page.locator('.ui-thumbs li').count();
    await S.page.waitForTimeout(2500);
    await S.page.click('.ui-thumbs li[data-index="29"] .ui-thumb-body'); await S.page.waitForTimeout(600);
    const afterThumb = await S.page.evaluate(() => window.__viewer.current.getCurrentPage());
    await S.page.click('[role=tab]:has-text("Bookmarks")'); await S.page.waitForSelector('.ui-outline-item', { timeout: 10000 });
    const marks = await S.page.locator('.ui-outline-item .label').allTextContents();
    await S.page.click('.ui-outline-item:has-text("Middle")'); await S.page.waitForTimeout(600);
    const afterMark = await S.page.evaluate(() => window.__viewer.current.getCurrentPage());
    return { ok: total === 100 && afterThumb === 30 && marks.length === 3 && afterMark === 50, detail: `${total} thumbnails, thumbnail 30 → page ${afterThumb}, ${marks.length} bookmarks, "Middle" → page ${afterMark}` };
  } },
  { name: 'search', query: '&sidebar=0', run: async (S) => {
    const input = '[aria-label="Search text"]';
    await S.page.click(input); await S.page.fill(input, 'needle'); await S.page.press(input, 'Enter');
    await S.page.waitForFunction(() => /\d/.test(document.querySelector('.ui-search-status')?.textContent || ''), null, { timeout: 90000 });
    await S.page.waitForTimeout(600);
    const status = (await S.page.locator('.ui-search-status').textContent()).trim();
    const highlights = await S.page.locator('.search-hit').count();
    await S.page.click('[aria-label="Next match"]'); await S.page.waitForTimeout(400);
    return { ok: highlights > 0 && /of 480/.test(status), detail: `status "${status}", ${highlights} highlights on screen` };
  } },
  { name: 'select and copy', query: '&sidebar=0&zoom=1', run: async (S) => {
    await S.page.waitForSelector('.page[data-page-number="1"] .textLayer span', { timeout: 20000 });
    await S.page.waitForTimeout(500);
    await S.page.evaluate(() => { window.__copied = null; document.addEventListener('copy', (e) => { window.__copied = e.clipboardData.getData('text/plain'); }); });
    await S.page.locator('.page[data-page-number="1"] .textLayer span', { hasText: 'Line 10 on page 1' }).first().click({ clickCount: 3, force: true });
    await S.page.keyboard.press('ControlOrMeta+c'); await S.page.waitForTimeout(300);
    const copied = await S.page.evaluate(() => window.__copied);
    return { ok: !!copied && copied.includes('Line 10 on page 1'), detail: `copied "${(copied ?? '').slice(0, 60)}"` };
  } },
  { name: 'links', query: '&sidebar=0&zoom=1', run: async (S) => {
    await S.page.waitForSelector('.page[data-page-number="1"] a.link', { timeout: 20000 });
    await S.page.click('a.link[title="Go to the linked place"]'); await S.page.waitForTimeout(800);
    const page = await S.page.evaluate(() => window.__viewer.current.getCurrentPage());
    return { ok: page === 50, detail: `internal link → page ${page}` };
  } },
  { name: 'password', doc: 'encrypted', noLoad: true, query: '&sidebar=0', run: async (S) => {
    await S.page.waitForSelector('[role=dialog] input[type=password]', { timeout: 30000 });
    await S.page.fill('[role=dialog] input[type=password]', 'wrong'); await S.page.press('[role=dialog] input[type=password]', 'Enter');
    await S.page.waitForTimeout(1200);
    const refused = (await S.page.locator('[role=dialog] .ui-password-status').textContent().catch(() => '')).trim();
    await S.page.fill('[role=dialog] input[type=password]', 'userpw'); await S.page.press('[role=dialog] input[type=password]', 'Enter');
    await loaded(S, 30000);
    const page = await painted(S, 1, 30000);
    return { ok: !!page && /password/i.test(refused), detail: `a wrong password: "${refused.slice(0, 50)}"; the right one opens the page: ${!!page}` };
  } },
  // Printing is refused under such a policy (the print frame is a blob: URL). Recorded as it behaves, not asserted.
  { name: 'print', record: true, query: '&sidebar=0', run: async (S) => {
    await S.page.click('[aria-label="Print"]');
    await S.page.waitForTimeout(6000);
    const error = await S.page.evaluate(() => window.__check.events.filter((e) => e.type === 'error').map((e) => e.data).join(' | '));
    return { ok: true, detail: `onError: ${error ? `"${error}"` : 'not called'}` };
  } },
  { name: 'download', query: '&sidebar=0', run: async (S, work) => {
    const wait = S.page.waitForEvent('download', { timeout: 15000 });
    await S.page.click('[aria-label="Download"]');
    const file = path.join(work, `download-${S.mode}.pdf`);
    await (await wait).saveAs(file);
    const same = Buffer.compare(readFileSync(file), readFileSync(path.join(work, 'site/docs/big100.pdf'))) === 0;
    return { ok: same, detail: same ? 'the saved file is the original, byte for byte' : 'the saved file differs from the original' };
  } },
];

async function checkFeatures(browser, bname, ctx0, work) {
  const rows = [];
  for (const feature of FEATURES) {
    const tag = `${bname} features/${feature.name}`;
    const hashesBy = {};
    for (const mode of feature.hashed ? ['strict', 'plain'] : ['strict']) {
      const S = await open(browser, ctx0, mode, feature.doc ?? 'big100', feature.query);
      let result, seen;
      try { if (!feature.noLoad) await loaded(S); result = await feature.run(S, work); } catch (e) { result = { ok: false, detail: String(e.message).split('\n')[0] }; }
      seen = await observe(S, tag);
      await close(S);
      hashesBy[mode] = result.hashes;
      if (mode === 'strict') {
        if (!feature.record) expect(result.ok, `${tag}: ${result.detail}`);
        const mayAttempt = feature.mayAttempt && !propSet;
        if (feature.record) {
          result.detail += `; violations: ${seen.violations.join(', ') || 'none'}; console: ${seen.policyConsole.join(' | ').slice(0, 160) || 'none'}`;
        } else if (!mayAttempt) {
          expect(seen.attempts.length === 0, `${tag}: WebAssembly attempts: ${seen.attempts.join(', ')}`);
          expect(seen.violations.length === 0, `${tag}: violation events: ${seen.violations.join('; ')}`);
          expect(seen.reports.length === 0, `${tag}: reports: ${seen.reports.join('; ')}`);
          expect(seen.policyConsole.length === 0, `${tag}: console lines about the policy: ${seen.policyConsole.join(' | ')}`);
        } else if (feature.name === 'paging') {
          expect(seen.attempts.length > 0, `${tag}: the scan pages made no WebAssembly attempt (the document does not exercise what it should)`);
        }
        rows.push({ name: feature.name, record: feature.record, ok: result.ok, detail: result.detail, attempts: seen.attempts.length, violations: seen.violations.length, reports: seen.reports.length, policyConsole: seen.policyConsole.length });
      }
    }
    if (feature.hashed) {
      const a = hashesBy.strict ?? {}, b = hashesBy.plain ?? {};
      const differing = Object.keys(b).filter((k) => a[k] !== b[k]);
      expect(differing.length === 0 && Object.keys(b).length > 0, `${tag}: ${differing.length} of ${Object.keys(b).length} canvases differ from the page without a policy (${differing.slice(0, 8).join(', ')})`);
      rows.at(-1).detail += `; ${Object.keys(b).length - differing.length} of ${Object.keys(b).length} canvases equal to no policy`;
    }
  }
  return rows;
}

async function main() {
  const work = mkdtempSync(path.join(tmpdir(), 'inkvero-csp-'));
  try {
    console.log(`policy: ${POLICY}`);
    const site = await prepare(work);
    const ctx0 = await startServer(site);
    const docs = [...Object.keys(HOST_KINDS), ...Object.keys(WASM_KINDS)].filter((d) => !onlyDocs || onlyDocs.includes(d));
    for (const bname of browserNames) {
      const before = failures.length;
      let browser;
      try { browser = await launchers[bname].launch({ headless: true }); } catch (e) { failures.push(`${bname}: cannot start: ${String(e.message).split('\n')[0]}`); continue; }
      console.log(`\n=== ${bname} ${browser.version()} ===`);
      for (const half of HALVES) {
        props = half.props; propSet = props !== null;
        const label = `${bname} [${half.name}]`;
        for (app of withEditor ? ['viewer', 'editor'] : ['viewer']) {
          console.log(`\n--- ${label}: the ${app}, viewer props ${propSet ? JSON.stringify(props) : 'none'} ---`);
          console.log('document'.padEnd(14) + 'kind'.padEnd(6) + 'attempts'.padEnd(10) + '.wasm req'.padEnd(11) + 'events'.padEnd(8) + 'reports'.padEnd(9) + 'console'.padEnd(9) + 'page 1 = no policy');
          for (const doc of docs) {
            const r = await checkDocument(browser, label, ctx0, doc);
            console.log(r.doc.padEnd(14) + r.kind.padEnd(6) + String(r.attempts.length).padEnd(10) + String(r.wasmRequests.length).padEnd(11) +
              String(r.violations.length).padEnd(8) + String(r.reports.length).padEnd(9) + String(r.policyConsole.length).padEnd(9) + (r.equal ? 'equal' : 'DIFFERENT'));
            if (r.attempts.length) notes.push(`${label} ${app} ${doc}: attempts ${[...new Set(r.attempts)].join(', ')}; .wasm requests ${r.wasmRequests.join(', ') || 'none'}`);
            if (r.console.length) notes.push(`${label} ${app} ${doc}: console ${r.console.join(' | ').slice(0, 300)}`);
          }
        }
        app = 'viewer';
        if (withFeatures && (!onlyDocs || onlyDocs.includes('big100'))) {
          console.log(`\n--- ${label}: the viewer's features on big100 (100 pages with scan pages), a password, printing ---`);
          for (const f of await checkFeatures(browser, label, ctx0, work)) {
            console.log(`  ${f.record ? 'rec ' : f.ok ? 'ok  ' : 'FAIL'} ${f.name.padEnd(26)} attempts ${f.attempts}, events ${f.violations}, reports ${f.reports}, policy console ${f.policyConsole}; ${f.detail}`);
          }
        }
      }
      await browser.close();
      console.log(`${bname}: ${failures.length === before ? 'PASS' : 'FAIL'}`);
    }
    ctx0.server.close();
  } finally {
    if (keep) console.log(`\nworking folder kept: ${work}`); else rmSync(work, { recursive: true, force: true });
  }
  if (measured.length) console.log(`\ncolour, prop set against WebAssembly on without a policy:\n${measured.map((n) => '  ' + n).join('\n')}`);
  if (notes.length) console.log(`\nnotes:\n${notes.map((n) => '  ' + n).join('\n')}`);
  if (failures.length) { console.log(`\n${failures.length} failure(s):\n${failures.map((f) => '  - ' + f).join('\n')}`); process.exit(1); }
  console.log('\nall checks passed');
}
await main();

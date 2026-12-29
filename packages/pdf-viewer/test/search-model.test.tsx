// The search through the ref and the built-in box against a reference model (jsdom). pdf.js is replaced by fake
// documents built from the same seeded layouts as the Chromium and Node checks (scripts/search-test-documents.mjs);
// each page's text is held until the sequence releases it, so the order of events and page reads is chosen by the
// sequence, not by timing. After every event: getSearchState(), the onSearchChange calls, the box (status, buttons,
// text), the hidden live region, the current highlight, and the focus of a host button that called the ref.
//
//   SEARCH_SEQUENCES=<n> SEARCH_SEED=<seed> npx vitest run test/search-model.test.tsx
import { act, createRef } from 'react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createRoot } from 'react-dom/client';
import { PdfViewer, type PdfViewerHandle, type PdfViewerProps, type SearchState, type ToolbarItem } from '../src/index';
import { SEARCH_QUERY_MAX } from '../src/PdfViewer';
import { defaultViewerLabels as L } from '../src/labels';
import {
  expectedHits, PAGE_H, PAGE_W, RANDOM_WORDS, rng, SEARCH_VOCABULARY, searchLayout, type SearchLayout,
} from '../../../scripts/search-test-documents.mjs';

// ---- fake documents ---------------------------------------------------------------------------------------------
interface FakeDoc { layout: SearchLayout; unreadable: Set<number> }
const DOCS: Record<number, FakeDoc> = {
  1: { layout: searchLayout(3, 11), unreadable: new Set() },
  2: { layout: searchLayout(50, 12), unreadable: new Set() },
  3: { layout: searchLayout(3, 13), unreadable: new Set([1]) }, // page 2's text cannot be read
};
const NOT_A_PDF = 9;

/** Held text requests of the open load: page index -> settle functions. */
type Held = Map<number, Array<() => void>>;
const loads: { id: number; held: Held; dead: boolean }[] = [];
let textRequests = 0;
const currentLoad = () => loads[loads.length - 1];

function fakePdf(docId: number) {
  const d = DOCS[docId];
  const load = { id: docId, held: new Map() as Held, dead: false };
  loads.push(load);
  if (loads.length > 8) loads.shift(); // only the open load is released by the tests; keep memory flat over long runs
  const pages = new Map<number, unknown>();
  const page = (n: number) => {
    const items = d.layout.pages[n - 1].items.map((it) => ({
      str: it.str, dir: 'ltr', transform: [it.size, 0, 0, it.size, it.x, it.y], width: it.str.length * it.size * 0.5,
      height: it.size, fontName: 'F', hasEOL: true,
    }));
    const vp = (scale: number) => ({
      width: PAGE_W * scale, height: PAGE_H * scale, scale, rotation: 0, transform: [scale, 0, 0, -scale, 0, PAGE_H * scale],
      rawDims: { pageWidth: PAGE_W, pageHeight: PAGE_H },
      convertToViewportPoint: (x: number, y: number) => [x * scale, (PAGE_H - y) * scale],
    });
    return {
      pageNumber: n, view: [0, 0, PAGE_W, PAGE_H], rotate: 0,
      getViewport: ({ scale }: { scale: number }) => vp(scale),
      getTextContent: () => {
        textRequests++;
        return new Promise((resolve, reject) => {
          if (load.dead) { reject(new Error('Worker was destroyed')); return; }
          const list = load.held.get(n - 1) ?? [];
          list.push(() => (load.dead ? reject(new Error('Worker was destroyed'))
            : d.unreadable.has(n - 1) ? reject(new Error('Bad content stream')) : resolve({ items, styles: {} })));
          load.held.set(n - 1, list);
        });
      },
      render: () => ({ promise: Promise.resolve(), cancel: () => {} }),
      getAnnotations: async () => [],
      cleanup: () => {},
    };
  };
  return {
    numPages: d.layout.pages.length,
    loadingTask: {
      destroy: async () => {
        load.dead = true;
        for (const list of load.held.values()) for (const f of list) f();
        load.held.clear();
      },
    },
    getMetadata: async () => ({ info: {} }),
    getOutline: async () => null,
    getDestination: async () => null,
    getPageIndex: async () => 0,
    getPage: async (n: number) => { if (!pages.has(n)) pages.set(n, page(n)); return pages.get(n); },
  };
}

vi.mock('pdfjs-dist', async (importOriginal) => {
  const actual = await importOriginal<typeof import('pdfjs-dist')>();
  class TextLayer { textDivs: HTMLElement[] = []; render() { return Promise.resolve(); } cancel() {} }
  return {
    ...actual,
    TextLayer,
    // a plain function (a vi.fn would keep every document it returned)
    getDocument: (arg: { data: Uint8Array }) => {
      const id = arg.data[0];
      const promise = id === NOT_A_PDF
        ? Promise.reject(Object.assign(new Error('Invalid PDF structure.'), { name: 'InvalidPDFException' }))
        : Promise.resolve(fakePdf(id));
      promise.catch(() => {});
      return { promise, destroy: async () => {}, onPassword: null };
    },
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
class NoObserver { observe() {} unobserve() {} disconnect() {} }
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = NoObserver;
(globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = NoObserver;
HTMLCanvasElement.prototype.getContext = (() => null) as never;
Element.prototype.scrollIntoView = function scrollIntoView() {}; // jsdom has none (the thumbnails list uses it)

const fileOf = (id: number) => new Uint8Array([id, 37, 80, 68, 70]);
// after the microtasks of an event (a search through cached pages runs on them alone); setImmediate has no 1 ms floor
const tick = () => act(async () => { await new Promise((r) => setImmediate(r)); });

// ---- the viewer under test ----------------------------------------------------------------------------------------
type Toolbar = 'all' | 'nobox' | 'off';
const TOOLBARS: Record<Toolbar, PdfViewerProps['toolbar']> = { all: true, nobox: ['pages', 'zoom'] as ToolbarItem[], off: false };

async function mount(toolbar: Toolbar, docId: number | null) {
  const host = document.createElement('div');
  const button = document.createElement('button');
  button.textContent = 'host';
  document.body.append(button, host);
  const ref = createRef<PdfViewerHandle>();
  const root = createRoot(host);
  const reports: SearchState[] = [];
  let settledLoads = 0;
  const render = async (id: number | null) => {
    const before = settledLoads;
    await act(async () => {
      root.render(
        <PdfViewer ref={ref} file={id === null ? null : fileOf(id)} assets="https://cdn.example/v/" toolbar={TOOLBARS[toolbar]}
          onSearchChange={(s) => reports.push(s)} onDocumentLoad={() => { settledLoads++; }} onError={() => { settledLoads++; }} />,
      );
    });
    if (id !== null) for (let k = 0; k < 50 && settledLoads === before; k++) await tick();
    await tick();
  };
  await render(docId);
  return {
    host, button, ref, reports, render,
    unmount: async () => { await act(async () => root.unmount()); host.remove(); button.remove(); },
  };
}
type Viewer = Awaited<ReturnType<typeof mount>>;

// ---- the reference model (written from the table of the search; imports nothing from the viewer) ---------------
type MState =
  | { kind: 'idle' }
  | { kind: 'running'; query: string; start: number; run: number; pos: number }
  | { kind: 'done'; query: string; pages: number[]; index: number };
interface Model {
  doc: number | null; // the open document (a fake id), null without one
  s: MState;
  draft: string;
  cached: Set<number>; // pages whose text the viewer keeps (this load)
  pending: Set<number>; // pages with a held text request from a search (this load)
  reports: SearchState[];
  promises: Map<number, number | 'pending'>; // run -> the count it must resolve with
  run: number;
}
const publicOf = (s: MState): SearchState => (s.kind === 'idle' ? { query: '', count: 0, index: -1, searching: false }
  : s.kind === 'running' ? { query: s.query, count: 0, index: -1, searching: true }
    : { query: s.query, count: s.pages.length, index: s.index, searching: false });
const same = (a: SearchState, b: SearchState) => a.query === b.query && a.count === b.count && a.index === b.index && a.searching === b.searching;

function newModel(doc: number | null): Model {
  return { doc, s: { kind: 'idle' }, draft: '', cached: new Set(), pending: new Set(), reports: [], promises: new Map(), run: 0 };
}
function set(m: Model, s: MState) {
  if (!same(publicOf(s), publicOf(m.s))) m.reports.push(publicOf(s));
  m.s = s;
}
function supersede(m: Model) {
  if (m.s.kind === 'running') m.promises.set(m.s.run, 0);
}
/** Let a running search read every page it can (cached ones at once); finish it at the end. */
function advance(m: Model) {
  const s = m.s;
  if (s.kind !== 'running' || m.doc === null) return;
  const d = DOCS[m.doc];
  const n = d.layout.pages.length;
  while (s.pos < n && m.cached.has(s.pos)) s.pos++;
  if (s.pos < n) { m.pending.add(s.pos); return; }
  const pages = expectedHits(d.layout, s.query).map((h) => h.page).filter((p) => !d.unreadable.has(p));
  const first = pages.length ? Math.max(0, pages.findIndex((p) => p >= s.start)) : -1;
  m.promises.set(s.run, pages.length);
  set(m, { kind: 'done', query: s.query, pages, index: first });
}
/** search(q): returns the run whose promise it is. */
function mSearch(m: Model, q: string, currentPage: number): number {
  const run = ++m.run;
  supersede(m);
  m.draft = q;
  if (m.doc === null || !q.trim()) { set(m, { kind: 'idle' }); m.promises.set(run, 0); return run; }
  if (q.length > 1000) { set(m, { kind: 'done', query: q, pages: [], index: -1 }); m.promises.set(run, 0); return run; }
  m.promises.set(run, 'pending');
  set(m, { kind: 'running', query: q, start: currentPage, run, pos: 0 });
  advance(m);
  return run;
}
function mStep(m: Model, d: 1 | -1): number {
  const s = m.s;
  if (s.kind !== 'done' || !s.pages.length) return -1;
  const n = s.pages.length, next = (s.index + d + n) % n;
  if (next !== s.index) set(m, { ...s, index: next });
  return next;
}
function mClear(m: Model) { supersede(m); m.draft = ''; set(m, { kind: 'idle' }); }
function mEdit(m: Model, text: string) { m.draft = text; if (m.s.kind !== 'idle') { supersede(m); set(m, { kind: 'idle' }); } }
/** The text of page `p` released (or every page). */
function mRelease(m: Model, p: number) {
  if (m.doc === null || !m.pending.has(p)) return;
  m.pending.delete(p);
  const s = m.s;
  const unreadable = DOCS[m.doc].unreadable.has(p);
  if (!unreadable) m.cached.add(p);
  if (s.kind === 'running' && s.pos === p) { s.pos++; advance(m); }
}
function mDocument(m: Model, doc: number | null) {
  supersede(m);
  set(m, { kind: 'idle' });
  m.doc = doc !== null && doc !== NOT_A_PDF ? doc : null;
  m.cached = new Set();
  m.pending = new Set();
}
function mStatus(s: MState): string {
  return s.kind === 'running' ? L.searching : s.kind === 'done' ? (s.pages.length ? L.searchStatus(s.index + 1, s.pages.length) : L.noMatches) : '';
}

// ---- the checks after every event (S1, S4, S5) ------------------------------------------------------------------
function check(v: Viewer, m: Model, toolbar: Toolbar, where: string): string[] {
  const bad: string[] = [];
  const want = publicOf(m.s);
  const got = v.ref.current!.getSearchState();
  if (!same(got, want)) bad.push(`getSearchState ${JSON.stringify(got)}, model ${JSON.stringify(want)}`);
  if (JSON.stringify(v.reports) !== JSON.stringify(m.reports)) {
    bad.push(`onSearchChange calls ${JSON.stringify(v.reports.slice(-4))} (${v.reports.length}), model ${JSON.stringify(m.reports.slice(-4))} (${m.reports.length})`);
  }
  const regions = v.host.querySelectorAll('[aria-live]');
  const searchRegions = Array.from(regions).filter((r) => r.matches('.ui-search-status, .ui-live-hidden'));
  if (m.doc !== null && searchRegions.length !== 1) bad.push(`${searchRegions.length} search live regions`);
  const status = searchRegions[0]?.textContent ?? '';
  if (m.doc !== null && status !== mStatus(m.s)) bad.push(`status "${status}", model "${mStatus(m.s)}"`);
  if (toolbar === 'all') {
    const input = v.host.querySelector<HTMLInputElement>('.ui-search input')!;
    const [prev, next] = Array.from(v.host.querySelectorAll<HTMLButtonElement>('.ui-search > button'));
    const count = want.count;
    if (prev.disabled !== !count || next.disabled !== !count) bad.push(`buttons disabled ${prev.disabled}/${next.disabled} with count ${count}`);
    if (want.query && input.value !== want.query) bad.push(`box shows "${input.value.slice(0, 20)}", query "${want.query.slice(0, 20)}"`);
    if (input.value !== m.draft) bad.push(`box text "${input.value.slice(0, 20)}", model "${m.draft.slice(0, 20)}"`);
  } else if (v.host.querySelector('.ui-search')) bad.push('a search box without "search" in the toolbar');
  const on = Array.from(v.host.querySelectorAll('.search-hit.on'));
  const s = m.s;
  const hitPage = s.kind === 'done' && s.index >= 0 ? s.pages[s.index] : -1;
  if (on.length > 1 && new Set(on.map((e) => e.closest('.page'))).size > 1) bad.push('current highlights on more than one page');
  for (const e of on) if (Number(e.closest('.page')!.getAttribute('data-page-number')) - 1 !== hitPage) bad.push(`current highlight on page ${e.closest('.page')!.getAttribute('data-page-number')}, hit on ${hitPage + 1}`);
  return bad.map((b) => `${where}: ${b}`);
}

// ---- sequences --------------------------------------------------------------------------------------------------
const VOCAB = [...Object.values(SEARCH_VOCABULARY), ...RANDOM_WORDS, 'jigsaw', 'zigzag'];
type Outcome = { run: number; value: number | 'pending' | 'rejected' };

async function sequence(seed: number): Promise<string[]> {
  const r = rng(seed);
  const pick = <T,>(a: readonly T[]): T => a[Math.floor(r() * a.length)];
  const toolbar = pick(['all', 'all', 'nobox', 'off'] as const);
  const startDoc = pick([1, 1, 2, 3]);
  const v = await mount(toolbar, startDoc);
  const m = newModel(startDoc);
  const outcomes: Outcome[] = [];
  const problems: string[] = [];
  const box = () => v.host.querySelector<HTMLInputElement>('.ui-search input');
  const btn = (i: number) => v.host.querySelectorAll<HTMLButtonElement>('.ui-search > button')[i];
  const viaRef = async (label: string, fn: (h: PdfViewerHandle) => void) => {
    v.button.focus();
    const x = window.scrollX, y = window.scrollY;
    await act(async () => { fn(v.ref.current!); });
    await tick();
    if (document.activeElement !== v.button) problems.push(`${label}: focus moved to ${document.activeElement?.tagName}.${(document.activeElement as HTMLElement | null)?.className}`);
    if (window.scrollX !== x || window.scrollY !== y) problems.push(`${label}: the host page scrolled`);
  };
  const n = 1 + Math.floor(r() * 40);
  const log: string[] = [];
  for (let e = 0; e < n && problems.length === 0; e++) {
    const k = r();
    const hasBox = toolbar === 'all' && m.doc !== null;
    const page = v.ref.current!.getCurrentPage() - 1;
    let label = '';
    if (k < 0.2) {
      const q = pick(VOCAB);
      label = `search(${JSON.stringify(q.slice(0, 12))}${q.length > 12 ? `…${q.length}` : ''})`;
      const run = mSearch(m, q, page);
      const o: Outcome = { run, value: 'pending' };
      outcomes.push(o);
      await viaRef(label, (h) => { h.search(q).then((x) => { o.value = x; }, () => { o.value = 'rejected'; }); });
    } else if (k < 0.3) {
      const d = r() < 0.5 ? 1 : -1;
      label = d > 0 ? 'searchNext()' : 'searchPrevious()';
      const want = mStep(m, d);
      let got = NaN;
      await viaRef(label, (h) => { got = d > 0 ? h.searchNext() : h.searchPrevious(); });
      if (got !== want) problems.push(`${label} returned ${got}, model ${want}`);
    } else if (k < 0.34) {
      label = 'clearSearch()'; mClear(m); await viaRef(label, (h) => h.clearSearch());
    } else if (k < 0.46) {
      const pages = [...m.pending];
      const p = pages.length && r() < 0.85 ? pick(pages) : Math.floor(r() * (m.doc ? DOCS[m.doc].layout.pages.length : 1));
      label = `release page ${p + 1}`;
      mRelease(m, p);
      await act(async () => { const l = currentLoad(); const list = l?.held.get(p) ?? []; l?.held.delete(p); for (const f of list) f(); });
      await tick();
    } else if (k < 0.52) {
      label = 'settle';
      await settle(v, m);
    } else if (k < 0.6 && hasBox) {
      let t = r() < 0.5 ? pick(VOCAB) : (box()!.value + pick(['j', 'x', ' ', 'q'])).slice(-20);
      if (t === box()!.value) t += 'x'; // typing changes the text
      label = `type ${JSON.stringify(t.slice(0, 12))}`;
      mEdit(m, t);
      await act(async () => { setInput(box()!, t); });
      await tick();
    } else if (k < 0.68 && hasBox) {
      const shift = r() < 0.3;
      label = shift ? 'Shift+Enter' : 'Enter';
      const s = m.s;
      if (m.draft.trim() && s.kind !== 'running') {
        if (s.kind === 'done' && s.query === m.draft && s.pages.length) mStep(m, shift ? -1 : 1);
        else mSearch(m, m.draft, page); // the box's own search: its state is checked, it has no promise for the host
      }
      await act(async () => { box()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: shift, bubbles: true })); });
      await tick();
    } else if (k < 0.74 && hasBox) {
      const which = Math.floor(r() * 3); // previous, next, clear
      label = ['previous button', 'next button', 'clear button'][which];
      const enabled = which === 2 ? m.draft !== '' : publicOf(m.s).count > 0;
      if (enabled) { if (which === 2) mClear(m); else mStep(m, which === 0 ? -1 : 1); }
      await act(async () => { btn(which).click(); });
      await tick();
    } else if (k < 0.77 && hasBox) {
      label = 'Escape';
      mClear(m);
      await act(async () => { box()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
      await tick();
    } else if (k < 0.85) {
      const p = 1 + Math.floor(r() * (m.doc ? DOCS[m.doc].layout.pages.length : 1));
      label = `goToPage(${p})`;
      await viaRef(label, (h) => h.goToPage(p));
    } else if (k < 0.9) {
      label = "search('')";
      outcomes.push({ run: mSearch(m, '', page), value: 'pending' });
      const o = outcomes[outcomes.length - 1];
      await viaRef(label, (h) => { h.search('').then((x) => { o.value = x; }, () => { o.value = 'rejected'; }); });
    } else if (k < 0.96) {
      const d = pick([1, 2, 3, null, NOT_A_PDF]);
      label = `document ${d}`;
      mDocument(m, d);
      await v.render(d);
      // the box keeps its text across a new document
    } else {
      label = 'settle';
      await settle(v, m);
    }
    log.push(label);
    problems.push(...check(v, m, toolbar, `event ${e + 1} (${label})`));
  }
  if (!problems.length) {
    await settle(v, m);
    problems.push(...check(v, m, toolbar, 'after settling'));
    // every promise the host got has resolved, with the model's count
    for (const o of outcomes) {
      const want = m.promises.get(o.run);
      if (o.value !== want) problems.push(`search run ${o.run}: ${o.value}, model ${want}`);
    }
  }
  await v.unmount();
  return problems.length ? [`seed ${seed}, toolbar ${toolbar}, start document ${startDoc}: ${log.join(', ')}`, ...problems.slice(0, 6)] : [];
}

/** Release every held text request of the open document until the search (if any) has read every page. */
async function settle(v: Viewer, m: Model) {
  for (let k = 0; k < 200; k++) {
    const l = currentLoad();
    if (!l || l.dead || !l.held.size) break;
    const pages = [...l.held.keys()];
    for (const p of pages) mRelease(m, p);
    await act(async () => { for (const p of pages) { const list = l.held.get(p) ?? []; l.held.delete(p); for (const f of list) f(); } });
    await tick();
  }
  void v;
}

function setInput(el: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

const COUNT = Number(process.env.SEARCH_SEQUENCES ?? 1500);
const SEED = Number(process.env.SEARCH_SEED ?? 20261228);

test(`${COUNT} random sequences agree with the reference model (seed ${SEED})`, async () => {
  const failures: string[][] = [];
  for (let i = 0; i < COUNT && failures.length < 3; i++) {
    const f = await sequence(SEED + i);
    if (f.length) failures.push(f);
  }
  expect(failures.flat().join('\n')).toBe('');
}, 1_800_000);

// ---- single cases ------------------------------------------------------------------------------------------------
test('a query over the cap reads no page and settles at once; one at the cap is searched', async () => {
  const v = await mount('all', 1);
  await act(async () => { v.ref.current!.goToPage(1); });
  await tick();
  const before = textRequests;
  let resolved: number | null = null;
  const t0 = performance.now();
  await act(async () => { void v.ref.current!.search('q'.repeat(SEARCH_QUERY_MAX + 1)).then((x) => { resolved = x; }); });
  expect(resolved).toBe(0);
  expect(performance.now() - t0).toBeLessThan(50);
  expect(textRequests).toBe(before);
  expect(v.ref.current!.getSearchState()).toEqual({ query: 'q'.repeat(SEARCH_QUERY_MAX + 1), count: 0, index: -1, searching: false });
  expect(v.host.querySelector('.ui-search-status')!.textContent).toBe(L.noMatches);
  await act(async () => { void v.ref.current!.search('q'.repeat(SEARCH_QUERY_MAX)); });
  expect(v.ref.current!.getSearchState().searching).toBe(true);
  await v.unmount();
});

test('a search stopped by a new document resolves 0 and leaves nothing running', async () => {
  const v = await mount('all', 2);
  let resolved: number | null = null;
  await act(async () => { void v.ref.current!.search('jinx').then((x) => { resolved = x; }); });
  expect(v.ref.current!.getSearchState().searching).toBe(true);
  await v.render(1);
  await tick();
  expect(resolved).toBe(0);
  expect(v.ref.current!.getSearchState()).toEqual({ query: '', count: 0, index: -1, searching: false });
  expect(v.host.querySelector<HTMLInputElement>('.ui-search input')!.value).toBe('jinx'); // the box keeps its text
  expect(v.host.querySelector('.ui-search-status')!.textContent).toBe('');
  await v.unmount();
});

test('a page whose text cannot be read has no hit; the search goes on', async () => {
  const v = await mount('off', 3);
  let resolved: number | null = null;
  await act(async () => { void v.ref.current!.search('jinx').then((x) => { resolved = x; }); });
  const m = newModel(3);
  mSearch(m, 'jinx', 0);
  await settle(v, m);
  expect(resolved).toBe(expectedHits(DOCS[3].layout, 'jinx').filter((h) => h.page !== 1).length);
  expect(v.ref.current!.getSearchState().count).toBe(resolved);
  await v.unmount();
});

test('a query that is not a string: 0 without a document, a rejection with one (as before)', async () => {
  const v = await mount('all', null);
  await expect(v.ref.current!.search(42 as unknown as string)).resolves.toBe(0);
  await v.render(1);
  await expect(act(async () => v.ref.current!.search(42 as unknown as string))).rejects.toThrow(TypeError);
  await v.unmount();
});

test('Ctrl+F: prevented and the box focused with the box; left to the host and the browser without it', async () => {
  for (const toolbar of ['all', 'nobox', 'off'] as const) {
    const v = await mount(toolbar, 1);
    let seen: KeyboardEvent | null = null;
    const listener = (e: Event) => { seen = e as KeyboardEvent; };
    document.addEventListener('keydown', listener);
    const scroll = v.host.querySelector<HTMLElement>('.ui-viewer-scroll')!;
    scroll.focus();
    const ev = new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true, cancelable: true });
    await act(async () => { scroll.dispatchEvent(ev); });
    document.removeEventListener('keydown', listener);
    expect(seen).toBe(ev);
    if (toolbar === 'all') {
      expect(ev.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(v.host.querySelector('.ui-search input'));
    } else {
      expect(ev.defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(scroll);
    }
    await v.unmount();
  }
});

test('zoom state without a document and through setZoom: reported once per change, never without one', async () => {
  const calls: [unknown, number][] = [];
  const host = document.createElement('div');
  document.body.append(host);
  const ref = createRef<PdfViewerHandle>();
  const root = createRoot(host);
  await act(async () => { root.render(<PdfViewer ref={ref} assets="https://cdn.example/v/" onZoomChange={(z, s) => calls.push([z, s])} />); });
  expect(ref.current!.getZoom()).toEqual({ zoom: 'fit-width', scale: 1 });
  expect(calls).toEqual([]);
  await act(async () => { ref.current!.setZoom(2); });
  await act(async () => { ref.current!.setZoom(2); });
  expect(calls).toEqual([[2, 2]]);
  expect(ref.current!.getZoom()).toEqual({ zoom: 2, scale: 2 });
  await act(async () => { ref.current!.setZoom(9); });
  expect(calls).toEqual([[2, 2], [4, 4]]);
  await act(async () => root.unmount());
  host.remove();
});

// ---- the docs -------------------------------------------------------------------------------------------------------
test('the README example is test/examples/own-search.tsx, word for word (the typecheck compiles that file)', () => {
  const md = readFileSync(path.join(__dirname, '../README.md'), 'utf8');
  const file = readFileSync(path.join(__dirname, 'examples/own-search.tsx'), 'utf8');
  const block = /<!-- example: packages\/pdf-viewer\/test\/examples\/own-search\.tsx -->\n```tsx\n([\s\S]*?)```/.exec(md);
  expect(block?.[1]).toBe(file);
});

test('the query cap in the docs is the one in the code', () => {
  const cap = SEARCH_QUERY_MAX.toLocaleString('en-US');
  for (const f of ['../README.md', '../../../docs/viewer.md']) {
    const md = readFileSync(path.join(__dirname, f), 'utf8');
    const said = [...md.matchAll(/([\d,]+) characters/g)].map((x) => x[1]);
    expect(said.length).toBeGreaterThan(0);
    for (const n of said) expect(n).toBe(cap);
  }
});

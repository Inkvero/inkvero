// The sidebar through the ref, the controlled prop and the built-in button and tabs, against a reference model
// (jsdom). pdf.js is replaced by fake documents; a search's page texts are held until the sequence releases them, so
// that a sidebar change can be made while a search runs. A host component holds the sidebarState prop in its own
// React state and answers each ask by a policy (accept, ignore, accept all but comments, or accept later).
// After every event: getSidebar(), every onSidebarChange call (with getSidebar() read inside it), the button, the
// sidebar, its tabs and pane, and where the focus is. Inside a batch: getSidebar() and the number of calls after
// each call.
//
//   SIDEBAR_SEQUENCES=<n> SIDEBAR_SEED=<seed> npx vitest run test/sidebar-model.test.tsx
import { act, createRef, StrictMode, useEffect, useLayoutEffect, useMemo, useState, type RefObject } from 'react';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createRoot } from 'react-dom/client';
import { PdfViewer, type PdfViewerHandle, type PdfViewerProps, type SidebarState, type ToolbarItem } from '../src/index';
import { defaultViewerLabels as L } from '../src/labels';
import { rng } from '../../../scripts/search-test-documents.mjs';

// ---- fake documents: the first byte of the file is the page count; 9 is not a PDF ------------------------------
const NOT_A_PDF = 9;
const held: Array<() => void> = []; // page texts asked by a search, released by an event
function fakePdf(pageCount: number) {
  const page = (n: number) => ({
    pageNumber: n, view: [0, 0, 600, 800], rotate: 0,
    getViewport: ({ scale }: { scale: number }) => ({
      width: 600 * scale, height: 800 * scale, scale, rotation: 0, transform: [scale, 0, 0, -scale, 0, 800 * scale],
      rawDims: { pageWidth: 600, pageHeight: 800 }, convertToViewportPoint: (x: number, y: number) => [x * scale, (800 - y) * scale],
    }),
    getTextContent: () => new Promise((resolve) => { held.push(() => resolve({ items: [{ str: 'quince', dir: 'ltr', transform: [12, 0, 0, 12, 50, 700], width: 36, height: 12, fontName: 'F', hasEOL: true }], styles: {} })); }),
    render: () => ({ promise: Promise.resolve(), cancel: () => {} }),
    getAnnotations: async () => [],
    cleanup: () => {},
  });
  return {
    numPages: pageCount,
    loadingTask: { destroy: async () => {} },
    getMetadata: async () => ({ info: {} }),
    getOutline: async () => null,
    getDestination: async () => null,
    getPageIndex: async () => 0,
    getPage: async (n: number) => page(n),
  };
}

vi.mock('pdfjs-dist', async (importOriginal) => {
  const actual = await importOriginal<typeof import('pdfjs-dist')>();
  class TextLayer { textDivs: HTMLElement[] = []; render() { return Promise.resolve(); } cancel() {} }
  return {
    ...actual,
    TextLayer,
    getDocument: (arg: { data: Uint8Array }) => {
      const n = arg.data[0];
      const promise = n === NOT_A_PDF
        ? Promise.reject(Object.assign(new Error('Invalid PDF structure.'), { name: 'InvalidPDFException' }))
        : Promise.resolve(fakePdf(n));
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
// jsdom has no layout: a scrollIntoView anywhere in the sidebar is counted (the viewer must call none)
let scrollIntoViewCalls = 0;
Element.prototype.scrollIntoView = function scrollIntoView() { scrollIntoViewCalls++; };

const fileOf = (n: number | null) => (n === null ? null : new Uint8Array([n, 37, 80, 68, 70]));
const tick = () => act(async () => { await new Promise((r) => setImmediate(r)); });

// ---- the reference model (written from the plan's table; imports nothing from the viewer) -----------------------
type View = 'thumbnails' | 'bookmarks' | 'comments';
interface S { open: boolean; view: string }
const VIEWS: View[] = ['thumbnails', 'bookmarks', 'comments'];
const ABSENT = Symbol('absent'); // a prop left out
const NONE = Symbol('none');
type Policy = 'accept' | 'ignore' | 'partial' | 'late';
type Focus = 'host' | 'pane' | 'scroller' | 'body' | 'other' | `tab:${View}`;
const norm = (x: unknown): S => {
  const o = x as { open?: unknown; view?: unknown } | null;
  return { open: o?.open === true, view: VIEWS.includes(o?.view as View) ? (o!.view as View) : 'thumbnails' };
};
const eq = (a: S, b: S) => a.open === b.open && a.view === b.view;
const startOf = (sidebar: unknown): S => ({ open: sidebar !== false, view: typeof sidebar === 'string' ? sidebar : 'thumbnails' });
const controlled = (host: unknown) => host !== ABSENT && host !== undefined;

interface Model {
  host: unknown; // the host's sidebarState (ABSENT or undefined: uncontrolled)
  ctl: boolean; // the mode as last drawn
  drawn: S; // what is drawn: the state (uncontrolled) or the prop, normalised (controlled)
  state: S; // uncontrolled: the state now (ahead of drawn inside a batch); else drawn
  chain: S | null; // controlled: the state the next ask of this task is computed against (C4)
  pending: S[]; // uncontrolled changes not called yet (called after the render)
  calls: S[];
  gets: S[]; // getSidebar() inside each call
  doc: boolean;
  policy: Policy;
  late: unknown[];
  hook: unknown; // a setSidebar value to call from inside the next call (re-entrant), or NONE
  askMode: boolean; // the host applies its policy to the calls of this event (the viewer was controlled at its start)
  focus: Focus;
}
type Target = (cur: S) => S | null;
const setTarget = (v: unknown): Target => (cur) => (v === true || v === false ? { open: v, view: cur.view }
  : VIEWS.includes(v as View) ? { open: true, view: v as View } : null);
const buttonTarget: Target = (cur) => ({ open: !cur.open, view: cur.view });

function mPolicy(m: Model, t: S) {
  if (!m.askMode) return;
  if (m.policy === 'accept' || (m.policy === 'partial' && t.view !== 'comments')) m.host = t;
  else if (m.policy === 'late') m.late.push(t);
}
/** A setSidebar, a click on the button or on a tab. */
function mChange(m: Model, f: Target) {
  if (!m.ctl) {
    const t = f(m.state);
    if (!t || eq(t, m.state)) return;
    m.state = t;
    m.pending.push(t);
    return;
  }
  const cur = m.chain ?? m.drawn;
  const t = f(cur);
  if (!t || eq(t, cur)) return;
  m.chain = t;
  m.calls.push(t);
  m.gets.push(m.drawn);
  mPolicy(m, t);
  mHook(m);
}
function mHook(m: Model) {
  if (m.hook === NONE) return;
  const y = m.hook;
  m.hook = NONE;
  mChange(m, setTarget(y));
}
/** The end of a task: the render, then the uncontrolled calls (and any render a call causes). */
function mRender(m: Model) {
  const before = m.drawn, wasCtl = m.ctl;
  m.ctl = controlled(m.host);
  m.drawn = m.ctl ? norm(m.host) : wasCtl ? m.drawn : m.state;
  m.state = m.drawn;
  m.chain = null;
  if (m.focus === 'pane' || m.focus.startsWith('tab:')) {
    if (!(m.drawn.open && m.doc)) m.focus = m.doc ? 'scroller' : 'body';
    else if (m.focus === 'pane' && m.drawn.view !== before.view) m.focus = `tab:${m.drawn.view as View}`;
  }
  if (!m.pending.length) return;
  const list = m.pending;
  m.pending = [];
  for (const s of list) { m.calls.push(s); m.gets.push(m.state); mPolicy(m, s); mHook(m); }
  if (m.pending.length || controlled(m.host) !== m.ctl || (m.ctl && !eq(norm(m.host), m.drawn))) mRender(m);
}

// ---- the host -------------------------------------------------------------------------------------------------
type Toolbar = 'all' | 'nobutton' | 'off';
const TOOLBARS: Record<Toolbar, PdfViewerProps['toolbar']> = { all: true, nobutton: ['pages', 'zoom', 'search'] as ToolbarItem[], off: false };
interface HostSetters {
  st: (x: unknown) => void; file: (f: { n: number | null }) => void; toolbar: (t: Toolbar) => void; sidebar: (x: unknown) => void;
  effect: (v: { v: unknown }) => void;
}
interface Rec {
  calls: SidebarState[]; gets: SidebarState[]; frozen: boolean; askMode: boolean; policy: Policy; late: unknown[];
  hook: unknown; loads: number;
}
// The host of the sequence running now (one at a time): its record, the viewer's ref and the host's setters.
const live: { rec: Rec; view: RefObject<PdfViewerHandle | null>; set: HostSetters | null } = { rec: null!, view: createRef(), set: null };
function Host({ init }: { init: { st: unknown; file: number | null; toolbar: Toolbar; sidebar: unknown } }) {
  const { view } = live;
  const [st, setSt] = useState<unknown>(init.st);
  const [file, setFile] = useState({ n: init.file }); // a new object for every document given, the same number included
  const [toolbar, setToolbar] = useState(init.toolbar);
  const [sidebar, setSidebarProp] = useState<unknown>(init.sidebar);
  const [effect, setEffect] = useState<{ v: unknown } | null>(null);
  useLayoutEffect(() => { live.set = { st: setSt, file: setFile, toolbar: setToolbar, sidebar: setSidebarProp, effect: setEffect }; }, []);
  useEffect(() => { if (effect) view.current!.setSidebar(effect.v as never); }, [effect, view]);
  const onCall = (s: SidebarState) => {
    const rec = live.rec;
    rec.calls.push(s);
    rec.gets.push(view.current ? view.current.getSidebar() : Object.freeze({ open: false, view: 'no ref' }) as unknown as SidebarState);
    if (!Object.isFrozen(s)) rec.frozen = false;
    if (rec.askMode) {
      if (rec.policy === 'accept' || (rec.policy === 'partial' && s.view !== 'comments')) setSt(s);
      else if (rec.policy === 'late') rec.late.push(s);
    }
    if (rec.hook !== NONE) { const y = rec.hook; rec.hook = NONE; view.current!.setSidebar(y as never); }
  };
  const bytes = useMemo(() => fileOf(file.n), [file]);
  const props: PdfViewerProps = {
    file: bytes, assets: 'https://cdn.example/v/', toolbar: TOOLBARS[toolbar], onSidebarChange: onCall,
    onDocumentLoad: () => { live.rec.loads++; }, onError: () => { live.rec.loads++; },
  };
  if (st !== ABSENT) props.sidebarState = st as SidebarState;
  if (sidebar !== ABSENT) props.sidebar = sidebar as PdfViewerProps['sidebar'];
  return <PdfViewer ref={view} {...props} />;
}

async function mount(init: { st: unknown; file: number | null; toolbar: Toolbar; sidebar: unknown }, strict: boolean, policy: Policy) {
  const el = document.createElement('div');
  const button = document.createElement('button');
  button.textContent = 'host';
  document.body.append(button, el);
  const view = createRef<PdfViewerHandle>();
  const rec: Rec = { calls: [], gets: [], frozen: true, askMode: false, policy, late: [], hook: NONE, loads: 0 };
  Object.assign(live, { rec, view, set: null });
  const root = createRoot(el);
  const tree = <Host init={init} />;
  await act(async () => { root.render(strict ? <StrictMode>{tree}</StrictMode> : tree); });
  return {
    el, button, view, rec, set: () => live.set!,
    /** Wait for the open document (or its failure) once a file was given. */
    loaded: async (before: number) => { for (let k = 0; k < 50 && rec.loads === before; k++) await tick(); await tick(); },
    unmount: async () => { await act(async () => root.unmount()); el.remove(); button.remove(); },
  };
}
type Viewer = Awaited<ReturnType<typeof mount>>;

// ---- the checks (T1, T2, T3, the focus part of T4) --------------------------------------------------------------
const show = (s: S | SidebarState) => `${s.open ? 'open' : 'closed'}/${s.view}`;
function check(v: Viewer, m: Model, toolbar: Toolbar, where: string): string[] {
  const bad: string[] = [];
  const got = v.view.current!.getSidebar();
  if (!eq(got, m.state) || Object.keys(got).length !== 2) bad.push(`getSidebar ${JSON.stringify(got)}, model ${show(m.state)}`);
  if (!Object.isFrozen(got)) bad.push('getSidebar() returned a state that is not frozen');
  if (!v.rec.frozen) bad.push('a call with a state that is not frozen');
  const calls = v.rec.calls.map(show).join(' '), want = m.calls.map(show).join(' ');
  if (calls !== want) bad.push(`onSidebarChange calls [${calls}], model [${want}]`);
  const gets = v.rec.gets.map(show).join(' '), wantGets = m.gets.map(show).join(' ');
  if (gets !== wantGets) bad.push(`getSidebar() inside the calls [${gets}], model [${wantGets}]`);
  // the button
  const button = v.el.querySelector<HTMLButtonElement>(`.ui-topbar button[aria-label="${L.sidebar}"]`);
  if (toolbar === 'all') {
    if (!button) bad.push('no sidebar button');
    else {
      if (button.getAttribute('aria-pressed') !== String(m.drawn.open)) bad.push(`button aria-pressed ${button.getAttribute('aria-pressed')}, drawn ${show(m.drawn)}`);
      if (button.title !== (m.drawn.open ? L.hideSidebar : L.showSidebar)) bad.push(`button title "${button.title}", drawn ${show(m.drawn)}`);
      if (button.disabled !== !m.doc) bad.push(`button disabled ${button.disabled} with ${m.doc ? 'a' : 'no'} document`);
    }
  } else if (button) bad.push(`a sidebar button with toolbar ${toolbar}`);
  // the sidebar, its tabs and pane
  const aside = v.el.querySelector('.ui-sidebar');
  const shown = m.drawn.open && m.doc;
  if (!!aside !== shown) bad.push(`sidebar ${aside ? 'present' : 'absent'}, drawn ${show(m.drawn)} with ${m.doc ? 'a' : 'no'} document`);
  if (aside) {
    const tabs = Array.from(aside.querySelectorAll('[role="tab"]'));
    const selected = tabs.map((t, i) => (t.getAttribute('aria-selected') === 'true' ? VIEWS[i] : null)).filter(Boolean);
    const wantSel = VIEWS.includes(m.drawn.view as View) ? [m.drawn.view] : [];
    if (selected.join() !== wantSel.join()) bad.push(`selected tabs [${selected.join()}], drawn ${show(m.drawn)}`);
    const panes = [
      aside.querySelector('.ui-thumbs') ? 'thumbnails' : null,
      aside.querySelector('.ui-outline, .ui-outline-empty') ? 'bookmarks' : null,
      aside.querySelector('.ui-comments, .ui-comments-empty') ? 'comments' : null,
    ].filter(Boolean);
    if (panes.join() !== wantSel.join()) bad.push(`pane [${panes.join()}], drawn ${show(m.drawn)}`);
  }
  // the focus
  const a = document.activeElement;
  const focusOk = m.focus === 'other' ? true
    : m.focus === 'host' ? a === v.button
      : m.focus === 'body' ? a === document.body
        : m.focus === 'scroller' ? a === v.el.querySelector('.ui-viewer-scroll')
          : m.focus === 'pane' ? !!a && !!a.closest('.ui-sidebar') && !a.matches('[role="tab"]')
            : a === v.el.querySelectorAll('.ui-sidebar [role="tab"]')[VIEWS.indexOf(m.focus.slice(4) as View)];
  if (!focusOk) bad.push(`focus on ${a === document.body ? 'body' : `${a?.tagName}.${(a as HTMLElement | null)?.className}`}, model ${m.focus}`);
  return bad.map((b) => `${where}: ${b}`);
}

// ---- sequences --------------------------------------------------------------------------------------------------
const SET_VALUES: unknown[] = [true, false, 'thumbnails', 'bookmarks', 'comments', true, false, 'bookmarks', 'comments', 'pages', null, 1, {}];
const STATES: unknown[] = [
  { open: true, view: 'thumbnails' }, { open: true, view: 'bookmarks' }, { open: true, view: 'comments' },
  { open: false, view: 'thumbnails' }, { open: false, view: 'bookmarks' }, { open: false, view: 'comments' },
];
const BAD_STATES: unknown[] = [{ open: 'yes', view: 'comments' }, { open: true, view: 'pages' }, { open: 1 }, {}, null, { open: true, view: 'bookmarks', extra: 1 }];
const POLICIES: Policy[] = ['accept', 'accept', 'ignore', 'partial', 'late'];
const DOCS = [3, 3, 40, null, NOT_A_PDF];
const lbl = (x: unknown) => (typeof x === 'symbol' ? 'absent' : JSON.stringify(x));

async function sequence(seed: number): Promise<string[]> {
  const r = rng(seed);
  const pick = <T,>(a: readonly T[]): T => a[Math.floor(r() * a.length)];
  const strict = r() < 0.5;
  const startCtl = r() < 0.5;
  let toolbar: Toolbar = pick(['all', 'all', 'nobutton', 'off'] as const);
  const sidebar = startCtl && r() < 0.5 ? pick([true, false, 'comments']) : pick([ABSENT, true, false, 'thumbnails', 'bookmarks', 'comments']);
  const st = startCtl ? (r() < 0.8 ? pick(STATES) : pick(BAD_STATES)) : pick([ABSENT, ABSENT, undefined]);
  const startDoc = pick([3, 3, 40]);
  const policy = pick(POLICIES);
  const v = await mount({ st, file: startDoc, toolbar, sidebar }, strict, policy);
  await v.loaded(0);
  const m: Model = {
    host: st, ctl: controlled(st), drawn: controlled(st) ? norm(st) : startOf(sidebar), state: { open: false, view: '' }, chain: null,
    pending: [], calls: [], gets: [], doc: true, policy, late: [], hook: NONE, askMode: false, focus: 'body',
  };
  m.state = m.drawn;
  const problems: string[] = [];
  const log: string[] = [`${strict ? 'strict, ' : ''}${startCtl ? `controlled ${lbl(st)}` : `uncontrolled ${lbl(st)}`}, sidebar ${lbl(sidebar)}, toolbar ${toolbar}, doc ${startDoc}, policy ${policy}`];
  problems.push(...check(v, m, toolbar, 'after mount'));
  let docLoads = v.rec.loads;
  /** One ref call inside a batch: model first, then the viewer; getSidebar() and the calls compared at once. */
  const refCall = (x: unknown, where: string) => {
    mChange(m, setTarget(x));
    v.view.current!.setSidebar(x as never);
    const got = v.view.current!.getSidebar();
    if (!eq(got, m.state)) problems.push(`${where}: getSidebar() right after setSidebar(${lbl(x)}) ${show(got)}, model ${show(m.state)}`);
    if (v.rec.calls.length !== m.calls.length) problems.push(`${where}: ${v.rec.calls.length} calls right after setSidebar(${lbl(x)}), model ${m.calls.length}`);
  };
  const hostSet = (x: unknown) => { m.host = x; v.set().st(x); };
  const begin = () => { m.askMode = m.ctl; v.rec.askMode = m.ctl; };
  const n = 1 + Math.floor(r() * 30);
  for (let e = 0; e < n && problems.length === 0; e++) {
    const k = r();
    const where = `event ${e + 1}`;
    let label = '';
    begin();
    if (k < 0.16) {
      // a ref call from a host button that has the focus
      const x = pick(SET_VALUES);
      label = `host button: setSidebar(${lbl(x)})`;
      v.button.onclick = () => refCall(x, where);
      v.button.focus();
      m.focus = 'host';
      await act(async () => { v.button.click(); });
      mRender(m);
    } else if (k < 0.24) {
      // a ref call from a timer (the focus stays where it is)
      const x = pick(SET_VALUES);
      label = `timer: setSidebar(${lbl(x)})`;
      await act(async () => { refCall(x, where); });
      mRender(m);
    } else if (k < 0.36) {
      // a batch: two or three actions in one task
      const parts: string[] = [];
      const count = 2 + Math.floor(r() * 2);
      const actions: (() => void)[] = [];
      for (let i = 0; i < count; i++) {
        const j = r();
        if (j < 0.6) { const x = pick(SET_VALUES); parts.push(`setSidebar(${lbl(x)})`); actions.push(() => refCall(x, where)); }
        else if (j < 0.75) { const x = r() < 0.7 ? pick(STATES) : pick(BAD_STATES); parts.push(`host state ${lbl(x)}`); actions.push(() => hostSet(x)); }
        else if (j < 0.85) { const x = pick([undefined, ABSENT]); parts.push(`host state ${lbl(x)}`); actions.push(() => hostSet(x)); }
        else if (j < 0.92) { parts.push('host state, same fields'); actions.push(() => hostSet(controlled(m.host) ? { ...(m.host as object) } : m.host)); }
        else { const z = pick([0.5, 2, 'fit-width', 'fit-page'] as const); parts.push(`setZoom(${lbl(z)})`); actions.push(() => v.view.current!.setZoom(z)); }
      }
      label = `batch: ${parts.join(' + ')}`;
      await act(async () => { for (const f of actions) f(); });
      mRender(m);
    } else if (k < 0.44) {
      // the built-in button (clicked without moving the focus)
      label = 'built-in button';
      const b = v.el.querySelector<HTMLButtonElement>(`.ui-topbar button[aria-label="${L.sidebar}"]`);
      if (b && !b.disabled) mChange(m, buttonTarget);
      await act(async () => { b?.click(); });
      mRender(m);
    } else if (k < 0.54) {
      // a tab, the selected one included (clicked without moving the focus)
      const t = pick(VIEWS);
      label = `tab ${t}`;
      const tab = v.el.querySelectorAll<HTMLButtonElement>('.ui-sidebar [role="tab"]')[VIEWS.indexOf(t)];
      if (tab) mChange(m, () => ({ open: true, view: t }));
      await act(async () => { tab?.click(); });
      mRender(m);
    } else if (k < 0.62) {
      // the host changes its sidebarState by itself (C3, C7, C10)
      const j = r();
      const x = j < 0.5 ? pick(STATES) : j < 0.65 ? pick(BAD_STATES) : j < 0.8 ? (controlled(m.host) ? { ...(m.host as object) } : pick(STATES)) : pick([undefined, ABSENT]);
      label = `host state ${lbl(x)}`;
      await act(async () => { hostSet(x); });
      mRender(m);
    } else if (k < 0.65) {
      m.policy = pick(POLICIES);
      v.rec.policy = m.policy;
      label = `policy ${m.policy}`;
    } else if (k < 0.69) {
      // the late asks, each in its own timer
      label = `late asks (${m.late.length})`;
      const list = m.late.splice(0);
      v.rec.late.splice(0);
      for (const x of list) { await act(async () => { hostSet(x); }); mRender(m); }
    } else if (k < 0.73) {
      // a re-entrant call: a setSidebar from inside the next onSidebarChange
      const y = pick(SET_VALUES), x = pick(SET_VALUES);
      label = `re-entrant setSidebar(${lbl(y)}) on the call of setSidebar(${lbl(x)})`;
      m.hook = y;
      v.rec.hook = y;
      await act(async () => { refCall(x, where); });
      mRender(m);
      // a hook not used by this event is dropped
      m.hook = NONE;
      v.rec.hook = NONE;
    } else if (k < 0.79) {
      // the focus into the sidebar: a tab, or a part of the pane
      const aside = v.el.querySelector('.ui-sidebar');
      const target = aside?.querySelector<HTMLElement>('.ui-thumb-body, .ui-comments-bar input');
      if (aside && target && r() < 0.6) { target.focus(); m.focus = 'pane'; label = 'focus into the pane'; }
      else if (aside) { const t = pick(VIEWS); aside.querySelectorAll<HTMLElement>('[role="tab"]')[VIEWS.indexOf(t)].focus(); m.focus = `tab:${t}`; label = `focus on tab ${t}`; }
      else label = 'focus: no sidebar';
    } else if (k < 0.86) {
      // a document change, with a ref call or a host state change while it loads
      const d = pick(DOCS);
      const j = r();
      const x = pick(SET_VALUES), y = pick(STATES);
      label = `document ${d}${j < 0.3 ? ` + setSidebar(${lbl(x)})` : j < 0.45 ? ` + host state ${lbl(y)}` : ''}`;
      m.doc = false;
      await act(async () => { v.set().file({ n: d }); if (j < 0.3) refCall(x, where); else if (j < 0.45) hostSet(y); });
      mRender(m);
      if (d !== null) await v.loaded(docLoads);
      docLoads = v.rec.loads;
      m.doc = d !== null && d !== NOT_A_PDF;
      begin();
      mRender(m);
    } else if (k < 0.89) {
      toolbar = pick(['all', 'nobutton', 'off'] as const);
      label = `toolbar ${toolbar}`;
      await act(async () => { v.set().toolbar(toolbar); });
      mRender(m);
    } else if (k < 0.91) {
      const x = pick([true, false, 'thumbnails', 'bookmarks', 'comments', ABSENT]);
      label = `sidebar prop ${lbl(x)}`;
      await act(async () => { v.set().sidebar(x); });
      mRender(m);
    } else if (k < 0.94) {
      // a ref call from a host component's effect
      const x = pick(SET_VALUES);
      label = `host effect: setSidebar(${lbl(x)})`;
      mChange(m, setTarget(x));
      await act(async () => { v.set().effect({ v: x }); });
      mRender(m);
    } else if (k < 0.97) {
      // a search (its page texts are held), then sidebar calls while it runs
      label = 'search';
      await act(async () => { void v.view.current!.search('quince'); });
    } else {
      label = 'release the page texts';
      await act(async () => { for (const f of held.splice(0)) f(); });
    }
    await tick();
    log.push(label);
    problems.push(...check(v, m, toolbar, `${where} (${label})`));
  }
  await act(async () => { for (const f of held.splice(0)) f(); });
  await v.unmount();
  return problems.length ? [`seed ${seed}: ${log.join(', ')}`, ...problems.slice(0, 6)] : [];
}

const COUNT = Number(process.env.SIDEBAR_SEQUENCES ?? 1000);
const SEED = Number(process.env.SIDEBAR_SEED ?? 20261229);

test(`${COUNT} random sequences agree with the reference model (seed ${SEED})`, async () => {
  const failures: string[][] = [];
  const t0 = performance.now();
  for (let i = 0; i < COUNT && failures.length < 3; i++) {
    const f = await sequence(SEED + i);
    if (f.length) failures.push(f);
  }
  if (process.env.SIDEBAR_SEQUENCES) console.log(`${COUNT} sequences from seed ${SEED} in ${((performance.now() - t0) / 1000).toFixed(1)} s, ${failures.length} failed`);
  expect(failures.flat().join('\n')).toBe('');
  expect(scrollIntoViewCalls).toBe(0);
}, 3_600_000);

// ---- single cases ------------------------------------------------------------------------------------------------
test('sidebarState and onSidebarChange given as undefined are the same as leaving them out', async () => {
  for (const explicit of [false, true]) {
    const el = document.createElement('div');
    document.body.append(el);
    const view = createRef<PdfViewerHandle>();
    const root = createRoot(el);
    let loads = 0;
    const extra = explicit ? { sidebarState: undefined, onSidebarChange: undefined } : {};
    await act(async () => { root.render(<PdfViewer ref={view} file={fileOf(3)} assets="https://cdn.example/v/" sidebar="bookmarks" {...extra} onDocumentLoad={() => { loads++; }} />); });
    for (let k = 0; k < 50 && !loads; k++) await tick();
    expect(el.querySelector('.ui-sidebar [aria-selected="true"]')?.textContent).toBe(L.bookmarks);
    expect(view.current!.getSidebar()).toEqual({ open: true, view: 'bookmarks' });
    await act(async () => { el.querySelector<HTMLButtonElement>(`button[aria-label="${L.sidebar}"]`)!.click(); });
    expect(el.querySelector('.ui-sidebar')).toBeNull();
    expect(view.current!.getSidebar()).toEqual({ open: false, view: 'bookmarks' });
    await act(async () => root.unmount());
    el.remove();
  }
});

test('nothing is called at mount, in either mode, also under StrictMode', async () => {
  for (const strict of [false, true]) {
    for (const props of [{}, { sidebar: false as const }, { sidebarState: { open: true, view: 'comments' as const } }]) {
      const el = document.createElement('div');
      document.body.append(el);
      const calls: SidebarState[] = [];
      let loads = 0;
      const root = createRoot(el);
      const tree = <PdfViewer file={fileOf(3)} assets="https://cdn.example/v/" {...props} onSidebarChange={(s) => calls.push(s)} onDocumentLoad={() => { loads++; }} />;
      await act(async () => { root.render(strict ? <StrictMode>{tree}</StrictMode> : tree); });
      for (let k = 0; k < 50 && !loads; k++) await tick();
      expect(calls).toEqual([]);
      await act(async () => root.unmount());
      el.remove();
    }
  }
});

// ---- the docs -------------------------------------------------------------------------------------------------------
for (const name of ['own-sidebar.tsx', 'controlled-sidebar.tsx']) {
  test(`the README example is test/examples/${name}, word for word`, () => {
    const md = readFileSync(path.join(__dirname, '../README.md'), 'utf8');
    const file = readFileSync(path.join(__dirname, 'examples', name), 'utf8');
    const block = new RegExp(`<!-- example: packages/pdf-viewer/test/examples/${name.replace('.', '\\.')} -->\\n\`\`\`tsx\\n([\\s\\S]*?)\`\`\``).exec(md);
    expect(block?.[1]).toBe(file);
  });
}

test('the typecheck compiles both sidebar examples', () => {
  const tsc = path.join(__dirname, '../../../node_modules/.bin/tsc');
  const files = execFileSync(tsc, ['-p', path.join(__dirname, '../tsconfig.json'), '--listFilesOnly'], { encoding: 'utf8' });
  for (const name of ['own-sidebar.tsx', 'controlled-sidebar.tsx']) expect(files).toContain(`test/examples/${name}`);
}, 60_000);

test('the README names every new member and says what onSidebarChange means in each mode', () => {
  const md = readFileSync(path.join(__dirname, '../README.md'), 'utf8');
  for (const word of ['`getSidebar()`', '`setSidebar(', '`sidebarState`', '`onSidebarChange`', '`SidebarState`']) expect(md).toContain(word);
  expect(md).toMatch(/Your own sidebar button/);
});

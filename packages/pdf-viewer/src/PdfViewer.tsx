import {
  forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState,
  type ForwardRefExoticComponent, type JSX, type KeyboardEvent, type RefAttributes, type RefObject,
} from 'react';
import { resolveAssets } from '@inkvero/core/assets';
import { nameOf, pdfBlobOf, printPdf, readInput, saveBlob, type FileError } from '@inkvero/core/files';
import { Icon } from '@inkvero/core/Icon';
import { MOD } from '@inkvero/core/platform';
import type { PdfViewerHandle, PdfViewerProps, SearchState, SidebarView, ToolbarItem, ViewerZoom } from './api';
import {
  documentTitle, findInPage, openDocument, pageSizes, pageText, PasswordCancelled, resolveDest, textContent, Unreadable,
  type Box, type Link, type PageText, type PDFDocumentProxy,
} from './doc';
import { ERRORS, resolveLabels, SHORTCUT_KEYS, type ResolvedLabels, type ViewerError } from './labels';
import { Page } from './Page';
import { PasswordPrompt } from './PasswordPrompt';
import { Sidebar } from './Sidebar';

const ZOOM_MIN = 0.25, ZOOM_MAX = 4;
const STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4];
const PAD_X = 24, PAD_Y = 20; // the scroll area's padding (viewer.css)
const ALL_TOOLS: ToolbarItem[] = ['sidebar', 'pages', 'zoom', 'search', 'print', 'download'];

/** `name`: the file name, or '' when the input carries none (the `untitled` label is shown then). */
interface Loaded { pdf: PDFDocumentProxy; bytes: Uint8Array; name: string; sizes: { w: number; h: number }[] }
/** No status holds a text: it is made from the current labels at render. */
type Status =
  | { kind: 'empty' }
  | { kind: 'loading'; name: string }
  | { kind: 'ready'; doc: Loaded }
  | { kind: 'locked'; name: string }
  | { kind: 'error'; make: (labels: ResolvedLabels) => ViewerError };

interface Hit { page: number; boxes: Box[] }

/** The longest query that is searched (UTF-16 code units); a longer one finds nothing and reads no page. */
export const SEARCH_QUERY_MAX = 1000;
/** The search: none, running (from page `start`), or done with its hits and the current one. */
type Search =
  | { kind: 'idle' }
  | { kind: 'running'; doc: Loaded; query: string; start: number }
  | { kind: 'done'; doc: Loaded; query: string; hits: Hit[]; index: number };
const IDLE: Search = { kind: 'idle' };
const IDLE_STATE: SearchState = Object.freeze({ query: '', count: 0, index: -1, searching: false });
const stateOf = (s: Search): SearchState => (s.kind === 'idle' ? IDLE_STATE
  : Object.freeze(s.kind === 'running' ? { query: s.query, count: 0, index: -1, searching: true }
    : { query: s.query, count: s.hits.length, index: s.index, searching: false }));
const sameState = (a: SearchState, b: SearchState) => a.query === b.query && a.count === b.count && a.index === b.index && a.searching === b.searching;

const clampZoom = (z: number) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));
// The error for a failure while loading `file` (named `name`, '' for none).
// The http path only with a whole-number HTTP status; anything else that claims it is an ordinary load failure.
function loadError(e: unknown, file: unknown, name: string): (l: ResolvedLabels) => ViewerError {
  const f = e as Partial<FileError> | null;
  const status = f?.status;
  const http = f?.code === 'http' && typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599;
  return (l) => (e instanceof Unreadable ? ERRORS.unreadable(l, name || l.untitled, e.original)
    : http ? ERRORS.http(l, String(file), status, e)
      : f?.code === 'input' ? ERRORS.input(l, e) : ERRORS.load(l, e));
}

/** A read-only PDF viewer. Fills the element it is placed in; several can be on one page. */
export const PdfViewer: ForwardRefExoticComponent<PdfViewerProps & RefAttributes<PdfViewerHandle>> = forwardRef<PdfViewerHandle, PdfViewerProps>(function PdfViewer(props, ref) {
  const { file, fileName, assets, initialZoom = 'fit-width', toolbar = true, sidebar = true, className, style } = props;
  const webAssembly = props.webAssembly !== false;
  const labels = useMemo(() => resolveLabels(props.labels), [props.labels]);
  // the labels as they are now (for texts made after this render)
  const now = () => resolveLabels(latest.current.labels);
  const latest = useRef(props);
  useLayoutEffect(() => { latest.current = props; });
  const assetKey = typeof assets === 'string' ? assets : JSON.stringify(assets ?? null);
  const resolved = useMemo(() => resolveAssets(assets), [assetKey]); // eslint-disable-line react-hooks/exhaustive-deps

  /** The outcome of loading `file` (with these settings); while it is not there yet the status is derived. */
  const [loaded, setLoaded] = useState<{ file: PdfViewerProps['file']; fileName?: string; resolved: typeof resolved; webAssembly: boolean; status: Status } | null>(null);
  const [ask, setAsk] = useState<{ name: string; wrong: boolean; answer: (pw: string | null) => void } | null>(null);
  const [zoom, setZoomState] = useState(1);
  const [current, setCurrent] = useState(0);
  const [near, setNear] = useState<[number, number]>([0, 2]);
  const [sideOpen, setSideOpen] = useState(sidebar !== false);
  const [view, setView] = useState<SidebarView>(typeof sidebar === 'string' ? sidebar : 'thumbnails');
  const [zoomMode, setZoomMode] = useState<ViewerZoom>(initialZoom);
  /** The search as last rendered, and the number of the last change it includes. */
  const [shownSearch, setShownSearch] = useState<{ s: Search; seq: number }>({ s: IDLE, seq: 0 });
  /** The built-in search box's text. */
  const [draft, setDraft] = useState('');
  const [flash, setFlash] = useState<{ page: number; box: Box } | null>(null);

  const root = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const pagesEl = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const mode = useRef<ViewerZoom>(initialZoom);
  const anchor = useRef<{ index: number; frac: number; top?: number } | null>(null);
  const texts = useRef<{ doc: Loaded | null; pages: Map<number, PageText> }>({ doc: null, pages: new Map() });
  const searchRun = useRef(0);
  // The search state: changed only by searchTo; read synchronously by the ref; each change queued for onSearchChange.
  const search = useRef<{ s: Search; state: SearchState; seq: number }>({ s: IDLE, state: IDLE_STATE, seq: 0 });
  const searchReports = useRef<{ state: SearchState; seq: number }[]>([]);
  const shownZoom = useRef<{ zoom: ViewerZoom; scale: number }>({ zoom: initialZoom, scale: 1 });
  const reportedZoom = useRef<{ zoom: ViewerZoom; scale: number }>({ zoom: initialZoom, scale: 1 });

  /** The zoom mode: kept in a ref for the handlers and as state so that a change is shown and reported. */
  const setMode = (z: ViewerZoom) => {
    const m = typeof z === 'number' ? clampZoom(z) : z;
    mode.current = m;
    setZoomMode(m);
  };

  const status: Status = !file ? { kind: 'empty' }
    : loaded && loaded.file === file && loaded.fileName === fileName && loaded.resolved === resolved && loaded.webAssembly === webAssembly ? loaded.status
      : { kind: 'loading', name: fileName || nameOf(file, '') };
  const doc = status.kind === 'ready' ? status.doc : null;
  // the search as shown: a search of another document is shown as none (the state is set to none after this render)
  const shown = shownSearch.s.kind !== 'idle' && shownSearch.s.doc !== doc ? IDLE : shownSearch.s;
  const found = shown.kind === 'done' ? shown : null;
  const searching = shown.kind === 'running';

  // ---- loading --------------------------------------------------------------------------------------------------
  useEffect(() => {
    if (!file) return;
    const ac = new AbortController();
    const name = fileName || nameOf(file, '');
    let opened: PDFDocumentProxy | null = null;
    const setStatus = (status: Status) => setLoaded({ file, fileName, resolved, webAssembly, status });
    (async () => {
      const bytes = await readInput(file, ac.signal);
      const pdf = await openDocument(bytes, resolved, webAssembly, (wrong) => new Promise((answer) => {
        setAsk({ name, wrong, answer: (pw) => { setAsk(null); answer(pw); } });
      }), ac.signal);
      opened = pdf;
      if (ac.signal.aborted) return;
      const sizes = await pageSizes(pdf);
      if (ac.signal.aborted) return;
      setMode(latest.current.initialZoom ?? 'fit-width');
      anchor.current = { index: Math.min(pdf.numPages, Math.max(1, latest.current.initialPage ?? 1)) - 1, frac: 0 };
      setCurrent(0);
      setStatus({ kind: 'ready', doc: { pdf, bytes, name, sizes } });
      const title = await documentTitle(pdf);
      if (!ac.signal.aborted) latest.current.onDocumentLoad?.({ name: name || now().untitled, pageCount: pdf.numPages, ...(title ? { title } : {}) });
    })().catch((e: unknown) => {
      if (ac.signal.aborted) return;
      if (e instanceof PasswordCancelled) {
        setStatus({ kind: 'locked', name });
        const l = now();
        latest.current.onError?.(ERRORS.locked(l, name || l.untitled));
        return;
      }
      const make = loadError(e, file, name);
      setStatus({ kind: 'error', make });
      latest.current.onError?.(make(now()));
    });
    return () => {
      ac.abort();
      setAsk((a) => { a?.answer(null); return null; });
      void opened?.loadingTask.destroy();
    };
  }, [file, fileName, resolved, webAssembly]);

  // ---- scrolling: current page and which pages to render ----------------------------------------------------------
  const track = useCallback(() => {
    const el = scroller.current, pages = pagesEl.current;
    if (!el || !pages || !pages.children.length) return;
    const kids = pages.children as HTMLCollectionOf<HTMLElement>;
    const n = kids.length;
    const firstBelow = (y: number) => { // first page whose bottom is below y
      let lo = 0, hi = n - 1;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (kids[mid].offsetTop + kids[mid].offsetHeight <= y) lo = mid + 1; else hi = mid; }
      return lo;
    };
    const top = el.scrollTop, h = el.clientHeight;
    const atBottom = top + h >= el.scrollHeight - 2;
    const cur = firstBelow(atBottom ? top + h - PAD_Y - 1 : top + h * 0.3);
    setCurrent(cur);
    const a = firstBelow(top - h), b = firstBelow(top + 2 * h);
    setNear((r) => (r[0] === a && r[1] === b ? r : [a, b]));
  }, []);

  // ---- zoom -----------------------------------------------------------------------------------------------------
  /** The zoom a mode stands for in the current scroll area. */
  const zoomFor = useCallback((z: ViewerZoom): number => {
    const el = scroller.current;
    if (typeof z === 'number' || !doc || !el) return clampZoom(typeof z === 'number' ? z : 1);
    const width = el.clientWidth - 2 * PAD_X;
    const maxW = Math.max(...doc.sizes.map((s) => s.w));
    if (z === 'fit-width') return clampZoom(Math.min(width / maxW, 1.5));
    const s = doc.sizes[current] ?? doc.sizes[0];
    return clampZoom(Math.min(width / s.w, (el.clientHeight - 2 * PAD_Y) / s.h));
  }, [doc, current]);

  /** Keep the current page (and the position on it) in place across a zoom change. */
  const holdPosition = useCallback(() => {
    const el = scroller.current, pages = pagesEl.current;
    const p = pages?.children[current] as HTMLElement | undefined;
    if (!el || !p || anchor.current) return;
    anchor.current = { index: current, frac: (el.scrollTop - p.offsetTop) / Math.max(1, p.offsetHeight) };
  }, [current]);

  const applyZoom = useCallback((z: ViewerZoom) => {
    setMode(z);
    const next = zoomFor(z);
    if (next !== zoom) { holdPosition(); setZoomState(next); }
  }, [zoomFor, zoom, holdPosition]);

  // After the first layout of a document and after every zoom change: settle a fit mode's zoom for the current size
  // first, then restore the anchored position (the initial page, or the place kept across the zoom change).
  useLayoutEffect(() => {
    if (!doc) return;
    const z = zoomFor(mode.current);
    if (Math.abs(z - zoom) > 1e-6) { setZoomState(z); return; } // the anchor is applied after that render
    const a = anchor.current, el = scroller.current, p = pagesEl.current?.children[a?.index ?? -1] as HTMLElement | undefined;
    if (!a || !el || !p) return;
    anchor.current = null;
    el.scrollTop = a.top !== undefined ? p.offsetTop + a.top * zoom - 8 : p.offsetTop + a.frac * p.offsetHeight;
    track();
  }, [zoom, doc]); // eslint-disable-line react-hooks/exhaustive-deps

  // a fit mode follows the size of the viewer
  useEffect(() => {
    const el = scroller.current;
    if (!el || !doc) return;
    const ro = new ResizeObserver(() => {
      if (typeof mode.current === 'number') return;
      const next = zoomFor(mode.current);
      setZoomState((z) => (Math.abs(z - next) > 0.001 ? (holdPosition(), next) : z));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [doc, zoomFor, holdPosition]);

  const zoomStep = (dir: 1 | -1) => {
    const next = dir > 0 ? STEPS.find((s) => s > zoom + 0.001) ?? ZOOM_MAX : [...STEPS].reverse().find((s) => s < zoom - 0.001) ?? ZOOM_MIN;
    applyZoom(next);
  };

  // Ctrl/Cmd + wheel zooms the viewer, not the page
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const delta = e.deltaY * (e.deltaMode === 1 ? 16 : 1);
      const factor = Math.exp(-Math.max(-40, Math.min(40, delta)) * 0.005);
      setMode(clampZoom(zoom * factor));
      holdPosition();
      setZoomState(clampZoom(zoom * factor));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoom, holdPosition]);

  // the zoom as shown, for getZoom(); reported once per change, when a fit mode's factor has settled
  useLayoutEffect(() => { shownZoom.current = { zoom: zoomMode, scale: zoom }; });
  useEffect(() => {
    if (doc && Math.abs(zoomFor(zoomMode) - zoom) > 1e-6) return; // not settled yet: the next render reports it
    const last = reportedZoom.current;
    if (last.zoom === zoomMode && last.scale === zoom) return;
    reportedZoom.current = { zoom: zoomMode, scale: zoom };
    latest.current.onZoomChange?.(zoomMode, zoom);
  });

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    let frame = 0;
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; track(); }); };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => { cancelAnimationFrame(frame); el.removeEventListener('scroll', onScroll); };
  }, [track]);

  useEffect(() => { if (doc) latest.current.onPageChange?.(current + 1); }, [current, doc]);

  const goTo = useCallback((index: number, top?: number | null, box?: Box) => {
    if (!doc) return;
    const i = Math.min(doc.sizes.length - 1, Math.max(0, index));
    const el = scroller.current, p = pagesEl.current?.children[i] as HTMLElement | undefined;
    if (!el || !p) return;
    el.scrollTop = p.offsetTop + (top != null ? top * zoom - 8 : -8);
    track();
    if (box) setFlash({ page: i, box });
  }, [doc, zoom, track]);

  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 1600);
    return () => clearTimeout(t);
  }, [flash]);

  const onLink = useCallback((l: Link) => {
    if (!doc) return;
    void resolveDest(doc.pdf, l.dest).then((d) => { if (d) goTo(d.page, d.top); });
  }, [doc, goTo]);

  // ---- search ---------------------------------------------------------------------------------------------------
  /** The one way the search state changes (the box and the ref both come here). */
  const searchTo = useCallback((next: Search) => {
    const cur = search.current;
    const state = stateOf(next);
    let seq = cur.seq;
    if (!sameState(state, cur.state)) { seq++; searchReports.current.push({ state, seq }); }
    search.current = { s: next, state: sameState(state, cur.state) ? cur.state : state, seq };
    setShownSearch({ s: next, seq });
  }, []);

  // each change is reported after the render that shows it, in order
  useEffect(() => {
    const due = searchReports.current.filter((r) => r.seq <= shownSearch.seq);
    if (!due.length) return;
    searchReports.current = searchReports.current.filter((r) => r.seq > shownSearch.seq);
    for (const r of due) latest.current.onSearchChange?.(r.state);
  });

  // a new document (or none) ends the search: a running one resolves 0; the box keeps its text
  useLayoutEffect(() => {
    const s = search.current.s;
    if (s.kind !== 'idle' && s.doc !== doc) { searchRun.current++; searchTo(IDLE); }
  }, [doc, searchTo]);
  useLayoutEffect(() => () => { searchRun.current++; }, []);

  /** Bring a hit into view in the viewer's own scroll area (never the host page, never the focus). */
  const showHit = useCallback((h: Hit) => {
    goTo(h.page, h.boxes[0]?.y ?? null);
    const el = scroller.current, p = pagesEl.current?.children[h.page] as HTMLElement | undefined;
    if (!el || !p || !h.boxes.length) return;
    const x0 = Math.min(...h.boxes.map((b) => b.x)), x1 = Math.max(...h.boxes.map((b) => b.x + b.w));
    const er = el.getBoundingClientRect(), pr = p.getBoundingClientRect();
    const left = pr.left - er.left - el.clientLeft + el.scrollLeft + x0 * zoom, right = left + (x1 - x0) * zoom;
    if (left < el.scrollLeft || right > el.scrollLeft + el.clientWidth) el.scrollLeft = Math.max(0, left - 8);
  }, [goTo, zoom]);

  const runSearch = useCallback(async (query: string): Promise<number> => {
    const id = ++searchRun.current;
    if (typeof query === 'string') setDraft(query);
    if (!doc || !query.trim()) { searchTo(IDLE); return 0; }
    if (query.length > SEARCH_QUERY_MAX) { searchTo({ kind: 'done', doc, query, hits: [], index: -1 }); return 0; }
    const start = current;
    searchTo({ kind: 'running', doc, query, start });
    const hits: Hit[] = [];
    if (texts.current.doc !== doc) texts.current = { doc, pages: new Map() };
    const cache = texts.current.pages;
    for (let i = 0; i < doc.pdf.numPages; i++) {
      let t = cache.get(i), vp = null;
      try {
        const page = await doc.pdf.getPage(i + 1);
        if (!t) { t = pageText(await textContent(page)); cache.set(i, t); }
        vp = page.getViewport({ scale: 1 });
      } catch {
        t = undefined; // a page whose text cannot be read has no hit
      }
      if (id !== searchRun.current) return 0;
      if (t && vp) for (const boxes of findInPage(t, query, vp)) hits.push({ page: i, boxes });
    }
    if (id !== searchRun.current) return 0;
    const first = hits.length ? Math.max(0, hits.findIndex((h) => h.page >= start)) : -1;
    searchTo({ kind: 'done', doc, query, hits, index: first });
    if (first >= 0) showHit(hits[first]);
    return hits.length;
  }, [doc, current, searchTo, showHit]);

  /** Step to the next (1) or previous (-1) hit, wrapping; the new index, or -1 without hits. */
  const stepHit = useCallback((d: 1 | -1): number => {
    const s = search.current.s;
    if (s.kind !== 'done' || !s.hits.length || s.doc !== doc) return -1;
    const n = s.hits.length, next = (s.index + d + n) % n;
    if (next !== s.index) searchTo({ ...s, index: next });
    showHit(s.hits[next]);
    return next;
  }, [doc, searchTo, showHit]);

  const clearSearch = useCallback(() => {
    searchRun.current++;
    setDraft('');
    searchTo(IDLE);
  }, [searchTo]);

  /** The box's text edited: a search that is not for this text ends. */
  const editDraft = (text: string) => {
    setDraft(text);
    if (search.current.s.kind !== 'idle') { searchRun.current++; searchTo(IDLE); }
  };

  // the hits of each page (rebuilt only for a new search), and the current one
  const pageHits = useMemo(() => {
    const m = new Map<number, { boxes: Box[][]; first: number }>();
    found?.hits.forEach((h, i) => {
      const e = m.get(h.page) ?? { boxes: [], first: i };
      e.boxes.push(h.boxes);
      m.set(h.page, e);
    });
    return m;
  }, [found?.hits]); // eslint-disable-line react-hooks/exhaustive-deps
  const activePage = found && found.index >= 0 ? found.hits[found.index].page : -1;

  const statusText = shown.kind === 'running' ? labels.searching
    : shown.kind === 'done' ? (shown.hits.length ? labels.searchStatus(shown.index + 1, shown.hits.length) : labels.noMatches) : '';

  // ---- output ---------------------------------------------------------------------------------------------------
  const download = useCallback(() => {
    if (doc) saveBlob(pdfBlobOf(doc.bytes), doc.name || now().untitled, root.current);
  }, [doc]);
  const print = useCallback(async () => {
    if (!doc) return;
    const report = (e: ViewerError) => latest.current.onError?.(e);
    try {
      await printPdf(pdfBlobOf(doc.bytes), (e) => report(ERRORS.printBlocked(now(), e)), root.current, now().printFrame);
    } catch (e) {
      report((e as Partial<FileError> | null)?.code === 'print-not-loaded' ? ERRORS.printNotLoaded(now(), e) : ERRORS.printFailed(now(), e));
    }
  }, [doc]);

  // a page that could not be drawn is reported once per page and document
  const renderFailed = useRef<{ doc: Loaded | null; pages: Set<number> }>({ doc: null, pages: new Set() });
  const onRenderError = useCallback((index: number, e: unknown) => {
    if (!doc) return;
    if (renderFailed.current.doc !== doc) renderFailed.current = { doc, pages: new Set() };
    if (renderFailed.current.pages.has(index)) return;
    renderFailed.current.pages.add(index);
    latest.current.onError?.(ERRORS.render(now(), index + 1, e));
  }, [doc]);

  useImperativeHandle(ref, () => ({
    goToPage: (n) => goTo(n - 1),
    setZoom: applyZoom,
    search: runSearch,
    searchNext: () => stepHit(1),
    searchPrevious: () => stepHit(-1),
    clearSearch,
    getSearchState: () => search.current.state,
    getZoom: () => ({ ...shownZoom.current }),
    print,
    download,
    getCurrentPage: () => (doc ? current + 1 : 0),
    getPageCount: () => doc?.sizes.length ?? 0,
  }), [goTo, applyZoom, runSearch, stepHit, clearSearch, print, download, doc, current]);

  // ---- keys (only while focus is inside this viewer) ------------------------------------------------------------
  const onKeyDown = (e: KeyboardEvent) => {
    if (!doc) return;
    const mod = e.metaKey || e.ctrlKey, key = e.key.toLowerCase();
    const inField = e.target instanceof HTMLElement && e.target.matches('input, textarea, select');
    if (mod && !e.altKey) {
      if (key === 'f') { if (hasBox) { e.preventDefault(); searchInput.current?.focus(); searchInput.current?.select(); } }
      else if (key === '+' || key === '=') { e.preventDefault(); zoomStep(1); }
      else if (key === '-' || key === '_') { e.preventDefault(); zoomStep(-1); }
      else if (key === '0') { e.preventDefault(); applyZoom('fit-width'); }
      else if (key === 'p' && !e.shiftKey) { e.preventDefault(); void print(); }
      else if (key === 's' && !e.shiftKey) { e.preventDefault(); download(); }
      return;
    }
    if (inField) return;
    if (e.key === 'ArrowRight' || (e.key === 'n' && !e.shiftKey)) { e.preventDefault(); goTo(current + 1); }
    else if (e.key === 'ArrowLeft' || e.key === 'p') { e.preventDefault(); goTo(current - 1); }
  };

  const tools = toolbar === false ? [] : toolbar === true ? ALL_TOOLS : toolbar;
  const hasBox = tools.includes('search');
  const pageCount = doc?.sizes.length ?? 0;
  const mod = MOD === '⌘' ? MOD : labels.ctrlKey;

  return (
    <div ref={root} className={'inkvero inkvero-viewer' + (className ? ' ' + className : '')} style={style} onKeyDown={onKeyDown}>
      {tools.length > 0 && (
        <header className="ui-topbar" role="toolbar" aria-label={labels.toolbar}>
          {tools.map((t) => {
            switch (t) {
              case 'sidebar': return (
                <button key={t} type="button" className="ui-btn icon" title={sideOpen ? labels.hideSidebar : labels.showSidebar} aria-label={labels.sidebar}
                  aria-pressed={sideOpen} disabled={!doc} onClick={() => setSideOpen(!sideOpen)}><Icon name="sidebar" /></button>
              );
              case 'pages': return <PageNav key={t} current={current} count={pageCount} onGo={goTo} labels={labels} />;
              case 'zoom': return (
                <div key={t} className="ui-group">
                  <button type="button" className="ui-btn icon" title={labels.zoomOutTitle(mod + SHORTCUT_KEYS.zoomOut)} aria-label={labels.zoomOut} disabled={!doc || zoom <= ZOOM_MIN} onClick={() => zoomStep(-1)}><Icon name="zoomOut" /></button>
                  <button type="button" className="ui-btn ui-zoom" title={labels.zoomResetTitle} disabled={!doc} onClick={() => applyZoom(1)}>{labels.zoomPercent(Math.round(zoom * 100))}</button>
                  <button type="button" className="ui-btn icon" title={labels.zoomInTitle(mod + SHORTCUT_KEYS.zoomIn)} aria-label={labels.zoomIn} disabled={!doc || zoom >= ZOOM_MAX} onClick={() => zoomStep(1)}><Icon name="zoomIn" /></button>
                  <button type="button" className="ui-btn icon" title={labels.fitWidthTitle(mod + SHORTCUT_KEYS.fitWidth)} aria-label={labels.fitWidth} disabled={!doc} onClick={() => applyZoom('fit-width')}><Icon name="fitWidth" /></button>
                </div>
              );
              case 'search': return (
                <SearchBox key={t} input={searchInput} disabled={!doc} draft={draft} status={statusText} searching={searching}
                  current={found !== null && found.query === draft} count={found?.hits.length ?? 0} labels={labels} mod={mod}
                  onEdit={editDraft} onSearch={(q) => void runSearch(q)} onStep={stepHit} onClear={clearSearch} />
              );
              case 'print': return (
                <button key={t} type="button" className="ui-btn icon" title={labels.printTitle(mod + SHORTCUT_KEYS.print)} aria-label={labels.print} disabled={!doc} onClick={() => void print()}><Icon name="print" /></button>
              );
              case 'download': return (
                <button key={t} type="button" className="ui-btn icon" title={labels.downloadTitle(mod + SHORTCUT_KEYS.download)} aria-label={labels.download} disabled={!doc} onClick={download}><Icon name="download" /></button>
              );
              default: return null;
            }
          })}
        </header>
      )}
      <div className="ui-workspace">
        {doc && sideOpen && <Sidebar pdf={doc.pdf} sizes={doc.sizes} current={current} view={view} onView={setView} onGo={goTo} labels={labels} />}
        <div className="ui-viewer-scroll" ref={scroller} tabIndex={0} aria-label={doc ? doc.name || labels.untitled : labels.document}>
          {doc ? (
            <div className="ui-pages" ref={pagesEl}>
              {doc.sizes.map((s, i) => {
                const h = pageHits.get(i);
                return (
                  <Page
                    key={i} pdf={doc.pdf} index={i} w={s.w} h={s.h} zoom={zoom} near={i >= near[0] && i <= near[1]}
                    hits={h?.boxes} active={h && i === activePage ? found!.index - h.first : -1} flash={flash?.page === i ? flash.box : null} onLink={onLink}
                    linkTitle={labels.linkToPlace} onRenderError={onRenderError}
                  />
                );
              })}
            </div>
          ) : <Empty status={status} labels={labels} />}
        </div>
      </div>
      {doc && !hasBox && <span className="ui-live-hidden" aria-live="polite">{statusText}</span>}
      {status.kind === 'loading' && (
        <div className="ui-busy" role="status"><div><i /><span>{labels.opening(status.name || labels.untitled)}</span></div></div>
      )}
      {ask && <PasswordPrompt name={ask.name || labels.untitled} wrong={ask.wrong} labels={labels} onAnswer={ask.answer} />}
    </div>
  );
});

function Empty({ status, labels }: { status: Status; labels: ResolvedLabels }): JSX.Element | null {
  if (status.kind === 'loading') return null;
  const text = status.kind === 'error' ? status.make(labels).message
    : status.kind === 'locked' ? labels.locked(status.name || labels.untitled)
      : labels.noDocument;
  return (
    <div className="ui-viewer-empty" role={status.kind === 'error' ? 'alert' : undefined}>
      <Icon name={status.kind === 'error' ? 'alert' : status.kind === 'locked' ? 'lock' : 'pages'} size={28} />
      <p>{text}</p>
    </div>
  );
}

function PageNav({ current, count, onGo, labels }: { current: number; count: number; onGo: (i: number) => void; labels: ResolvedLabels }): JSX.Element {
  const [draft, setDraft] = useState<string | null>(null);
  const cancelled = useRef(false);
  const commit = () => {
    const n = parseInt(draft ?? '', 10);
    setDraft(null);
    if (!cancelled.current && Number.isFinite(n)) onGo(n - 1);
    cancelled.current = false;
  };
  return (
    <div className="ui-group">
      <button type="button" className="ui-btn icon" title={labels.previousPage} aria-label={labels.previousPage} disabled={current <= 0} onClick={() => onGo(current - 1)}><Icon name="chevronUp" /></button>
      <input
        className="ui-input ui-pagenum" type="text" inputMode="numeric" title={labels.pageNumberTitle} aria-label={labels.pageNumber} disabled={!count}
        value={draft ?? (count ? String(current + 1) : '')}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setDraft(e.target.value.replace(/\D/g, ''))}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' && e.key !== 'Escape') return;
          cancelled.current = e.key === 'Escape';
          e.currentTarget.blur();
        }}
      />
      <span className="ui-muted ui-pagecount">{labels.pageCount(count)}</span>
      <button type="button" className="ui-btn icon" title={labels.nextPage} aria-label={labels.nextPage} disabled={current >= count - 1} onClick={() => onGo(current + 1)}><Icon name="chevronDown" /></button>
    </div>
  );
}

interface SearchBoxProps {
  input: RefObject<HTMLInputElement | null>;
  disabled: boolean;
  /** The box's text (held by the viewer). */
  draft: string;
  /** The status text made from the search state. */
  status: string;
  searching: boolean;
  /** The current search is for the box's text. */
  current: boolean;
  count: number;
  onEdit: (text: string) => void;
  onSearch: (q: string) => void;
  onStep: (d: 1 | -1) => void;
  onClear: () => void;
  labels: ResolvedLabels;
  /** The modifier of shortcuts: ⌘, or the ctrlKey label. */
  mod: string;
}

/** The built-in search box: no search state of its own, it shows the viewer's. */
function SearchBox({ input, disabled, draft, status, searching, current, count, onEdit, onSearch, onStep, onClear, labels, mod }: SearchBoxProps): JSX.Element {
  return (
    <div className="ui-search" role="search">
      <Icon name="search" size={15} />
      <input
        ref={input} type="text" placeholder={labels.search} aria-label={labels.search} title={labels.searchTitle(mod + SHORTCUT_KEYS.search)}
        disabled={disabled} value={draft}
        onChange={(e) => onEdit(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') { e.preventDefault(); onClear(); return; }
          if (e.key !== 'Enter' || !draft.trim() || searching) return;
          e.preventDefault();
          if (current && count) onStep(e.shiftKey ? -1 : 1);
          else onSearch(draft);
        }}
      />
      <span className="ui-search-status" aria-live="polite">{status}</span>
      <button type="button" className="ui-btn icon small" title={labels.previousMatchTitle} aria-label={labels.previousMatch} disabled={!count} onClick={() => onStep(-1)}><Icon name="chevronUp" size={14} /></button>
      <button type="button" className="ui-btn icon small" title={labels.nextMatchTitle} aria-label={labels.nextMatch} disabled={!count} onClick={() => onStep(1)}><Icon name="chevronDown" size={14} /></button>
      <button type="button" className="ui-btn icon small" title={labels.clearSearchTitle} aria-label={labels.clearSearch} disabled={!draft} onClick={onClear}><Icon name="close" size={14} /></button>
    </div>
  );
}

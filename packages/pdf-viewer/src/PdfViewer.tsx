import {
  forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState,
  type ForwardRefExoticComponent, type JSX, type KeyboardEvent, type RefAttributes, type RefObject,
} from 'react';
import { resolveAssets } from '@inkvero/core/assets';
import { nameOf, pdfBlobOf, printPdf, readInput, saveBlob, type FileError } from '@inkvero/core/files';
import { Icon } from '@inkvero/core/Icon';
import { MOD } from '@inkvero/core/platform';
import type { PdfViewerHandle, PdfViewerProps, SidebarView, ToolbarItem, ViewerZoom } from './api';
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
  const [searched, setFound] = useState<{ doc: Loaded; query: string; hits: Hit[] } | null>(null);
  const [hit, setHit] = useState(0);
  const [searching, setSearching] = useState(false);
  const [flash, setFlash] = useState<{ page: number; box: Box } | null>(null);

  const root = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const pagesEl = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const mode = useRef<ViewerZoom>(initialZoom);
  const anchor = useRef<{ index: number; frac: number; top?: number } | null>(null);
  const texts = useRef<{ doc: Loaded | null; pages: Map<number, PageText> }>({ doc: null, pages: new Map() });
  const searchRun = useRef(0);

  const status: Status = !file ? { kind: 'empty' }
    : loaded && loaded.file === file && loaded.fileName === fileName && loaded.resolved === resolved && loaded.webAssembly === webAssembly ? loaded.status
      : { kind: 'loading', name: fileName || nameOf(file, '') };
  const doc = status.kind === 'ready' ? status.doc : null;
  const found = searched && searched.doc === doc ? searched : null;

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
      mode.current = latest.current.initialZoom ?? 'fit-width';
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
    mode.current = z;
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
      mode.current = clampZoom(zoom * factor);
      holdPosition();
      setZoomState(clampZoom(zoom * factor));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoom, holdPosition]);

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
  const runSearch = useCallback(async (query: string): Promise<number> => {
    const id = ++searchRun.current;
    if (!doc || !query.trim()) { setFound(null); setHit(0); setSearching(false); return 0; }
    setSearching(true);
    const hits: Hit[] = [];
    if (texts.current.doc !== doc) texts.current = { doc, pages: new Map() };
    const cache = texts.current.pages;
    for (let i = 0; i < doc.pdf.numPages; i++) {
      let t = cache.get(i);
      const page = await doc.pdf.getPage(i + 1);
      if (!t) { t = pageText(await textContent(page)); cache.set(i, t); }
      if (id !== searchRun.current) return 0;
      for (const boxes of findInPage(t, query, page.getViewport({ scale: 1 }))) hits.push({ page: i, boxes });
    }
    if (id !== searchRun.current) return 0;
    setSearching(false);
    setFound({ doc, query, hits });
    const first = Math.max(0, hits.findIndex((h) => h.page >= current));
    setHit(first);
    if (hits[first]) goTo(hits[first].page, hits[first].boxes[0]?.y ?? null);
    return hits.length;
  }, [doc, current, goTo]);

  const stepHit = (d: 1 | -1) => {
    if (!found?.hits.length) return;
    const n = found.hits.length, next = (hit + d + n) % n, h = found.hits[next];
    setHit(next);
    goTo(h.page, h.boxes[0]?.y ?? null);
  };

  const hitsByPage = useMemo(() => {
    const m = new Map<number, { boxes: Box[][]; active: number }>();
    found?.hits.forEach((h, i) => {
      const e = m.get(h.page) ?? { boxes: [], active: -1 };
      if (i === hit) e.active = e.boxes.length;
      e.boxes.push(h.boxes);
      m.set(h.page, e);
    });
    return m;
  }, [found, hit]);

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
    print,
    download,
    getCurrentPage: () => (doc ? current + 1 : 0),
    getPageCount: () => doc?.sizes.length ?? 0,
  }), [goTo, applyZoom, runSearch, print, download, doc, current]);

  // ---- keys (only while focus is inside this viewer) ------------------------------------------------------------
  const onKeyDown = (e: KeyboardEvent) => {
    if (!doc) return;
    const mod = e.metaKey || e.ctrlKey, key = e.key.toLowerCase();
    const inField = e.target instanceof HTMLElement && e.target.matches('input, textarea, select');
    if (mod && !e.altKey) {
      if (key === 'f') { e.preventDefault(); searchInput.current?.focus(); searchInput.current?.select(); }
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
                <SearchBox key={t} input={searchInput} disabled={!doc} searching={searching} found={found} hit={hit} labels={labels} mod={mod}
                  onSearch={(q) => void runSearch(q)} onStep={stepHit} onClear={() => void runSearch('')} />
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
                const h = hitsByPage.get(i);
                return (
                  <Page
                    key={i} pdf={doc.pdf} index={i} w={s.w} h={s.h} zoom={zoom} near={i >= near[0] && i <= near[1]}
                    hits={h?.boxes} active={h?.active ?? -1} flash={flash?.page === i ? flash.box : null} onLink={onLink}
                    linkTitle={labels.linkToPlace} onRenderError={onRenderError}
                  />
                );
              })}
            </div>
          ) : <Empty status={status} labels={labels} />}
        </div>
      </div>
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
  searching: boolean;
  found: { query: string; hits: Hit[] } | null;
  hit: number;
  onSearch: (q: string) => void;
  onStep: (d: 1 | -1) => void;
  onClear: () => void;
  labels: ResolvedLabels;
  /** The modifier of shortcuts: ⌘, or the ctrlKey label. */
  mod: string;
}

function SearchBox({ input, disabled, searching, found, hit, onSearch, onStep, onClear, labels, mod }: SearchBoxProps): JSX.Element {
  const [query, setQuery] = useState('');
  const current = found !== null && found.query === query;
  const count = current ? found.hits.length : 0;
  const status = searching ? labels.searching : count ? labels.searchStatus(hit + 1, count) : current ? labels.noMatches : '';
  return (
    <div className="ui-search" role="search">
      <Icon name="search" size={15} />
      <input
        ref={input} type="text" placeholder={labels.search} aria-label={labels.search} title={labels.searchTitle(mod + SHORTCUT_KEYS.search)}
        disabled={disabled} value={query}
        onChange={(e) => { setQuery(e.target.value); if (found) onClear(); }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') { e.preventDefault(); setQuery(''); onClear(); return; }
          if (e.key !== 'Enter' || !query.trim() || searching) return;
          e.preventDefault();
          if (count) onStep(e.shiftKey ? -1 : 1);
          else onSearch(query);
        }}
      />
      <span className="ui-search-status" aria-live="polite">{status}</span>
      <button type="button" className="ui-btn icon small" title={labels.previousMatchTitle} aria-label={labels.previousMatch} disabled={!count} onClick={() => onStep(-1)}><Icon name="chevronUp" size={14} /></button>
      <button type="button" className="ui-btn icon small" title={labels.nextMatchTitle} aria-label={labels.nextMatch} disabled={!count} onClick={() => onStep(1)}><Icon name="chevronDown" size={14} /></button>
      <button type="button" className="ui-btn icon small" title={labels.clearSearchTitle} aria-label={labels.clearSearch} disabled={!query} onClick={() => { setQuery(''); onClear(); }}><Icon name="close" size={14} /></button>
    </div>
  );
}

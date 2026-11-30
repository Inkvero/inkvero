import { Logo, Wordmark } from '@inkvero/core/Logo';
import { useEffect, useRef, useState } from 'react';
import {
  ZOOM_MAX, ZOOM_MIN, appendDialog, download, downloadProtected, downloadReduced, downloadSigned, fitWidth, gotoHit, newBlank, openDialog, printDoc,
  openExportImages, scrollToPage, search, setZoom, zoomStep,
} from '../actions';
import { encryptionOf } from '../pdf';
import { canRedo, canUndo, redo, undo, useStore } from '../store';
import type { Hit, PageRec } from '../types';
import { FindReplace } from './FindReplace';
import { SignedChip } from './SignedChip';
import { Icon } from '@inkvero/core/Icon';
import { MOD, PAPER_SIZES, SHIFT_MOD } from './labels';
import { protectedNote } from '../passwordPrompt';
import { setTouchPrefs } from '../touch';
import { useNarrow, useTouchPrefs } from '../touchUI';
import { useFeature } from '../host';

export function TopBar() {
  const name = useStore((s) => s.ui.name);
  const dirty = useStore((s) => s.ui.dirty);
  const zoom = useStore((s) => s.ui.zoom);
  const doc = useStore((s) => s.doc); // undo/redo availability changes with the document
  const open = name !== '';
  const was = open ? encryptionOf(doc.pages) : undefined; // opened from an encrypted file
  const canOpen = useFeature('open'), canPrint = useFeature('print'), canSign = useFeature('sign');

  return (
    <header className="ui-topbar">
      {open && <SideToggle />}
      <div className="ui-brand"><Logo size={24} /><span><Wordmark height={15} /></span></div>
      <div className="ui-docname" title={open ? name + (dirty ? ' — unsaved changes' : '') : undefined}>
        {open && <><span>{name}</span>{dirty && <i aria-label="Unsaved changes" />}</>}
        {was && <span className="ui-docname-lock" title={protectedNote(was)} aria-label={protectedNote(was)}><Icon name="lock" size={13} /></span>}
        {open && canSign && <SignedChip />}
      </div>

      <div className="ui-group">
        {canOpen && <>
          <button className="ui-btn" title={`Open a PDF or images (${MOD}O)`} onClick={openDialog}><Icon name="open" /><span>Open</span></button>
          <NewMenu />
          <button className="ui-btn icon" title="Add the pages of another PDF or images (at the end)" aria-label="Add pages from PDFs or images" disabled={!open} onClick={appendDialog}><Icon name="filePlus" /></button>
        </>}
        <DownloadButton open={open} was={was} />
        {canPrint && <button className="ui-btn icon" title={`Print (${MOD}P)`} aria-label="Print" disabled={!open} onClick={() => void printDoc()}><Icon name="print" /></button>}
      </div>

      <div className="ui-group">
        <button className="ui-btn icon" title={`Undo (${MOD}Z)`} aria-label="Undo" disabled={!open || !canUndo()} onClick={undo}><Icon name="undo" /></button>
        <button className="ui-btn icon" title={`Redo (${SHIFT_MOD}Z)`} aria-label="Redo" disabled={!open || !canRedo()} onClick={redo}><Icon name="redo" /></button>
      </div>

      {open && (
        <>
          <PageNav />
          <div className="ui-group">
            <button className="ui-btn icon" title={`Zoom out (${MOD}−)`} aria-label="Zoom out" disabled={zoom <= ZOOM_MIN} onClick={() => zoomStep(-1)}><Icon name="zoomOut" /></button>
            <button className="ui-btn ui-zoom" title="Zoom to 100%" onClick={() => setZoom(1)}>{Math.round(zoom * 100)}%</button>
            <button className="ui-btn icon" title={`Zoom in (${MOD}+)`} aria-label="Zoom in" disabled={zoom >= ZOOM_MAX} onClick={() => zoomStep(1)}><Icon name="zoomIn" /></button>
            <button className="ui-btn icon" title={`Fit width (${MOD}0)`} aria-label="Fit width" onClick={fitWidth}><Icon name="fitWidth" /></button>
          </div>
          <div className="ui-search-group">
            <SearchBox key={'search:' + name} />
            <FindReplace key={'replace:' + name} />
          </div>
        </>
      )}
    </header>
  );
}

/** Show or hide the palette and thumbnails (styles/shell.css: only on windows up to 1024 px; below 800 px the sidebar is a
 *  drawer over the pages, closed unless opened here). */
function SideToggle() {
  const { side } = useTouchPrefs();
  const isNarrow = useNarrow();
  const shown = side ?? !isNarrow;
  return (
    <button className="ui-btn icon ui-side-toggle" title={shown ? 'Hide the tools and pages' : 'Show the tools and pages'}
      aria-label="Tools and pages" aria-pressed={shown} onClick={() => setTouchPrefs({ side: !shown })}><Icon name="sidebar" /></button>
  );
}

function NewMenu() {
  const [show, setShow] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!show) return;
    const outside = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setShow(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); setShow(false); } };
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('keydown', esc, true);
    return () => { window.removeEventListener('pointerdown', outside, true); window.removeEventListener('keydown', esc, true); };
  }, [show]);
  return (
    <div className="ui-menu-anchor" ref={ref}>
      <button className="ui-btn" title="New blank document" aria-haspopup="menu" aria-expanded={show} onClick={() => setShow(!show)}>
        <Icon name="fileNew" /><span>New</span><Icon name="chevronDown" size={12} />
      </button>
      {show && (
        <div className="ui-menu" role="menu">
          {PAPER_SIZES.map((p) => (
            <button key={p.label} role="menuitem" onClick={() => { setShow(false); void newBlank(p.w, p.h); }}>
              <span>Blank {p.label}</span><small>{p.w} × {p.h} pt</small>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Download, plus a caret menu with "Download with password…". */
function DownloadButton({ open, was }: { open: boolean; was: ReturnType<typeof encryptionOf> }) {
  const [show, setShow] = useState(false);
  const canProtect = useFeature('protect'), canReduce = useFeature('reduce'), canSign = useFeature('sign'), canImages = useFeature('exportImages');
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!show) return;
    const outside = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setShow(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); setShow(false); } };
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('keydown', esc, true);
    return () => { window.removeEventListener('pointerdown', outside, true); window.removeEventListener('keydown', esc, true); };
  }, [show]);
  return (
    <div className="ui-menu-anchor ui-split" ref={ref}>
      <button className="ui-btn primary" title={`Download the edited PDF (${MOD}S)`} disabled={!open} onClick={() => void download()}><Icon name="download" /><span>Download</span></button>
      <button className="ui-btn primary ui-split-caret" title="More download options" aria-label="More download options" aria-haspopup="menu" aria-expanded={show} disabled={!open} onClick={() => setShow(!show)}>
        <Icon name="chevronDown" size={12} />
      </button>
      {show && (
        <div className="ui-menu ui-download-menu" role="menu">
          <button role="menuitem" onClick={() => { setShow(false); void download(); }}><span>Download</span><small>{MOD}S</small></button>
          {canProtect && <button role="menuitem" onClick={() => { setShow(false); void downloadProtected(); }}><span>Download with password…</span><Icon name="lock" size={14} /></button>}
          {canReduce && <button role="menuitem" onClick={() => { setShow(false); void downloadReduced(); }}><span>Download reduced size…</span></button>}
          {canSign && <button role="menuitem" onClick={() => { setShow(false); void downloadSigned(); }}><span>Download signed…</span><Icon name="signature" size={14} /></button>}
          {canImages && <button role="menuitem" onClick={() => { setShow(false); openExportImages(); }}><span>Export as images…</span></button>}
          {was && <p className="ui-menu-note">{protectedNote(was)}</p>}
        </div>
      )}
    </div>
  );
}

function PageNav() {
  const pages = useStore((s) => s.doc.pages);
  const cur = useStore((s) => s.ui.cur);
  const index = Math.max(0, pages.findIndex((p) => p.id === cur));
  const [draft, setDraft] = useState<string | null>(null);
  const cancelled = useRef(false);
  const go = (i: number) => {
    const rec = pages[Math.max(0, Math.min(pages.length - 1, i))];
    if (rec) scrollToPage(rec.id);
  };
  const commit = () => {
    const n = parseInt(draft ?? '', 10);
    setDraft(null);
    if (!cancelled.current && Number.isFinite(n)) go(n - 1);
    cancelled.current = false;
  };
  return (
    <div className="ui-group">
      <button className="ui-btn icon" title="Previous page" aria-label="Previous page" disabled={index <= 0} onClick={() => go(index - 1)}><Icon name="chevronUp" /></button>
      <input
        className="ui-input ui-pagenum" type="text" inputMode="numeric" title="Go to page" aria-label="Page number"
        value={draft ?? String(index + 1)}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setDraft(e.target.value.replace(/\D/g, ''))}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' && e.key !== 'Escape') return;
          cancelled.current = e.key === 'Escape';
          e.currentTarget.blur(); // commits
        }}
      />
      <span className="ui-muted ui-pagecount">/ {pages.length}</span>
      <button className="ui-btn icon" title="Next page" aria-label="Next page" disabled={index >= pages.length - 1} onClick={() => go(index + 1)}><Icon name="chevronDown" /></button>
    </div>
  );
}

function SearchBox() {
  const pages = useStore((s) => s.doc.pages);
  const hits = useStore((s) => s.ui.hits);
  const hit = useStore((s) => s.ui.hit);
  const [query, setQuery] = useState('');
  /** The last completed search; its results stand while the query, page list and published hits are unchanged
   *  (the find & replace panel shares `ui.hits`). */
  const [done, setDone] = useState<{ query: string; pages: PageRec[]; hits: Hit[] } | null>(null);
  const [pending, setPending] = useState(false);
  const latest = useRef(0);
  const current = done !== null && done.query === query && done.pages === pages && done.hits === hits;
  const count = current ? hits.length : 0;

  const clear = () => { latest.current++; setQuery(''); setDone(null); setPending(false); void search(''); };
  const run = async () => {
    const id = ++latest.current;
    setPending(true); setDone(null);
    const found = await search(query);
    if (id !== latest.current) return;
    setPending(false);
    setDone(found && { query, pages, hits: found });
  };
  const status = pending ? 'Searching…' : count ? `${hit + 1} of ${count}` : current ? 'No matches' : '';

  return (
    <div className="ui-search" role="search">
      <Icon name="search" size={15} />
      <input
        id="ui-search-input" type="text" placeholder="Search text" aria-label="Search text" title={`Search the document (${MOD}F), Enter to run`}
        value={query}
        onChange={(e) => {
          const v = e.target.value;
          latest.current++; setPending(false); setQuery(v); setDone(null);
          void search(''); // old highlights no longer match what is typed
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') { e.preventDefault(); clear(); e.currentTarget.blur(); return; }
          if (e.key !== 'Enter' || !query.trim() || pending) return;
          e.preventDefault();
          if (count) gotoHit(e.shiftKey ? -1 : 1);
          else void run();
        }}
      />
      <span className="ui-search-status" aria-live="polite">{status}</span>
      <button className="ui-btn icon small" title="Previous match (Shift+Enter)" aria-label="Previous match" disabled={!count} onClick={() => gotoHit(-1)}><Icon name="chevronUp" size={14} /></button>
      <button className="ui-btn icon small" title="Next match (Enter)" aria-label="Next match" disabled={!count} onClick={() => gotoHit(1)}><Icon name="chevronDown" size={14} /></button>
      <button className="ui-btn icon small" title="Clear search (Esc)" aria-label="Clear search" disabled={!query} onClick={clear}><Icon name="close" size={14} /></button>
    </div>
  );
}

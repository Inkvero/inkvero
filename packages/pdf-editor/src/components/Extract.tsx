import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { closeExtract, extractPages, isExtractOpen, subscribeExtract } from '../actions';
import { useOutline } from '../outline';
import { checkPageRanges, formatPageRanges } from '../ranges';
import { getState, useStore } from '../store';
import { Icon } from '@inkvero/core/Icon';
import { Split } from './Split';

/** Panel for "Extract": which pages to save as a new PDF, or how to split the document into several files
 *  (Split.tsx). Nothing is shown while it is closed. */
export function Extract() {
  const open = useSyncExternalStore(subscribeExtract, isExtractOpen, isExtractOpen);
  const has = useStore((s) => s.doc.pages.length > 0);
  return open && has ? <Panel /> : null;
}

function Panel() {
  const count = useStore((s) => s.doc.pages.length);
  const busy = useStore((s) => s.ui.busy !== '');
  // Prefilled with the current page. Mounting happens on open, so this is read once.
  const [text, setText] = useState(() => {
    const { doc, ui } = getState();
    return String(Math.max(0, doc.pages.findIndex((p) => p.id === ui.cur)) + 1);
  });
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); input.current?.select(); }, []);
  const [split, setSplit] = useState(false);
  const outline = useOutline();
  const marks = useMemo(() => outline.sections.flatMap((s) => s.nodes), [outline]); // top level

  const r = checkPageRanges(text, count);
  const pages = 'pages' in r && r.pages.length ? r.pages : null;
  const status = pages
    ? `${pages.length} ${pages.length === 1 ? 'page' : 'pages'}: ${formatPageRanges(pages).replace(/,/g, ', ')}`
    : 'error' in r ? r.error : 'Enter the pages to save, for example 1-3, 7.';
  const save = () => {
    if (!pages || busy) return;
    const recs = getState().doc.pages;
    closeExtract();
    void extractPages(pages.filter((n) => n <= recs.length).map((n) => recs[n - 1].id));
  };

  return (
    <div
      className="ui-extract" role="dialog" aria-label={split ? 'Split into files' : 'Extract pages'}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeExtract(); } }}
    >
      <header>
        <span>{split ? 'Split into files' : 'Extract pages'}</span>
        <button className="ui-btn icon small" title="Close (Esc)" aria-label="Close" onClick={closeExtract}><Icon name="close" size={14} /></button>
      </header>
      <div className="ui-segment" role="group" aria-label="What to save">
        <button className="ui-btn toggle" aria-pressed={!split} onClick={() => setSplit(false)}>One file</button>
        <button className="ui-btn toggle" aria-pressed={split} onClick={() => setSplit(true)}>Split</button>
      </div>
      {split ? <Split marks={marks} /> : (
        <>
          <label className="ui-extract-field">
            <span className="ui-muted">Pages to save as a new PDF (of {count})</span>
            <input
              ref={input} className="ui-input" type="text" autoComplete="off" spellCheck={false}
              placeholder="1-3, 7, 10-" aria-invalid={!pages} aria-describedby="ui-extract-status"
              value={text} onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } }}
            />
          </label>
          <p id="ui-extract-status" role="status" className={pages ? undefined : 'bad'}>{status}</p>
          <div className="ui-extract-actions">
            <button className="ui-btn primary" disabled={!pages || busy} onClick={save}>Save</button>
            <button className="ui-btn outline" onClick={closeExtract}>Cancel</button>
          </div>
        </>
      )}
    </div>
  );
}

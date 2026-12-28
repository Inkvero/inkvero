import { useEffect, useRef, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { clearHits, previewMatches, replaceMatches } from '../actions';
import type { FindOptions, ReplaceResult } from '../replace';
import { getState, useStore } from '../store';
import type { DocState } from '../types';
import { Icon } from '@inkvero/core/Icon';
import { REPLACE_KEY } from './labels';

const DEBOUNCE_MS = 250;

type Method = NonNullable<FindOptions['mode']>;
const METHODS: { value: Method; label: string; help: string }[] = [
  { value: 'cover', label: 'Cover', help: 'Paints over the old text and sets the new text on top. The old text stays in the file underneath.' },
  { value: 'rewrite', label: 'Rewrite text', help: 'Edits the page’s own text in its original font; the old text is removed. Matches needing letters the document’s font lacks are skipped. Hidden text, such as a scan’s searchable layer, is left unchanged.' },
];
/** The last chosen method, kept until the page is reloaded (the panel unmounts when closed). */
let lastMethod: Method = 'cover';
/** Cover method: rewrap a paragraph when a replacement makes a line too long (kept until reload too). */
let lastReflow = true;

/** Top-bar button, its Cmd/Ctrl+H shortcut, and the panel it opens. */
export function FindReplace() {
  const [open, setOpen] = useState(false);
  const findInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    // Captured, so it also works while a text box on the page has the keyboard.
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'h') return;
      e.preventDefault();
      if (getState().ui.busy) return;
      flushSync(() => setOpen(true));
      findInput.current?.focus();
      findInput.current?.select();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  return (
    <>
      <button
        className="ui-btn" title={`Find & replace (${REPLACE_KEY})`} aria-label="Find and replace"
        aria-haspopup="dialog" aria-expanded={open} aria-pressed={open} onClick={() => setOpen(!open)}
      >
        <Icon name="replace" /><span>Find &amp; replace</span>
      </button>
      {open && <Panel findInput={findInput} onClose={() => setOpen(false)} />}
    </>
  );
}

function Panel({ findInput, onClose }: { findInput: RefObject<HTMLInputElement | null>; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [replacement, setReplacement] = useState('');
  const [matchCase, setMatchCase] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [scope, setScope] = useState<'document' | 'page'>('document');
  const [method, setMethod] = useState(lastMethod);
  const [reflow, setReflow] = useState(lastReflow);
  const doc = useStore((s) => s.doc);
  const cur = useStore((s) => s.ui.cur);
  const busy = useStore((s) => s.ui.busy !== '');

  const page = scope === 'page' ? cur ?? undefined : undefined;
  const options = { matchCase, wholeWord, page };
  const criteria = JSON.stringify([query, matchCase, wholeWord, page ?? null]);
  /** The method joins what is counted: Rewrite text counts the matches it works on, which can differ from Cover's. */
  const counting = JSON.stringify([criteria, method]);

  const [found, setFound] = useState<{ counting: string; count: number } | null>(null);
  const [outcome, setOutcome] = useState<{ criteria: string; replacement: string; method: Method; before: DocState; result: ReplaceResult } | null>(null);
  /** The report of a replace that still describes what is in the panel. */
  const report = outcome && outcome.criteria === criteria && outcome.replacement === replacement && outcome.method === method
    ? outcome.result : null;
  /** Criteria whose first match has already been scrolled to. */
  const shown = useRef('');

  useEffect(() => { findInput.current?.focus(); }, [findInput]);
  useEffect(() => clearHits, []); // closing the panel removes its highlights

  // Undoing the replace restores the exact earlier document: forget the report (state adjusted during render).
  if (!busy && outcome?.result.replaced && doc === outcome.before) setOutcome(null);

  // Live count and preview. Paused while a report is shown.
  const paused = report !== null;
  useEffect(() => {
    if (paused) return;
    if (!query) { clearHits(); return; }
    const timer = setTimeout(async () => {
      // Jump to a match only for new criteria. Never in page scope: scrolling could change the current page.
      const scroll = scope === 'document' && shown.current !== criteria;
      const count = await previewMatches(query, { matchCase, wholeWord, page, mode: method }, scroll);
      if (count === null) return;
      shown.current = criteria;
      setFound({ counting, count });
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [criteria, counting, doc, paused, query, matchCase, wholeWord, page, scope, method]);

  const count = query && found?.counting === counting ? found.count : null;
  const status = report
    ? `Replaced ${report.replaced}${report.skipped ? ` · ${report.skipped} skipped` : ''}`
    : !query ? 'Type the text to find.'
      : count === null ? 'Searching…'
        : count === 0 ? 'No matches' : `${count} ${count === 1 ? 'match' : 'matches'}`;

  const replace = async () => {
    const before = getState().doc;
    const result = await replaceMatches(query, replacement, { ...options, mode: method, reflow });
    if (result) setOutcome({ criteria, replacement, method, before, result });
  };
  const choose = (value: Method) => { lastMethod = value; setMethod(value); };

  return (
    <div
      className="ui-find" role="dialog" aria-label="Find and replace"
      onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); onClose(); } }}
    >
      <header>
        <span>Find &amp; replace</span>
        <button className="ui-btn icon small" title="Close (Esc)" aria-label="Close" onClick={onClose}><Icon name="close" size={14} /></button>
      </header>
      <label className="ui-find-field">
        <span>Find</span>
        <input ref={findInput} className="ui-input" type="text" spellCheck={false} value={query} onChange={(e) => setQuery(e.target.value)} />
      </label>
      <label className="ui-find-field">
        <span>Replace with</span>
        <input className="ui-input" type="text" spellCheck={false} placeholder="Empty deletes the matches" value={replacement} onChange={(e) => setReplacement(e.target.value)} />
      </label>
      <div className="ui-find-options">
        <label><input type="checkbox" checked={matchCase} onChange={(e) => setMatchCase(e.target.checked)} />Match case</label>
        <label><input type="checkbox" checked={wholeWord} onChange={(e) => setWholeWord(e.target.checked)} />Whole word</label>
      </div>
      <fieldset aria-label="Scope">
        <label><input type="radio" name="ui-find-scope" checked={scope === 'document'} onChange={() => setScope('document')} />Whole document</label>
        <label><input type="radio" name="ui-find-scope" checked={scope === 'page'} onChange={() => setScope('page')} />Current page</label>
      </fieldset>
      <div className="ui-find-field" role="group" aria-label="Method">
        <span>Method</span>
        <div className="ui-find-method">
          {METHODS.map((m) => (
            <button key={m.value} className="ui-btn toggle" aria-pressed={method === m.value} onClick={() => choose(m.value)}>{m.label}</button>
          ))}
        </div>
      </div>
      <p>{METHODS.find((m) => m.value === method)!.help}</p>
      {method === 'cover' && (
        <div className="ui-find-options">
          <label title="Bold, italic and smaller words keep their fonts. Justified text becomes ragged right. An extra line moves the text below it down, if the page has room for it."><input type="checkbox" checked={reflow} onChange={(e) => { lastReflow = e.target.checked; setReflow(e.target.checked); }} />Rewrap the paragraph when a line gets too long</label>
        </div>
      )}
      <footer>
        <span className="ui-find-status" role="status">{status}</span>
        <button className="ui-btn primary" disabled={busy || paused || !count} onClick={() => void replace()}>Replace all</button>
      </footer>
      {!!report?.skipped && report.reason && <p>{report.reason}</p>}
      {!!report?.substituted && <p>{report.substituted} with letters the original font lacks: those letters are set in a similar standard font</p>}
      {!!report?.pushed && <p>{report.pushed} moved the text below down</p>}
      {!!report?.overflowed && report.overflowReason && <p>{report.overflowReason}</p>}
    </div>
  );
}

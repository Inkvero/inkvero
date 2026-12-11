import { useEffect, useState, useSyncExternalStore } from 'react';
import { closeOcr, isOcrOpen, ocrPages, subscribeOcr, type OcrResult } from '../actions';
import { ocrEngine, type OcrLang } from '../ocr';
import { formatPageRanges } from '../ranges';
import { getState, useStore } from '../store';
import { useFeature } from '../host';
import { Icon } from '@inkvero/core/Icon';

type Lang = 'eng' | 'deu' | 'both';
const LANGS: { id: Lang; label: string }[] = [{ id: 'eng', label: 'English' }, { id: 'deu', label: 'German' }, { id: 'both', label: 'Both' }];
const langsOf = (l: Lang): OcrLang[] => (l === 'both' ? ['eng', 'deu'] : [l]);
/** Remembered until the page is reloaded. */
let lastLang: Lang = 'both';

const list = (n: number[]) => `${n.length === 1 ? 'page' : 'pages'} ${formatPageRanges(n).replace(/,/g, ', ')}`;
function describe(r: OcrResult): string {
  const parts = [`Recognised text on ${r.done.length} of ${r.total} ${r.total === 1 ? 'page' : 'pages'}.`];
  const skipped = [
    r.hadText.length ? `${list(r.hadText)} (already have text)` : '',
    r.noText.length ? `${list(r.noText)} (no text found)` : '',
    r.failed.length ? `${list(r.failed)} (could not be read)` : '',
    r.notDone.length ? `${list(r.notDone)} (cancelled)` : '',
  ].filter(Boolean);
  if (skipped.length) parts.push(`Skipped: ${skipped.join('; ')}.`);
  return parts.join(' ');
}

/** Panel for "OCR": recognise the text of scanned pages. Nothing is shown while it is closed or OCR is off. */
export function Ocr() {
  const on = useFeature('ocr');
  const open = useSyncExternalStore(subscribeOcr, isOcrOpen, isOcrOpen);
  const has = useStore((s) => s.doc.pages.length > 0);
  return on && open && has ? <Panel /> : null;
}

function Panel() {
  const busy = useStore((s) => s.ui.busy !== '');
  const count = useStore((s) => s.doc.pages.length);
  const cur = useStore((s) => s.ui.cur);
  const pages = useStore((s) => s.doc.pages);
  const index = Math.max(0, pages.findIndex((p) => p.id === cur));
  const [lang, setLang] = useState<Lang>(lastLang);
  const [all, setAll] = useState(count > 1);
  const [force, setForce] = useState(false);
  const [message, setMessage] = useState('');
  /** The language whose engine start has ended (well or not). */
  const [settled, setSettled] = useState<Lang | null>(null);
  const warming = settled !== lang && !ocrEngine.ready(langsOf(lang));
  // Start the engine (slow the first time) while the panel is being read, so Start finds it ready. It is kept when
  // the panel closes; a failure stays quiet here, Start tries again and reports it.
  useEffect(() => {
    let live = true;
    void ocrEngine.warm(langsOf(lang)).then(() => { if (live) setSettled(lang); });
    return () => { live = false; };
  }, [lang]);

  const start = async () => {
    if (busy) return;
    const recs = getState().doc.pages;
    const ids = all ? recs.map((p) => p.id) : recs[index] ? [recs[index].id] : [];
    setMessage('');
    const r = await ocrPages(ids, langsOf(lang), force);
    if (r) setMessage(describe(r) + (force && r.done.length ? ' Where a page already had text, search may find it twice.' : ''));
  };
  const pick = (l: Lang) => { lastLang = l; setLang(l); setSettled(null); };

  return (
    <div
      className="ui-ocr" role="dialog" aria-label="Recognise text"
      onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeOcr(); } }}
    >
      <header>
        <span>Recognise text (OCR)</span>
        <button className="ui-btn icon small" title="Close (Esc)" aria-label="Close" onClick={closeOcr}><Icon name="close" size={14} /></button>
      </header>
      <fieldset className="ui-ocr-row" disabled={busy}>
        <legend className="ui-muted">Language</legend>
        {LANGS.map((l) => (
          <label key={l.id}><input type="radio" name="ui-ocr-lang" checked={lang === l.id} onChange={() => pick(l.id)} />{l.label}</label>
        ))}
      </fieldset>
      <fieldset className="ui-ocr-row" disabled={busy}>
        <legend className="ui-muted">Pages</legend>
        <label><input type="radio" name="ui-ocr-scope" checked={!all} onChange={() => setAll(false)} />This page ({index + 1})</label>
        <label><input type="radio" name="ui-ocr-scope" checked={all} onChange={() => setAll(true)} />All {count} pages</label>
      </fieldset>
      <label className="ui-ocr-check" title="For pages whose own text is wrong or garbled. The new text is added on top of the old, so search may find both.">
        <input type="checkbox" checked={force} disabled={busy} onChange={(e) => setForce(e.target.checked)} />
        Recognise pages that already have text
      </label>
      <p role="status">{message || 'Makes scanned pages searchable and selectable. The text stays invisible and the page looks the same. Runs on this computer; it takes a few seconds per page.'}</p>
      {warming && !busy && <p className="ui-muted" role="status">Preparing the text engine…</p>}
      <div className="ui-ocr-actions">
        <button className="ui-btn primary" disabled={busy} onClick={() => void start()}>Start</button>
        <button className="ui-btn outline" onClick={closeOcr}>Close</button>
      </div>
    </div>
  );
}

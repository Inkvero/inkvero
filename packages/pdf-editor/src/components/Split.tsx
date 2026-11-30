import { useMemo, useState } from 'react';
import { closeExtract } from '../actions';
import { splitDocument } from '../fileActions';
import type { ShownNode } from '../outline';
import { formatPageRanges } from '../ranges';
import { markLevels, pagesLeftOut, planSplit, type SplitSpec } from '../split';
import { useStore } from '../store';

type By = SplitSpec['by'];
/** What was typed, remembered while the document stays open (the panel may be closed and opened again). */
const last: { doc: string; by: By; parts: string; every: string; level: number } = { doc: '', by: 'parts', parts: '', every: '1', level: 1 };

const spaced = (nums: number[]) => formatPageRanges(nums).replace(/,/g, ', ');

/** The "Split" side of the Extract panel: several files in one ZIP. `marks`: the top-level bookmarks (with those
 *  under them) as the Bookmarks panel shows them. */
export function Split({ marks }: { marks: ShownNode[] }) {
  const pages = useStore((s) => s.doc.pages);
  const name = useStore((s) => s.ui.name);
  const busy = useStore((s) => s.ui.busy !== '');
  const count = pages.length;
  if (last.doc !== name) Object.assign(last, { doc: name, by: 'parts', parts: '', every: '1', level: 1 });
  const [chosen, setBy] = useState<By>(last.by);
  const [parts, setParts] = useState(last.parts);
  const [every, setEvery] = useState(last.every);
  const [wanted, setLevel] = useState(last.level);
  const hasMarks = marks.length > 0;
  const levels = useMemo(() => markLevels(marks), [marks]);
  const level = Math.min(wanted, Math.max(1, levels)); // e.g. the deeper bookmarks were removed
  const by: By = chosen === 'bookmarks' && !hasMarks ? 'parts' : chosen; // e.g. the bookmarks were removed

  const plan = useMemo(() => {
    const spec: SplitSpec = by === 'parts' ? { by, text: parts }
      : by === 'every' ? { by, text: every }
        : { by, marks, pageIds: pages.map((p) => p.id), level };
    return planSplit(spec, count, name.replace(/\.pdf$/i, ''));
  }, [by, parts, every, level, marks, pages, count, name]);
  const files = 'parts' in plan ? plan.parts : null;
  const rest = files ? pagesLeftOut(files, count) : [];
  const status = files
    ? `${files.length} ${files.length === 1 ? 'file' : 'files'} in one ZIP.${rest.length ? ` Not in any file: ${rest.length === 1 ? 'page' : 'pages'} ${spaced(rest)}.` : ''}`
    : 'error' in plan ? plan.error : '';
  // an untouched empty box is a hint, not an error
  const bad = !files && !(by === 'parts' && !parts.trim());

  const save = () => {
    if (!files || busy) return;
    closeExtract();
    void splitDocument(files);
  };
  const pick = (b: By) => { last.by = b; setBy(b); };
  const radio = (b: By, label: string) => (
    <label><input type="radio" name="ui-split-by" checked={by === b} onChange={() => pick(b)} />{label}</label>
  );

  return (
    <>
      <fieldset className="ui-files-row">
        <legend className="ui-muted">Split {count} {count === 1 ? 'page' : 'pages'}</legend>
        {radio('parts', 'By ranges')}
        {radio('every', 'Every N pages')}
        {hasMarks && radio('bookmarks', 'At bookmarks')}
      </fieldset>
      {by === 'parts' && (
        <label className="ui-extract-field">
          <span className="ui-muted">One file per range, separated by ; or new lines</span>
          <textarea
            className="ui-input" rows={3} autoComplete="off" spellCheck={false} placeholder="1-3; 4-6; 7-"
            aria-invalid={bad} aria-describedby="ui-split-status" value={parts}
            onChange={(e) => { last.parts = e.target.value; setParts(e.target.value); }}
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); save(); } }}
          />
        </label>
      )}
      {by === 'every' && (
        <label className="ui-extract-field">
          <span className="ui-muted">Pages per file</span>
          <input
            className="ui-input" type="text" inputMode="numeric" autoComplete="off"
            aria-invalid={bad} aria-describedby="ui-split-status" value={every}
            onChange={(e) => { last.every = e.target.value; setEvery(e.target.value); }}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } }}
          />
        </label>
      )}
      {by === 'bookmarks' && levels > 1 && (
        <label className="ui-extract-field">
          <span className="ui-muted">Bookmark levels</span>
          <select
            className="ui-input" aria-describedby="ui-split-status" value={level}
            onChange={(e) => { last.level = Number(e.target.value); setLevel(last.level); }}
          >
            {Array.from({ length: levels }, (_, i) => (
              <option key={i} value={i + 1}>{i ? `Levels 1 to ${i + 1}` : 'Top level only'}</option>
            ))}
          </select>
        </label>
      )}
      <p id="ui-split-status" role="status" className={bad ? 'bad' : undefined}>{status}</p>
      {files && (
        <ul className="ui-files-list" aria-label="Files to be saved">
          {files.slice(0, 100).map((f) => (
            <li key={f.name} title={f.name}><span>{f.name}</span><small>{f.pages.length} p.</small></li>
          ))}
          {files.length > 100 && <li><span>… and {files.length - 100} more</span></li>}
        </ul>
      )}
      <div className="ui-extract-actions">
        <button className="ui-btn primary" disabled={!files || busy} onClick={save}>
          {files ? `Save ${files.length} ${files.length === 1 ? 'file' : 'files'}` : 'Save'}
        </button>
        <button className="ui-btn outline" onClick={closeExtract}>Cancel</button>
      </div>
    </>
  );
}

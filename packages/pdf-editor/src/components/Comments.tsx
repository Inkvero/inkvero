import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { scrollToHit, scrollToPage } from '../actions';
import { addReply, canEditText, canReply, deleteAnnot, deleteReply, editReply, setAnnotText } from '../annots';
import {
  buildComments, cachedAnnots, cachedMarked, commentsRevision, countLabel, loadAnnots, loadObjMarked, type CommentRow,
} from '../comments';
import { deleteObj } from '../ops';
import { viewSize } from '../pdf';
import { getState, setSelection, setUI, useStore } from '../store';
import type { ObjType, Rect } from '../types';
import { AskButton } from './AnnotUI';
import { Icon, type IconName } from '@inkvero/core/Icon';

const ICONS: Record<string, IconName> = {
  Text: 'note', FreeText: 'text', Highlight: 'highlight', Underline: 'underline', Squiggly: 'underline', StrikeOut: 'strike',
  Square: 'rect', Polygon: 'rect', Circle: 'ellipse', Line: 'line', PolyLine: 'line', Ink: 'freehand', Stamp: 'check',
  Redact: 'redact', Caret: 'caret',
};
const iconOf = (r: CommentRow): IconName => (r.kind === 'obj' ? (r.type as ObjType & IconName) : ICONS[r.type] ?? 'note');

/** Scroll the viewer to the row's page and box and select what the row stands for. */
function jump(row: CommentRow) {
  const { doc, ui } = getState();
  const rec = doc.pages.find((p) => p.id === row.page);
  if (!rec) return;
  if (ui.tool !== 'select') setUI({ tool: 'select', skewPreview: null });
  if (row.kind !== 'obj') setUI({ annot: row.ref, sel: null, sels: [], editing: null, cur: rec.id }); // a reply: what it answers
  else { setSelection([row.ref]); setUI({ cur: rec.id }); }
  scrollToPage(rec.id);
  // a page taller than the window: the box may still be out of sight
  const viewer = document.getElementById('viewer'), page = document.getElementById('page-' + rec.id);
  if (!viewer || !page) return;
  const size = viewSize(rec), within = (v: number, max: number) => Math.max(0, Math.min(max, v));
  const b: Rect = { x: within(row.box.x, size.w), y: within(row.box.y, size.h), w: 0, h: 0 };
  b.w = within(row.box.x + row.box.w, size.w) - b.x;
  b.h = within(row.box.y + row.box.h, size.h) - b.y;
  const v = viewer.getBoundingClientRect(), p = page.getBoundingClientRect(), z = getState().ui.zoom;
  const top = p.top + b.y * z, left = p.left + b.x * z;
  const seen = top >= v.top && top + b.h * z <= v.top + viewer.clientHeight &&
    left >= v.left && left + b.w * z <= v.left + viewer.clientWidth;
  if (!seen) scrollToHit({ ...b, page: rec.id });
}

/** Delete what the row stands for, as deleting it on the page does (one undo step). */
function remove(row: CommentRow) {
  if (row.kind === 'annot') deleteAnnot(row.ref);
  else if (row.kind === 'reply') deleteReply(row.ref, row.reply!);
  else deleteObj(row.ref);
}

/** The document's comment rows, filling in as the pages are read. */
function useComments(query: string, drawings: boolean) {
  const pages = useStore((s) => s.doc.pages);
  const objs = useStore((s) => s.doc.objs);
  const marks = useStore((s) => s.doc.annots);
  const [version, setVersion] = useState(commentsRevision);
  useEffect(() => {
    let dead = false;
    void loadAnnots(pages, () => setVersion(commentsRevision()), () => dead);
    return () => { dead = true; };
  }, [pages]);
  useEffect(() => {
    let dead = false;
    void loadObjMarked(pages, objs, () => setVersion(commentsRevision()), () => dead);
    return () => { dead = true; };
  }, [pages, objs]);
  const list = useMemo(
    () => {
      void version; // the caches read below have grown
      return buildComments(pages, objs, marks, cachedAnnots, { query, drawings, markedOf: cachedMarked });
    },
    [pages, objs, marks, query, drawings, version],
  );
  const read = pages.reduce((n, p) => n + (cachedAnnots(p) ? 1 : 0), 0);
  return { list, read, of: pages.length };
}

interface RowProps { row: CommentRow; selected: boolean; tabbable: boolean; open: boolean; toggle: () => void; onRemove: () => void }

function Row({ row, selected, tabbable, open, toggle, onRemove }: RowProps) {
  const body = useRef<HTMLSpanElement>(null);
  const [long, setLong] = useState(false);
  const text = row.text || row.marked;
  useLayoutEffect(() => {
    const el = body.current;
    if (el && !open) setLong(el.scrollHeight > el.clientHeight + 1);
  }, [text, open]);
  return (
    <li
      className={['ui-comment', selected ? 'sel' : '', row.depth ? 'reply' : '', row.match ? '' : 'context'].join(' ')}
      data-key={row.id} tabIndex={tabbable ? 0 : -1} aria-current={selected || undefined}
      style={{ marginLeft: 4 + Math.min(row.depth, 3) * 14 }}
      onClick={(e) => { e.currentTarget.focus({ preventScroll: true }); jump(row); }}
    >
      <span className="chip" aria-hidden style={row.color ? { borderColor: row.color, background: `color-mix(in srgb, ${row.color} 24%, #fff)` } : undefined}>
        <Icon name={iconOf(row)} size={13} />
      </span>
      <span className="main">
        <span className="head">
          <b>{row.author || row.label}</b>
          <small>{row.author ? `${row.label} · ` : ''}p. {row.num}</small>
        </span>
        {text && (
          <span ref={body} className={['text', row.text ? '' : 'marked', open ? 'open' : ''].join(' ')}>
            {row.text || `“${row.marked}”`}
          </span>
        )}
        <span className="acts">
          {text && (long || open) && (
            <button type="button" className="more" tabIndex={-1} aria-expanded={open}
              onClick={(e) => { e.stopPropagation(); toggle(); }}>{open ? 'Less' : 'More'}</button>
          )}
          {row.kind === 'reply' && (
            <AskButton className="more" ask={{ title: 'Edit reply', initial: row.text, done: (t) => { editReply(row.ref, row.reply!, t); } }}>Edit</AskButton>
          )}
          {row.kind === 'annot' && canEditText({ subtype: row.type }) && (
            <AskButton className="more" ask={{ title: 'Comment', initial: row.text, done: (t) => { setAnnotText(row.ref, t, row.orig ?? ''); } }}>
              {row.text ? 'Edit' : 'Add comment'}
            </AskButton>
          )}
          {row.kind !== 'obj' && canReply({ subtype: row.type }) && (
            <AskButton className="more" ask={{ title: 'Reply', initial: '', reply: true, done: (t) => { addReply(row.ref, t); } }}>Reply</AskButton>
          )}
        </span>
      </span>
      <button type="button" className="del" tabIndex={-1} title="Delete (Del)" aria-label={`Delete ${row.label.toLowerCase()} on page ${row.num}`}
        onClick={(e) => { e.stopPropagation(); onRemove(); }}><Icon name="trash" size={14} /></button>
    </li>
  );
}

/** The sidebar's list of comments and mark-up, in page order. */
export function Comments() {
  const [query, setQuery] = useState('');
  const [drawings, setDrawings] = useState(false);
  const { list, read, of } = useComments(query, drawings);
  const annot = useStore((s) => s.ui.annot);
  const sel = useStore((s) => s.ui.sel);
  const sels = useStore((s) => s.ui.sels);
  const cur = useStore((s) => s.ui.cur);
  const [focus, setFocus] = useState<string | null>(null);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const box = useRef<HTMLDivElement>(null);

  const rows = list.groups.flatMap((g) => g.rows);
  const isSelected = (r: CommentRow) =>
    r.kind === 'annot' ? r.ref === annot : sels.length ? sels.includes(r.ref) : r.ref === sel;
  // the row to show for the selection on the page (the primary object of a group; the current page's copy)
  const wanted = rows.filter((r) => r.ref === (annot ?? sel));
  const selectedId = (wanted.find((r) => r.page === cur) ?? wanted[0] ?? rows.find(isSelected))?.id;
  const tabbable = rows.find((r) => r.id === focus)?.id ?? selectedId ?? rows[0]?.id;

  const rowEl = (id: string) => box.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(id)}"]`);
  // what gets selected on the page comes into view in the list
  const target = annot ?? sel;
  const shown = !!selectedId;
  useEffect(() => {
    if (selectedId) box.current?.querySelector(`[data-key="${CSS.escape(selectedId)}"]`)?.scrollIntoView({ block: 'nearest' });
    // not when only the current page changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, shown]); // `shown`: the row may appear later (pages still being read)

  const moveTo = (id: string) => { setFocus(id); rowEl(id)?.focus(); };
  /** Delete a row; the focus goes to the next row that does not go with it, else the one before. */
  const removeRow = (row: CommentRow) => {
    const i = rows.findIndex((r) => r.id === row.id);
    const stays = (r: CommentRow) => (row.kind === 'reply' ? r.id !== row.id : r.ref !== row.ref);
    const next = rows.slice(i + 1).find((r) => stays(r) && (r.page !== row.page || r.depth <= row.depth)) ??
      rows.slice(0, i).reverse().find(stays);
    remove(row);
    setFocus(next?.id ?? null);
    requestAnimationFrame(() => {
      if (next) rowEl(next.id)?.focus();
      else box.current?.querySelector('input')?.focus();
    });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLUListElement>) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const el = e.target as HTMLElement;
    const i = rows.findIndex((r) => r.id === el.closest<HTMLElement>('[data-key]')?.dataset.key);
    if (i < 0) return;
    const row = rows[i];
    // Enter and Space on the More / Delete buttons press them
    if (el.tagName === 'BUTTON' && (e.key === 'Enter' || e.key === ' ')) return;
    if (e.key === 'ArrowDown') moveTo(rows[Math.min(rows.length - 1, i + 1)].id);
    else if (e.key === 'ArrowUp') moveTo(rows[Math.max(0, i - 1)].id);
    else if (e.key === 'Home') moveTo(rows[0].id);
    else if (e.key === 'End') moveTo(rows[rows.length - 1].id);
    else if (e.key === 'ArrowRight') setOpen((o) => ({ ...o, [row.id]: true }));
    else if (e.key === 'ArrowLeft') setOpen((o) => ({ ...o, [row.id]: false }));
    else if (e.key === 'Enter' || e.key === ' ') jump(row);
    else if (e.key === 'Delete' || e.key === 'Backspace') removeRow(row);
    else return;
    e.preventDefault(); // the page's shortcuts (nudge, delete the selection) leave the key alone
  };

  const searching = !!query.trim();
  const loading = read < of;
  return (
    <div className="ui-side-pane ui-comments" ref={box}>
      <div className="ui-comments-bar">
        <input
          type="search" aria-label="Search comments" placeholder="Search comments" value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'ArrowDown' && rows.length) { e.preventDefault(); moveTo(rows[0].id); } }}
        />
        <label title="Also list the text boxes, shapes, lines and drawings added in Inkvero">
          <input type="checkbox" checked={drawings} onChange={(e) => setDrawings(e.target.checked)} />
          <span>Show drawings and text</span>
        </label>
        <p role="status">
          {list.total ? countLabel(list, searching) : loading ? '' : 'No comments'}
          {loading && <span> Reading page {read + 1} of {of}…</span>}
        </p>
      </div>
      {rows.length ? (
        <ul className="ui-comments-list" aria-label="Comments" onKeyDown={onKeyDown}
          onFocus={(e) => { const k = (e.target as HTMLElement).closest<HTMLElement>('[data-key]')?.dataset.key; if (k) setFocus(k); }}>
          {list.groups.flatMap((g) => [
            <li key={'h' + g.page} role="presentation" className="ui-comments-head">Page {g.num}</li>,
            ...g.rows.map((r) => (
              <Row
                key={r.id} row={r} selected={isSelected(r)} tabbable={r.id === tabbable} open={!!open[r.id]}
                toggle={() => setOpen((o) => ({ ...o, [r.id]: !o[r.id] }))} onRemove={() => removeRow(r)}
              />
            )),
          ])}
        </ul>
      ) : (
        <p className="ui-comments-empty">
          {loading ? 'Looking for comments…'
            : searching ? `No comment matches “${query.trim()}”.`
              : 'This document has no comments or mark-up. Notes, highlights, underlines and strikeouts show up here.'}
        </p>
      )}
    </div>
  );
}
